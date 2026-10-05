import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import morgan from 'morgan';
import { Registry } from './registry.js';
import { RuntimeStore } from './runtime.js';
import { GroupStore } from './groups.js';
import { Autostart } from './autostart.js';
import { HealthMonitor } from './health.js';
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
import { openBrowser } from './processUtils.js';
import { detectHostContext } from './launcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 3000);
const KILL_ENABLED = (process.env.KILL_ENABLED ?? 'true') !== 'false';
const OPEN_BROWSER = (process.env.OPEN_BROWSER ?? 'true') !== 'false';
// 项目根：server/dist(或 src) 上溯两级即仓库根
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.resolve(process.env.HX_WEBX_DATA_DIR ?? path.join(PROJECT_ROOT, 'data'));
// 静态前端产物目录 + 面板自己的图标（构建产物里的 favicon.svg；缺失就退回 204）
const webDist = path.resolve(PROJECT_ROOT, 'web/dist');
const PANEL_FAVICON =
  [path.join(webDist, 'favicon.svg'), path.join(webDist, 'favicon.ico')].find((p) => existsSync(p)) ?? null;

const registry = new Registry(DATA_DIR);
const runtime = new RuntimeStore(DATA_DIR);
const groups = new GroupStore(DATA_DIR);
const health = new HealthMonitor();
// 运维三件套的装配顺序是有讲究的（依赖必须单向）：
//   events/notifier → control → watchdog → setHooks(control)
// watchdog 需要 control（去重启服务），control 需要 watchdog 的埋点 —— 用 setHooks 打破这个环，
// 而不是把两者揉进一个文件（那会让"判定 / 动作 / 落盘 / 记账"四层重新混在一起）。
const events = new EventStore(DATA_DIR);
const notifier = new Notifier({ host: detectHostContext() });
const control = new ServiceControl(registry, runtime, { killEnabled: KILL_ENABLED, dataDir: DATA_DIR });
const watchdog = new Watchdog({ registry, runtime, control, events, notifier });
control.setHooks(watchdog);
// 组的批量启停是独立模块（见 groupControl.ts 文件头）：它只调 control 的公开方法，
// 所以"进程语义只有一处"这条保证没有因为拆分而被打破。
const groupControl = new GroupControl(registry, groups, control);
const icons = new IconCache();

// 服务组自启动编排：服务端被系统/容器拉起来之后，把标了 autostart 的组也带起来。
// 它**不负责**让服务端自己开机自启（那是 compose restart policy / systemd 的事，
// 见 autostart.ts 文件头）；这里只做"起来之后顺带拉服务"这一段。
const bootedAt = Date.now();
markStartedAt(bootedAt);
const autostart = new Autostart({ groups, registry, groupControl, bootedAt, dataDir: DATA_DIR, events });

const app = express();
app.disable('x-powered-by');
app.use(morgan('dev'));
// express.json 必须【只挂在 /api 上】, 不能全局 app.use。
// 全局挂载会让它在 /proxy 之前读空请求体 —— http-proxy-middleware 拿到的是已耗尽的流,
// 转发出去变成 000/502, 表现为「面板看得到但点不动」(注册/轮换/改设置全废)。
// 实测: 经 /proxy/<name>/ POST JSON -> 000, 直连同一服务 -> 200。
// 在代理层把 content-type 改成 text/plain 能穿过, 但对按 content-type 解析的
// FastAPI 后端会 422, 所以那只是权宜之计, 正解是把挂载范围收窄到这里。
app.use('/api', express.json({ limit: '256kb' }));

// ---- API ----
app.use(
  '/api',
  createApiRouter(registry, health, control, groups, autostart, {
    killEnabled: KILL_ENABLED,
    dataDir: DATA_DIR,
    bootedAt,
  }),
);

// ---- 服务组 / 自启动 ----
app.use('/api', createGroupRouter({ groups, registry, health, groupControl, autostart }));

// ---- 运维：事件流 / 崩溃看护 / 通知通道 ----
app.use('/api', createOpsRouter({ events, watchdog, notifier, registry }));

// ---- 前端代理 ----
app.use('/proxy', createProxyRouter(registry, health));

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

/**
 * 服务组自启动：**后台跑，不挡 listen**。
 *
 * 为什么不在 listen 之前 await：启动编排可能要花十几秒（等宿主开机流程 + 逐个等端口就绪），
 * 那期间面板会一直打不开 —— 而"看面板"正是用户遇到问题时第一件想做的事。
 * 所以面板先可用，自启在后台推进，结果写进 data/autostart.json 供面板读取。
 */
function scheduleAutostart(): void {
  if ((process.env.HX_WEBX_AUTOSTART ?? '1') === 'false') {
    console.log('[autostart] 已关闭 (HX_WEBX_AUTOSTART=false)');
    return;
  }
  const tick = async (): Promise<void> => {
    const result = await autostart.run('boot');
    if (result.deferred) {
      if (autostart.shouldRetryBoot(result)) {
        setTimeout(() => void tick(), 5000).unref();
      } else {
        console.warn(`[autostart] 放弃本轮自启: ${result.note ?? '宽限期内未能开始'}`);
      }
      return;
    }
    console.log(`[autostart] ${result.note ?? ''}`);
  };
  void tick();
}

/********** 启动顺序（后面的都依赖前面的，别调换） **********
 * 1. 对账运行态（把已死的 PID 改判 failed）           —— 看护据此才知道"谁崩了"
 * 2. listen                                            —— 面板先可用
 * 3. 起崩溃看护（boot 巡检 + 5s 循环）
 * 4. 起服务组自启编排（后台推进）
 * 顺序的理由与 autostart 一样：重启那一刻最需要的是"看得到面板"，
 * 而不是等编排跑完才打开。看护先于自启编排，因为崩掉的服务比没起的服务更急。
 */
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
  console.log(`  自启动:    ${autostart.mode} — ${autostart.detail}`);
  console.log('──────────────────────────────────────────────');
  // 看护在 listen 之后起：面板先能用，再谈自愈
  const wd = watchdog.start();
  console.log(`  崩溃看护:  ${wd.enabled ? '已启用' : '已关闭'} — 巡检 ${WATCHDOG_INTERVAL_MS / 1000}s` +
    `, 纳管 ${wd.summary.watched} 个, 当前熔断 ${wd.summary.circuitOpen} 个, 已自动停用 ${wd.summary.disabled} 个`);
  const notify = notifier.availability();
  console.log(
    `  桌面通知:  ${notify.available ? `可用（来源进程 ${notify.source}）` : `不可用 — ${notify.reason}`}`,
  );
  // 自启在 listen 之后才开始（见 scheduleAutostart 的说明）
  scheduleAutostart();
  if (OPEN_BROWSER) {
    openBrowser(`http://localhost:${PORT}`).catch(() => undefined);
  }
});
