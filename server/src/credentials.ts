import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 下游服务的凭据库 —— HX-WebX 用它替用户"代填"。
 *
 * ## 这个文件解决的问题
 *
 * 用户的原话: 「我登录一次 HX-WebX, 之后点进其它本机面板就不该再要我登录一次」。
 * 各服务的认证方式**互不相同**, 且大多无法靠一套 header 通吃:
 *
 * | 服务 | 认证方式 | 代填手段 |
 * |---|---|---|
 * | gh-pool | `Authorization: Bearer <key>` | 注入请求头 |
 * | hx-pxy 控制面 | `Authorization: Bearer <key>` | 注入请求头 |
 * | hx-email | HTTP Basic | 注入请求头 |
 * | qBittorrent | 表单登录 → `SID` Cookie | **会话代理** (见下) |
 *
 * 前三类是纯 header 注入, 反代层一行就能完成。第四类不行: 它的凭据不在请求头里,
 * 而是要先 `POST /api/v2/auth/login` 换一个 `SID` Cookie。这就是 `form-login` 类型 ——
 * HX-WebX 自己去换票、缓存票、再替浏览器带上。这样 qBittorrent 完全不用改,
 * 也**不需要把口令交给浏览器**(它只看到 HX-WebX 给的 SID)。
 *
 * ## 为什么凭据存在这里而不是散在各服务
 *
 * 散着的话"改一个口令"要改 N 处, 且没有任何一处是权威。集中之后, 权威只有这一份,
 * 面板能列出"哪些服务已接统一认证、哪些还没", 缺口是可见的。
 *
 * ## 安全边界 (重要, 不要放宽)
 *
 * - 文件 0600, 且**只有 HX-WebX 服务端读得到**; 浏览器拿不到明文。
 * - `/api/credentials` **永不回显密钥**, 只回 `configured` 与掩码后的提示。
 * - 代填只发生在 `/proxy/<name>/` 这条链路上, 且只对**已登录的会话**生效 ——
 *   未登录的人连代理都过不去 (见 guard.ts), 所以不存在"借代理白嫖凭据"。
 * - 本文件属于**内部服务凭据**, 按本仓约定不进 kotae/, 也不入 git。
 */

export type CredentialType = 'bearer' | 'basic' | 'header' | 'form-login';

export interface BearerCredential {
  type: 'bearer';
  /** 令牌明文 (仅服务端持有) */
  token: string;
  /** 说明, 给面板看 */
  note?: string;
}

export interface BasicCredential {
  type: 'basic';
  username: string;
  password: string;
  note?: string;
}

export interface HeaderCredential {
  type: 'header';
  name: string;
  value: string;
  /**
   * 只给口令登录会话的代理请求注入, 其它请求剥掉客户端自带的同名头。
   * 决策见 .agents/notes/implemented/feature/2026-12-30-session-only-header.md
   */
  sessionOnly?: boolean;
  note?: string;
}

export interface FormLoginCredential {
  type: 'form-login';
  /**
   * 登录请求。`body` 里的值支持 `{{username}}` / `{{password}}` 占位。
   * 默认按 qBittorrent 的形态给值, 但字段名可覆盖 —— 不为某一个服务写死。
   */
  loginPath: string;
  method?: 'POST' | 'GET';
  contentType?: string;
  body?: string;
  username: string;
  password: string;
  /** 从登录响应里取哪个 Set-Cookie 作为会话 (默认 SID) */
  cookieName?: string;
  note?: string;
}

export type Credential =
  | BearerCredential
  | BasicCredential
  | HeaderCredential
  | FormLoginCredential;

export type CredentialStoreData = Record<string, Credential>;

/** 掩码: 只留首尾, 用于面板展示"确实配了"而不泄露 */
export function mask(secret: string): string {
  if (secret.length <= 6) return '•'.repeat(secret.length);
  return `${secret.slice(0, 3)}${'•'.repeat(Math.min(12, secret.length - 5))}${secret.slice(-2)}`;
}

export class CredentialStore {
  private file: string;
  private data: CredentialStoreData;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'credentials.json');
    this.data = this.load();
  }

  private load(): CredentialStoreData {
    if (!existsSync(this.file)) return {};
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as CredentialStoreData;
      return raw && typeof raw === 'object' ? raw : {};
    } catch (err) {
      console.warn('[credentials] 读取失败 (将按空处理):', (err as Error).message);
      return {};
    }
  }

  private persist(): void {
    try {
      writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      chmodSync(this.file, 0o600);
    } catch (err) {
      console.error('[credentials] 落盘失败:', (err as Error).message);
    }
  }

  get(service: string): Credential | undefined {
    return this.data[service];
  }

  set(service: string, cred: Credential): void {
    this.data[service] = cred;
    this.persist();
  }

  remove(service: string): boolean {
    const had = service in this.data;
    delete this.data[service];
    if (had) this.persist();
    return had;
  }

  /**
   * 面板视图: 只给"配没配 + 掩码提示", 绝不回明文。
   * 这是有意的 —— 面板任何一个 XSS 都足以把全部下游凭据一次带走。
   */
  listForPanel(): Array<{ service: string; type: CredentialType; hint: string; note?: string }> {
    return Object.entries(this.data).map(([service, c]) => {
      let hint = '';
      switch (c.type) {
        case 'bearer':
          hint = mask(c.token);
          break;
        case 'basic':
          hint = `${c.username}:${mask(c.password)}`;
          break;
        case 'header':
          hint = `${c.name}: ${mask(c.value)}${c.sessionOnly ? ' (仅登录会话)' : ''}`;
          break;
        case 'form-login':
          hint = `${c.loginPath} · ${c.username}:${mask(c.password)}`;
          break;
      }
      return { service, type: c.type, hint, note: c.note };
    });
  }

  /** 批量导入 (供一次性播种用); 已存在的**不覆盖**, 避免把手工改过的值冲掉 */
  importMissing(entries: CredentialStoreData): string[] {
    const added: string[] = [];
    for (const [svc, cred] of Object.entries(entries)) {
      if (!(svc in this.data)) {
        this.data[svc] = cred;
        added.push(svc);
      }
    }
    if (added.length > 0) this.persist();
    return added;
  }

  get size(): number {
    return Object.keys(this.data).length;
  }
}

/**
 * 把凭据翻译成**要注入到转发请求上的头**。
 *
 * `form-login` 不在这里处理 —— 它需要先换票 (异步), 由 proxy 层用 broker 走另一条路。
 * 这里只处理"声明即得"的三种 (bearer/basic/header)。
 */
export function headersFor(cred: Credential): Record<string, string> {
  switch (cred.type) {
    case 'bearer':
      return { authorization: `Bearer ${cred.token}` };
    case 'basic':
      return {
        authorization: `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString('base64')}`,
      };
    case 'header':
      return cred.sessionOnly ? {} : { [cred.name.toLowerCase()]: cred.value };
    case 'form-login':
      return {};
  }
}

/** sessionOnly 的头凭据, 由代理按每个请求是否口令登录会话决定注入还是剥掉 */
export function sessionOnlyHeader(cred: Credential | undefined): { name: string; value: string } | null {
  if (cred?.type !== 'header' || !cred.sessionOnly) return null;
  return { name: cred.name.toLowerCase(), value: cred.value };
}
