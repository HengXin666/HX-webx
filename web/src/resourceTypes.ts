// Wire types of /api/ops/resources

export type ResourceAlertKind = 'cpu' | 'mem';

export interface ResourceAlert {
  at: number;
  name: string;
  kind: ResourceAlertKind;
  value: number;
  threshold: number;
}

export interface ResourceSnapshot {
  at: number;
  sysMemUsed: number;
  sysMemTotal: number;
  sysCpuPercent: number | null;
  loadAverage: number | null;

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

  rxKBs: number | null;

  txKBs: number | null;
}

export interface ResourceRow {
  name: string;
  monitored: boolean;

  pid: number | null;

  processes: number | null;
  memMB: number | null;
  cpuPercent: number | null;

  rxBps: number | null;

  txBps: number | null;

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
