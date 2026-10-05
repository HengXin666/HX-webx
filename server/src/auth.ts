import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * HX-WebX 本地统一认证中心 —— 凭据与会话内核。
 *
 * ## 为什么 HX-WebX 必须自己先有身份
 *
 * 在加这个模块之前, HX-WebX 是**零认证**的: `/api/services/:name/kill`、
 * `/api/services/:name/start` 这类写操作没有任何凭据校验, 而它的启动通道是
 * `nsenter -t 1` 进宿主命名空间执行命令 —— 也就是说, **能访问 36000 的人就等于
 * 能在宿主上以 uid=1000 执行任意命令**。实测该端口绑在 `*:36000` (非仅回环),
 * 同网段任何设备都够得着。
 *
 * 所以"让 HX-WebX 充当认证中心"这件事有个前提顺序: 它自己得先是**一个登不进去
 * 就什么都干不了的进程**。否则给它加"统一认证"只是给一个敞开的门配了把挂在门上的钥匙。
 *
 * ## 三个身份, 用途不同, 不要混用
 *
 * 1. **人** (用户名 + 口令) —— 浏览器面板登录。口令经 scrypt(salt, N=16384) 存哈希,
 *    校验走 `timingSafeEqual`, 落盘文件 0600。
 * 2. **会话** (签名 Cookie) —— 登录后签发的无状态 token: `payload.hmac`。
 *    无状态是刻意的: 服务端重启不该把所有人踢下线 (它会频繁重建容器, 见 docker-compose)。
 *    Cookie **不设 Domain 属性** -> host-only -> 浏览器按域匹配, 域不含端口 (RFC 6265 §8.5),
 *    所以 `localhost:36000` 登录后 `localhost:28218` 等**任意端口**都带上它 ——
 *    这正是本机 SSO 的技术前提, 不是巧合。
 * 3. **agent token** —— 脚本/自动化调用 `/api` 的凭据 (`Authorization: Bearer ...`)。
 *    它必须存在, 因为本仓大量脚本 (run.sh webx、webx_onboard.py) 用无凭据 curl 注册服务;
 *    加门禁而不给机器一条合法通道, 等于把既有链路全打断。
 *
 * ## 引导 (首次启动)
 *
 * `dataDir/auth.json` 不存在时生成随机口令与 agent token, 并把**明文口令**同时:
 *   - 打印到服务端 stdout (面板「日志」看得到)
 *   - 写到 `dataDir/INITIAL-PASSWORD.txt` (0600)
 * 用户读一次后自行删除该文件。**不要**把明文口令留在 auth.json 里。
 */

const SCRYPT_KEYLEN = 32;
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

export interface AuthState {
  version: 1;
  username: string;
  /** hex */
  salt: string;
  /** hex, scrypt(pass, salt) */
  hash: string;
  /** 会话签名密钥 (hex) */
  secret: string;
  /** 脚本调用 /api 的 Bearer token */
  agentToken: string;
  createdAt: number;
  updatedAt: number;
}

export interface AuthOptions {
  dataDir: string;
  /**
   * 引导时把 agent token 另写一份到这个**宿主**路径。
   * 容器内是 `/proc/1/root/home/hx/...` —— 容器与宿主共享 pid 命名空间
   * (`pid: host`), 所以 `/proc/1/root` 就是宿主根。宿主脚本直接读那份即可,
   * 不必知道容器的卷挂在哪。
   */
  hostTokenPath?: string;
  sessionTtlMs?: number;
}

export interface SessionPayload {
  /** 用户名 */
  u: string;
  /** 过期时间 (ms epoch) */
  exp: number;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function hashPassword(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, SCRYPT_KEYLEN);
}

/** 生成一个人能念得出的口令: 4 组 5 位 base32 (去掉易混字符) */
function generatePassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i++) {
    if (i > 0 && i % 5 === 0) out += '-';
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export class Auth {
  private state: AuthState;
  private file: string;
  private tmpFile: string;
  private ttlMs: number;
  /** 登录失败节流: 同一时间窗内失败越多, 强制等待越久 (进程内即可, 单实例) */
  private failures = new Map<string, { count: number; lastAt: number }>();
  /** 首次引导生成的口令明文 (只留给调用方打印一次, 不落 auth.json) */
  readonly initialPassword: string | null;

  constructor(opts: AuthOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    this.file = join(opts.dataDir, 'auth.json');
    this.tmpFile = `${this.file}.tmp`;
    this.ttlMs = opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    const r = this.loadOrBootstrap(opts);
    this.state = r.state;
    this.initialPassword = r.initialPassword;
    // 每次启动都**重新落实**宿主 token 文件, 而不是只在引导那次写。
    //
    // 为什么不能只在引导时写: 引导只发生一次 (auth.json 一旦存在就走 early return),
    // 于是"那一次"若因为任何原因没写对, 就永远修不回来了 —— 实测踩过:
    // 带缺陷的版本首次启动时 chown 抛错被 catch 吞掉, token 落成 root 属主,
    // 宿主用户读不到; 修好代码后重启, 因为 auth.json 已存在而**再也不会重写**,
    // 症状是"脚本一直 401, 但代码看起来是对的"。
    // 改成每次启动都写一遍, 代价是一次 write+chown, 换来的是**自愈**。
    this.writeHostToken(opts.hostTokenPath, this.state.agentToken);
  }

  private loadOrBootstrap(opts: AuthOptions): { state: AuthState; initialPassword: string | null } {
    if (existsSync(this.file)) {
      try {
        const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as AuthState;
        if (raw && raw.username && raw.salt && raw.hash && raw.secret && raw.agentToken) {
          return { state: raw, initialPassword: null };
        }
        console.warn('[auth] auth.json 字段不全, 将重建 (旧凭据作废)');
      } catch (err) {
        console.warn('[auth] auth.json 解析失败, 将重建:', (err as Error).message);
      }
    }

    const username = process.env.HX_WEBX_AUTH_USER ?? 'admin';
    const password = process.env.HX_WEBX_AUTH_PASSWORD ?? generatePassword();
    const salt = randomBytes(16);
    const state: AuthState = {
      version: 1,
      username,
      salt: salt.toString('hex'),
      hash: hashPassword(password, salt).toString('hex'),
      secret: randomBytes(32).toString('hex'),
      agentToken: `hxw_${randomBytes(24).toString('hex')}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.persist(state);
    // 宿主 token 由构造函数统一落实 (见那里的说明), 这里不再重复。
    // 明文口令只在**自生成的**情况下回传给调用方打印; 显式从环境变量给的口令不重复打印
    const wrote = process.env.HX_WEBX_AUTH_PASSWORD ? null : password;
    if (wrote) {
      try {
        const p = join(opts.dataDir, 'INITIAL-PASSWORD.txt');
        writeFileSync(
          p,
          `HX-WebX 初始口令 (读完后请删除本文件)\n\n` +
            `用户: ${username}\n口令: ${wrote}\n\n` +
            `浏览器打开 http://localhost:36000/ 登录。\n` +
            `脚本调用: Authorization: Bearer <agentToken> (见宿主 ${opts.hostTokenPath ?? 'n/a'})。\n`,
          { mode: 0o600 },
        );
        chmodSync(p, 0o600);
      } catch (err) {
        console.warn('[auth] 写 INITIAL-PASSWORD.txt 失败:', (err as Error).message);
      }
    }
    return { state, initialPassword: wrote };
  }

  private persist(state: AuthState): void {
    try {
      writeFileSync(this.tmpFile, JSON.stringify(state, null, 2), { mode: 0o600 });
      chmodSync(this.tmpFile, 0o600);
      renameSync(this.tmpFile, this.file);
      chmodSync(this.file, 0o600);
    } catch (err) {
      console.error('[auth] 落盘失败:', (err as Error).message);
    }
  }

  /**
   * 把 agent token 写一份到宿主路径, 供宿主的 shell/python 脚本读取。
   *
   * 为什么需要这一份: 脚本跑在**宿主**上, 而 auth.json 在容器的卷里 ——
   * 让每个脚本去拼 `/srv/p8/docker/volumes/...` 是脆弱的。容器能写
   * `/proc/1/root` (共享 pid 命名空间), 所以由我们主动放到宿主的确定位置。
   * 目录与文件属主设置成宿主 uid/gid, 否则宿主用户读不到 (容器内是 root)。
   */
  private writeHostToken(hostPath: string | undefined, token: string): void {
    if (!hostPath) return;
    try {
      mkdirSync(dirname(hostPath), { recursive: true, mode: 0o700 });
      writeFileSync(hostPath, `${token}\n`, { mode: 0o600 });
      chmodSync(hostPath, 0o600);
      const uid = Number(process.env.HX_WEBX_HOST_UID ?? 1000);
      const gid = Number(process.env.HX_WEBX_HOST_GID ?? 1000);
      // 目录与文件都归宿主用户, 否则宿主的 `cat` 读不了。
      // 注意用**静态 import** 的 chownSync: 本项目是 ESM (`"type": "module"`),
      // 在这里写 `require('node:fs')` 会抛 ReferenceError —— 而它外面包着 try/catch,
      // 于是表现为"chown 静默没做, 宿主读 token 权限不足", 极难排查。
      chownSync(dirname(hostPath), uid, gid);
      chownSync(hostPath, uid, gid);
    } catch (err) {
      // 用 console.error 而不是 warn: 这一步失败会让**全部**宿主脚本
      // 静默 401 (它们大多不检查返回值), 属于必须立刻看见的故障。
      console.error(
        `[auth] 写宿主 agent token 失败 (宿主脚本将无法调用 /api): ${(err as Error).message}`,
      );
    }
  }

  get username(): string {
    return this.state.username;
  }

  get agentToken(): string {
    return this.state.agentToken;
  }

  /** 该校验口令是否等于当前口令 */
  verifyPassword(user: string, password: string): boolean {
    if (user !== this.state.username) {
      // 用户名也走一遍哈希, 避免用响应时间区分"用户不存在"与"密码错误"
      hashPassword(password, Buffer.from(this.state.salt, 'hex'));
      return false;
    }
    const expected = Buffer.from(this.state.hash, 'hex');
    const actual = hashPassword(password, Buffer.from(this.state.salt, 'hex'));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  /** 签发无状态会话 token: base64url(payload).base64url(hmac) */
  issueSession(now = Date.now()): string {
    const payload: SessionPayload = { u: this.state.username, exp: now + this.ttlMs };
    const body = b64url(Buffer.from(JSON.stringify(payload)));
    const sig = b64url(createHmac('sha256', Buffer.from(this.state.secret, 'hex')).update(body).digest());
    return `${body}.${sig}`;
  }

  /** 校验会话 token (含签名与过期) */
  verifySession(token: string | undefined, now = Date.now()): boolean {
    if (!token || !token.includes('.')) return false;
    const [body, sig] = token.split('.') as [string, string];
    if (!body || !sig) return false;
    const expect = createHmac('sha256', Buffer.from(this.state.secret, 'hex')).update(body).digest();
    let got: Buffer;
    try {
      got = fromB64url(sig);
    } catch {
      return false;
    }
    if (got.length !== expect.length || !timingSafeEqual(got, expect)) return false;
    try {
      const payload = JSON.parse(fromB64url(body).toString('utf-8')) as SessionPayload;
      return typeof payload.exp === 'number' && payload.exp > now;
    } catch {
      return false;
    }
  }

  /** 校验脚本用的 agent token */
  verifyAgentToken(token: string | undefined): boolean {
    if (!token) return false;
    const a = Buffer.from(token);
    const b = Buffer.from(this.state.agentToken);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /**
   * 登录节流: 连续失败要等。返回需要等待的毫秒数 (0 = 可以立刻重试)。
   *
   * 为什么必须有: 面板绑在 `*:36000`, 同网段可爆破。本地服务不该留这个口子,
   * 而引入 Redis/锁库为这点需求过重 —— 进程内计数足够 (单实例部署)。
   */
  throttleDelay(key: string, now = Date.now()): number {
    const f = this.failures.get(key);
    if (!f) return 0;
    if (now - f.lastAt > 5 * 60_000) {
      this.failures.delete(key);
      return 0;
    }
    if (f.count < 5) return 0;
    // 第 5 次起每次多等 1s, 上限 10s
    return Math.min(10_000, (f.count - 4) * 1000);
  }

  noteFailure(key: string, now = Date.now()): void {
    const f = this.failures.get(key);
    if (f && now - f.lastAt <= 5 * 60_000) {
      f.count += 1;
      f.lastAt = now;
    } else {
      this.failures.set(key, { count: 1, lastAt: now });
    }
  }

  noteSuccess(key: string): void {
    this.failures.delete(key);
  }

  /** 会话有效期, 供前端展示 */
  get sessionTtlMs(): number {
    return this.ttlMs;
  }
}

export const SESSION_COOKIE = 'hxwebx_session';
