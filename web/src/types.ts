// Wire types of the panel API, a front-end copy of server/src/types.ts
import type { DeployFields, DeployFieldsInput, SnapshotService } from './platformTypes';

export interface RegisteredService extends DeployFields {
  name: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  workdir?: string;
  startCommand?: string;
  icon?: string;
  // Project override; empty means the git root of workdir
  project?: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
}

export type RunState = 'running' | 'stopped' | 'failed' | 'degraded';

export interface RespawnState {
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt?: number;
  nextDelayMs: number;
  circuitOpenUntil?: number;
  circuitOpenCount: number;
  firstCircuitOpenAt?: number;
  crashTimes: number[];
  // false means the failed record predates this server process and the watchdog will never restart it
  seenRunning?: boolean;
  lastHandledExitAt?: number;
  nextAttemptAt?: number;
  disabledAt?: number;
  disabledReason?: string;
  note?: string;
}

export interface RunView {
  managed: boolean;
  state: RunState | 'unmanaged';
  pid: number | null;
  startedAt: number | null;
  uptimeSec: number | null;
  logFile: string | null;
  mode: string | null;
  command: string | null;
  daemonized: boolean;
  canStart: boolean;
  canStop: boolean;
  startBlockedReason?: string;
  stopBlockedReason?: string;
  note?: string;
  recentLog: string;
  respawn?: RespawnState;
}

// The panel reads services from /api/snapshot, which leaves out uptimeSec, lastCheckedAt and recentLog
export type ServiceView = SnapshotService;

export interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ProcessInfo {
  pid: number;
  command: string;
  args: string[];
  startedAt: number | null;
}

export interface PortQueryResult {
  port: number;
  used: boolean;
  services: ServiceView[];
  processes: ProcessInfo[];
}

// GET /api/ports, the address book: every listening port plus every registered one
export interface PortRow {
  port: number;
  listening: boolean;
  address: string | null;
  pid: number | null;
  process: string | null;
  // Registered service on this port; null means an external listener
  service: string | null;
  project: string | null;
  // A framework default that should move to a panel-chosen high port
  isDefault: boolean;
  inRange: boolean;
}

export interface PortsView {
  range: [number, number];
  rangeUsed: number;
  rows: PortRow[];
}

export interface RegisterRequest {
  name: string;
  port: number;
  host?: string;
  protocol?: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  workdir?: string;
  startCommand?: string;
  icon?: string;
  project?: string;
  pinned?: boolean;
  env?: DeployFieldsInput['env'];
  preStart?: DeployFieldsInput['preStart'];
  stopTimeoutMs?: DeployFieldsInput['stopTimeoutMs'];
  readyTimeoutMs?: DeployFieldsInput['readyTimeoutMs'];
}

// The name is the registry key and lives in the URL; the body replaces every other field
export type UpdateServiceRequest = Omit<RegisterRequest, 'name'>;

export interface LaunchResult {
  name: string;
  pid: number;
  mode: string;
  logFile: string;
  startedAt: number;
  online: boolean;
  readyMs: number | null;
  warning?: string;
  logTail: string;
}

export interface StopResult {
  name: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
  killedPids: number[];
}

export interface LogResult {
  name: string;
  logFile: string | null;
  exists: boolean;
  size: number;
  truncated: boolean;
  content: string;
}

export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  killEnabled: boolean;
  launchEnabled: boolean;
  execMode: string;
  execDetail: string;
  execReason?: string;
  hostPid: number;
  hostUid: number;
  hostGid: number;
  hostHome: string;
  dataDir: string;
  uptimeSec: number;
  startedAt: number;
  proxyPrefix: string;
  apiPrefix: string;
  pid: number;
  bootedAt: number;
  portRange: [number, number];
}

export type OpsEventLevel = 'info' | 'warn' | 'error';

export interface OpsEvent {
  id: number;
  at: number;
  level: OpsEventLevel;
  type: string;
  service?: string;
  group?: string;
  message: string;
  detail?: Record<string, string | number | boolean | null>;
}

export interface OpsEventsResponse {
  events: OpsEvent[];
  days: string[];
  buffered: number;
  bytes: number;
}

export type CredentialType = 'bearer' | 'basic' | 'header' | 'form-login';

export interface CredentialCoverageItem {
  name: string;
  configured: boolean;
  type: CredentialType | null;
  hint: string | null;
  note: string | null;
}

export interface CredentialCoverage {
  items: CredentialCoverageItem[];
  total: number;
  configuredCount: number;
  tickets: unknown;
}

export interface CredentialListItem {
  service: string;
  type: CredentialType;
  hint: string;
  note?: string;
}

export type {
  ResourceAlert,
  ResourceRow,
  ResourceServiceHistory,
  ResourceSnapshot,
  ResourceSystemPoint,
  ResourcesResponse,
} from './resourceTypes';
