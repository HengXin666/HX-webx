import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import morgan from 'morgan';
import { Registry } from './registry.js';
import { HealthMonitor } from './health.js';
import { createApiRouter, markStartedAt } from './routes/api.js';
import { createProxyRouter } from './routes/proxy.js';
import { openBrowser } from './processUtils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 3000);
const KILL_ENABLED = (process.env.KILL_ENABLED ?? 'true') !== 'false';
const OPEN_BROWSER = (process.env.OPEN_BROWSER ?? 'true') !== 'false';
// 项目根：server/dist(或 src) 上溯两级即仓库根
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = path.resolve(process.env.HX_WEBX_DATA_DIR ?? path.join(PROJECT_ROOT, 'data'));

markStartedAt(Date.now());

const registry = new Registry(DATA_DIR);
const health = new HealthMonitor();

const app = express();
app.disable('x-powered-by');
app.use(morgan('dev'));
app.use(express.json({ limit: '256kb' }));

// ---- API ----
app.use('/api', createApiRouter(registry, health, { killEnabled: KILL_ENABLED }));

// ---- 前端代理 ----
app.use('/proxy', createProxyRouter(registry, health));

// ---- 静态前端（web/dist）----
const webDist = path.resolve(PROJECT_ROOT, 'web/dist');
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

// 周期任务：清扫过期 TTL 服务 + 后台健康检查
setInterval(() => {
  const expired = registry.sweepExpired();
  if (expired.length > 0) {
    console.log(`[sweep] 已移除过期服务: ${expired.join(', ')}`);
  }
  health.prune(new Set(registry.list().map((s) => s.name)));
  if (registry.list().length > 0) {
    health.checkMany(registry.list()).catch(() => undefined);
  }
}, 15_000).unref();

// 404 兜底
app.use((req: Request, res: Response) => {
  res.status(404).json({ ok: false, error: `未找到: ${req.method} ${req.path}` });
});

app.listen(PORT, () => {
  console.log('──────────────────────────────────────────────');
  console.log(`  HX-Webx Registry 已启动`);
  console.log(`  面板:      http://localhost:${PORT}`);
  console.log(`  API:       http://localhost:${PORT}/api`);
  console.log(`  代理前缀:  http://localhost:${PORT}/proxy/<name>/*`);
  console.log(`  数据目录:  ${DATA_DIR}`);
  console.log(`  kill 功能: ${KILL_ENABLED ? '已启用' : '已禁用 (KILL_ENABLED=false)'}`);
  console.log('──────────────────────────────────────────────');
  if (OPEN_BROWSER) {
    openBrowser(`http://localhost:${PORT}`).catch(() => undefined);
  }
});
