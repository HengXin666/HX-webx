import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import morgan from 'morgan';
import { Registry } from './registry.js';
import { RuntimeStore } from './runtime.js';
import { GroupStore } from './groups.js';
import { CHECK_COOLDOWN_MS, HealthMonitor, STOPPED_PROBE_MS } from './health.js';
import { ServiceControl } from './serviceControl.js';
import { GroupControl } from './groupControl.js';
import { IconCache } from './favicon.js';
import { EventStore } from './events.js';
import { Notifier } from './notify.js';
import { Watchdog, WATCHDOG_INTERVAL_MS } from './watchdog.js';
import { createApiRouter, markStartedAt } from './routes/api.js';
import { createGroupRouter } from './routes/groups.js';
import { createOpsRouter } from './routes/ops.js';
import { createProxyRouter } from './routes/proxy.js';
import { createIconRouter } from './routes/icons.js';
import { createAuthRouter } from './routes/auth.js';
import { createCredentialRouter } from './routes/credentials.js';
import { createReminderRouter } from './routes/reminders.js';
import { ResourceMonitor, RESOURCE_SAMPLE_MS } from './resources.js';
import { createResourceRouter } from './routes/resources.js';
import { openBrowser } from './processUtils.js';
import { detectHostContext, hostPath } from './launcher.js';
import { trapReason } from './cgroup.js';
import { Auth } from './auth.js';
import { redactResponses } from './redact.js';
import { createGuard } from './guard.js';
import { CredentialStore } from './credentials.js';
import { SessionBroker } from './broker.js';
import { ReminderEngine } from './reminders.js';
import { NotifyHub } from './notifyHub.js';
import { Redeployer } from './deploy.js';
import { buildSnapshot } from './snapshot.js';
import { createSnapshotRouter } from './routes/snapshot.js';
import { createNotifyRouter } from './routes/notify.js';
import { createDeployRouter } from './routes/deploy.js';
import { pruneRotatedLogs, retentionDays, rotateLog } from './logRetention.js';
import { migrateDataDir } from './migrate.js';
import { mkdirSync } from 'node:fs';
import { AppRegistry } from './apps/registry.js';
import { AppControl } from './apps/control.js';
import { SystemdUserDriver, hostExec } from './apps/units.js';
import { Discovery } from './apps/discover.js';
import { createAppRouter } from './routes/apps.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 3000);
const APP_TICK_MS = Number(process.env.HX_WEBX_APP_TICK_MS ?? 5000);
const KILL_ENABLED = (process.env.KILL_ENABLED ?? 'true') !== 'false';
const OPEN_BROWSER = (process.env.OPEN_BROWSER ?? 'true') !== 'false';
// 项目根：server/dist(或 src) 上溯两级即仓库根
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.resolve(process.env.HX_WEBX_DATA_DIR ?? path.join(PROJECT_ROOT, 'data'));
// 静态前端产物目录 + 面板自己的图标（构建产物里的 favicon.svg；缺失就退回 204）
const webDist = path.resolve(PROJECT_ROOT, 'web/dist');
const PANEL_FAVICON =
  [path.join(webDist, 'favicon.svg'), path.join(webDist, 'favicon.ico')].find((p) => existsSync(p)) ?? null;

mkdirSync(DATA_DIR, { recursive: true });
for (const line of migrateDataDir(DATA_DIR)) console.log(`[migrate] ${line}`);

const registry = new Registry(DATA_DIR);
const runtime = new RuntimeStore(DATA_DIR);
const groups = new GroupStore(DATA_DIR);
const health = new HealthMonitor();

// 探测策略（2026-10-11）—— 「已停止的服务不要再每 3s 探一次」。
//
// 用户原话：「停止了的服务，他还会一直在后台在那里 ping 那个服务啊，服务都已经停止了。
// 你 ping 有屁用啊，它包失败。」实测修复前：停止态服务每 3s 被探一轮，
// failCount 32 秒涨 16，面板上永远挂着「最近检查失败」。
//
// 判据只有这一处，读的是**托管记录**（runtime.json），与 buildRunView 同源：
//   · 没有托管记录（用户在终端手起的）→ 正常频率。这是面板「在线(非托管)」的唯一来源，
//     漏掉这一支会让手起的服务永远显示离线。
//   · running / daemonized            → 正常频率。
//   · stopped / failed                → 60s 一次，且**不计失败**。
//     「已停止」不是「探测失败」—— 混在一起就是面板上那串 1.4 万的假失败数。
//     仍要低频探，是因为服务可能被用户在面板外重新拉起，完全不探会让它永远显示离线。
health.setProbePolicy((svc) => {
  const run = runtime.get(svc.name);
  const active = !run || run.state === 'running' || run.daemonized;
  return active
    ? { intervalMs: CHECK_COOLDOWN_MS, countFailures: true }
    : { intervalMs: STOPPED_PROBE_MS, countFailures: false };
});

// ---- 本地统一认证中心 (用户 2026-10-05) ----
// 装配顺序: auth → guard(门禁) → credentials/broker(代填) → 各业务路由。
// 门禁必须挂在**业务路由之前**, 否则先注册的路由就已经可被未授权访问了。
//
// `HX_WEBX_AUTH=off` 是排障开关: 关掉后门禁放行一切, 启动时会显著告警。
// 它存在的理由是"把用户锁在门外时得有退路" —— 但默认必须是开。
const AUTH_ENABLED = (process.env.HX_WEBX_AUTH ?? 'on') !== 'off';
const HOST_TOKEN_PATH =
  process.env.HX_WEBX_HOST_TOKEN_PATH ??
  // 容器与宿主共享 pid 命名空间, 所以 /proc/1/root 就是宿主根。
  // 放到宿主的 .secrets/ 下, 宿主脚本直接可读 (见 auth.ts 的 writeHostToken)。
  `/proc/1/root${process.env.HX_WEBX_HOST_HOME ?? '/home/hx'}/.hxwebx/agent-token`;
const auth = new Auth({ dataDir: DATA_DIR, hostTokenPath: HOST_TOKEN_PATH });
const credentials = new CredentialStore(DATA_DIR);
const broker = new SessionBroker();
// 运维三件套的装配顺序是有讲究的（依赖必须单向）：
//   events/notifier → control → watchdog → setHooks(control)
// watchdog 需要 control（去重启服务），control 需要 watchdog 的埋点 —— 用 setHooks 打破这个环，
// 而不是把两者揉进一个文件（那会让"判定 / 动作 / 落盘 / 记账"四层重新混在一起）。
const events = new EventStore(DATA_DIR);
const notifier = new Notifier({ host: detectHostContext() });
// Every routed alert (watchdog, boot, redeploy) goes through the hub; reminders keep calling notifier directly
const hub = new NotifyHub({ dataDir: DATA_DIR, notifier, events });
const dispatch = (alert: Parameters<NotifyHub['dispatch']>[0]) => hub.dispatch(alert);
const control = new ServiceControl(registry, runtime, { killEnabled: KILL_ENABLED, dataDir: DATA_DIR });
const watchdog = new Watchdog({ registry, runtime, control, events, notifier, hub, health });
const redeployer = new Redeployer({ control, events, notify: dispatch });
control.setHooks(watchdog);
// 组的批量启停是独立模块（见 groupControl.ts 文件头）：它只调 control 的公开方法，
// 所以"进程语义只有一处"这条保证没有因为拆分而被打破。
const groupControl = new GroupControl(registry, groups, control);
const icons = new IconCache();

// 定时提醒 (用户 2026-10-05: 隔 N 分钟提醒喝水; 必须手动关闭; 可配声/图/文)。
// 装配位置必须在 notifier / control / events 之后 —— 它是它们的**调用方**:
// 通知通道复用 notifier(桌面会话探测/限流/去重都在里面), 不另建一套。
const reminders = new ReminderEngine({ dataDir: DATA_DIR, notifier, host: control.host, events });

// 定时资源监控 (2026-10-27 用户要求"定时监督内存, cpu 占用")。
// 装配位置在 watchdog 之后: 它是**观测方**, 不参与任何启停判定 ——
// 资源高不是崩溃, 把它接进看护会造出"因为内存高所以重启"这种没人要过的行为。
// 告警走事件流 (resource.cpu_high / resource.mem_high), 与崩溃告警同一个察看面。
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
markStartedAt(bootedAt);

const app = express();
app.disable('x-powered-by');
// Successful reads are the panel's polling; only writes, errors and proxy traffic are worth a log line
app.use(
  morgan('dev', {
    skip: (req, res) => (req.method === 'GET' || req.method === 'HEAD') && res.statusCode < 400 && !req.originalUrl.startsWith('/proxy'),
  }),
);
// Unauthenticated liveness for the container HEALTHCHECK; says nothing beyond "the event loop answers"
app.get('/healthz', (_req: Request, res: Response) => {
  res.json({ ok: true });
});
// express.json 必须【只挂在 /api 上】, 不能全局 app.use。
// 全局挂载会让它在 /proxy 之前读空请求体 —— http-proxy-middleware 拿到的是已耗尽的流,
// 转发出去变成 000/502, 表现为「面板看得到但点不动」(注册/轮换/改设置全废)。
// 实测: 经 /proxy/<name>/ POST JSON -> 000, 直连同一服务 -> 200。
// 在代理层把 content-type 改成 text/plain 能穿过, 但对按 content-type 解析的
// FastAPI 后端会 422, 所以那只是权宜之计, 正解是把挂载范围收窄到这里。
app.use('/api', express.json({ limit: '256kb' }));

// ---- 认证端点 (必须早于门禁: 否则没人能登录) ----
app.use('/api/auth', createAuthRouter(auth, events));

// ---- 门禁 ----
// 默认拒绝: /api 与 /proxy 下的**一切**都要凭据, 只有 /api/auth/* 例外。
// 选白名单而非黑名单的理由见 guard.ts 文件头 —— 黑名单会随新增路由静默失效。
app.use(createGuard({ auth, enabled: AUTH_ENABLED }));
// Commands, argv and env answer redacted on every /api route, for every caller
app.use('/api', redactResponses);

// ---- API ----
app.use(
  '/api',
  createApiRouter(registry, health, control, groups, {
    killEnabled: KILL_ENABLED,
    dataDir: DATA_DIR,
    bootedAt,
  }),
);

// ---- 服务组 ----
app.use('/api', createGroupRouter({ groups, registry, health, groupControl }));

// ---- 启动器: 进程归 systemd --user, 这里只遥控与观察 ----
const appRegistry = new AppRegistry(DATA_DIR);
// A state file this version migrated or will not write goes to the event log, so the panel says so
for (const [file, readOnly, migrated] of [
  ['apps.json', appRegistry.readOnly, appRegistry.loadInfo.migratedFrom !== null ? { from: appRegistry.loadInfo.migratedFrom, backup: appRegistry.loadInfo.backup } : null],
  ['groups.json', groups.readOnly, groups.loadInfo.state === 'ok' && groups.loadInfo.migratedFrom !== null ? { from: groups.loadInfo.migratedFrom, backup: groups.loadInfo.backup } : null],
  ['reminders.json', reminders.readOnly, reminders.loadInfo.state === 'ok' && reminders.loadInfo.migratedFrom !== null ? { from: reminders.loadInfo.migratedFrom, backup: reminders.loadInfo.backup } : null],
] as const) {
  if (readOnly) {
    console.warn(`[state] ${readOnly}`);
    events.append({ level: 'warn', type: 'state.read_only', message: readOnly, detail: { file } });
  } else if (migrated) {
    console.log(`[state] ${file} v${migrated.from} 已迁移, 备份 ${migrated.backup}`);
    events.append({ level: 'info', type: 'state.migrated', message: `${file} 从 v${migrated.from} 迁移, 原文件留在 ${migrated.backup}`, detail: { file, from: migrated.from } });
  }
}
const unitDriver = new SystemdUserDriver(hostExec(control.host));
// HX_WEBX_SERVICE_UNITS=0 keeps new service starts in hxwebx-*.scope (the pre-launcher behaviour)
if ((process.env.HX_WEBX_SERVICE_UNITS ?? '1') !== '0') control.setUnitDriver(unitDriver);
const apps = new AppControl({
  registry: appRegistry,
  driver: unitDriver,
  dataDir: DATA_DIR,
  services: () => control.claims(),
  onEvent: (e) => events.append({ level: e.level, type: e.type, message: e.message, ...(e.app ? { service: e.app } : {}) }),
});
app.use(
  '/api',
  createAppRouter({
    registry: appRegistry,
    control: apps,
    discovery: new Discovery({ home: control.host.home, hostRoot: control.host.hostRoot }),
    hostPath: (p) => hostPath(control.host, p),
  }),
);

// ---- 聚合快照 / 通知渠道与通知中心 / 重新部署 ----
app.use(
  '/api',
  createSnapshotRouter(() =>
    buildSnapshot({
      registry, health, groups, control, watchdog, hub,
      version: '0.4.0', killEnabled: KILL_ENABLED, bootedAt, startedAt: bootedAt,
    }),
  ),
);
app.use('/api', createNotifyRouter(hub));
app.use('/api', createDeployRouter({ redeployer, registry, health }));

// ---- 运维：事件流 / 崩溃看护 / 通知通道 ----
app.use('/api', createOpsRouter({ events, watchdog, notifier, registry }));

// ---- 资源监控：定时采样的内存 / CPU 曲线与告警 ----
app.use('/api', createResourceRouter({ resources, registry, runtime }));

// ---- 统一认证的配置面: 各服务的代填凭据 (永不回显明文, 见其文件头) ----
app.use('/api/credentials', createCredentialRouter(credentials, registry, broker));

// ---- 定时提醒 (用户 2026-10-05: 隔 N 分钟提醒喝水; 必须手动关闭; 可配声/图/文) ----
app.use('/api/reminders', createReminderRouter(reminders));

// ---- 前端代理 (同时兑现"登录一次, 处处免登"的代填, 见 proxy.ts 文件头) ----
app.use('/proxy', createProxyRouter({ registry, health, credentials, broker, agentToken: auth.agentToken, auth }));

// ---- 图标：面板自己的 favicon + 每个服务的图标（挂在静态资源之前）----
app.use('/', createIconRouter(registry, icons, { panelFavicon: PANEL_FAVICON }));

// ---- 静态前端（web/dist）----
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  // SPA fallback：非 /api /proxy 路径回 index.html
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/proxy')) {
      return next();
    }
    res.sendFile(path.join(webDist, 'index.html'));
  });
} else {
  app.get('/', (_req: Request, res: Response) => {
    res
      .status(200)
      .type('html')
      .send(
        `<html><body style="font-family:system-ui;padding:2rem"><h2>HX-Webx 已启动</h2>` +
          `<p>尚未构建前端（web/dist 不存在），请运行 <code>npm run build</code> 或 <code>npm --prefix web run dev</code> 开发前端。</p>` +
          `<p>API 文档见 <a href="/api/info">/api/info</a></p></body></html>`,
      );
  });
}

/** Retention runs on the first sweep and then once a day */
let lastRetentionAt = 0;
// 周期任务：清扫过期 TTL 服务 + 后台健康检查 + 托管进程对账
setInterval(() => {
  const expired = registry.sweepExpired();
  if (expired.length > 0) {
    console.log(`[sweep] 已移除过期服务: ${expired.join(', ')}`);
  }
  // 被移除的注册项，其托管记录也一并清掉（避免 runtime.json 堆积僵尸条目）
  for (const name of expired) runtime.remove(name);
  // 服务没了就把它从服务组成员里摘掉。**不删组**：组是用户配的编排，
  // 成员暂时不在只说明它没注册 —— 面板会把这种成员标成 missing，自启编排跳过它。
  for (const name of expired) {
    const touched = groups.removeMemberEverywhere(name);
    if (touched.length > 0) console.log(`[sweep] 已从服务组移除成员 ${name}: ${touched.join(', ')}`);
  }
  const known = new Set(registry.list().map((s) => s.name));
  health.prune(known);
  const dropped = control.pruneOrphans(known);
  if (dropped.length > 0) console.log(`[sweep] 清理无效托管记录: ${dropped.join(', ')}`);
  // 已消失的服务，其图标缓存一起清掉，避免缓存无限增长
  for (const name of [...dropped, ...expired]) icons.forget(name);
  if (registry.list().length > 0) {
    health.checkMany(registry.list()).catch(() => undefined);
  }
  // Running services keep their log fd open, so the cap is enforced here by copy-truncate rather than only at launch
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

// 404 兜底
app.use((req: Request, res: Response) => {
  res.status(404).json({ ok: false, error: `未找到: ${req.method} ${req.path}` });
});

/** 启动时对账一次：把"上次进程已死"的托管记录改判，不假装还在跑 */
const stale = runtime.reconcile();
if (stale.length > 0) {
  console.log(`[runtime] 重启对账：${stale.map((n) => `${n} → 进程已不存在`).join(', ')}`);
}
// Adopted runs may predate the escape, or have been started while the user bus was missing
const trappedAtBoot = runtime.list().filter(([name]) => control.refreshCgroup(name)?.status === 'trapped');
if (trappedAtBoot.length > 0) {
  const names = trappedAtBoot.map(([name]) => name);
  const reason = trapReason(control.host);
  events.append({
    level: 'warn',
    type: 'service.cgroup_trapped',
    message: `${names.length} 个托管服务仍在面板容器的 cgroup 里, 面板重启或重建时会被一起杀掉: ${names.join(', ')}（当前: ${reason}）`,
    detail: { services: names.join(','), reason },
  });
}

// 服务端自己这次启动也进事件流：否则"服务为什么在某个时刻被重启过"这类问题
// 只能靠 `docker logs` 猜 —— 而容器重建后连那点线索也没了。
events.append({
  level: 'info',
  type: 'server.boot',
  message: 'HX-Webx 服务端启动',
  detail: {
    pid: process.pid,
    execMode: control.host.mode,
    reconciled: stale.length > 0 ? stale.join(', ') : null,
    version: '0.4.0',
  },
});

// resources.json is written every few minutes, so a clean stop writes it once more before exiting
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    resources.flush();
    process.exit(0);
  });
}

// Order: reconcile run state, listen so the panel is usable first, then the watchdog (which owns the pinned boot pass) and the samplers
app.listen(PORT, () => {
  console.log('──────────────────────────────────────────────');
  console.log(`  HX-Webx Registry 已启动`);
  console.log(`  面板:      http://localhost:${PORT}`);
  console.log(`  API:       http://localhost:${PORT}/api`);
  console.log(`  代理前缀:  http://localhost:${PORT}/proxy/<name>/*`);
  console.log(`  数据目录:  ${DATA_DIR}`);
  console.log(`  kill 功能: ${KILL_ENABLED ? '已启用' : '已禁用 (KILL_ENABLED=false)'}`);
  console.log(`  启动通道:  ${control.host.mode} — ${control.host.detail}`);
  if (!KILL_ENABLED) console.log('  注意: 启动/停止与 kill 共用 KILL_ENABLED, 当前一并禁用');
  // ---- 认证状态 (用户 2026-10-05) ----
  if (AUTH_ENABLED) {
    console.log(`  认证:      已启用 — 用户 ${auth.username}, 会话 ${Math.round(auth.sessionTtlMs / 86400000)}d`);
    console.log(`  代填凭据:  ${credentials.size} 个服务已接统一认证 (缺口见面板「凭据」)`);
    if (auth.initialPassword) {
      // 这是用户唯一能拿到初始口令的地方 (auth.json 只存哈希)。务必显眼。
      console.log('  ┌─────────────────────────────────────────────────────────┐');
      console.log('  │ 首次启动: 已生成初始口令 (auth.json 只存哈希, 不可找回) │');
      console.log(`  │   用户: ${auth.username.padEnd(48)}│`);
      console.log(`  │   口令: ${auth.initialPassword.padEnd(48)}│`);
      console.log('  │ 也可在 data/INITIAL-PASSWORD.txt 读到 (读后请删除)      │');
      console.log('  └─────────────────────────────────────────────────────────┘');
    }
    console.log(`  脚本凭据:  ${HOST_TOKEN_PATH} (宿主机上, 0600)`);
  } else {
    console.log('  ******************************************************');
    console.log('  * 认证已关闭 (HX_WEBX_AUTH=off) —— 任何能访问本端口   *');
    console.log('  * 的人都能启停宿主进程。仅限排障, 用完立刻改回 on。  *');
    console.log('  ******************************************************');
  }
  console.log('──────────────────────────────────────────────');
  // Unit runs follow systemd first, so claims are only ready once restarts that happened while webx was down are seen
  watchdog
    .syncUnits()
    .then(() => apps.boot())
    .then((r) => console.log(`  启动器:    接管 ${r.adopted.length}, 自启 ${r.started.length}, 孤儿 ${r.orphans.length}${r.newBoot ? ' (宿主新开机)' : ''}`))
    .catch((err: Error) => console.error('[apps] 接管失败:', err.message))
    .finally(() => setInterval(() => void apps.tick().catch(() => undefined), APP_TICK_MS).unref());
  const wd = watchdog.start();
  console.log(`  常驻服务:  ${registry.list().filter((x) => x.pinned).map((x) => x.name).join(', ') || '无'}`);
  console.log(`  崩溃看护:  ${wd.enabled ? '已启用' : '已关闭'} — 巡检 ${WATCHDOG_INTERVAL_MS / 1000}s` +
    `, 纳管 ${wd.summary.watched} 个, 当前熔断 ${wd.summary.circuitOpen} 个, 已自动停用 ${wd.summary.disabled} 个`);
  const notify = notifier.availability();
  console.log(
    `  桌面通知:  ${notify.available ? `可用（来源进程 ${notify.source}）` : `不可用 — ${notify.reason}`}`,
  );
  // 资源采样与看护同一时点起: 面板先可用, 再看后台在采什么
  const res1 = resources.start();
  console.log(
    `  资源监控:  ${res1.enabled ? '已启用' : '已关闭 (HX_WEBX_RESOURCES=false)'}` +
      `, 采样 ${RESOURCE_SAMPLE_MS / 1000}s, 已有样本 ${res1.samples} 个`,
  );
  // 提醒调度器：10s 一扫，把到期的提醒发出去。
  // 起在 listen 之后 —— 与看护同理，面板先能用再看"后台在忙什么"。
  reminders.start();
  const remCount = reminders.list().length;
  if (remCount > 0) console.log(`  定时提醒:  ${remCount} 条已启用调度`);
  if (OPEN_BROWSER) {
    openBrowser(`http://localhost:${PORT}`).catch(() => undefined);
  }
});
