/**
 * 网络流量 —— 按服务统计上下行字节数 (入/出方向).
 *
 * ## 为什么数据源是 ss -tin, 而不是 /proc/net/dev
 *
 * `/proc/<pid>/net/dev` 是**网络命名空间级**的计数器: 容器里 15 个服务共享同一个
 * netns (docker 只给容器一个), 于是每个服务读到的都是**同一份整机流量** ——
 * 15 行一模一样的数字, 看起来像采样成功了. 实测确认过 (`/proc/1/net/dev` 与
 * 任意服务的读数完全相同).
 *
 * 按连接统计只有内核知道: `ss -tin` 输出的每个 TCP socket 带
 * `bytes_sent` / `bytes_received` 与 `pid=`, 那就是每个进程的真实收发量.
 * 容器以 `pid: host` 运行, 所以 ss 给出的 pid 直接就是宿主的 pid,
 * 能与 runtime.json 里记的 PID 对上 (`ss -p` 还需要 CAP_SYS_PTRACE 读 /proc,
 * 容器是 privileged, 实测可用).
 *
 * ## 为什么不做 UDP
 *
 * `ss -uin` 不带字节计数器 (UDP 是无连接的, 内核不按 socket 记账).
 * 强行做只能拿到包数, 而"包数"对"谁在占带宽"这个问题没有意义.
 * 所以面板上明确标注"仅 TCP", 不假装覆盖全部流量.
 *
 * ## 为什么第一次采样是 null 而不是 0
 *
 * bytes_sent 是**累计值**, 速率要靠与上一次样本求差.
 * 首个样本没有差分基准, 必须显示为"等一个样本" —— 显示 0 会被读成"没流量".
 *
 * 决策见 .agents/notes/implemented/feature/2026-10-28-network-traffic-and-render-loop.md
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

/** ss 一次调用的超时. 实测 17ms, 2s 足够宽松, 卡住时放弃这一轮而不是拖死采样循环 */
const SS_TIMEOUT_MS = 2000;

/** 一个服务的流量样本 */
export interface TrafficSample {
  /** 本采样间隔内的接收速率 (字节/秒); 首个样本为 null */
  rxBps: number | null;
  /** 本采样间隔内的发送速率 (字节/秒); 首个样本为 null */
  txBps: number | null;
  /** 累计接收字节 (socket 关闭时会回退, 见下) */
  rxBytes: number;
  /** 累计发送字节 */
  txBytes: number;
  /** 参与统计的 socket 数 (面板上能看出"这个服务开了多少条连接") */
  sockets: number;
}

/** pid -> 累计收发字节与 socket 数 */
export interface SocketTotals {
  rxBytes: number;
  txBytes: number;
  sockets: number;
}

/**
 * 一次解析的结果.
 *
 * `tcpAvailable=false` 表示这台机器上拿不到 ss (或它执行失败) ——
 * 面板据此显示"流量不可用"而不是显示一排 0.
 */
export interface TrafficScan {
  available: boolean;
  reason?: string;
  /** pid -> 累计字节. 只含**有 pid 归属**的 socket */
  byPid: Map<number, SocketTotals>;
  /** 所有被统计到的 socket 数 */
  socketCount: number;
}

/**
 * 解析 `ss -tinp` 的输出.
 *
 * 输出是**两行一条连接**: 第一行是 socket 摘要 (含 pid=), 第二行以 cubic 之类
 * 拥塞算法开头, 携带 bytes_sent / bytes_received. 抽成纯函数是为了能对着
 * 一份保存下来的真实输出做断言, 不必每次真跑 ss.
 */
export function parseSsOutput(raw: string): TrafficScan {
  const byPid = new Map<number, SocketTotals>();
  let socketCount = 0;
  let curPid: number | null = null;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // 摘要行: 含 pid=NNNN. 拥塞算法行不含 pid=, 所以这个判据不会误判
    const pidMatch = /\bpid=(\d+)\b/.exec(trimmed);
    if (pidMatch) {
      curPid = Number(pidMatch[1]);
      socketCount += 1;
      // 有连接但本行没有字节数 (例如 LISTEN) 时也要记一个 socket, 字节记 0
      if (curPid > 0 && !byPid.has(curPid)) {
        byPid.set(curPid, { rxBytes: 0, txBytes: 0, sockets: 0 });
      }
      const entry = curPid > 0 ? byPid.get(curPid) : undefined;
      if (entry) entry.sockets += 1;
      continue;
    }

    // 明细行: cubic / bbr / reno ... 后面跟 bytes_sent / bytes_received
    if (!/^(cubic|bbr|reno|vegas|illinois|htcp|scalable|dctcp|cdg|westwood|hybla|veno|yeah)\b/.test(trimmed)) {
      continue;
    }
    if (curPid === null || curPid <= 0) continue;
    const entry = byPid.get(curPid);
    if (!entry) continue;
    const sent = /\bbytes_sent:(\d+)/.exec(trimmed);
    const recv = /\bbytes_received:(\d+)/.exec(trimmed);
    if (sent) entry.txBytes += Number(sent[1]);
    if (recv) entry.rxBytes += Number(recv[1]);
  }

  return { available: true, byPid, socketCount };
}

/**
 * 跑一次 `ss -tinp` 并解析.
 *
 * 失败时返回 `available=false` 并带上原因, **不抛异常**:
 * 流量是观测项, 拿不到不该让整个资源采样失败 (资源页的核心是内存与 CPU).
 */
export async function scanTraffic(): Promise<TrafficScan> {
  try {
    const { stdout } = await execFileP('ss', ['-tinp'], {
      timeout: SS_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    const scan = parseSsOutput(stdout);
    return scan;
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { killed?: boolean };
    if (e.code === 'ENOENT') {
      return { available: false, reason: 'ss 不可用 (容器缺 iproute2)', byPid: new Map(), socketCount: 0 };
    }
    if (e.killed) {
      return {
        available: false,
        reason: `ss 超时 (${SS_TIMEOUT_MS}ms)`,
        byPid: new Map(),
        socketCount: 0,
      };
    }
    return {
      available: false,
      reason: `ss 执行失败: ${(err as Error).message}`,
      byPid: new Map(),
      socketCount: 0,
    };
  }
}

/**
 * 把两次累计值换算成速率.
 *
 * socket 关闭时累计值会**回退** (少了一条连接的历史), 所以差值为负时必须记 0
 * 而不是负数 —— 否则面板上会出现负带宽.
 */
export function rateBetween(
  prev: number | undefined,
  curr: number,
  elapsedMs: number,
): number | null {
  if (prev === undefined || elapsedMs <= 0) return null;
  const delta = curr - prev;
  if (delta <= 0) return 0;
  return Math.round((delta / elapsedMs) * 1000);
}
