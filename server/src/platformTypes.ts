// Wire and on-disk shapes of the server platform features; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { OpsEvent, OpsEventLevel } from './events.js';
import type { RegisteredService, RunView } from './types.js';

/** Optional deploy fields on a registry entry; absent means the built-in default */
export interface DeployFields {
  /** Extra environment for preStart and the service; PORT and HX_WEBX_SERVICE are still set */
  env?: Record<string, string>;
  /** Shell command run in workdir before every start; a non-zero exit aborts the start */
  preStart?: string;
  /** SIGTERM grace before SIGKILL on stop, and the post-signal check on kill */
  stopTimeoutMs?: number;
  /** How long start waits for the port to answer */
  readyTimeoutMs?: number;
  /** Ports the service binds besides `port`; start refuses while a foreign process holds any of them */
  ports?: number[];
  /** Shell command run in workdir when a release fails, before the previous command is started again */
  rollbackCommand?: string;
}

/** Request form: omitted keeps the stored value, null clears it */
export type DeployFieldsInput = { [K in keyof DeployFields]?: DeployFields[K] | null };

/** Response of POST /api/services/:name/redeploy */
export interface RedeployStep {
  step: 'pull' | 'preStart' | 'stop' | 'start';
  ok: boolean;
  durationMs: number;
  message: string;
}

export interface RedeployResult {
  name: string;
  ok: boolean;
  steps: RedeployStep[];
  commit: string | null;
  online: boolean;
}

/** Body of POST /api/services/:name/release */
export interface ReleaseRequest {
  /** New startCommand; omitted keeps the registered one */
  command?: string;
  /** Run in workdir with the new env while the live process still serves, such as a build; a failure touches nothing */
  prepare?: string;
  /** Run in workdir with the new env after the live process exited and before the new one starts, such as a backup and a migration */
  preStart?: string;
  canary?: CanarySpec;
  /** Overlay on the registered env; null removes a key. Persisted only when the release succeeds */
  env?: Record<string, string | null>;
  /** Overrides the registered rollbackCommand for this release */
  rollbackCommand?: string;
  /** SIGTERM grace for the live process before SIGKILL */
  stopTimeoutMs?: number;
  /** How long the new process gets to answer its health check */
  readyTimeoutMs?: number;
  /** How long the new process must stay up and healthy after it first answered */
  settleMs?: number;
}

export interface CanarySpec {
  /** Defaults to the release command; {port} is replaced with the canary port */
  command?: string;
  /** Extra env on top of the release env; PORT is set to the canary port and {port} in values is replaced */
  env?: Record<string, string>;
  /** May contain {port}; defaults to http://127.0.0.1:{port}<healthPath> */
  healthUrl?: string;
  timeoutMs?: number;
  /** Fixed canary port; omitted picks a free one */
  port?: number;
}

export type ReleaseStepName = 'prepare' | 'preStart' | 'canary' | 'stop' | 'start' | 'settle' | 'persist' | 'rollback' | 'restore';

export interface ReleaseStep {
  step: ReleaseStepName;
  ok: boolean;
  durationMs: number;
  message: string;
}

export interface ReleaseResult {
  name: string;
  ok: boolean;
  /** Step that failed, when one did */
  failedStep: ReleaseStepName | null;
  /** After a failure: the previous version is serving, untouched or restarted */
  previousRunning: boolean;
  steps: ReleaseStep[];
  pid: number | null;
  canaryPort: number | null;
}

export type NotifyLevel = OpsEventLevel;

/** What a caller asks the hub to deliver */
export interface NotifyAlert {
  kind: string;
  level: NotifyLevel;
  title: string;
  body: string;
  service?: string;
  /** Dedupe key; the same tag within the dedupe window is sent once */
  tag: string;
}

export interface DesktopChannel {
  id: 'desktop';
  type: 'desktop';
  name: string;
  enabled: boolean;
}

export type WebhookMethod = 'POST' | 'PUT' | 'GET';

export interface WebhookChannel {
  id: string;
  type: 'webhook';
  name: string;
  enabled: boolean;
  /** May carry {{placeholders}}, URL-encoded on send */
  url: string;
  method: WebhookMethod;
  headers: Record<string, string>;
  /** JSON text with {{title}} {{body}} {{level}} {{kind}} {{service}} {{at}} {{host}}; empty means a default JSON body */
  bodyTemplate?: string;
}

export type NotifyChannel = DesktopChannel | WebhookChannel;

/** Webhook as returned by GET: url and header values are masked */
export type MaskedWebhookChannel = Omit<WebhookChannel, 'url'> & { urlMasked: string };
export type MaskedChannel = DesktopChannel | MaskedWebhookChannel;

export interface RouteRule {
  /** Alert kinds: '*', an exact kind, or a prefix ending in '.*' */
  kinds: string[];
  minLevel: NotifyLevel;
  channels: string[];
}

export interface QuietHours {
  enabled: boolean;
  /** HH:MM in timezone; start after end means the window crosses midnight */
  start: string;
  end: string;
  /** IANA zone */
  timezone: string;
  /** Let error-level alerts through during quiet hours */
  allowErrors: boolean;
}

/** data/notify.json */
export interface NotifyConfig {
  version: 1;
  channels: NotifyChannel[];
  rules: RouteRule[];
  quietHours: QuietHours;
  center: { lastReadAt: number };
}

/** GET /api/notify/config */
export interface NotifyConfigView {
  channels: MaskedChannel[];
  rules: RouteRule[];
  quietHours: QuietHours;
  quietNow: boolean;
  desktop: { available: boolean; reason?: string; source?: string };
}

export interface ChannelSendResult {
  channel: string;
  ok: boolean;
  reason?: string;
  rateLimited?: boolean;
  deduped?: boolean;
  status?: number;
}

/** GET /api/notify/center */
export interface NotifyCenterView {
  lastReadAt: number;
  unread: number;
  items: OpsEvent[];
}

/** One service row of the snapshot; volatile fields are left out so the ETag only moves on real change */
export type SnapshotService = RegisteredService & {
  online: boolean;
  failCount: number;
  groups: string[];
  run: Omit<RunView, 'recentLog' | 'uptimeSec'>;
};

export interface SnapshotGroup {
  name: string;
  title?: string;
  order: number;
  members: string[];
  total: number;
  onlineCount: number;
  runningCount: number;
  healthy: boolean;
  empty: boolean;
}

export interface SnapshotAttention {
  /** Managed runs in failed state */
  failed: number;
  /** Managed runs whose process lives but whose health check fails */
  degraded: number;
  /** Registered services that are neither online nor deliberately stopped */
  offline: number;
  circuitOpen: number;
  autoDisabled: number;
  total: number;
}

export interface SnapshotServer {
  name: string;
  version: string;
  pid: number;
  startedAt: number;
  bootedAt: number;
  execMode: string;
  execDetail: string;
  killEnabled: boolean;
  launchEnabled: boolean;
  serviceCount: number;
  groupCount: number;
}

/** GET /api/snapshot */
export interface Snapshot {
  version: 1;
  server: SnapshotServer;
  services: SnapshotService[];
  groups: SnapshotGroup[];
  attention: SnapshotAttention;
  watchdog: {
    enabled: boolean;
    intervalMs: number;
    watched: number;
    armed: number;
    restarting: number;
    circuitOpen: number;
    disabled: number;
    totalAutoRestarts: number;
  };
  notifications: { unread: number; lastReadAt: number; quietNow: boolean };
}
