// Shared server types; web/src/types.ts keeps a front-end copy so the panel never imports server source
import type { DeployFields, DeployFieldsInput } from './platformTypes.js';

export * from './platformTypes.js';

/** One registry entry (data/registry.json) */
export interface RegisteredService extends DeployFields {
  /** Unique, lowercase letters, digits, dash and dot */
  name: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  /** Root path prefix such as /api */
  path?: string;
  healthPath?: string;
  description?: string;
  /** Absolute host path used as cwd when the panel starts the service */
  workdir?: string;
  /** Shell command run in workdir by start */
  startCommand?: string;
  /** Icon override; empty means auto discovery in favicon.ts */
  icon?: string;
  /** hx-pxy egress group (出口组) the service goes out through, declared at registration; shown on its card */
  egressGroup?: string;
  source: 'ai' | 'manual' | 'cli';
  createdAt: number;
  updatedAt: number;
  /** 0 means no expiry */
  ttlMs: number;
  /**
   * Kept running: started when the panel boots, restarted with endless backoff, never given up on.
   * The only switch that brings a service up without a user action, see .agents/notes/implemented/feature/2026-12-10-pinned-one-owner.md
   */
  pinned?: boolean;
}

export type RunState = 'running' | 'stopped' | 'failed' | 'degraded';

/** A process the panel started (data/runtime.json); processes started elsewhere are never recorded */
export interface ManagedRun {
  /** null when the command forked itself into the background and exited */
  pid: number | null;
  /** Process group, killed as a whole on stop */
  pgid: number | null;
  startedAt: number;
  logFile: string;
  command: string;
  mode: string;
  state: RunState;
  exitAt?: number;
  /** A user or API asked for the stop; the watchdog never brings it back */
  stopRequested?: boolean;
  /** The command exited but its port answers */
  daemonized?: boolean;
  /** Crash supervision state, see supervisor.ts */
  respawn?: RespawnState;
  /** Checked after start and on server boot; absent when never checked or the pid is gone */
  cgroup?: CgroupPlacement;
  /** systemd user unit that owns the process (hx-app-svc-*.service); absent for runs started into an hxwebx-*.scope */
  unit?: string;
}

/** trapped: still in the panel's cgroup, so it dies when the panel container stops. See cgroup.ts */
export type CgroupPlacement =
  | { status: 'escaped' | 'trapped'; path: string; checkedAt: number }
  | { status: 'unknown'; reason: string; checkedAt: number };

/** Crash supervision state, persisted with the run so a trip survives a server restart */
export interface RespawnState {
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt?: number;
  nextDelayMs: number;
  circuitOpenUntil?: number;
  circuitOpenCount: number;
  firstCircuitOpenAt?: number;
  crashTimes: number[];
  /** The watchdog saw this run alive; a run that was never seen alive is history, not a crash */
  seenRunning?: boolean;
  /** exitAt of the last exit already handled, so one exit counts once */
  lastHandledExitAt?: number;
  nextAttemptAt?: number;
  /** Set when the watchdog gave up; cleared by the next user start */
  disabledAt?: number;
  disabledReason?: string;
  note?: string;
}

/** Run state as the panel shows it; unmanaged means the panel never started this service */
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
  /** Where the pid sat at the last check; trapped means it dies with the panel */
  cgroup?: CgroupPlacement;
  /** systemd unit that owns the process; logs then come from journald */
  unit?: string;
}

export interface ServiceRuntime {
  name: string;
  online: boolean;
  lastCheckedAt: number | null;
  failCount: number;
  run: RunView;
}

/** groups is derived from the group store, never stored on the entry */
export type ServiceView = RegisteredService & ServiceRuntime & { groups: string[] };

export interface RegisterRequest extends DeployFieldsInput {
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
  /** hx-pxy 出口组名; omitted keeps the stored value, null or empty clears it */
  egressGroup?: string | null;
  source?: 'ai' | 'manual' | 'cli';
  ttlMs?: number;
  /** Omitted keeps the stored value */
  pinned?: boolean;
}

/** PUT /api/services/:name replaces the entry; name comes from the path */
export type UpdateServiceRequest = Omit<RegisterRequest, 'name'>;

export interface ProcessInfo {
  pid: number;
  command: string;
  args: string[];
  startedAt: number | null;
}

export interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface PortQueryResult {
  port: number;
  used: boolean;
  services: ServiceView[];
  processes: ProcessInfo[];
}

export interface KillResult {
  name: string;
  pid: number;
  command: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
}

/** online false with ok means the process lives but the port did not answer within the window */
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

export interface KillByPortResult {
  ok: boolean;
  message?: string;
  name: string;
  signal: 'SIGTERM' | 'SIGKILL';
  results: KillResult[];
  /** The managed record no longer claims a running process */
  released: boolean;
  unregistered?: boolean;
}

export interface LogResult {
  name: string;
  logFile: string | null;
  exists: boolean;
  size: number;
  truncated: boolean;
  content: string;
}

/** GET /api/info */
export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  groupCount: number;
  killEnabled: boolean;
  /** Start and stop share the KILL_ENABLED switch */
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
  /** Managed services still running inside the panel's cgroup */
  cgroupTrapped: string[];
  /** commit from HX_WEBX_GIT_SHA, baked in at image build; null when not built that way */
  build: { commit: string | null };
}

/** A named set of services started and stopped together (data/groups.json) */
export interface ServiceGroup {
  name: string;
  title?: string;
  description?: string;
  order: number;
  /** Start order */
  members: string[];
  source: 'ai' | 'manual' | 'cli';
  createdAt: number;
  updatedAt: number;
}

export interface GroupRequest {
  name: string;
  title?: string;
  description?: string;
  order?: number;
  members?: string[];
  source?: 'ai' | 'manual' | 'cli';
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
  /** Direct URL computed by the server, see web/src/directUrl.ts */
  url?: string;
  workdir?: string;
  startCommand?: string;
  respawn?: RespawnState;
}

export interface ServiceGroupView extends ServiceGroup {
  membersView: GroupMemberView[];
  total: number;
  onlineCount: number;
  runningCount: number;
  empty: boolean;
  healthy: boolean;
  canStartAll: boolean;
  canStopAll: boolean;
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
