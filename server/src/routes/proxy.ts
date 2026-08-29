import { Router, type Request, type Response } from 'express';
import { createProxyMiddleware, type Options } from 'http-proxy-middleware';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';

const HTTP_ERRORS = new Set([502, 503, 504]);

/**
 * 前端代理：/proxy/:name/*  ->  http(s)://{host}:{port}/{path}/*
 * - 按注册名解析目标
 * - 502/503/504 回退到 http-proxy-middleware 的 errorHandler
 * - 代理错误时把状态反馈给健康监控
 */
export function createProxyRouter(registry: Registry, health: HealthMonitor): Router {
  const router = Router();

  const proxyOptions = (name: string, target: string): Options => ({
    target,
    changeOrigin: true,
    ws: true,
    pathRewrite: (path: string) => {
      // 去掉 '/proxy/{name}' 前缀，其余原样转发到目标 {target}/... 
      // （用户需自带服务的根路径前缀，例如 /api）
      const segs = path.split('/').filter(Boolean);
      if (segs[0] === 'proxy') segs.shift();
      segs.shift(); // 去掉服务名
      return segs.length > 0 ? `/${segs.join('/')}` : '/';
    },
    on: {
      proxyReq: (proxyReq) => {
        proxyReq.setHeader('X-HX-Webx-Proxied-For', name);
      },
      proxyRes: (proxyRes, _req, res) => {
        const code = proxyRes.statusCode;
        if (code !== undefined && HTTP_ERRORS.has(code)) {
          const svc = registry.get(name);
          if (svc) {
            health
              .check(svc)
              .catch(() => undefined);
          }
        }
        void res;
      },
      error: (err, _req, res) => {
        const svc = registry.get(name);
        if (svc) {
          // 代理失败 => 记录一次失败，后续列表会显示 offline
          health.check(svc).catch(() => undefined);
        }
        if (res && 'writeHead' in res && !res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: false,
              error: `代理目标不可达: ${name} (${(err as Error).message})`,
            }),
          );
        } else if (res) {
          res.end();
        }
      },
    },
  });

  router.all(
    '/:name/*',
    (req: Request, res: Response, next: () => void) => {
      const name = req.params.name as string;
      const svc = registry.get(name);
      if (!svc) {
        res.status(404).json({ ok: false, error: `未知服务: ${name}` });
        return;
      }
      const target = `${svc.protocol}://${svc.host}:${svc.port}`;
      const mw = createProxyMiddleware(proxyOptions(name, target));
      mw(req, res, next);
    },
  );

  // 根路径代理（/:name 不带子路径，重定向到 /proxy/:name/）
  router.get('/:name', (req: Request, res: Response) => {
    res.redirect(`/proxy/${req.params.name}/`);
  });

  return router;
}
