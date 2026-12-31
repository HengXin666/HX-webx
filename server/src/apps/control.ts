/**
 * Launcher lifecycle: start, stop, restart, observe and adopt apps. Everything is derived from what
 * systemd reports for unit names, so a webx that crashed and came back sees exactly what is running.
 * Within one host boot webx never starts anything by itself; process restarts belong to systemd.
 * See .agents/notes/implemented/architecture/2027-01-01-launcher-units-own-processes.md
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic, type AppRegistry } from './registry.js';
import { specHash } from './spec.js';
import { transientUnit, type AppId, type Claims, type AppSpec, type AppState, type AppView, type AppsSnapshot, type HealthState, type LauncherEventType, type Origin, type UnitStatus } from './types.js';
import type { UnitDriver } from './units.js';

export const HEALTH_FAILS_TO_RESTART = 3;
export const HEALTH_GRACE_MS = 30_000;
export const HEALTH_COOLDOWN_MS = 60_000;
const SNAPSHOT_TTL_MS = 1_000;
const DEFER_AUTOSTART_MS = 10 * 60_000;

export type LauncherEvent = { level: 'info' | 'warn' | 'error'; type: LauncherEventType; message: string; app?: string };

export interface AppControlDeps {
  registry: AppRegistry;
  driver: UnitDriver;
  dataDir: string;
  onEvent?: (e: LauncherEvent) => void;
  /** Panel services with a live process and their unit; their hx-app-svc-* units are not orphans */
  services?: () => Claims['services'];
  probeHealth?: (url: string) => Promise<boolean>;
  now?: () => number;
}

export interface BootReport {
  newBoot: boolean;
  adopted: string[];
  started: string[];
  deferred: string[];
  failed: string[];
  orphans: string[];
}

interface HealthTrack {
  fails: number;
  state: HealthState;
  lastRestartAt: number;
}

const LIVE: ReadonlySet<string> = new Set(['active', 'reloading', 'activating', 'deactivating', 'refreshing']);

/** Desktop entry id of a unit the session started from the menu: app-<id>@<hex>.service or app-<id>-<n>.scope */
export function menuDesktopId(unit: string): string | null {
  const m = /^app-(.+?)(?:@[0-9a-f]+\.service|-\d+\.scope)$/.exec(unit);
  if (!m) return null;
  return m[1]!.replace(/\\x([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function isLive(s: UnitStatus): boolean {
  return LIVE.has(s.active);
}

export function stateOf(primary: UnitStatus | undefined, live: UnitStatus[]): AppState {
  const s = live[0];
  if (s) {
    if (s.active === 'activating') return s.sub === 'auto-restart' ? 'restarting' : 'starting';
    if (s.active === 'deactivating') return 'stopping';
    return 'running';
  }
  return primary?.active === 'failed' ? 'failed' : 'stopped';
}

async function defaultProbe(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3_000), redirect: 'manual' });
    return res.status < 500;
  } catch {
    return false;
  }
}

export class AppControl {
  private statuses = new Map<string, UnitStatus>();
  private cpu = new Map<string, { ns: number; at: number; pct: number | null }>();
  private healthOf = new Map<AppId, HealthTrack>();
  private adoptedAt = new Map<AppId, number>();
  private lastError = new Map<AppId, string>();
  private busy = new Map<AppId, AppState>();
  private deferred = new Map<AppId, number>();
  private systemd: { available: boolean; reason?: string } = { available: false, reason: '尚未探测' };
  private refreshedAt = 0;
  private booted = false;
  private inflight: Promise<void> | null = null;
  private readonly stateFile: string;
  private readonly now: () => number;

  constructor(private deps: AppControlDeps) {
    this.stateFile = join(deps.dataDir, 'launcher-state.json');
    this.now = deps.now ?? Date.now;
  }

  private emit(e: LauncherEvent): void {
    this.deps.onEvent?.(e);
  }

  private patterns(): string[] {
    const units = this.deps.registry.list().flatMap((s) => (s.runner.type === 'unit' ? [s.runner.unit] : []));
    return ['hx-app-*', 'app-*', ...new Set(units)];
  }

  /** One `systemctl show` for every unit the launcher cares about; concurrent callers share it */
  refresh(): Promise<void> {
    this.inflight ??= (async () => {
      try {
        if (!this.systemd.available) this.systemd = await this.deps.driver.probe();
        if (!this.systemd.available) return;
        const list = await this.deps.driver.show(this.patterns());
        const at = this.now();
        this.statuses = new Map(list.map((s) => [s.unit, s]));
        for (const s of list) {
          if (s.cpuNs === null || !isLive(s)) continue;
          const prev = this.cpu.get(s.unit);
          const pct = prev && at > prev.at && s.cpuNs >= prev.ns ? ((s.cpuNs - prev.ns) / ((at - prev.at) * 1e6)) * 100 : (prev?.pct ?? null);
          this.cpu.set(s.unit, { ns: s.cpuNs, at, pct });
        }
        for (const unit of this.cpu.keys()) if (!this.statuses.get(unit) || !isLive(this.statuses.get(unit)!)) this.cpu.delete(unit);
        this.refreshedAt = at;
      } catch (err) {
        this.systemd = { available: false, reason: (err as Error).message };
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  private primaryUnit(spec: AppSpec): string {
    return spec.runner.type === 'unit' ? spec.runner.unit : transientUnit(spec.id);
  }

  /** Live units that are this app, the launcher's own first */
  private instances(spec: AppSpec): { unit: UnitStatus; origin: Origin }[] {
    const out: { unit: UnitStatus; origin: Origin }[] = [];
    const primary = this.statuses.get(this.primaryUnit(spec));
    if (primary && isLive(primary)) out.push({ unit: primary, origin: spec.runner.type === 'unit' ? 'unit' : 'launcher' });
    if (spec.desktopId) {
      for (const s of this.statuses.values()) {
        if (isLive(s) && menuDesktopId(s.unit) === spec.desktopId) out.push({ unit: s, origin: 'menu' });
      }
    }
    return out;
  }

  view(spec: AppSpec): AppView {
    const primary = this.statuses.get(this.primaryUnit(spec));
    const inst = this.instances(spec);
    const live = inst.map((i) => i.unit);
    const first = live[0];
    const sum = (f: (s: UnitStatus) => number | null) => {
      const vals = live.map(f).filter((v): v is number => v !== null);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
    };
    const health = spec.health ? (this.healthOf.get(spec.id)?.state ?? 'unknown') : null;
    const stale = spec.runner.type === 'transient' && !!primary && isLive(primary) && primary.specHash !== null && primary.specHash !== specHash(spec);
    return {
      id: spec.id,
      title: spec.title,
      kind: spec.kind,
      runnerType: spec.runner.type,
      pinned: spec.pinned,
      autostart: spec.autostart,
      desktopId: spec.desktopId ?? null,
      url: spec.url ?? null,
      hasIcon: !!spec.icon,
      state: this.busy.get(spec.id) ?? stateOf(primary, live),
      origin: inst[0]?.origin ?? null,
      units: live.map((s) => s.unit),
      mainPid: first?.mainPid ?? null,
      since: first?.since ?? null,
      nRestarts: primary?.nRestarts ?? 0,
      memoryBytes: sum((s) => s.memoryBytes),
      cpuPercent: sum((s) => this.cpu.get(s.unit)?.pct ?? null),
      health,
      stale,
      adoptedAt: this.adoptedAt.get(spec.id) ?? null,
      lastError: this.lastError.get(spec.id) ?? null,
    };
  }

  async snapshot(): Promise<AppsSnapshot> {
    if (this.now() - this.refreshedAt > SNAPSHOT_TTL_MS) await this.refresh();
    const known = new Set([
      ...this.deps.registry.list().map((s) => transientUnit(s.id)),
      ...(this.deps.services?.() ?? []).flatMap((s) => (s.unit ? [s.unit] : [])),
    ]);
    const orphans = [...this.statuses.values()].filter((s) => s.unit.startsWith('hx-app-') && !known.has(s.unit) && isLive(s));
    return {
      systemd: this.systemd,
      apps: this.deps.registry.list().map((s) => this.view(s)),
      orphans,
      checkedAt: this.refreshedAt,
    };
  }

  /**
   * What this webx manages right now. scripts/redeploy.sh reads it from the old webx before a switch and
   * rolls back unless the new one claims every unit that still runs.
   * See .agents/notes/implemented/feature/2027-01-01-lossless-webx-upgrade.md
   */
  async claims(): Promise<Claims> {
    const snap = await this.snapshot();
    const services = this.deps.services?.() ?? [];
    const apps = snap.apps.filter((a) => a.units.length > 0).map((a) => ({ id: a.id, units: a.units }));
    const units = [...new Set([...apps.flatMap((a) => a.units), ...services.flatMap((s) => (s.unit ? [s.unit] : []))])].sort();
    return {
      systemd: snap.systemd,
      ready: this.booted,
      apps,
      services,
      orphans: snap.orphans.map((o) => o.unit).sort(),
      units,
      checkedAt: snap.checkedAt,
    };
  }

  private readBootId(): string | null {
    try {
      return existsSync(this.stateFile) ? ((JSON.parse(readFileSync(this.stateFile, 'utf-8')) as { bootId?: string }).bootId ?? null) : null;
    } catch {
      return null;
    }
  }

  /**
   * Adoption on webx start. Live units are adopted untouched. Autostart runs only when the host booted
   * since the last webx run, so a webx restart never starts, stops or restarts anything
   */
  async boot(): Promise<BootReport> {
    const report: BootReport = { newBoot: false, adopted: [], started: [], deferred: [], failed: [], orphans: [] };
    await this.refresh();
    if (!this.systemd.available) {
      this.booted = true;
      this.emit({ level: 'warn', type: 'launcher.unavailable', message: `systemd --user 不可用, 启动器只读: ${this.systemd.reason ?? ''}` });
      return report;
    }
    const bootId = this.deps.driver.bootId();
    report.newBoot = this.readBootId() !== bootId;
    for (const spec of this.deps.registry.list()) {
      if (this.instances(spec).length > 0) {
        this.adoptedAt.set(spec.id, this.now());
        report.adopted.push(spec.id);
      } else if (report.newBoot && spec.autostart) {
        this.deferred.set(spec.id, this.now() + DEFER_AUTOSTART_MS);
      }
    }
    await this.runDeferred(report);
    report.orphans = (await this.snapshot()).orphans.map((s) => s.unit);
    writeAtomic(this.stateFile, `${JSON.stringify({ bootId, bootedAt: this.now() })}\n`);
    this.booted = true;
    this.emit({
      level: report.failed.length ? 'warn' : 'info',
      type: 'launcher.boot',
      message: `启动器接管 ${report.adopted.length} 个, 开机自启 ${report.started.length} 个, 等图形会话 ${report.deferred.length} 个, 失败 ${report.failed.length} 个, 孤儿 ${report.orphans.length} 个`,
    });
    return report;
  }

  /** Desktop autostarts wait for graphical-session.target, so an app never starts without a display */
  private async runDeferred(report?: BootReport): Promise<void> {
    if (this.deferred.size === 0) return;
    let graphical: boolean | null = null;
    for (const [id, until] of [...this.deferred]) {
      const spec = this.deps.registry.get(id);
      if (!spec || this.instances(spec).length > 0) {
        this.deferred.delete(id);
        continue;
      }
      if (spec.kind === 'desktop') {
        graphical ??= (await this.deps.driver.show(['graphical-session.target']))[0]?.active === 'active';
        if (!graphical && this.now() < until) {
          report?.deferred.push(id);
          continue;
        }
      }
      this.deferred.delete(id);
      try {
        await this.launch(spec);
        report?.started.push(id);
      } catch (err) {
        report?.failed.push(id);
        this.emit({ level: 'error', type: 'launcher.autostart_failed', app: id, message: `${spec.title} 开机自启失败: ${(err as Error).message}` });
      }
    }
  }

  private async launch(spec: AppSpec): Promise<void> {
    const { driver } = this.deps;
    if (spec.runner.type === 'unit') {
      await driver.start(spec.runner.unit);
      return;
    }
    const unit = transientUnit(spec.id);
    await driver.resetFailed(unit);
    await driver.startTransient({
      unit,
      description: spec.title,
      exec: spec.runner.exec,
      workdir: spec.runner.workdir,
      env: spec.runner.env,
      restart: spec.runner.restart,
      restartSec: spec.runner.restartSec,
      syslogId: `hx-app-${spec.id}`,
      specHash: specHash(spec),
    });
  }

  private spec(id: AppId): AppSpec {
    const spec = this.deps.registry.get(id);
    if (!spec) throw new LauncherError(404, `没有这个 APP: ${id}`);
    if (!this.systemd.available) throw new LauncherError(503, `systemd --user 不可用: ${this.systemd.reason ?? ''}`);
    return spec;
  }

  private async act(id: AppId, during: AppState, fn: (spec: AppSpec) => Promise<void>): Promise<AppView> {
    const spec = this.spec(id);
    if (this.busy.has(id)) throw new LauncherError(409, `${spec.title} 正在${this.busy.get(id) === 'stopping' ? '停止' : '启动'}, 稍候`);
    this.busy.set(id, during);
    try {
      await this.refresh();
      await fn(spec);
      this.lastError.delete(id);
    } catch (err) {
      const msg = (err as Error).message;
      this.lastError.set(id, msg);
      this.emit({ level: 'error', type: 'launcher.action_failed', app: id, message: `${spec.title}: ${msg}` });
      throw err instanceof LauncherError ? err : new LauncherError(502, msg);
    } finally {
      this.busy.delete(id);
      this.deferred.delete(id);
      await this.refresh();
    }
    return this.view(spec);
  }

  /** Idempotent: an app that already runs, from the launcher or the menu, is left as it is */
  start(id: AppId): Promise<AppView> {
    return this.act(id, 'starting', async (spec) => {
      if (this.instances(spec).length > 0) return;
      await this.launch(spec);
      this.emit({ level: 'info', type: 'launcher.started', app: id, message: `已启动 ${spec.title}` });
    });
  }

  stop(id: AppId): Promise<AppView> {
    return this.act(id, 'stopping', async (spec) => {
      const units = this.instances(spec).map((i) => i.unit.unit);
      await this.deps.driver.stop(units);
      if (spec.runner.type === 'transient') await this.deps.driver.resetFailed(transientUnit(spec.id));
      if (units.length) this.emit({ level: 'info', type: 'launcher.stopped', app: id, message: `已停止 ${spec.title}` });
    });
  }

  /** A stale transient unit is recreated so the edited spec takes effect; a menu instance is replaced by the launcher's own */
  restart(id: AppId): Promise<AppView> {
    return this.act(id, 'restarting', async (spec) => {
      const v = this.view(spec);
      const primary = this.statuses.get(this.primaryUnit(spec));
      const others = this.instances(spec).filter((i) => i.origin === 'menu').map((i) => i.unit.unit);
      if (others.length) await this.deps.driver.stop(others);
      if (spec.runner.type === 'unit') await this.deps.driver.restart(spec.runner.unit);
      else if (v.stale || !primary || !isLive(primary)) {
        if (primary && isLive(primary)) await this.deps.driver.stop([primary.unit]);
        await this.launch(spec);
      } else await this.deps.driver.restart(primary.unit);
      this.emit({ level: 'info', type: 'launcher.restarted', app: id, message: `已重启 ${spec.title}` });
    });
  }

  async logs(id: AppId, lines: number): Promise<{ units: string[]; lines: string[] }> {
    const spec = this.spec(id);
    const units = [...new Set([this.primaryUnit(spec), ...this.instances(spec).map((i) => i.unit.unit)])];
    return { units, lines: await this.deps.driver.journal(units, Math.min(Math.max(lines, 1), 2000)) };
  }

  /** Background pass: refresh, deferred autostarts, health supervision */
  async tick(): Promise<void> {
    await this.refresh();
    if (!this.systemd.available) return;
    await this.runDeferred();
    const probe = this.deps.probeHealth ?? defaultProbe;
    await Promise.all(
      this.deps.registry.list().map(async (spec) => {
        if (!spec.health || this.busy.has(spec.id)) return;
        const v = this.view(spec);
        const track = this.healthOf.get(spec.id) ?? { fails: 0, state: 'unknown' as HealthState, lastRestartAt: 0 };
        if (v.state !== 'running' || (v.since !== null && this.now() - v.since < HEALTH_GRACE_MS)) {
          this.healthOf.set(spec.id, { ...track, fails: 0, state: 'unknown' });
          return;
        }
        const ok = await probe(spec.health.url);
        track.fails = ok ? 0 : track.fails + 1;
        track.state = ok ? 'ok' : 'bad';
        this.healthOf.set(spec.id, track);
        if (track.fails >= HEALTH_FAILS_TO_RESTART && this.now() - track.lastRestartAt >= HEALTH_COOLDOWN_MS) {
          track.lastRestartAt = this.now();
          track.fails = 0;
          this.emit({ level: 'warn', type: 'launcher.health_restart', app: spec.id, message: `${spec.title} 连续 ${HEALTH_FAILS_TO_RESTART} 次健康检查失败, 重启` });
          await this.restart(spec.id).catch(() => undefined);
        }
      }),
    );
  }
}

export class LauncherError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LauncherError';
  }
}
