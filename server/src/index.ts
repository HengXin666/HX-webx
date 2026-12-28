// Server wiring: stores, the one owner that brings services up, routers, the sweep loop and boot order
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chownSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import morgan from 'morgan';
import { Registry } from './registry.js';
import { RuntimeStore } from './runtime.js';
import { CHECK_COOLDOWN_MS, HealthMonitor, STOPPED_PROBE_MS } from './health.js';
import { ServiceControl } from './serviceControl.js';
import { GroupControl } from './groupControl.js';
import { IconCache } from './favicon.js';
import { EventStore } from './events.js';
import { Notifier } from './notify.js';
import { Watchdog, WATCHDOG_INTERVAL_MS } from './watchdog.js';
import { createApiRouter } from './routes/api.js';
import { createProjectRouter } from './routes/groups.js';
import { createRunRouter } from './routes/run.js';
import { createPortsRouter } from './routes/ports.js';
import { createOpsRouter } from './routes/ops.js';
import { createProxyRouter } from './routes/proxy.js';
import { createIconRouter } from './routes/icons.js';
import { createAuthRouter } from './routes/auth.js';
import { createCredentialRouter } from './routes/credentials.js';
import { ResourceMonitor, RESOURCE_SAMPLE_MS } from './resources.js';
import { createResourceRouter } from './routes/resources.js';
import { openBrowser } from './processUtils.js';
import { detectHostContext } from './launcher.js';
import { Auth } from './auth.js';
import { createGuard } from './guard.js';
import { CredentialStore } from './credentials.js';
import { SessionBroker } from './broker.js';
import { NotifyHub } from './notifyHub.js';
import { Redeployer } from './deploy.js';
import { buildSnapshot } from './snapshot.js';
import { createSnapshotRouter } from './routes/snapshot.js';
import { createNotifyRouter } from './routes/notify.js';
import { createDeployRouter } from './routes/deploy.js';
import { pruneRotatedLogs, retentionDays, rotateLog } from './logRetention.js';
import { migrateDataDir } from './migrate.js';
import { portRange } from './portAlloc.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '0.5.0';
const PORT = Number(process.env.PORT ?? 3000);
const KILL_ENABLED = (process.env.KILL_ENABLED ?? 'true') !== 'false';
const OPEN_BROWSER = (process.env.OPEN_BROWSER ?? 'true') !== 'false';
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.resolve(process.env.HX_WEBX_DATA_DIR ?? path.join(PROJECT_ROOT, 'data'));
const webDist = path.resolve(PROJECT_ROOT, 'web/dist');
const PANEL_FAVICON = [path.join(webDist, 'favicon.ico'), path.join(webDist, 'favicon.svg')].find((p) => existsSync(p)) ?? null;
const AUTH_ENABLED = (process.env.HX_WEBX_AUTH ?? 'on') !== 'off';
// pid:host makes /proc/1/root the host root, so host scripts find the token and the base URL there
const HOST_TOKEN_PATH =
  process.env.HX_WEBX_HOST_TOKEN_PATH ?? `/proc/1/root${process.env.HX_WEBX_HOST_HOME ?? '/home/hx'}/.hxwebx/agent-token`;

mkdirSync(DATA_DIR, { recursive: true });
const host = detectHostContext();
for (const line of migrateDataDir(DATA_DIR, host)) console.log(`[migrate] ${line}`);

const registry = new Registry(DATA_DIR);
const runtime = new RuntimeStore(DATA_DIR);
const health = new HealthMonitor();
// Stopped managed services are probed once a minute without counting failures; everything else every 3s
health.setProbePolicy((svc) => {
  const run = runtime.get(svc.name);
  const active = !run || run.state === 'running' || run.daemonized;
  return active ? { intervalMs: CHECK_COOLDOWN_MS, countFailures: true } : { intervalMs: STOPPED_PROBE_MS, countFailures: false };
});

const auth = new Auth({ dataDir: DATA_DIR, hostTokenPath: HOST_TOKEN_PATH });
const credentials = new CredentialStore(DATA_DIR);
const broker = new SessionBroker();
const events = new EventStore(DATA_DIR);
const notifier = new Notifier({ host });
const hub = new NotifyHub({ dataDir: DATA_DIR, notifier, events });
const control = new ServiceControl(registry, runtime, { killEnabled: KILL_ENABLED, dataDir: DATA_DIR });
const watchdog = new Watchdog({ registry, runtime, control, events, notifier, hub, health });
const redeployer = new Redeployer({ control, events, notify: (a) => hub.dispatch(a) });
control.setHooks(watchdog);
const groupControl = new GroupControl(control);
const icons = new IconCache();
// An observer only: high usage is an event, never a restart
const resources = new ResourceMonitor({
  dataDir: DATA_DIR,
  registry,
  runtime,
  onAlert: (alert) => {
    const isMem = alert.kind === 'mem';
    events.append({
      level: 'warn',
      type: isMem ? 'resource.mem_high' : 'resource.cpu_high',
      service: alert.name,
      message: isMem
        ? `${alert.name} 常驻内存 ${Math.round(alert.value / 1024 / 1024)}MB, 超过告警阈值 ${Math.round(alert.threshold / 1024 / 1024)}MB`
        : `${alert.name} CPU 占用 ${alert.value}%, 超过告警阈值 ${alert.threshold}%`,
      detail: { kind: alert.kind, value: alert.value, threshold: alert.threshold },
    });
  },
});
const bootedAt = Date.now();

/** The webx CLI reads the panel address from here, next to the agent token */
function writeHostUrl(): void {
  if ((process.env.HX_WEBX_WRITE_URL ?? '1') === '0') return;
  const file = path.join(path.dirname(HOST_TOKEN_PATH), 'url');
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `http://127.0.0.1:${PORT}\n`, { mode: 0o644 });
    chownSync(file, host.uid, host.gid);
  } catch (err) {
    console.warn(`[cli] 写入面板地址失败 (webx CLI 将回退到 http://127.0.0.1:36000): ${(err as Error).message}`);
  }
}

const app = express();
app.disable('x-powered-by');
// Successful reads are the panel's polling; only writes, errors and proxy traffic are worth a log line
app.use(
  morgan('dev', {
    skip: (req, res) => (req.method === 'GET' || req.method === 'HEAD') && res.statusCode < 400 && !req.originalUrl.startsWith('/proxy'),
  }),
);
app.get('/healthz', (_req: Request, res: Response) => {
  res.json({ ok: true });
});
// JSON parsing only under /api: parsing globally would drain request bodies before /proxy forwards them
app.use('/api', express.json({ limit: '256kb' }));
// Before the guard, or nobody could log in
app.use('/api/auth', createAuthRouter(auth, events));
// Default deny for everything under /api and /proxy, see guard.ts
app.use(createGuard({ auth, enabled: AUTH_ENABLED }));

app.use('/api', createApiRouter(registry, health, control, { killEnabled: KILL_ENABLED, dataDir: DATA_DIR, bootedAt, version: VERSION }));
app.use('/api', createRunRouter({ registry, control, health }));
app.use('/api', createPortsRouter({ registry, health, control }));
app.use('/api', createProjectRouter({ registry, health, control, groupControl }));
app.use(
  '/api',
  createSnapshotRouter(() =>
    buildSnapshot({ registry, health, control, watchdog, hub, version: VERSION, killEnabled: KILL_ENABLED, bootedAt, startedAt: bootedAt }),
  ),
);
app.use('/api', createNotifyRouter(hub));
app.use('/api', createDeployRouter({ redeployer, registry, health }));
app.use('/api', createOpsRouter({ events, watchdog, notifier, registry }));
app.use('/api', createResourceRouter({ resources, registry, runtime }));
app.use('/api/credentials', createCredentialRouter(credentials, registry, broker));
app.use('/proxy', createProxyRouter({ registry, health, credentials, broker, agentToken: auth.agentToken }));
app.use('/', createIconRouter(registry, icons, { panelFavicon: PANEL_FAVICON }));

if (existsSync(webDist)) {
  app.use(express.static(webDist));
  // SPA fallback: every non-API GET gets index.html so deep links work
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/proxy')) return next();
    res.sendFile(path.join(webDist, 'index.html'));
  });
} else {
  app.get('/', (_req: Request, res: Response) => {
    res.type('html').send('<html><body style="font-family:system-ui;padding:2rem"><h2>HX-Webx 已启动</h2><p>尚未构建前端, 请运行 <code>npm run build</code>。</p></body></html>');
  });
}

let lastRetentionAt = 0;
// Every 15s: prune state of removed services, background health checks, log rotation; retention once a day
setInterval(() => {
  const known = new Set(registry.list().map((s) => s.name));
  health.prune(known);
  const dropped = control.pruneOrphans(known);
  if (dropped.length > 0) console.log(`[sweep] 清理无效托管记录: ${dropped.join(', ')}`);
  for (const name of dropped) icons.forget(name);
  if (registry.list().length > 0) health.checkMany(registry.list()).catch(() => undefined);
  // Running services keep their log fd open, so the size cap is enforced by copy-truncate here
  for (const [name, run] of runtime.list()) {
    if (run.state === 'running' && rotateLog(run.logFile, 'copytruncate')) console.log(`[sweep] 日志轮转: ${name}`);
  }
  if (Date.now() - lastRetentionAt >= 86_400_000) {
    lastRetentionAt = Date.now();
    const days = retentionDays();
    const gone = [...events.prune(days), ...pruneRotatedLogs(path.join(DATA_DIR, 'logs'), days)];
    if (gone.length > 0) console.log(`[sweep] 清理超过 ${days} 天的事件与轮转日志: ${gone.join(', ')}`);
  }
}, 15_000).unref();

app.use((req: Request, res: Response) => {
  res.status(404).json({ ok: false, error: `未找到: ${req.method} ${req.path}` });
});

const stale = runtime.reconcile();
if (stale.length > 0) console.log(`[runtime] 重启对账: ${stale.map((n) => `${n} 进程已不存在`).join(', ')}`);
events.append({
  level: 'info',
  type: 'server.boot',
  message: 'HX-Webx 服务端启动',
  detail: { pid: process.pid, execMode: control.host.mode, reconciled: stale.length > 0 ? stale.join(', ') : null, version: VERSION },
});

// resources.json is written every few minutes, so a clean stop writes it once more before exiting
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    resources.flush();
    process.exit(0);
  });
}

// Order: reconcile, listen so the panel is usable first, then the watchdog (which owns the pinned boot pass) and the sampler
app.listen(PORT, () => {
  const [lo, hi] = portRange();
  console.log(`HX-Webx ${VERSION} 已启动: http://localhost:${PORT}  数据目录 ${DATA_DIR}`);
  console.log(`  启动通道:  ${control.host.mode} — ${control.host.detail}${KILL_ENABLED ? '' : ' (KILL_ENABLED=false, 启停已禁用)'}`);
  console.log(`  端口分配:  ${lo}-${hi}`);
  if (AUTH_ENABLED) {
    console.log(`  认证:      用户 ${auth.username}; 脚本凭据 ${HOST_TOKEN_PATH}`);
    if (auth.initialPassword) {
      // The only place the initial password is shown; auth.json keeps a hash
      console.log(`  首次启动初始口令: 用户 ${auth.username} 口令 ${auth.initialPassword} (也在 data/INITIAL-PASSWORD.txt, 读后请删除)`);
    }
  } else {
    console.log('  ****** 认证已关闭 (HX_WEBX_AUTH=off): 任何能访问本端口的人都能启停宿主进程, 仅限排障 ******');
  }
  writeHostUrl();
  const wd = watchdog.start();
  console.log(`  常驻服务:  ${registry.list().filter((x) => x.pinned).map((x) => x.name).join(', ') || '无'}`);
  console.log(`  崩溃看护:  ${wd.enabled ? '已启用' : '已关闭'}, 巡检 ${WATCHDOG_INTERVAL_MS / 1000}s, 纳管 ${wd.summary.watched} 个`);
  const notify = notifier.availability();
  console.log(`  桌面通知:  ${notify.available ? `可用 (来源进程 ${notify.source})` : `不可用 — ${notify.reason}`}`);
  const res1 = resources.start();
  console.log(`  资源监控:  ${res1.enabled ? '已启用' : '已关闭'}, 采样 ${RESOURCE_SAMPLE_MS / 1000}s`);
  if (OPEN_BROWSER) openBrowser(`http://localhost:${PORT}`).catch(() => undefined);
});
