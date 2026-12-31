import { createHash } from 'node:crypto';

// Launcher data shapes: what an app is (AppSpec), what systemd says about it (UnitStatus), what the panel shows (AppView)

/** Lowercase slug; the transient unit is hx-app-<id>.service */
export type AppId = string & { readonly __brand: 'AppId' };

export const APP_ID_RE = /^[a-z0-9][a-z0-9.-]{0,62}$/;

export function parseAppId(raw: unknown): AppId | null {
  return typeof raw === 'string' && APP_ID_RE.test(raw) ? (raw as AppId) : null;
}

export type RestartPolicy = 'no' | 'on-failure' | 'always';

/**
 * transient: webx creates hx-app-<id>.service with systemd-run, systemd restarts it per restart.
 * unit: an installed user unit; webx only starts, stops and observes it, never edits it
 */
export type Runner =
  | {
      type: 'transient';
      exec: string[];
      workdir?: string;
      env?: Record<string, string>;
      restart: RestartPolicy;
      restartSec: number;
    }
  | { type: 'unit'; unit: string };

export type AppKind = 'service' | 'desktop';

export interface AppSpec {
  id: AppId;
  title: string;
  kind: AppKind;
  runner: Runner;
  /** Desktop entry id (file name without .desktop); its menu-launched app-<id>@*.service instances count as running */
  desktopId?: string;
  /** Absolute icon file on the host, or an http(s) URL */
  icon?: string;
  /** Open target of a service */
  url?: string;
  /** Probed while running; failures past the threshold restart the unit */
  health?: { url: string };
  pinned: boolean;
  /** Started when the host has booted since webx last ran; never within the same boot */
  autostart: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ActiveState = 'active' | 'reloading' | 'inactive' | 'failed' | 'activating' | 'deactivating' | 'maintenance' | 'refreshing';

/** One unit as `systemctl --user show` reports it */
export interface UnitStatus {
  unit: string;
  loaded: boolean;
  active: ActiveState;
  sub: string;
  mainPid: number | null;
  nRestarts: number;
  memoryBytes: number | null;
  cpuNs: number | null;
  /** ms epoch of the last entry into active */
  since: number | null;
  result: string;
  /** HX_APP_SPEC from the unit's environment: the spec hash a transient unit was created with */
  specHash: string | null;
  controlGroup: string | null;
}

export type AppState = 'running' | 'starting' | 'stopping' | 'restarting' | 'stopped' | 'failed';

/** Who started the instance that is running now */
export type Origin = 'launcher' | 'unit' | 'menu' | 'legacy';

export type HealthState = 'ok' | 'bad' | 'unknown';

export interface AppView {
  id: AppId;
  title: string;
  kind: AppKind;
  runnerType: Runner['type'];
  pinned: boolean;
  autostart: boolean;
  desktopId: string | null;
  url: string | null;
  hasIcon: boolean;
  state: AppState;
  origin: Origin | null;
  units: string[];
  mainPid: number | null;
  since: number | null;
  nRestarts: number;
  memoryBytes: number | null;
  /** Percent of one core over the last two reads */
  cpuPercent: number | null;
  health: HealthState | null;
  /** The running transient unit was created from an older spec; restart applies the edit */
  stale: boolean;
  adoptedAt: number | null;
  lastError: string | null;
}

export interface AppsSnapshot {
  systemd: { available: boolean; reason?: string };
  apps: AppView[];
  /** hx-app-* units with no spec; listed so nothing runs unseen, never stopped by webx on its own */
  orphans: UnitStatus[];
  checkedAt: number;
}

export function transientUnit(id: AppId): string {
  return `hx-app-${id}.service`;
}

/**
 * Unit of a panel service (data/registry.json) started since the launcher landed: hx-app-svc-<slug>.service.
 * A name that is not already a clean slug gets a hash suffix, so two names never share a unit
 */
export function serviceUnit(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 50) || 'x';
  const suffix = slug === name ? '' : `-${createHash('sha256').update(name).digest('hex').slice(0, 6)}`;
  return `hx-app-svc-${slug}${suffix}.service`;
}

/** Units the running webx manages; the redeploy gate requires the next webx to claim the same ones */
export interface Claims {
  systemd: { available: boolean; reason?: string };
  /** The launcher finished adopting at boot; before that apps may look stopped */
  ready: boolean;
  apps: { id: AppId; units: string[] }[];
  /** Panel services with a live process: unit is hx-app-svc-*.service, or the hxwebx-*.scope of a run started before it */
  services: { name: string; unit: string | null; pid: number | null }[];
  orphans: string[];
  /** Every unit in apps and services, sorted */
  units: string[];
  checkedAt: number;
}

export type LauncherEventType =
  | 'launcher.boot'
  | 'launcher.unavailable'
  | 'launcher.started'
  | 'launcher.stopped'
  | 'launcher.restarted'
  | 'launcher.action_failed'
  | 'launcher.autostart_failed'
  | 'launcher.health_restart';
