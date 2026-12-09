// Wire and on-disk shapes of the server platform features; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { OpsEventLevel } from './events.js';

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
