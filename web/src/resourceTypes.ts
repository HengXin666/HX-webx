/**
 * 资源监控的前端类型 —— 与 server/src/routes/resources.ts 的响应形状对齐.
 *
 * 单独一个文件而不是塞进 types.ts: 那个文件已经装的是"注册表 / 运行态 / 服务组 /
 * 运维 / 提醒"五套契约, 再加一套时间序列就到 500 行上限了. 分出来的判据是
 * **数据形状不同** —— 前面几套都是离散结构, 这一套是数值序列.
 *
 * 阈值不在这里复制: 服务端下发 thresholds, 前端只渲染.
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
  monitored: number;
  services: Record<
    string,
    { memBytes: number | null; cpuPercent: number | null; alive: boolean; processes: number }
  >;
}

export interface ResourceSystemPoint {
  at: number;
  cpuPercent: number | null;
  memPercent: number;
  loadAverage: number | null;
  monitored: number;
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
  memRatio: number | null;
}

export interface ResourcesResponse {
  enabled: boolean;
  intervalMs: number;
  thresholds: { cpuPercent: number; memBytes: number };
  samples: number;
  latestAt: number | null;
  system: ResourceSnapshot | null;
  systemHistory: ResourceSystemPoint[];
  services: ResourceRow[];
  alerts: ResourceAlert[];
}

export interface ResourceServiceHistory {
  name: string;
  points: Array<{ at: number; memMB: number | null; cpuPercent: number | null }>;
  peakMemMB: number | null;
  peakCpuPercent: number | null;
  latest: { at: number; memMB: number | null; cpuPercent: number | null } | null;
}
