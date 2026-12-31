// Unit runs follow systemd: a restart moves the record to the new MainPID, a failed unit becomes a crash (or a stop at
// boot), a unit mid-restart is left alone, and runtime.reconcile no longer judges unit runs by their old pid
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeStore } from '../dist/runtime.js';
import { syncUnitRuns } from '../dist/serviceUnits.js';

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name, extra); } };
const dir = mkdtempSync(join(tmpdir(), 'hx-webx-units-'));
const DEAD = 2 ** 22 + 12345; // above pid_max on a default kernel, so never alive
const status = (unit, active, sub, mainPid, extra = {}) => ({ unit, loaded: true, active, sub, mainPid, nRestarts: 1, memoryBytes: null, cpuNs: null, since: 5000, result: 'success', specHash: null, controlGroup: null, ...extra });
const driver = (list) => ({ show: async (names) => list.filter((s) => names.includes(s.unit)) });
const run = (unit, extra = {}) => ({ pid: DEAD, pgid: DEAD, startedAt: 1, logFile: '/dev/null', command: 'x', mode: 'host', state: 'running', unit, ...extra });

try {
  const rt = new RuntimeStore(dir);
  rt.set('moved', run('hx-app-svc-moved.service'));
  rt.set('cycling', run('hx-app-svc-cycling.service'));
  rt.set('gaveup', run('hx-app-svc-gaveup.service'));
  rt.set('gone', run('hx-app-svc-gone.service'));
  rt.set('same', run('hx-app-svc-same.service', { pid: process.pid, pgid: process.pid }));
  rt.set('stopping', run('hx-app-svc-stopping.service', { stopRequested: true }));
  rt.set('scope', { ...run(undefined), unit: undefined });

  t('reconcile leaves unit runs to systemd, still stops a dead scope run', (() => {
    const changed = rt.reconcile(1);
    return changed.length === 1 && changed[0] === 'scope' && rt.get('moved').state === 'running';
  })());

  const units = [
    status('hx-app-svc-moved.service', 'active', 'running', process.pid, { nRestarts: 2 }),
    status('hx-app-svc-cycling.service', 'activating', 'auto-restart', null),
    status('hx-app-svc-gaveup.service', 'failed', 'failed', null, { result: 'exit-code', nRestarts: 5 }),
    { ...status('hx-app-svc-gone.service', 'inactive', 'dead', null), loaded: false },
    status('hx-app-svc-same.service', 'active', 'running', process.pid),
  ];
  const tick = await syncUnitRuns(rt, driver(units), false, 9000);
  const moved = rt.get('moved');
  t('a restart by systemd moves the record to the new MainPID', tick.get('moved')?.kind === 'restarted' && moved.pid === process.pid && moved.pgid === process.pid && moved.state === 'running');
  t('the restart reports the old pid and the restart count', tick.get('moved').prevPid === DEAD && tick.get('moved').nRestarts === 2);
  t('the run restarts its stability clock at the unit\'s start time', moved.startedAt === 5000);
  t('a unit between crash and restart is reported as restarting and left as it is', tick.get('cycling')?.kind === 'restarting' && rt.get('cycling').state === 'running');
  t('a failed unit (start limit) turns the run into a crash for the supervisor', tick.get('gaveup')?.kind === 'gave-up' && rt.get('gaveup').state === 'failed' && rt.get('gaveup').exitAt === 9000);
  t('outside boot, a gone unit is left to the pid check', !tick.has('gone') && rt.get('gone').state === 'running');
  t('an unchanged pid is no news', !tick.has('same'));
  t('a run the user is stopping is never touched', !tick.has('stopping'));

  const again = await syncUnitRuns(rt, driver(units), false, 9500);
  t('a failed run is reported once, not every tick', !again.has('gaveup') && rt.get('gaveup').exitAt === 9000);

  // Boot: webx comes back after systemd gave up, or after the host rebooted
  const rt2 = new RuntimeStore(mkdtempSync(join(dir, 'b-')));
  rt2.set('gaveup', run('hx-app-svc-gaveup.service'));
  rt2.set('gone', run('hx-app-svc-gone.service'));
  rt2.set('moved', run('hx-app-svc-moved.service'));
  const boot = await syncUnitRuns(rt2, driver(units), true, 7000);
  t('at boot a failed unit is reported but stopped, not a crash to answer', boot.get('gaveup')?.kind === 'gave-up' && rt2.get('gaveup').state === 'stopped');
  t('at boot a gone unit with a dead pid is stopped, as reconcile does', rt2.get('gone').state === 'stopped' && rt2.get('gone').pid === null);
  t('at boot a unit systemd restarted while webx was down is adopted at its new pid', boot.get('moved')?.kind === 'restarted' && rt2.get('moved').pid === process.pid);
} catch (err) {
  fail++;
  console.log('  FAIL', err.stack);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
