// Launcher core against a fake systemd: adoption, idempotent actions, schema migration, health restarts
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppRegistry, APPS_SCHEMA_VERSION } from '../dist/apps/registry.js';
import { AppControl, menuDesktopId } from '../dist/apps/control.js';
import { parseShow, transientArgs } from '../dist/apps/units.js';
import { parseAppSpec, specHash } from '../dist/apps/spec.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'hx-webx-apps-')); dirs.push(d); return d; };

/** Unit table plus a call log; start* creates an active unit, stop removes it */
class FakeDriver {
  constructor(boot = 'boot-1') { this.units = new Map(); this.calls = []; this.boot = boot; this.graphical = true; }
  add(unit, extra = {}) { this.units.set(unit, { unit, loaded: true, active: 'active', sub: 'running', mainPid: 4242, nRestarts: 0, memoryBytes: 1024, cpuNs: 1e9, since: Date.now() - 3_600_000, result: 'success', specHash: null, controlGroup: `/user.slice/${unit}`, ...extra }); }
  async probe() { return { available: true }; }
  async show(patterns) {
    if (patterns.includes('graphical-session.target')) return [{ unit: 'graphical-session.target', active: this.graphical ? 'active' : 'inactive' }];
    const re = patterns.map((p) => new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`));
    return [...this.units.values()].filter((u) => re.some((r) => r.test(u.unit)));
  }
  async startTransient(spec) { this.calls.push(['startTransient', spec.unit]); this.add(spec.unit, { specHash: spec.specHash, mainPid: 5000 + this.calls.length, since: Date.now() }); }
  async start(unit) { this.calls.push(['start', unit]); this.add(unit); }
  async stop(units) { for (const u of units) { this.calls.push(['stop', u]); this.units.delete(u); } }
  async restart(unit) { this.calls.push(['restart', unit]); this.add(unit, { mainPid: 9999 }); }
  async resetFailed(unit) { this.calls.push(['reset-failed', unit]); }
  async journal(units, n) { return units.map((u) => `${u} line`).slice(0, n); }
  bootId() { return this.boot; }
}

const mk = (body) => { const r = parseAppSpec(body, 1000); if (!r.ok) throw new Error(r.error); return r.value; };
const svc = (id, extra = {}) => mk({ id, title: id, kind: 'service', runner: { type: 'transient', exec: ['/bin/sleep', '600'] }, ...extra });

// ---- parsing ----
const show = parseShow(`Id=hx-app-a.service
LoadState=loaded
ActiveState=active
SubState=running
MainPID=123
NRestarts=2
MemoryCurrent=18446744073709551615
CPUUsageNSec=5000
ActiveEnterTimestamp=@1767225600
Result=success
Environment=HX_APP_SPEC=abc123 FOO=bar
ControlGroup=/user.slice/user-1000.slice/user@1000.service/app.slice/app-hx.slice/hx-app-a.service

Id=nope.service
LoadState=not-found
ActiveState=inactive
SubState=dead
MainPID=0
`);
t('show parses two blocks', show.length === 2);
t('show reads pid, restarts, spec hash, timestamp', show[0].mainPid === 123 && show[0].nRestarts === 2 && show[0].specHash === 'abc123' && show[0].since === 1767225600000);
t('unset uint64 memory is null', show[0].memoryBytes === null);
t('not-found unit has no pid and is not loaded', show[1].mainPid === null && show[1].loaded === false);
t('menu service unit maps to desktop id', menuDesktopId('app-com.hengxin666.HXTop@c617ab2c3cbd44e5a2c4680e10ca1214.service') === 'com.hengxin666.HXTop');
t('menu scope unit unescapes dashes', menuDesktopId('app-hx\\x2dhako-5051.scope') === 'hx-hako');
t('hx-app units are not menu instances', menuDesktopId('hx-app-a.service') === null);
const args = transientArgs({ unit: 'hx-app-a.service', description: 'A', exec: ['/bin/sleep', '1'], restart: 'on-failure', restartSec: 2, syslogId: 'hx-app-a', specHash: 'h' });
t('transient unit is a service with a restart policy, not a scope', !args.includes('--scope') && args.includes('--property=Restart=on-failure') && args.includes('--unit=hx-app-a.service'));
t('exec comes after --', args.indexOf('--') < args.indexOf('/bin/sleep'));
t('relative exec is rejected', parseAppSpec({ id: 'x', runner: { type: 'transient', exec: ['sleep'] } }, 1).ok === false);
t('desktop apps default to no restart', mk({ id: 'd', kind: 'desktop', runner: { type: 'transient', exec: ['/a'] } }).runner.restart === 'no');

// ---- registry schema ----
{
  const d = tmp();
  writeFileSync(join(d, 'apps.json'), JSON.stringify([{ id: 'old', runner: { type: 'transient', exec: ['/bin/true'] } }, { id: 'BAD!' }]));
  const reg = new AppRegistry(d);
  t('v0 file migrates to current schema', reg.loadInfo.migratedFrom === 0 && JSON.parse(readFileSync(join(d, 'apps.json'), 'utf-8')).schemaVersion === APPS_SCHEMA_VERSION);
  t('backup of the old file is kept', existsSync(join(d, 'apps.json.bak-v0')) && Array.isArray(JSON.parse(readFileSync(join(d, 'apps.json.bak-v0'), 'utf-8'))));
  t('valid entry survives migration', reg.get('old')?.runner.type === 'transient');
  t('unparseable entry is kept verbatim, not dropped', JSON.parse(readFileSync(join(d, 'apps.json'), 'utf-8')).rejected?.[0]?.id === 'BAD!');
  reg.upsert(svc('b'));
  t('rejected entries survive later writes', JSON.parse(readFileSync(join(d, 'apps.json'), 'utf-8')).rejected?.length === 1);
}
{
  const d = tmp();
  const future = JSON.stringify({ schemaVersion: 99, apps: [{ id: 'z', runner: { type: 'transient', exec: ['/bin/true'] } }], newField: 1 });
  writeFileSync(join(d, 'apps.json'), future);
  const reg = new AppRegistry(d);
  t('newer schema loads read-only', reg.readOnly !== null && reg.get('z') !== undefined);
  let threw = false;
  try { reg.upsert(svc('y')); } catch { threw = true; }
  t('read-only registry refuses writes and leaves the file as it was', threw && readFileSync(join(d, 'apps.json'), 'utf-8') === future);
}
{
  const d = tmp();
  writeFileSync(join(d, 'apps.json'), '{ not json');
  const reg = new AppRegistry(d);
  t('corrupt file is not overwritten', reg.readOnly !== null && readFileSync(join(d, 'apps.json'), 'utf-8') === '{ not json');
}

// ---- adoption ----
const setup = (boot = 'boot-1') => {
  const d = tmp();
  const reg = new AppRegistry(d);
  const drv = new FakeDriver(boot);
  const events = [];
  const ctl = new AppControl({ registry: reg, driver: drv, dataDir: d, onEvent: (e) => events.push(e), probeHealth: async () => ctl.healthy ?? true });
  return { d, reg, drv, ctl, events };
};
{
  const { d, reg, drv, ctl } = setup('boot-1');
  reg.upsert(svc('web', { autostart: true }));
  reg.upsert(svc('idle', { autostart: true }));
  writeFileSync(join(d, 'launcher-state.json'), JSON.stringify({ bootId: 'boot-1' }));
  drv.add('hx-app-web.service', { mainPid: 777 });
  drv.add('hx-app-ghost.service');
  const r = await ctl.boot();
  t('same boot: live unit adopted', r.adopted.includes('web') && !r.newBoot);
  t('same boot: nothing started, stopped or restarted', drv.calls.length === 0);
  t('same boot: stopped autostart app stays stopped', !drv.units.has('hx-app-idle.service'));
  t('unit with no spec is reported as orphan, not stopped', r.orphans.includes('hx-app-ghost.service') && drv.units.has('hx-app-ghost.service'));
  const snap = await ctl.snapshot();
  const web = snap.apps.find((a) => a.id === 'web');
  t('adopted app shows running with the same pid', web.state === 'running' && web.mainPid === 777 && web.origin === 'launcher' && web.adoptedAt !== null);
}
{
  const { d, reg, drv, ctl } = setup('boot-2');
  writeFileSync(join(d, 'launcher-state.json'), JSON.stringify({ bootId: 'boot-1' }));
  reg.upsert(svc('web', { autostart: true }));
  reg.upsert(svc('manual'));
  reg.upsert(mk({ id: 'gui', kind: 'desktop', autostart: true, runner: { type: 'transient', exec: ['/home/hx/Apps/X.AppImage'] } }));
  drv.graphical = false;
  const r = await ctl.boot();
  t('new boot: autostart service started', r.newBoot && drv.units.has('hx-app-web.service'));
  t('new boot: non-autostart app not started', !drv.units.has('hx-app-manual.service'));
  t('new boot: desktop autostart waits for the graphical session', r.deferred.includes('gui') && !drv.units.has('hx-app-gui.service'));
  drv.graphical = true;
  await ctl.tick();
  t('desktop autostart runs once the session is up', drv.units.has('hx-app-gui.service'));
  t('boot id is recorded so the next webx start counts as the same boot', JSON.parse(readFileSync(join(d, 'launcher-state.json'), 'utf-8')).bootId === 'boot-2');
}

// ---- actions ----
{
  const { reg, drv, ctl } = setup();
  reg.upsert(mk({ id: 'hako', kind: 'desktop', desktopId: 'hx-hako', runner: { type: 'transient', exec: ['/home/hx/Apps/HX-Hako.AppImage'] } }));
  reg.upsert(mk({ id: 'island', kind: 'desktop', runner: { type: 'unit', unit: 'hx-island.service' } }));
  await ctl.boot();
  drv.add('app-hx\\x2dhako@0123abcd.service', { mainPid: 31 });
  await ctl.refresh();
  let v = (await ctl.snapshot()).apps.find((a) => a.id === 'hako');
  t('menu-launched instance counts as running', v.state === 'running' && v.origin === 'menu');
  await ctl.start('hako');
  t('start is a no-op while the menu instance runs', !drv.calls.some((c) => c[0] === 'startTransient'));
  await ctl.stop('hako');
  t('stop also stops the menu instance', !drv.units.has('app-hx\\x2dhako@0123abcd.service'));
  await ctl.start('hako');
  await ctl.start('hako');
  t('start twice creates one unit', drv.calls.filter((c) => c[0] === 'startTransient').length === 1);
  await ctl.start('island');
  t('unit runner starts the installed unit, no transient', drv.calls.some((c) => c[0] === 'start' && c[1] === 'hx-island.service'));
  await ctl.restart('island');
  t('unit runner restarts through systemctl restart', drv.calls.some((c) => c[0] === 'restart' && c[1] === 'hx-island.service'));
  const spec = reg.get('hako');
  reg.upsert({ ...spec, runner: { ...spec.runner, exec: ['/home/hx/Apps/HX-Hako-2.AppImage'] } });
  await ctl.refresh();
  v = (await ctl.snapshot()).apps.find((a) => a.id === 'hako');
  t('edited spec marks the running unit stale', v.stale === true);
  const before = drv.calls.length;
  await ctl.restart('hako');
  const after = drv.calls.slice(before).map((c) => c[0]);
  t('restart of a stale unit recreates it', after.includes('stop') && after.includes('startTransient'));
  t('recreated unit carries the new spec hash', drv.units.get('hx-app-hako.service').specHash === specHash(reg.get('hako')));
}

// ---- health ----
{
  const { reg, drv, ctl, events } = setup();
  reg.upsert(svc('api', { health: { url: 'http://127.0.0.1:1/healthz' } }));
  drv.add('hx-app-api.service', { specHash: specHash(reg.get('api')) });
  await ctl.boot();
  ctl.healthy = false;
  await ctl.tick();
  await ctl.tick();
  t('two failed probes do not restart', !drv.calls.some((c) => c[0] === 'restart'));
  await ctl.tick();
  t('third failed probe restarts the unit', drv.calls.some((c) => c[0] === 'restart' && c[1] === 'hx-app-api.service'));
  t('health restart is logged as an event', events.some((e) => e.type === 'launcher.health_restart'));
  const n = drv.calls.length;
  drv.add('hx-app-api.service', { specHash: specHash(reg.get('api')), since: Date.now() - 3_600_000 });
  await ctl.tick(); await ctl.tick(); await ctl.tick();
  t('cooldown blocks a second restart within a minute', drv.calls.slice(n).every((c) => c[0] !== 'restart'));
}

for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
