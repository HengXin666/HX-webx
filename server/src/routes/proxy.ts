import { Router, type Request, type Response } from 'express';
import { createProxyMiddleware, type Options } from 'http-proxy-middleware';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';
import type { RegisteredService } from '../types.js';
import { checkHealthUrl, serviceBaseUrls } from '../processUtils.js';

const HTTP_ERRORS = new Set([502, 503, 504]);
/** 记住上次真正连通的基址，避免每次请求都先撞一次不通的栈 */
const resolvedBase = new Map<string, string>();

/**
 * 挑一个能连通的基址。
 * 决策见 .agents/notes/implemented/bug-fix/2026-09-14-loopback-dual-stack-health.md
 *
 * 为什么需要：注册项里的 `localhost` 可能只监听 IPv4 或只监听 IPv6，
 * 而 http-proxy-middleware 只接受一个固定的 target 字符串。这里先探一次
 * （单栈 1.2s 超时），把结果缓存下来；服务重启换了栈时由失败路径清掉重探。
 */
async function resolveBase(svc: RegisteredService): Promise<string> {
  const cached = resolvedBase.get(svc.name);
  if (cached) return cached;

  const bases = serviceBaseUrls(svc.host, svc.port, svc.protocol);
  for (const base of bases) {
    // 必须用"单基址"探活：checkHealth 会把回环两栈都试一遍，
    // 那样即使第一个基址不通也会返回 true，代理就被指向了错的那一栈
    if (await checkHealthUrl(base, svc.healthPath ?? '/', 1200)) {
      resolvedBase.set(svc.name, base);
      return base;
    }
  }
  // 都不通就先按第一个试，让代理层去报错（错误处理里会清缓存）
  return bases[0]!;
}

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
        // 上次探到的基址可能已经失效（服务重启换了栈）—— 丢掉，下次重探
        resolvedBase.delete(name);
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
      // 先定基址（localhost 的 IPv4/IPv6 之争），再交给代理中间件
      resolveBase(svc)
        .then((target) => {
          const mw = createProxyMiddleware(proxyOptions(name, target));
          mw(req, res, next);
        })
        .catch(next);
    },
  );

  // 根路径代理（/:name 不带子路径，重定向到 /proxy/:name/）
  router.get('/:name', (req: Request, res: Response) => {
    res.redirect(`/proxy/${req.params.name}/`);
  });

  return router;
}
