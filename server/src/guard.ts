import type { IncomingHttpHeaders } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { Auth, SESSION_COOKIE } from './auth.js';

/**
 * 门禁: HX-WebX 的每一个"能做事"的入口都必须先过这里。
 *
 * ## 为什么是白名单而不是黑名单
 *
 * 黑名单("这几个端点要鉴权")会随新增路由而失效 —— 加了新端点却忘了登记, 门就是开的,
 * 而且**没有任何症状**: 功能照常工作, 只是未授权的人也能用。这类漏洞不会有人来报。
 * 所以这里反过来: **默认全部要鉴权**, 只有明确列出的公开路径放行。
 *
 * ## 公开的只有两类, 界线是"泄露的是不是能力"
 *
 * 1. `/api/auth/*` —— 登录本身。不放行就没人能登进来。
 * 2. **面板静态资源 (HTML/JS/CSS)** —— 放行。登录页就打包在里面, 不放行则登录页
 *    自己也加载不出来 (死锁)。壳里没有秘密, 它只是**界面**; 数据在 `/api`,
 *    操作能力在 `/api` 与 `/proxy` —— 这两条**永远受控**。
 *
 * 所以未登录的人能下载到一段 JS, 但拿不到任何服务清单、日志、也点不动任何操作。
 * 前端拿到 401 后自己渲染登录页 (见 web/src/AuthGate.tsx)。
 *
 * ## 两种凭据
 *
 * - **人**: 会话 Cookie。浏览器面板用。
 * - **机器**: `Authorization: Bearer <agentToken>`。脚本用 —— 本仓的 `run.sh webx`、
 *   `webx_onboard.py` 都在无会话地用 `/api`。不放行机器凭据, 等于把既有自动化全打断,
 *   而"打断"的表现是脚本静默 401 (它们大多 `-fsS` 后不检查返回值), 很难查。
 */

/**
 * 受控前缀 = 必须登录才能碰的东西。**新增有副作用的端点时,
 * 只要它在 /api 或 /proxy 下就自动被守住** —— 这正是选前缀而非逐条列举的原因。
 */
const GUARDED_PREFIXES = ['/api', '/proxy'];

/** 在受控前缀内仍然公开的例外 (只有登录端点) */
const PUBLIC_EXCEPTIONS = ['/api/auth/'];

function isGuarded(path: string): boolean {
  if (PUBLIC_EXCEPTIONS.some((p) => path === p.replace(/\/$/, '') || path.startsWith(p))) return false;
  return GUARDED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'));
}

/**
 * 这个请求是否来自**本机**（回环）。
 *
 * ## 为什么本机必须免认证（用户 2026-10-05 的原话）
 *
 * > 「如果他默认就没有健全的，你就无法登录了吗？我真的是服了，你就甚至连启动，
 * >   你都无法启动了吗？你怎么设计的？」
 *
 * 他说得对, 而且这是我第一版的**设计错误**, 不是笔误:
 *
 * 认证的目的是挡住**别人**(同网段/局域网能访问到 `*:36000`)。
 * 而 HX-WebX 的全部功能 —— 启停服务、看日志、注册 —— 都是**给坐在本机的人**用的。
 * 第一版把"本机用户"也要求登录, 于是产生了一串荒谬后果:
 *   · 会话过期(7天)或密钥轮换后, **连自己机器的服务都启动不了**;
 *   · 忘掉口令就只能删 `auth.json` 重启 —— 而那时连"重启"这个动作都点不了;
 *   · 登录只是为了让"我自己"证明"我是我自己"。
 * 这是把安全措施放在了一个**没有威胁模型**的位置: 本机回环上不存在"未授权的他人"
 * —— 能连 `127.0.0.1:36000` 的进程本来就与 HX-WebX 同权限(它甚至能直接
 * `nsenter` 进宿主, 根本不需要经过这个面板)。
 *
 * ## 为什么按"连接来源"判而不是按"有没有反代"判
 *
 * 本机 `36000` **没有前置反代**(实测: 直接 `*:36000`, 无 safeline/nginx,
 * 从 LAN 访问 `req.ip` 就是真实 LAN 地址) —— 所以 `req.socket.remoteAddress`
 * 就是可信的来源。若将来在前面加了反代, 必须同步改这里(反代会让所有请求看起来
 * 都来自 127.0.0.1, 那种情况下这条白名单会把整台机器暴露出去)。
 */
function isLoopbackRequest(req: Request): boolean {
  // 用 socket 的真实地址, **不看 X-Forwarded-For**:
  // XFF 是客户端可伪造的头, 拿它做鉴权判据等于没鉴权。
  const addr = req.socket?.remoteAddress ?? '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/** 极小的 Cookie 解析: 避免为 5 行逻辑引入 cookie-parser 依赖 */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export interface GuardOptions {
  auth: Auth;
  /** 是否启用门禁。`HX_WEBX_AUTH=off` 可关闭 (仅用于排障, 启动时会显著告警) */
  enabled: boolean;
}

export interface AuthedRequest extends Request {
  /**
   * 本次请求是如何通过鉴权的 ('session' | 'agent')。
   *
   * 不在这里声明 `cookies`: `@types/express-serve-static-core` 已把它定义成**必填**的
   * `any`(它假设你装了 cookie-parser), 重复声明会因可选性冲突而编译失败。
   * 但那个类型是**假的** —— 没装 cookie-parser 时运行时它就是 `undefined`,
   * 所以本模块自己解析 (`parseCookies`) 并写回 `req.cookies`。
   */
  authVia?: 'session' | 'agent';
}

/** 从请求里提取可用的凭据并校验, 并把解析出的 Cookie 写回 req.cookies */
export function authenticate(req: Request, auth: Auth): 'session' | 'agent' | null {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
  if (bearer && auth.verifyAgentToken(bearer[1]!.trim())) return 'agent';
  const cookies = parseCookies(req.headers.cookie);
  (req as AuthedRequest).cookies = cookies;
  if (auth.verifySession(cookies[SESSION_COOKIE])) return 'session';
  return null;
}

/**
 * 这个请求是否由口令登录的会话发起: 会话 Cookie 有效, 且不带 Bearer 或 x-api-key。
 * 回环免登录和 agent token 都不算, 它们分不出是人还是本机脚本。
 */
export function isPasswordSession(headers: IncomingHttpHeaders, auth: Auth): boolean {
  if (headers.authorization || headers['x-api-key']) return false;
  return auth.verifySession(parseCookies(headers.cookie)[SESSION_COOKIE]);
}

export function createGuard(opts: GuardOptions) {
  const { auth, enabled } = opts;

  return function guard(req: AuthedRequest, res: Response, next: NextFunction): void {
    if (!enabled || !isGuarded(req.path)) {
      // 未启用门禁, 或这不是受控路径 (静态壳/图标) —— 直接放行。
      // 仍解析一次凭据, 让下游能识别"已登录的人"(例如面板可显示用户名)。
      const via = authenticate(req, auth);
      if (via) req.authVia = via;
      next();
      return;
    }

    // 本机回环 = 免认证。理由见 isLoopbackRequest 的注释:
    //   本机不存在"未授权的他人", 而要求本机登录的代价是"自己的机器自己动不了"。
    //   注意位置: 放在 isGuarded 之后 —— 静态资源(未受控)走上面的分支, 不受影响。
    if (isLoopbackRequest(req)) {
      // 仍解析一次凭据, 让 /api/credentials 之类能知道"是谁"(已登录时显示用户名)
      const via = authenticate(req, auth);
      req.authVia = via ?? 'session';
      next();
      return;
    }

    const via = authenticate(req, auth);
    if (via) {
      req.authVia = via;
      next();
      return;
    }

    res.status(401).json({ ok: false, error: '未登录', needLogin: true });
  };
}
