/**
 * Follows systemd for panel services that run in hx-app-svc-*.service. systemd restarts a crashed one
 * (Restart=on-failure), with or without webx; this moves the managed record to the new MainPID, and marks
 * the run failed once systemd gives up, so the watchdog's circuit breaker takes over from there.
 * See .agents/notes/implemented/feature/2027-01-01-service-restarts-by-systemd.md
 */
import type { UnitDriver } from './apps/units.js';
import type { UnitStatus } from './apps/types.js';
import { isProcessAlive } from './processUtils.js';
import type { RuntimeStore } from './runtime.js';

export type UnitSync =
  /** systemd is between a crash and the restart, or stopping it: nobody else acts */
  | { kind: 'restarting' }
  | { kind: 'restarted'; pid: number; prevPid: number | null; nRestarts: number }
  /** Start limit hit: the unit is failed and the run is now a crash for the supervisor */
  | { kind: 'gave-up'; result: string; nRestarts: number };

/**
 * One pass over every running unit run. On the first pass after webx starts (boot), a run whose unit is
 * gone or failed and whose pid is dead is stopped, as runtime.reconcile does for runs without a unit
 */
export async function syncUnitRuns(runtime: RuntimeStore, driver: UnitDriver, boot: boolean, now = Date.now()): Promise<Map<string, UnitSync>> {
  const out = new Map<string, UnitSync>();
  const runs = runtime.list().filter(([, r]) => r.unit && (r.state === 'running' || (boot && r.state === 'failed')) && !r.stopRequested);
  if (runs.length === 0) return out;
  const byUnit = new Map<string, UnitStatus>((await driver.show(runs.map(([, r]) => r.unit!))).map((s) => [s.unit, s]));
  for (const [name, run] of runs) {
    const st = byUnit.get(run.unit!);
    const active = st?.loaded ? st.active : 'inactive';
    if (active === 'activating' || active === 'deactivating' || active === 'reloading') {
      out.set(name, { kind: 'restarting' });
    } else if (active === 'failed') {
      // Found at boot it is not a crash to answer, as with runtime.reconcile; pinned ones come back by the boot pass
      if (run.state !== 'running') continue;
      runtime.patch(name, { state: boot ? 'stopped' : 'failed', pid: null, pgid: null, exitAt: now, daemonized: false });
      out.set(name, { kind: 'gave-up', result: st!.result, nRestarts: st!.nRestarts });
    } else if (active === 'active' && st!.mainPid !== null && st!.mainPid > 0 && st!.mainPid !== run.pid) {
      runtime.patch(name, { state: 'running', pid: st!.mainPid, pgid: st!.mainPid, startedAt: st!.since ?? now, daemonized: false, exitAt: undefined });
      out.set(name, { kind: 'restarted', pid: st!.mainPid, prevPid: run.pid, nRestarts: st!.nRestarts });
    } else if (boot && !run.daemonized && (run.pid === null || !isProcessAlive(run.pid))) {
      runtime.patch(name, { state: 'stopped', pid: null, pgid: null, exitAt: run.exitAt ?? now });
    }
  }
  return out;
}
