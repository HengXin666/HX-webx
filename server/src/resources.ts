/**
 * 定时资源监控 —— 内存与 CPU 的周期采样, 供面板「资源」页回答三个问题:
 * 谁在吃内存, 谁在烧 CPU, 这条曲线什么时候开始的 (定时监督的判据就在这里).
 *
 * ## 为什么采样读的是 /proc, 不是 ps/top
 *
 * 宿主侧一次 ps 调用约几十毫秒, 20 个托管服务各调一次就顶穿采样间隔,
 * 而这些数字 /proc/<pid>/stat 与 /proc/<pid>/status 里都有, 读文件是微秒级.
 * 容器以 pid: host 运行, 所以 /proc 直接就是宿主的进程表, 不需要 nsenter.
 *
 * ## 为什么用瞬时除法算 CPU 而不是等一秒再采两次
 *
 * 每次 tick 只读一次 /proc/<pid>/stat, 与**上一次**该进程的 (utime+stime) 求差,
 * 再除以两次采样的墙钟间隔. 代价是第一个样本没有 CPU 值 (null), 换来的是
 * 采样间隔本身就是观测窗口 —— 不必为了算 CPU 把 tick 拖长一秒.
 *
 * 系统级 CPU 走 /proc/stat 同一套差分. 内存不需要差分, 直接取 MemAvailable.
 *
 * ## 为什么落盘用环形数组而不是 JSONL
 *
 * 事件流是"只增不删的审计", 而资源曲线是"最近多久的画面": 面板只看最近一小时.
 * 环形数组定长, 内存与磁盘占用都可预期, 也不会像 JSONL 那样需要另写保留策略.
 *
 * 决策见 .agents/notes/implemented/feature/2026-10-27-resource-monitor.md
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import { rateBetween, scanTraffic, type TrafficScan } from './traffic.js';

/** 采样间隔. 3s 与健康检查同频, 一小时 1200 个样本 */
export const RESOURCE_SAMPLE_MS = 3_000;

/** 内存里保留多少个样本 (一小时). 面板的图表窗口按它截断 */
export const RESOURCE_RING_MAX = 1200;

/** 落盘间隔; the whole ring is rewritten each time, so a crash loses at most this window and a clean exit loses nothing (flush) */
export const RESOURCE_PERSIST_MS = 5 * 60_000;

/** CPU 占用告警阈值 (单核百分比, 多核可超过 100) */
export const CPU_ALERT_PERCENT = 90;

/** 内存告警阈值 (常驻内存字节) */
export const MEM_ALERT_BYTES = 1_536 * 1024 * 1024;

/** 同一个服务的同类告警最短间隔, 避免每 tick 一条把事件流刷满 */
export const ALERT_COOLDOWN_MS = 10 * 60_000;

/** 单次采样最多遍历多少个进程 (防御失控的 fork 树, 正常服务只有个位数) */
export const MAX_TREE_NODES = 200;

export type ResourceAlertKind = 'cpu' | 'mem';

/** 一个服务在某一时刻的采样 */
export interface ServiceSample {
  /** 常驻内存 (RSS, 字节); 进程不在时为 null */
  memBytes: number | null;
  /** CPU 百分比 (100 = 占满一个核); 首个样本为 null */
  cpuPercent: number | null;
  /** 是否取到了进程 */
  alive: boolean;
  /** 这个服务占了多少个进程 (整棵树的大小, 面板上能看出 有没有 fork 出一堆子进程) */
  processes: number;
  /** 接收速率 (字节/秒). 首个样本或流量不可用时为 null */
  rxBps: number | null;
  /** 发送速率 (字节/秒). 首个样本或流量不可用时为 null */
  txBps: number | null;
  /** 参与统计的 TCP socket 数 (0 = 这个服务没有对外连接) */
  sockets: number;
}

/** 一个 tick 的完整快照 */
export interface ResourceSnapshot {
  at: number;
  /** 系统级: 已用内存 / 总内存 (字节) */
  sysMemUsed: number;
  sysMemTotal: number;
  /** 系统级 CPU 百分比 (0-100, 按全部核心平均) */
  sysCpuPercent: number | null;
  /** 系统 load average (1 分钟) */
  loadAverage: number | null;
  /** 流量统计是否可用 (缺 ss 时为 false, 面板显示"不可用"而不是一排 0) */
  trafficAvailable: boolean;
  /** 不可用的原因 */
  trafficReason?: string;
  /** 面板托管且当前在跑的服务数 */
  monitored: number;
  /** 注册名 -> 采样. 只含本 tick 取到 PID 的服务 */
  services: Record<string, ServiceSample>;
}

export interface ResourceAlert {
  at: number;
  name: string;
  kind: ResourceAlertKind;
  value: number;
  threshold: number;
}

/** 面板「资源」页需要的聚合视图 (不把 1200 个原始样本原样发给前端) */
export interface ResourceHistory {
  name: string;
  /** 环形时间轴上的点, 只保留有值的位置 */
  points: Array<{
    at: number;
    memMB: number | null;
    cpuPercent: number | null;
    rxKBs: number | null;
    txKBs: number | null;
  }>;
  peakMemMB: number | null;
  peakCpuPercent: number | null;
  peakRxKBs: number | null;
  peakTxKBs: number | null;
  /** 最近一个样本 (当前值) */
  latest: {
    at: number;
    memMB: number | null;
    cpuPercent: number | null;
    rxKBs: number | null;
    txKBs: number | null;
  } | null;
}

interface FileShape {
  version: number;
  updatedAt: number;
  alerts: ResourceAlert[];
  /** 最近一小时的紧凑样本, 供服务端重启后图表仍有历史 */
  snapshots: ResourceSnapshot[];
}

/**
 * 落盘格式版本. 加字段时**必须**加它 —— 旧样本缺新字段会让 `!== null` 判断误判
 * (undefined !== null), 进而把 NaN 算进峰值, 而 NaN 经 JSON 变成 null:
 * 症状是"有数据但峰值显示 —", 且没有任何报错.
 *
 * v2 (2026-10-28): ServiceSample 增加 rxBps / txBps / sockets.
 */
const FILE_VERSION = 2;

/** 读一个进程的 RSS 字节数; 进程不在或读不到返回 null */
function readRssBytes(pid: number): number | null {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf-8');
    const m = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}

/** 读一个进程的直接子进程 PID 列表 (0 个也算正常) */
function readChildren(pid: number): number[] {
  try {
    const raw = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf-8').trim();
    if (!raw) return [];
    return raw
      .split(/\s+/)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

/**
 * 把一个进程连同它的全部后代收成一个 PID 集合 (广度优先).
 *
 * 为什么必须走整棵树而不是只看托管 PID: 面板拉起服务的命令是
 * `nsenter -t 1 -m -p -i -u -n -- setpriv ... -- <真正的服务>`,
 * 所以 runtime.json 里记的那个 PID 是 **nsenter 包装进程**, 它自己只占 600KB 左右,
 * 真正的服务是它的孙进程. 只读根 PID 会得到"每个服务都只吃 0.6MB"这种
 * 与事实相反的数字 —— 而它看起来完全像一份正常的采样.
 *
 * 上限 MAX_TREE_NODES 是防御性的: 环形结构在 /proc 里不可能出现, 但
 * 一个失控的进程树 (反复 fork) 不能让一次采样把 CPU 吃满.
 */
export function collectProcessTree(rootPid: number): number[] {
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0 && seen.size < MAX_TREE_NODES) {
    const pid = queue.shift()!;
    for (const child of readChildren(pid)) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
      if (seen.size >= MAX_TREE_NODES) break;
    }
  }
  return [...seen];
}

/** 一棵进程树的 RSS 之和 (字节). 一个都读不到返回 null */
function readTreeRss(pids: readonly number[]): number | null {
  let total = 0;
  let found = 0;
  for (const pid of pids) {
    const bytes = readRssBytes(pid);
    if (bytes === null) continue;
    total += bytes;
    found += 1;
  }
  return found > 0 ? total : null;
}

/** 一棵进程树的累计 CPU tick 之和. 一个都读不到返回 null */
function readTreeTicks(pids: readonly number[]): number | null {
  let total = 0;
  let found = 0;
  for (const pid of pids) {
    const ticks = readCpuTicks(pid);
    if (ticks === null) continue;
    total += ticks;
    found += 1;
  }
  return found > 0 ? total : null;
}

/** 读一个进程的累计 CPU 时间 (用户态 + 内核态, 单位 tick) */
function readCpuTicks(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8');
    // comm 字段可能含空格与括号, 所以按最后一个 ')' 切开再数, 否则字段整体错位
    const tail = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const utime = Number(tail[11]);
    const stime = Number(tail[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    return utime + stime;
  } catch {
    return null;
  }
}

/** 系统级 CPU 快照: 总 tick 与空闲 tick, 差分才能算出占用率 */
function readSystemCpu(): { total: number; idle: number } | null {
  try {
    const stat = readFileSync('/proc/stat', 'utf-8');
    const line = stat.split('\n')[0];
    if (!line || !line.startsWith('cpu ')) return null;
    const nums = line.trim().split(/\s+/).slice(1).map(Number);
    if (nums.length < 4 || nums.some((n) => !Number.isFinite(n))) return null;
    const total = nums.reduce((a, b) => a + b, 0);
    // idle 与 iowait 都算"没在算" —— 否则一块等 IO 的盘会让整机看起来 100% 占用
    const idle = (nums[3] ?? 0) + (nums[4] ?? 0);
    return { total, idle };
  } catch {
    return null;
  }
}

/** 系统级内存: 已用 = 总量 - 可用 (可用而不是空闲, 空闲会把缓存算成已用) */
function readSystemMem(): { used: number; total: number } | null {
  try {
    const info = readFileSync('/proc/meminfo', 'utf-8');
    const get = (key: string): number | null => {
      const m = info.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm'));
      return m ? Number(m[1]) * 1024 : null;
    };
    const total = get('MemTotal');
    const available = get('MemAvailable') ?? get('MemFree');
    if (total === null || available === null) return null;
    return { used: Math.max(0, total - available), total };
  } catch {
    return null;
  }
}

function readLoadAverage(): number | null {
  try {
    const raw = readFileSync('/proc/loadavg', 'utf-8').trim().split(/\s+/);
    const one = Number(raw[0]);
    return Number.isFinite(one) ? one : null;
  } catch {
    return null;
  }
}

/**
 * 资源监控器. 一个 tick 采一次, 内存里留一小时, 每 30s 落一次盘.
 *
 * 判据 (从注册表与运行态里挑"谁该被采") 只有一处: 服务必须**被面板托管且在跑**.
 * 手起的服务没有可信 PID (注册表里只有端口), 按端口反查既慢又会把别人的进程算进来.
 */
export class ResourceMonitor {
  private readonly file: string;
  private readonly tmpFile: string;
  private ring: ResourceSnapshot[] = [];
  private alertLog: ResourceAlert[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private lastPersistAt = 0;
  /** 上一次采样: 用于 CPU 差分. 服务侧按 PID 记, 系统侧只记总量 */
  private prevSys: { at: number; total: number; idle: number } | null = null;
  private prevProc = new Map<number, { at: number; ticks: number }>();
  /** 上一次的流量累计值: 服务名 -> { at, rx, tx }. 速率靠差分 */
  private prevTraffic = new Map<string, { at: number; rx: number; tx: number }>();
  /** 最近一次流量扫描是否可用 (面板头部据此提示) */
  private trafficAvailable = true;
  private trafficReason: string | undefined;
  /** (服务名 + 告警类型) -> 上次告警时刻 */
  private lastAlertAt = new Map<string, number>();
  private readonly enabled: boolean;

  constructor(
    private readonly deps: {
      dataDir: string;
      registry: Registry;
      runtime: RuntimeStore;
      /** 告警出口. 不传就只记录不发 (资源页仍能看到) */
      onAlert?: (alert: ResourceAlert) => void;
    },
  ) {
    mkdirSync(deps.dataDir, { recursive: true });
    this.file = join(deps.dataDir, 'resources.json');
    this.tmpFile = `${this.file}.tmp`;
    this.enabled = (process.env.HX_WEBX_RESOURCES ?? '1') !== 'false';
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as FileShape;
      if (raw.version !== FILE_VERSION) {
        console.warn(`[resources] 版本不符 (${raw.version} != ${FILE_VERSION}), 丢弃重建`);
        return;
      }
      this.ring = Array.isArray(raw.snapshots) ? raw.snapshots.slice(-RESOURCE_RING_MAX) : [];
      this.alertLog = Array.isArray(raw.alerts) ? raw.alerts : [];
    } catch (err) {
      console.warn('[resources] 读取失败 (将重建):', (err as Error).message);
    }
  }

  private persist(): void {
    try {
      const payload: FileShape = {
        version: FILE_VERSION,
        updatedAt: Date.now(),
        alerts: this.alertLog.slice(-200),
        snapshots: this.ring,
      };
      writeFileSync(this.tmpFile, JSON.stringify(payload), 'utf-8');
      renameSync(this.tmpFile, this.file);
      this.lastPersistAt = Date.now();
    } catch (err) {
      console.error('[resources] 落盘失败:', (err as Error).message);
    }
  }

  get running(): boolean {
    return this.enabled && this.timer !== null;
  }

  get intervalMs(): number {
    return RESOURCE_SAMPLE_MS;
  }

  start(): { enabled: boolean; samples: number } {
    if (!this.enabled) return { enabled: false, samples: this.ring.length };
    if (this.timer) return { enabled: true, samples: this.ring.length };
    this.timer = setInterval(() => void this.tick(), RESOURCE_SAMPLE_MS);
    this.timer.unref();
    void this.tick();
    return { enabled: true, samples: this.ring.length };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Write the ring now; called on SIGTERM and SIGINT */
  flush(): void {
    if (this.enabled && this.ring.length > 0) this.persist();
  }

  /**
   * 采一轮. ticking 防重入: 磁盘慢的时候上一轮可能还在跑,
   * 两轮重叠会让 CPU 差分用的是错误的上下界 (算出来忽高忽低).
   */
  async tick(): Promise<ResourceSnapshot | null> {
    if (!this.enabled || this.ticking) return null;
    this.ticking = true;
    try {
      const at = Date.now();
      const snapshot = await this.sample(at);
      this.ring.push(snapshot);
      if (this.ring.length > RESOURCE_RING_MAX) {
        this.ring.splice(0, this.ring.length - RESOURCE_RING_MAX);
      }
      if (at - this.lastPersistAt >= RESOURCE_PERSIST_MS) this.persist();
      return snapshot;
    } finally {
      this.ticking = false;
    }
  }

  /**
   * 一次完整采样.
   *
   * 内存与 CPU 是纯 /proc 读 (微秒级); 流量需要一次 `ss -tinp` 子进程调用
   * (实测 17ms). 后者异步跑, 但因为 tick 本身就是 async, 不必再拆成两段 ——
   * 唯一的约束是**不能让它失败拖垮整轮**: scanTraffic 内部已把所有异常
   * 收成 available=false, 这里只负责把"不可用"如实带出去.
   */
  private async sample(at: number): Promise<ResourceSnapshot> {
    const cpu = readSystemCpu();
    let sysCpuPercent: number | null = null;
    if (cpu && this.prevSys) {
      const dt = cpu.total - this.prevSys.total;
      const didle = cpu.idle - this.prevSys.idle;
      if (dt > 0) sysCpuPercent = Math.round(((dt - didle) / dt) * 1000) / 10;
    }
    this.prevSys = cpu ? { at, total: cpu.total, idle: cpu.idle } : null;

    const mem = readSystemMem();
    const services: Record<string, ServiceSample> = {};
    const livePids = new Set<number>();
    let monitored = 0;

    // 流量是**整机一份**的扫描结果 (ss 一次列出所有 socket), 各服务按 pid 从里面取自己那份.
    // 放在循环之前: 一次 ss 调用覆盖全部服务, 而不是每个服务跑一次 (17ms x 15 = 255ms).
    const traffic: TrafficScan = await scanTraffic();
    this.trafficAvailable = traffic.available;
    this.trafficReason = traffic.reason;
    /** 本轮见过的服务名, 用来清理已消失的差分基准 */
    const liveNames = new Set<string>();

    for (const svc of this.deps.registry.list()) {
      const run = this.deps.runtime.get(svc.name);
      if (!run || run.state !== 'running' || run.pid === null) continue;
      if (run.daemonized) continue;
      monitored += 1;
      const pid = run.pid;
      // 采的是**整棵进程树**而不是根 PID: 面板托管的根是 nsenter 包装进程,
      // 真正的服务在它的孙进程里 (见 collectProcessTree 的说明).
      const tree = collectProcessTree(pid);
      livePids.add(pid);
      const memBytes = readTreeRss(tree);
      const ticks = readTreeTicks(tree);
      let cpuPercent: number | null = null;
      const prev = this.prevProc.get(pid);
      if (ticks !== null && prev) {
        const dTicks = ticks - prev.ticks;
        const dMs = at - prev.at;
        if (dMs > 0 && dTicks >= 0) {
          // 一个 tick = USER_HZ (Linux 上 100), 所以 1 tick = 10ms 的 CPU 时间
          const cpuMs = dTicks * 10;
          cpuPercent = Math.round((cpuMs / dMs) * 1000) / 10;
        }
      }
      if (ticks !== null) this.prevProc.set(pid, { at: at, ticks });
      else this.prevProc.delete(pid);

      // 流量: 把整棵树里每个 pid 的 socket 收发量加起来.
      // 为什么按树而不是只看根: 连接开在真正的服务进程上, 根只是 nsenter.
      liveNames.add(svc.name);
      let rxBytes = 0;
      let txBytes = 0;
      let sockets = 0;
      for (const p of tree) {
        const t = traffic.byPid.get(p);
        if (!t) continue;
        rxBytes += t.rxBytes;
        txBytes += t.txBytes;
        sockets += t.sockets;
      }
      const prevT = this.prevTraffic.get(svc.name);
      const rxBps = traffic.available ? rateBetween(prevT?.rx, rxBytes, at - (prevT?.at ?? at)) : null;
      const txBps = traffic.available ? rateBetween(prevT?.tx, txBytes, at - (prevT?.at ?? at)) : null;
      if (traffic.available) this.prevTraffic.set(svc.name, { at, rx: rxBytes, tx: txBytes });

      services[svc.name] = {
        memBytes,
        cpuPercent,
        alive: memBytes !== null,
        processes: tree.length,
        rxBps,
        txBps,
        sockets,
      };
      this.checkAlert(at, svc.name, memBytes, cpuPercent);
    }
    // 已消失的 PID 从差分表里删掉, 否则长期运行会越积越多
    for (const pid of [...this.prevProc.keys()]) {
      if (!livePids.has(pid)) this.prevProc.delete(pid);
    }
    for (const name of [...this.prevTraffic.keys()]) {
      if (!liveNames.has(name)) this.prevTraffic.delete(name);
    }

    return {
      at: at,
      sysMemUsed: mem?.used ?? 0,
      sysMemTotal: mem?.total ?? 0,
      sysCpuPercent,
      loadAverage: readLoadAverage(),
      trafficAvailable: traffic.available,
      trafficReason: traffic.reason,
      monitored,
      services,
    };
  }

  /** 超阈值告警. 同一服务同一类型在冷却期内只发一条 */
  private checkAlert(at: number, name: string, memBytes: number | null, cpuPercent: number | null): void {
    const fire = (kind: ResourceAlertKind, value: number, threshold: number): void => {
      const key = `${name}:${kind}`;
      const last = this.lastAlertAt.get(key) ?? 0;
      if (at - last < ALERT_COOLDOWN_MS) return;
      this.lastAlertAt.set(key, at);
      const alert: ResourceAlert = { at, name, kind, value, threshold };
      this.alertLog.push(alert);
      if (this.alertLog.length > 200) this.alertLog.splice(0, this.alertLog.length - 200);
      this.deps.onAlert?.(alert);
    };
    if (memBytes !== null && memBytes >= MEM_ALERT_BYTES) fire('mem', memBytes, MEM_ALERT_BYTES);
    if (cpuPercent !== null && cpuPercent >= CPU_ALERT_PERCENT) {
      fire('cpu', cpuPercent, CPU_ALERT_PERCENT);
    }
  }

  /** 已积累的样本数 (面板据此判断曲线还没攒够, 不必把整份历史取出来数) */
  sampleCount(): number {
    return this.ring.length;
  }

  /** 最新一轮快照 (面板当前值用) */
  latest(): ResourceSnapshot | null {
    return this.ring.length > 0 ? (this.ring[this.ring.length - 1] ?? null) : null;
  }

  /**
   * 系统级曲线. 面板画折线时只需要这几个数, 不必把整份 services 表发过去
   * (20 个服务 x 1200 个样本 = 一份几 MB 的响应, 而画面上只有两条线).
   */
  systemHistory(limit = 240): Array<{
    at: number;
    cpuPercent: number | null;
    memPercent: number;
    loadAverage: number | null;
    monitored: number;
    rxKBs: number | null;
    txKBs: number | null;
  }> {
    return this.ring.slice(-Math.max(1, limit)).map((s) => {
      // 系统级流量 = 所有被监控服务的和. 它不是"整机流量":
      // 容器里那些不在注册表里的进程 (mihomo / ssh 隧道) 不计入 ——
      // 面板回答的是"我托管的东西占了多少", 不是"这台机器总共产了多少".
      let rx = 0;
      let tx = 0;
      let known = false;
      for (const sample of Object.values(s.services)) {
        if (sample.rxBps !== null) {
          rx += sample.rxBps;
          known = true;
        }
        if (sample.txBps !== null) {
          tx += sample.txBps;
          known = true;
        }
      }
      return {
        at: s.at,
        cpuPercent: s.sysCpuPercent,
        memPercent: s.sysMemTotal > 0 ? Math.round((s.sysMemUsed / s.sysMemTotal) * 1000) / 10 : 0,
        loadAverage: s.loadAverage,
        monitored: s.monitored,
        rxKBs: known ? Math.round(rx / 1024) : null,
        txKBs: known ? Math.round(tx / 1024) : null,
      };
    });
  }

  /** 某个服务的曲线与峰值 (资源页选中一个服务时拉) */
  serviceHistory(name: string, limit = 240): ResourceHistory {
    const points: ResourceHistory['points'] = [];
    let peakMem = 0;
    let peakCpu = 0;
    let peakRx = 0;
    let peakTx = 0;
    for (const s of this.ring.slice(-Math.max(1, limit))) {
      const sample = s.services[name];
      if (!sample) continue;
      // 全部用 `!= null` 而不是 `!== null`: 落盘的旧样本可能**缺字段**
      // (resources.json 是跨版本复用的). undefined !== null 为 true, 会走进
      // Math.max(0, undefined) = NaN, 而 NaN 经 JSON 序列化变成 null ——
      // 表现为"明明有数据, 峰值却是 —", 且没有任何报错.
      const memMB = sample.memBytes == null ? null : Math.round(sample.memBytes / 1024 / 1024);
      if (memMB != null) peakMem = Math.max(peakMem, memMB);
      if (sample.cpuPercent != null) peakCpu = Math.max(peakCpu, sample.cpuPercent);
      if (sample.rxBps != null) peakRx = Math.max(peakRx, sample.rxBps);
      if (sample.txBps != null) peakTx = Math.max(peakTx, sample.txBps);
      points.push({
        at: s.at,
        memMB,
        cpuPercent: sample.cpuPercent ?? null,
        rxKBs: sample.rxBps == null ? null : Math.round(sample.rxBps / 1024),
        txKBs: sample.txBps == null ? null : Math.round(sample.txBps / 1024),
      });
    }
    return {
      name,
      points,
      peakMemMB: points.length > 0 ? peakMem : null,
      peakCpuPercent: points.length > 0 ? peakCpu : null,
      peakRxKBs: points.length > 0 ? peakRx : null,
      peakTxKBs: points.length > 0 ? peakTx : null,
      latest: points.length > 0 ? (points[points.length - 1] ?? null) : null,
    };
  }

  /** 最近的告警 (资源页头部提示 + 事件流的补充视图) */
  alerts(limit = 50): ResourceAlert[] {
    return this.alertLog.slice(-limit);
  }

  /** 清空历史 (排障用; 不动注册表与运行态) */
  reset(): void {
    this.ring = [];
    this.alertLog = [];
    this.prevProc.clear();
    this.lastAlertAt.clear();
    this.prevSys = null;
    this.persist();
  }
}
