// Turns GET /api/apps into what the launcher tiles draw; unit states come straight from systemd's ActiveState
import type { AppState, AppsSnapshot, AppsWire, AppView, AppWire } from '../appTypes';
import { cpuPercent } from '../domain/cpu';

const ACTIVE: Record<string, AppState> = {
  active: 'running',
  activating: 'starting',
  reloading: 'restarting',
  deactivating: 'stopping',
  failed: 'failed',
};

function lastError(a: AppWire): string | null {
  const st = a.status;
  if (!st) return null;
  if (st.breaker.phase === 'disabled') return '连续崩溃, 看护已停用';
  if (st.active === 'failed') return `unit 失败 (${st.sub}, 退出码 ${st.exitStatus})`;
  return null;
}

export function appView(a: AppWire, at = Date.now()): AppView {
  const st = a.status;
  const state = (st && ACTIVE[st.active]) ?? 'stopped';
  const since = st?.since && state !== 'stopped' && state !== 'failed' ? Date.parse(st.since) : NaN;
  return {
    id: a.id,
    title: a.title,
    kind: a.kind,
    runnerType: a.runner.type,
    pinned: a.pinned,
    autostart: a.autostart,
    desktopId: a.desktopId ?? null,
    url: a.url ?? null,
    state,
    origin: a.runner.type === 'unit' ? 'unit' : 'launcher',
    units: st?.unit ? [st.unit] : [],
    mainPid: st?.mainPid ? st.mainPid : null,
    since: Number.isFinite(since) ? since : null,
    nRestarts: st?.nRestarts ?? 0,
    memoryBytes: st?.memoryBytes ?? null,
    cpuPercent: cpuPercent(`app:${a.id}`, st?.cpuNanos, at),
    health: null,
    stale: st?.stale === true,
    lastError: lastError(a),
    managed: a.managed ?? null,
  };
}

export function appsSnapshot(w: AppsWire): AppsSnapshot {
  const at = Date.now();
  return {
    systemd: { available: w.units, reason: w.unitsReason || undefined },
    manager: { available: w.manager === true, reason: w.managerReason || undefined },
    apps: w.apps.map((a) => appView(a, at)),
  };
}
