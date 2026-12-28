import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProcessInfo } from './types.js';

const execFileP = promisify(execFile);
const IS_WIN = process.platform === 'win32';

/**
 * 通过系统命令查找占用某端口的进程。
 * Linux/macOS 优先使用 lsof（比 fuser 可靠），失败时回退 fuser。
 */
export async function findProcessOnPort(port: number): Promise<ProcessInfo[]> {
  try {
    if (IS_WIN) {
      const { stdout } = await execFileP('netstat', ['-ano', '-p', 'TCP'], {
        timeout: 5000,
      });
      const pids = new Map<string, { pid: string; cmd: string }>();
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/TCP\s+[\d.]+:(\d+)\s+[\d.]+:\d+\s+LISTENING\s+(\d+)/i);
        if (m && Number(m[1]) === port) {
          const pid = m[2]!;
          pids.set(pid, { pid, cmd: '' });
        }
      }
      // 尝试取进程命令行
      for (const p of pids.values()) {
        try {
          const { stdout } = await execFileP('wmic', ['process', 'where', `ProcessId=${p.pid}`, 'get', 'CommandLine'], {
            timeout: 5000,
            windowsHide: true,
          });
          const line = stdout.split(/\r?\n/).find((l) => l.trim() && !/^CommandLine/i.test(l));
          p.cmd = (line ?? '').trim();
        } catch {
          /* wmic 不可用时忽略 */
        }
      }
      return [...pids.values()].map((p) => ({
        pid: Number(p.pid),
        command: p.cmd || `pid ${p.pid}`,
        args: [],
        startedAt: null,
      }));
    }

    // Linux / macOS：先 lsof
    try {
      const { stdout } = await execFileP(
        'lsof',
        ['-nP', '-iTCP', `:${port}`, '-sTCP:LISTEN', '-F', 'pc'],
        { timeout: 5000 },
      );
      return parseLsof(stdout);
    } catch {
      /* lsof 不存在或未匹配，尝试 fuser */
    }
    try {
      const { stdout } = await execFileP('fuser', [`${port}/tcp`], { timeout: 5000 });
      const pids = stdout
        .split(/\s+/)
        .map((s) => Number(s))
        .filter((n) => Number.isFinite(n) && n > 0);
      return pids.map((pid) => ({
        pid,
        command: `pid ${pid}`,
        args: [],
        startedAt: null,
      }));
    } catch {
      return [];
    }
  } catch {
    return [];
  }
}

function parseLsof(stdout: string): ProcessInfo[] {
  const out: ProcessInfo[] = [];
  let cur: ProcessInfo | null = null;
  for (const line of stdout.split('\n')) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      if (cur) out.push(cur);
      const pid = Number(value);
      cur = { pid, command: `pid ${pid}`, args: [], startedAt: null };
    } else if (tag === 'c' && cur) {
      cur.command = value;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** 进程是否还活着（用于托管运行态对账：PID 可能已被系统回收） */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM = 进程存在但无权限（仍算活着）；ESRCH = 确实没了
    return code === 'EPERM';
  }
}

/**
 * 等端口上的服务就绪（HTTP 探活或 TCP 连通），返回耗时；超时返回 null。
 * 启动后用它确认「真的起来了」，而不是 spawn 成功就报成功。
 */
export async function waitForPortReady(
  host: string,
  port: number,
  protocol: 'http' | 'https',
  healthPath: string,
  timeoutMs = 8000,
): Promise<number | null> {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkHealth(host, port, protocol, healthPath, 1500)) {
      return Date.now() - startedAt;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

/** 发送信号终止进程 */
export function killProcess(pid: number, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): void {
  try {
    process.kill(pid, signal);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') {
      // 进程已不存在，视为成功
      return;
    }
    throw err;
  }
}

/**
 * 拼服务地址。
 * 决策见 .agents/notes/implemented/bug-fix/2026-09-14-loopback-dual-stack-health.md
 *
 * **回环地址要按两种栈都试一遍**：`127.0.0.1` 与 `::1` 都表示"本机回环"，
 * 但一个服务只监听其中一个。Node 解析 `localhost` 用哪一栈由运行时 DNS 顺序决定，
 * 于是常见的坑：Vite 默认只监听 `[::1]`，而 Node 把 `localhost` 解析成 `127.0.0.1` ——
 * 「面板显示离线、浏览器打开却好好的」。注册项写死 `127.0.0.1` 同样会中招。
 *
 * 所以三个回环写法视为同一件事，探测时两栈都试（先试用户写的那一族），
 * 非回环 host 名（局域网/域名）原样传，不做猜测。
 * 回环上被拒是立即失败（ECONNREFUSED）而非等超时，所以多试一次几乎不花时间。
 */
export function candidateHosts(host: string): string[] {
  const v4 = '127.0.0.1';
  const v6 = '[::1]';
  switch (host) {
    case '::1':
    case '[::1]':
      return [v6, v4];
    case '127.0.0.1':
      return [v4, v6];
    case 'localhost':
      return ['localhost', v4, v6];
    default:
      return [host];
  }
}

/** 服务基址的候选列表（每个候选项都带自己的 host，见 candidateHosts） */
export function serviceBaseUrls(host: string, port: number, protocol: 'http' | 'https'): string[] {
  const urls = candidateHosts(host).map((h) => `${protocol}://${h}:${port}`);
  return [...new Set(urls)];
}

/**
 * 服务自己的网页地址 —— 也就是可以不经面板代理、直接敲进浏览器的那个地址。
 *
 * 为什么 host 归一成 localhost 而不是保留注册项里的写法（用户 2026-10-05 实测）:
 * 注册项习惯写 127.0.0.1, 而 Vite dev server 默认只监听 [::1], 于是拼出来的
 * http://127.0.0.1:28218/ 连不上（000）, http://localhost:28218/ 通（200）。
 * localhost 让浏览器自己按双栈回退, 对「只监听 v4」与「只监听 v6」都对;
 * 顺带避免 ::1 拼出 http://::1:28218/ 这种非法 URL（IPv6 要加方括号）。
 *
 * 这里故意不复用 serviceBaseUrls(): 那份是给服务端自己发请求用的候选列表
 * （要逐个试, 所以保留 v4/v6 两形态）; 这份是拼给人看的, 只能出一个结果。
 * 混用会让面板把 http://[::1]:28218/ 这种地址塞给用户。
 *
 * 前端有一份同名同判据的实现（web/src/directUrl.ts）, 供拿不到服务端下发值时兜底。
 * 两处注释互指, 改一处必须改另一处。
 */
export function serviceDirectUrl(svc: {
  host: string;
  port: number;
  protocol: 'http' | 'https';
  path?: string;
}): string {
  const loopback =
    svc.host === '127.0.0.1' ||
    svc.host === 'localhost' ||
    svc.host === '::1' ||
    svc.host === '[::1]';
  const host = loopback ? 'localhost' : svc.host;
  const basePath = svc.path && svc.path !== '/' ? svc.path : '';
  return `${svc.protocol}://${host}:${svc.port}${basePath}/`;
}

/** 把 healthPath 规整成以 / 开头 */
export function normalizePath(healthPath: string): string {
  return healthPath.startsWith('/') ? healthPath : `/${healthPath}`;
}

/**
 * 对目标服务执行健康检查：GET {base}{healthPath}，期望 2xx/3xx。
 * 超时视为失败。
 */
export async function checkHealth(
  host: string,
  port: number,
  protocol: 'http' | 'https',
  healthPath: string,
  timeoutMs = 2000,
): Promise<boolean> {
  for (const h of candidateHosts(host)) {
    if (await checkHealthOnce(h, port, protocol, healthPath, timeoutMs)) return true;
  }
  return false;
}

async function checkHealthOnce(
  host: string,
  port: number,
  protocol: 'http' | 'https',
  healthPath: string,
  timeoutMs: number,
): Promise<boolean> {
  return checkHealthUrl(`${protocol}://${host}:${port}`, healthPath, timeoutMs);
}

/**
 * 对**一个确定的基址**探活。与 checkHealth 的区别：checkHealth 会替你把回环两栈都试一遍，
 * 而这里只试给定的这一个 —— 需要区分"到底哪个基址通"时用它（比如代理要挑一个固定 target）。
 */
export async function checkHealthUrl(baseUrl: string, healthPath: string, timeoutMs = 2000): Promise<boolean> {
  const url = `${baseUrl}${normalizePath(healthPath)}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: '*/*' },
    });
    // Any HTTP answer below 500 means something is serving: 401, 404 or a redirect to a login page all count
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  }
}

/** 在默认浏览器打开 URL（尽力而为） */
export async function openBrowser(url: string): Promise<void> {
  try {
    if (IS_WIN) {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      for (const bin of ['xdg-open', 'x-www-browser', 'wslview']) {
        try {
          const { stdout } = await execFileP('which', [bin], { timeout: 2000 });
          if (stdout.trim()) {
            spawn(bin, [url], { detached: true, stdio: 'ignore' }).unref();
            return;
          }
        } catch {
          /* 下一个 */
        }
      }
    }
  } catch (err) {
    console.warn('[open] 自动打开浏览器失败（可手动访问）:', (err as Error).message);
  }
}
