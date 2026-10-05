import type { Credential, FormLoginCredential } from './credentials.js';

/**
 * 会话票 broker —— 替浏览器去下游换票, 换完缓存起来。
 *
 * ## 为什么需要这一层
 *
 * 有些服务的认证**不在请求头里**, 而是"先登录换一个 Cookie, 后续请求带上它"
 * (典型: qBittorrent 的 `POST /api/v2/auth/login` → `Set-Cookie: SID=...`)。
 * 这类服务没法用一行 header 注入打通, 而它们大多**是第三方镜像, 改不动**
 * (qbittorrent 就是 `linuxserver/qbittorrent`, 不可能让它改代码信任 HX-WebX)。
 *
 * 所以正确的做法是 HX-WebX **自己扮演那个客户端**: 拿存好的口令去换票,
 * 把票留在服务端, 再注入到转发的请求上。下游完全不知道有中间人 —— 它看到的就是
 * 一次正常的表单登录 + 一堆带 SID 的请求。
 *
 * ## 三条设计约束
 *
 * 1. **不给浏览器发下游的 Cookie**。浏览器只会看到 HX-WebX 自己的会话 Cookie;
 *    下游的 SID 留在服务端。这既避免了把下游凭据外泄给前端, 也避免多个服务的
 *    Cookie 在同一域下互相覆盖 (localhost 下所有端口共享 Cookie 空间! 见 auth.ts)。
 * 2. **票要缓存, 且要能在失效后自愈**。每次请求都登录会在下游留下大量会话;
 *    而缓存永不过期又会在下游重启后 403。这里用"缓存 + 收到 401/403 时作废重取"。
 * 3. **并发去重**。页面首屏会并发打十几个请求, 若每个都触发一次登录, 会打出
 *    十几个并发登录 —— 用 in-flight promise 合并成一次。
 */

interface CachedTicket {
  /** 要注入的 Cookie 头, 例如 `SID=xxxx` */
  cookieHeader: string;
  obtainedAt: number;
}

export class SessionBroker {
  private cache = new Map<string, CachedTicket>();
  private inflight = new Map<string, Promise<string | null>>();

  /** 票的最长寿命。取 1h: 下游多数默认会话是小时级, 到点主动重换比等它 403 更干净 */
  private readonly ttlMs: number;

  constructor(opts: { ttlMs?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 3600_000;
  }

  /** 丢弃某个服务的票 (下游重启 / 收到 401 时调用) */
  invalidate(service: string): void {
    this.cache.delete(service);
  }

  /**
   * 取一张可用的票。命中缓存直接返回; 否则登录换取 (并发合并)。
   * 返回要注入的 Cookie 头, 失败返回 null。
   */
  async ticket(
    service: string,
    cred: FormLoginCredential,
    baseUrl: string,
  ): Promise<string | null> {
    const hit = this.cache.get(service);
    if (hit && Date.now() - hit.obtainedAt < this.ttlMs) return hit.cookieHeader;

    const running = this.inflight.get(service);
    if (running) return running;

    const p = this.login(cred, baseUrl)
      .then((cookieHeader) => {
        if (cookieHeader) this.cache.set(service, { cookieHeader, obtainedAt: Date.now() });
        return cookieHeader;
      })
      .catch((err: unknown) => {
        console.warn(`[broker] ${service} 换票失败: ${(err as Error).message}`);
        return null;
      })
      .finally(() => {
        this.inflight.delete(service);
      });

    this.inflight.set(service, p);
    return p;
  }

  private async login(cred: FormLoginCredential, baseUrl: string): Promise<string | null> {
    const method = cred.method ?? 'POST';
    const contentType = cred.contentType ?? 'application/x-www-form-urlencoded';
    const rawBody =
      cred.body ?? 'username={{username}}&password={{password}}';
    const body = rawBody
      .replaceAll('{{username}}', encodeURIComponent(cred.username))
      .replaceAll('{{password}}', encodeURIComponent(cred.password));

    const url = `${baseUrl.replace(/\/+$/, '')}${cred.loginPath}`;
    const init: RequestInit = {
      method,
      headers: { 'content-type': contentType, referer: baseUrl },
      redirect: 'manual',
    };
    if (method === 'POST') init.body = body;
    else init.headers = { ...(init.headers as Record<string, string>), 'content-type': contentType };

    // 超时: 下游不通时不要挂死整个代理请求
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      console.warn(`[broker] ${cred.loginPath} 返回 ${res.status}`);
      return null;
    }

    // 有的实现把失败写在 body 里 (qBittorrent 就是这么干的: 200 + "Fails.")
    const text = await res.text().catch(() => '');
    if (/fails?\.?/i.test(text.trim())) {
      console.warn(`[broker] 下游拒绝登录 (body=${text.trim().slice(0, 40)})`);
      return null;
    }

    const wanted = cred.cookieName ?? 'SID';
    const setCookies = res.headers.getSetCookie?.() ?? [];
    const picked: string[] = [];
    for (const sc of setCookies) {
      const [pair] = sc.split(';');
      if (!pair) continue;
      const name = pair.split('=')[0]?.trim();
      if (name === wanted) picked.push(pair.trim());
    }
    if (picked.length === 0) {
      // 退一步: 任何 Cookie 都带上, 总比空手强
      for (const sc of setCookies) {
        const [pair] = sc.split(';');
        if (pair && pair.includes('=')) picked.push(pair.trim());
      }
    }
    if (picked.length === 0) {
      console.warn(`[broker] 登录成功但没拿到 ${wanted} Cookie`);
      return null;
    }
    return picked.join('; ');
  }

  /** 诊断用 */
  stats(): Array<{ service: string; ageMs: number }> {
    return [...this.cache.entries()].map(([service, t]) => ({
      service,
      ageMs: Date.now() - t.obtainedAt,
    }));
  }
}

/** 类型收窄小工具: 给调用方按 type 分支用 */
export function isFormLogin(c: Credential): c is FormLoginCredential {
  return c.type === 'form-login';
}
