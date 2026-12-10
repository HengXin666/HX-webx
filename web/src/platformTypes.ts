// Wire types of the snapshot, notification, autostart plan and redeploy endpoints, a front-end copy of server/src/platformTypes.ts
import type { AutostartMode, GroupActionItem, OpsEvent, OpsEventLevel, RegisteredService, RunView } from './types';

export interface DeployFields {
  env?: Record<string, string>;
  preStart?: string;
  stopTimeoutMs?: number;
  readyTimeoutMs?: number;
}

// PUT form: omitted keeps the stored value, null clears it
export type DeployFieldsInput = { [K in keyof DeployFields]?: DeployFields[K] | null };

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

// A snapshot row leaves out the fields that change on every read, so an unchanged system keeps its ETag
export type RunCore = Omit<RunView, 'recentLog' | 'uptimeSec'>;

export type SnapshotService = RegisteredService & {
  online: boolean;
  failCount: number;
  groups: string[];
  run: RunCore;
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

export interface WatchdogSummary {
  enabled: boolean;
  intervalMs: number;
  watched: number;
  armed: number;
  restarting: number;
  circuitOpen: number;
  disabled: number;
  totalAutoRestarts: number;
}

export interface NotifySummary {
  unread: number;
  lastReadAt: number;
  quietNow: boolean;
}

export interface BootReportSummary {
  at: number;
  trigger: 'boot' | 'manual';
  ok: boolean;
  durationMs: number;
  note: string;
}

export interface AutostartSummary {
  enabled: boolean;
  planItems: number;
  lastBoot: BootReportSummary | null;
}

export interface Snapshot {
  version: 1;
  server: SnapshotServer;
  services: SnapshotService[];
  groups: SnapshotGroup[];
  attention: { failed: number; degraded: number; offline: number; circuitOpen: number; autoDisabled: number; total: number };
  watchdog: WatchdogSummary;
  notifications: NotifySummary;
  autostart: AutostartSummary;
}

export type NotifyLevel = OpsEventLevel;
export type WebhookMethod = 'POST' | 'PUT' | 'GET';

export interface DesktopChannel {
  id: 'desktop';
  type: 'desktop';
  name: string;
  enabled: boolean;
}

// As GET returns it: the url is only shown masked and every header value is ***
export interface MaskedWebhookChannel {
  id: string;
  type: 'webhook';
  name: string;
  enabled: boolean;
  urlMasked: string;
  method: WebhookMethod;
  headers: Record<string, string>;
  bodyTemplate?: string;
}

export type MaskedChannel = DesktopChannel | MaskedWebhookChannel;

// As PUT takes it: url omitted keeps the stored one, a header value of *** keeps the stored value
export interface WebhookChannelInput {
  id: string;
  type: 'webhook';
  name: string;
  enabled: boolean;
  url?: string;
  method: WebhookMethod;
  headers: Record<string, string>;
  bodyTemplate?: string;
}

export type ChannelInput = DesktopChannel | WebhookChannelInput;

export interface RouteRule {
  kinds: string[];
  minLevel: NotifyLevel;
  channels: string[];
}

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string;
  allowErrors: boolean;
}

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

export interface NotifyCenterView {
  lastReadAt: number;
  unread: number;
  items: OpsEvent[];
}

export type AutostartItemKind = 'group' | 'service';

export interface AutostartPlanItem {
  kind: AutostartItemKind;
  name: string;
  delayMs: number;
  waitReady: boolean;
  readyTimeoutMs: number;
}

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
  ready: boolean | null;
  message: string;
  members: GroupActionItem[];
}

export interface BootReport extends BootReportSummary {
  items: BootReportItem[];
}

export interface HostAutostartStatus {
  inContainer: boolean;
  docker: { enabled: 'enabled' | 'disabled' | 'unknown'; detail: string };
  container: { name: string; restartPolicy: string | null; detail: string };
  panelAutostart: boolean;
  ready: boolean;
  hints: string[];
  checkedAt: number;
}
