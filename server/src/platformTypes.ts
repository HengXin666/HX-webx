// Wire and on-disk shapes of the server platform features; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { OpsEvent, OpsEventLevel } from './events.js';
import type { AutostartMode, GroupActionItem, RegisteredService, RunView } from './types.js';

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

export type AutostartItemKind = 'group' | 'service';

export interface AutostartPlanItem {
  kind: AutostartItemKind;
  name: string;
  /** Wait this long before the item starts */
  delayMs: number;
  /** Hold later items until every member answers its health check */
  waitReady: boolean;
  /** Upper bound for waitReady */
  readyTimeoutMs: number;
}

/** data/autostart-plan.json */
export interface AutostartPlan {
  version: 1;
  items: AutostartPlanItem[];
}

export type BootItemResult = 'started' | 'skipped' | 'failed' | 'partial' | 'not_ready' | 'missing';

export interface BootReportItem {
  kind: AutostartItemKind;
  name: string;
  result: BootItemResult;
  startedAt: number;
  durationMs: number;
  delayMs: number;
  /** null when waitReady is off */
  ready: boolean | null;
  message: string;
  members: GroupActionItem[];
}

/** One line of data/ops/boots.jsonl */
export interface BootReport {
  at: number;
  trigger: 'boot' | 'manual';
  ok: boolean;
  durationMs: number;
  note: string;
  items: BootReportItem[];
}

export interface BootReportSummary {
  at: number;
  trigger: 'boot' | 'manual';
  ok: boolean;
  durationMs: number;
  note: string;
}

/** GET /api/autostart/host */
export interface HostAutostartStatus {
  inContainer: boolean;
  /** systemctl is-enabled docker on the host, or unknown when it cannot be read */
  docker: { enabled: 'enabled' | 'disabled' | 'unknown'; detail: string };
  container: { name: string; restartPolicy: string | null; detail: string };
  /** HX_WEBX_AUTOSTART is not false */
  panelAutostart: boolean;
  /** The panel will come back after reboot and run the plan */
  ready: boolean;
  hints: string[];
  checkedAt: number;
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
  autostart: boolean;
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
  autostartMode: AutostartMode;
  autostartDetail: string;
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
  autostart: { enabled: boolean; planItems: number; lastBoot: BootReportSummary | null };
}
