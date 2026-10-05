import { Router, type Request, type Response } from 'express';
import { Auth, SESSION_COOKIE } from '../auth.js';
import { parseCookies } from '../guard.js';
import type { EventStore } from '../events.js';

/**
 * 认证端点。**必须挂在门禁之前**, 否则没人能登录 (先有鸡还是先有蛋)。
 *
 * 三个端点的职责边界:
 * - `POST /login`  验口令 → 签发会话 Cookie。失败走节流。
 * - `POST /logout` 清 Cookie。无状态会话, 服务端没有要删的东西。
 * - `GET  /status` **不需要登录**也要能看 —— 前端靠它决定"显示登录页还是面板"。
 *   它只回 `{authenticated, username}`, 不泄露任何服务信息。
 */
export function createAuthRouter(auth: Auth, events?: EventStore): Router {
  const router = Router();

  router.get('/status', (req: Request, res: Response) => {
    // 本路由挂在门禁**之前**(否则登录本身需要登录), 所以 guard 没帮忙解析 Cookie,
    // 这里自己解析。用同一个 parseCookies, 保证两处对 Cookie 的理解一致。
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    // 本机回环视为已认证 —— 与服务端 guard 的判据同源 (本机免登录)。
    //   前端因此**根本不会看到登录页**: 它是给"从别的机器访问"准备的。
    //   两处判据必须一致, 否则会出现"服务端放行但界面卡在登录页"的撕裂状态。
    const loopback =
      req.socket?.remoteAddress === '127.0.0.1' ||
      req.socket?.remoteAddress === '::1' ||
      req.socket?.remoteAddress === '::ffff:127.0.0.1';
    const ok = loopback || auth.verifySession(token);
    res.json({
      ok: true,
      data: {
        authenticated: ok,
        username: ok ? auth.username : null,
        sessionTtlMs: auth.sessionTtlMs,
        /** 这次判定是否来自"本机免登录"。界面据此不显示"退出登录"（退出对回环无效）。 */
        local: loopback,
      },
    });
  });

  router.post('/login', (req: Request, res: Response) => {
    const ip = req.ip ?? 'unknown';
    const wait = auth.throttleDelay(ip);
    if (wait > 0) {
      res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
      res.status(429).json({
        ok: false,
        error: `尝试过于频繁, 请 ${Math.ceil(wait / 1000)}s 后重试`,
      });
      return;
    }

    const { username, password } = (req.body ?? {}) as { username?: string; password?: string };
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      res.status(400).json({ ok: false, error: '缺少用户名或口令' });
      return;
    }

    if (!auth.verifyPassword(username, password)) {
      auth.noteFailure(ip);
      events?.append({
        level: 'warn',
        type: 'auth.login_failed',
        message: `登录失败: ${username} (来自 ${ip})`,
        detail: { ip, username },
      });
      res.status(401).json({ ok: false, error: '用户名或口令不正确' });
      return;
    }

    auth.noteSuccess(ip);
    const token = auth.issueSession();
    // 无 Domain 属性 => host-only。域不含端口, 所以 localhost 下**任意端口**的本机
    // 服务都能看到它 —— 这就是本机 SSO 的实现基础 (RFC 6265 §8.5)。
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
        auth.sessionTtlMs / 1000,
      )}`,
    );
    events?.append({
      level: 'info',
      type: 'auth.login',
      message: `登录成功: ${username} (来自 ${ip})`,
      detail: { ip, username },
    });
    res.json({
      ok: true,
      data: { authenticated: true, username: auth.username, sessionTtlMs: auth.sessionTtlMs },
    });
  });

  router.post('/logout', (_req: Request, res: Response) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true, data: { authenticated: false } });
  });

  return router;
}
