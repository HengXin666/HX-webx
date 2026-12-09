// Wire types of the panel API, a front-end copy of server/src/types.ts
import type { DeployFields, DeployFieldsInput, SnapshotService } from './platformTypes';

export type Source = 'ai' | 'manual' | 'cli';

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
  source: Source;
  createdAt: number;
  updatedAt: number;
  ttlMs: number;
  critical?: boolean;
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
  source?: Source;
  ttlMs?: number;
  critical?: boolean;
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

export type AutostartMode = 'container-restart-policy' | 'none';

export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  groupCount: number;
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
  autostartMode: AutostartMode;
  autostartDetail: string;
}

export interface ServiceGroup {
  name: string;
  title?: string;
  description?: string;
  order: number;
  // Member order is start order
  members: string[];
  autostart: boolean;
  source: Source;
  createdAt: number;
  updatedAt: number;
}

export interface GroupMemberView {
  name: string;
  missing: boolean;
  online: boolean;
  runState: RunView['state'] | 'unknown';
  canStart: boolean;
  canStop: boolean;
  reason?: string;
  port?: number;
  // Direct URL of the member computed by the server, not the /proxy mapping
  url?: string;
  workdir?: string;
  startCommand?: string;
  respawn?: RespawnState;
}

// Built on the client from the snapshot; description and source come from /api/groups only on the pages that show them
export interface ServiceGroupView extends Omit<ServiceGroup, 'description' | 'source' | 'createdAt' | 'updatedAt'> {
  description?: string;
  source?: Source;
  membersView: GroupMemberView[];
  total: number;
  onlineCount: number;
  runningCount: number;
  empty: boolean;
  healthy: boolean;
  canStartAll: boolean;
  canStopAll: boolean;
}

export interface GroupRequest {
  name: string;
  title?: string;
  description?: string;
  order?: number;
  members: string[];
  autostart?: boolean;
  source?: Source;
}

export interface GroupActionItem {
  name: string;
  ok: boolean;
  action: 'started' | 'stopped' | 'skipped' | 'failed';
  message: string;
  online?: boolean;
  readyMs?: number | null;
}

export interface GroupActionResult {
  name: string;
  ok: boolean;
  items: GroupActionItem[];
  summary: string;
}

export interface AutostartRunResult {
  at: number;
  trigger: 'boot' | 'manual';
  mode: AutostartMode;
  items: GroupActionResult[];
  skippedGroups: string[];
  deferred: boolean;
  note?: string;
}

export interface AutostartStatus {
  mode: AutostartMode;
  detail: string;
  enabled: boolean;
  last: AutostartRunResult | null;
  groups: { name: string; title?: string; autostart: boolean; members: string[] }[];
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

export interface OpsWatchdogItem {
  name: string;
  managed: boolean;
  configurable: boolean;
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt: number | null;
  circuitOpenUntil: number | null;
  circuitOpenCount: number;
  crashCountInWindow: number;
  disabledAt: number | null;
  disabledReason?: string;
  note?: string;
}

export interface OpsWatchdogResponse {
  enabled: boolean;
  intervalMs: number;
  stats: {
    watched: number;
    armed: number;
    restarting: number;
    circuitOpen: number;
    disabled: number;
    totalAutoRestarts: number;
  };
  notify: { available: boolean; reason?: string; source?: string };
  items: OpsWatchdogItem[];
}

export interface ReminderSound {
  kind: 'system' | 'none';
  file?: string;
}

export interface Reminder {
  id: string;
  name: string;
  enabled: boolean;
  intervalMinutes: number;
  title: string;
  body: string;
  icon?: string;
  sound: ReminderSound;
  // true keeps the desktop notification until the user closes it
  sticky: boolean;
  createdAt: number;
  updatedAt: number;
  lastFiredAt: number | null;
  fireCount: number;
  nextInMs: number;
  soundAvailable: boolean;
}

export interface ReminderList {
  items: Reminder[];
  sounds: Array<{ label: string; file: string }>;
  minIntervalMinutes: number;
}

export interface ReminderInput {
  name: string;
  enabled?: boolean;
  intervalMinutes?: number;
  title?: string;
  body?: string;
  icon?: string;
  sound?: ReminderSound;
  sticky?: boolean;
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
