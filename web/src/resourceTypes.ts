/**
 * 资源监控的前端类型 —— 与 server/src/routes/resources.ts 的响应形状对齐.
 *
 * 单独一个文件而不是塞进 types.ts: 那个文件已经装的是"注册表 / 运行态 / 服务组 /
 * 运维 / 提醒"五套契约, 再加一套时间序列就到 500 行上限了. 分出来的判据是
 * **数据形状不同** —— 前面几套都是离散结构, 这一套是数值序列.
 *
 * 阈值不在这里复制: 服务端下发 thresholds, 前端只渲染.
 *
 * 流量的单位约定 (2026-10-28):
 *   ResourceRow 里的 rxBps / txBps 是**字节/秒** (表格要精确值);
 *   曲线点里的 rxKBs / txKBs 是**KB/秒** (画图时把量程压到几十~几千, Y 轴好看).
 * 两种单位并存是刻意的, 别混用.
 */

export type ResourceAlertKind = 'cpu' | 'mem';

export interface ResourceAlert {
  at: number;
  name: string;
  kind: ResourceAlertKind;
  value: number;
  threshold: number;
}

/** 一个 tick 的采样 (system 字段用) */
export interface ResourceSnapshot {
  at: number;
  sysMemUsed: number;
  sysMemTotal: number;
  sysCpuPercent: number | null;
  loadAverage: number | null;
  /** 流量统计是否可用 (容器缺 iproute2 时为 false) */
  trafficAvailable: boolean;
  trafficReason?: string;
  monitored: number;
  services: Record<
    string,
    {
      memBytes: number | null;
      cpuPercent: number | null;
      alive: boolean;
      processes: number;
      rxBps: number | null;
      txBps: number | null;
      sockets: number;
    }
  >;
}

export interface ResourceSystemPoint {
  at: number;
  cpuPercent: number | null;
  memPercent: number;
  loadAverage: number | null;
  monitored: number;
  /** 所有被监控服务的接收速率之和 (KB/s); 流量不可用时 null */
  rxKBs: number | null;
  /** 发送速率之和 (KB/s) */
  txKBs: number | null;
}

export interface ResourceRow {
  name: string;
  monitored: boolean;
  /** 托管根 PID (nsenter 包装进程, 不是真正服务的 PID) */
  pid: number | null;
  /** 整棵进程树的进程数 */
  processes: number | null;
  memMB: number | null;
  cpuPercent: number | null;
  /** 接收速率 (字节/秒); 首个样本或流量不可用时 null */
  rxBps: number | null;
  /** 发送速率 (字节/秒) */
  txBps: number | null;
  /** 参与统计的 TCP socket 数 */
  sockets: number | null;
  memRatio: number | null;
}

export interface ResourcesResponse {
  enabled: boolean;
  intervalMs: number;
  thresholds: { cpuPercent: number; memBytes: number };
  samples: number;
  latestAt: number | null;
  system: ResourceSnapshot | null;
  trafficAvailable: boolean;
  trafficReason?: string;
  systemHistory: ResourceSystemPoint[];
  services: ResourceRow[];
  alerts: ResourceAlert[];
}

export interface ResourceServiceHistory {
  name: string;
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
  latest: {
    at: number;
    memMB: number | null;
    cpuPercent: number | null;
    rxKBs: number | null;
    txKBs: number | null;
  } | null;
}
