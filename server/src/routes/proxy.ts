import type { IncomingHttpHeaders } from 'node:http';
import { Router, type Request, type Response } from 'express';
import { createProxyMiddleware, type Options } from 'http-proxy-middleware';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';
import type { RegisteredService } from '../types.js';
import { checkHealthUrl, serviceBaseUrls } from '../processUtils.js';
import { CredentialStore, headersFor, sessionOnlyHeader } from '../credentials.js';
import { SessionBroker } from '../broker.js';
import { Auth, SESSION_COOKIE } from '../auth.js';
import { isPasswordSession } from '../guard.js';

const HTTP_ERRORS = new Set([502, 503, 504]);
/** 记住上次真正连通的基址，避免每次请求都先撞一次不通的栈 */
const resolvedBase = new Map<string, string>();

/** 下游返回这些码, 说明我们手上的票/凭据可能已经失效 -> 作废, 下次重取 */
const AUTH_FAILED = new Set([401, 403]);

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

export interface ProxyDeps {
  registry: Registry;
  health: HealthMonitor;
  credentials: CredentialStore;
  broker: SessionBroker;
  /** HX-WebX 自己的 agent token —— 转发前要把它从请求头上剥掉 (见 proxyReq 里那段) */
  agentToken: string;
  /** 判定请求是否口令登录会话 (sessionOnly 头凭据用) */
  auth: Auth;
}

/**
 * 前端代理：/proxy/:name/*  ->  http(s)://{host}:{port}/{path}/*
 *
 * 它同时承担**统一认证的兑现环节**（用户 2026-10-05: 「登录一次 HX-WebX,
 * 点进其它本机面板就不该再要我登录」）：
 *
 * 1. 门禁已在 guard.ts 里保证"只有已登录会话能到达这里" —— 所以本层可以放心代填。
 * 2. 按 `data/credentials.json` 里该服务的条目, 把凭据注入转发请求:
 *    - `bearer` / `basic` / `header`: 直接加请求头。
 *    - `form-login` (qBittorrent 这类改不动的第三方): 由 broker 先去换票, 再注入 Cookie。
 * 3. **剥掉浏览器带来的 HX-WebX 会话 Cookie**。它是本机 SSO 的载体, 对下游没有意义;
 *    原样转发等于把 HX-WebX 的会话泄给每个下游服务, 而下游日志会记下它。
 *
 * 票失效的处理: 下游回 401/403 时把 broker 的票作废(下一次请求自动重换)。
 * 刻意**不做**同请求重试 —— 那要求把请求体缓存下来重放, 而重放写操作可能产生重复副作用
 * (例如重复下单)。代价是失效后**第一个**请求会失败一次, 之后自愈。
 */
export function createProxyRouter(deps: ProxyDeps): Router {
  const { registry, health, credentials, broker, agentToken, auth } = deps;
  const router = Router();

  /**
   * 组装转发用的头。**`cookie` 与 `authorization` 只在这里拥有** —— 不通过
   * `options.headers` 注入。
   *
   * 为什么必须收敛到一处 (实测踩过): 早先的写法是"凭据经 `options.headers` 注入,
   * 剥 SSO 凭据在 `proxyReq` 里做"。两者操作**同一个头**, 于是互相覆盖:
   * 浏览器请求带着 HX-WebX 会话 Cookie 时, 剥它的代码算完"剩下的 cookie"是空的,
   * 就 `removeHeader('cookie')` —— 顺手把 broker 刚注入的下游 SID 也删了,
   * 表现为"票换到了却仍然 403 要登录"; 而没有 Cookie 的脚本请求(agent token)
   * 因为不触发剥离, 反而一切正常 —— 这种"只有某种客户端才坏"的差异极难猜。
   * 同一个头有第二个写入方, 就迟早会这样。
   */
  const buildForwardHeaders = (
    incomingCookie: string,
    incomingAuthz: string,
    inject: Record<string, string>,
  ): Record<string, string> => {
    const out: Record<string, string> = {};

    // --- cookie: 剥掉本机 SSO 的会话, 再拼上下游的票 ---
    const kept = incomingCookie
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith(`${SESSION_COOKIE}=`));
    const ticket = inject.cookie;
    if (ticket) kept.push(ticket);
    if (kept.length > 0) out.cookie = kept.join('; ');
    else out.cookie = ''; // 空串 = 明确告诉下游"没有 cookie", 由下面的删除逻辑处理

    // --- authorization: 先剥 HX-WebX 自己的 agent token, 再放下游凭据 ---
    const injectedAuth = inject.authorization;
    const m = /^Bearer\s+(.+)$/i.exec(incomingAuthz);
    const isOwnAgentToken = Boolean(m && m[1]!.trim() === agentToken);
    if (injectedAuth) {
      // 下游凭据优先: 它就是为这个下游准备的 (且不是本中心的 token)
      out.authorization = injectedAuth;
    } else if (incomingAuthz && !isOwnAgentToken) {
      // 浏览器/客户端自己带的下游 Bearer 原样保留
      out.authorization = incomingAuthz;
    } else {
      out.authorization = '';
    }

    // --- 其余注入头 (自定义 header 类型) 直接透传 ---
    for (const [k, v] of Object.entries(inject)) {
      if (k === 'cookie' || k === 'authorization') continue;
      out[k] = v;
    }
    return out;
  };

  const proxyOptions = (name: string, target: string, inject: Record<string, string>): Options => {
    /** 把注入/剥离应用到出站请求 (HTTP 与 WS 升级共用) */
    const applyInject = (
      out: { setHeader(k: string, v: string): void; removeHeader(k: string): void },
      req: { headers: Record<string, unknown> },
    ): void => {
      out.setHeader('X-HX-Webx-Proxied-For', name);
      const h = buildForwardHeaders(
        String(req.headers.cookie ?? ''),
        String(req.headers.authorization ?? ''),
        inject,
      );
      for (const [k, v] of Object.entries(h)) {
        if (v === '') out.removeHeader(k);
        else out.setHeader(k, v);
      }
      // WS 升级不经过 guard, 所以按这个请求自己的头判定, 不读 req.authVia
      const only = sessionOnlyHeader(credentials.get(name));
      if (only && isPasswordSession(req.headers as IncomingHttpHeaders, auth)) out.setHeader(only.name, only.value);
      else if (only) out.removeHeader(only.name);
    };

    return {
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
      // 普通 HTTP 与 WebSocket 升级走**同一个**注入函数。
      // WS 不能只靠 proxyReq: 升级请求不走它, 漏掉的表现是"页面能开,
      // 但实时数据流永远空着/报未授权" (qBittorrent 的传输列表就是一例)。
      proxyReq: (proxyReq, req) => applyInject(proxyReq, req),
      proxyReqWs: (proxyReqWs, req) => applyInject(proxyReqWs, req),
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
        // 票/凭据失效 -> 作废, 下一个请求重取 (见文件头"票失效的处理")
        if (code !== undefined && AUTH_FAILED.has(code) && credentials.get(name)?.type === 'form-login') {
          broker.invalidate(name);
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
    };
  };

  router.all('/:name/*', (req: Request, res: Response, next: () => void) => {
    const name = req.params.name as string;
    const svc = registry.get(name);
    if (!svc) {
      res.status(404).json({ ok: false, error: `未知服务: ${name}` });
      return;
    }
    // 先定基址（localhost 的 IPv4/IPv6 之争），再算代填头，最后交给代理中间件
    resolveBase(svc)
      .then(async (target) => {
        const inject = await buildInjectHeaders(name, target);
        const mw = createProxyMiddleware(proxyOptions(name, target, inject));
        mw(req, res, next);
      })
      .catch(next);
  });

  /** 算出要注入的头。form-login 需要异步换票, 其余是同步声明。 */
  async function buildInjectHeaders(name: string, target: string): Promise<Record<string, string>> {
    const cred = credentials.get(name);
    if (!cred) return {};
    if (cred.type === 'form-login') {
      const cookie = await broker.ticket(name, cred, target);
      return cookie ? { cookie } : {};
    }
    return headersFor(cred);
  }

  // 根路径代理（/:name 不带子路径，重定向到 /proxy/:name/）
  router.get('/:name', (req: Request, res: Response) => {
    res.redirect(`/proxy/${req.params.name}/`);
  });

  return router;
}
