// Lossless upgrade: apps.json survives upgrade -> downgrade -> upgrade, newer or broken files are never rewritten,
// the claims the redeploy gate compares, and the unit names legacy services move to
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppRegistry, APPS_SCHEMA_VERSION } from '../dist/apps/registry.js';
import { AppControl } from '../dist/apps/control.js';
import { transientArgs } from '../dist/apps/units.js';
import { parseAppSpec } from '../dist/apps/spec.js';
import { serviceUnit } from '../dist/apps/types.js';

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name, extra); } };
const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'hx-webx-upg-')); dirs.push(d); return d; };
const mk = (body) => { const r = parseAppSpec(body, 1000); if (!r.ok) throw new Error(r.error); return r.value; };
const app = (id) => ({ id, title: id, kind: 'service', runner: { type: 'transient', exec: ['/bin/sleep', '600'], restart: 'no', restartSec: 2 }, pinned: false, autostart: false, createdAt: 1, updatedAt: 1 });

// ---- upgrade -> downgrade -> upgrade ----
{
  const d = tmp();
  const file = join(d, 'apps.json');
  // A bare array is the v0 shape; this version migrates it once and keeps the original
  writeFileSync(file, JSON.stringify([app('a')]));
  const r1 = new AppRegistry(d);
  t('v0 migrates to the current version', r1.loadInfo.migratedFrom === 0 && JSON.parse(readFileSync(file, 'utf-8')).schemaVersion === APPS_SCHEMA_VERSION);
  t('v0 original is kept as .bak-v0', JSON.parse(readFileSync(`${file}.bak-v0`, 'utf-8'))[0].id === 'a');

  // A newer webx adds a key to an entry and one at the top, then bumps the version
  const newer = JSON.parse(readFileSync(file, 'utf-8'));
  newer.schemaVersion = APPS_SCHEMA_VERSION + 1;
  newer.apps[0].group = 'tools';
  newer.layout = { columns: 4 };
  writeFileSync(file, JSON.stringify(newer, null, 2));
  const newerBytes = readFileSync(file, 'utf-8');

  // Downgrade: this version reads it, refuses to write, and leaves every byte
  const r2 = new AppRegistry(d);
  t('newer file is read', r2.list().length === 1 && r2.get('a'));
  t('newer file makes the registry read-only', r2.readOnly !== null && r2.loadInfo.readOnly);
  let threw = false;
  try { r2.upsert(mk({ id: 'b', runner: { type: 'transient', exec: ['/bin/true'] } })); } catch { threw = true; }
  t('a write against a newer file is refused', threw && !r2.get('b'));
  t('newer file is untouched after the downgrade', readFileSync(file, 'utf-8') === newerBytes);

  // Upgrade again: the same file is what the newer webx finds
  t('upgrade after downgrade finds its data intact', JSON.parse(readFileSync(file, 'utf-8')).apps[0].group === 'tools');
}

// ---- same version, keys this build does not know ----
{
  const d = tmp();
  const file = join(d, 'apps.json');
  writeFileSync(file, JSON.stringify({ schemaVersion: APPS_SCHEMA_VERSION, theme: 'dark', apps: [{ ...app('a'), group: 'tools' }, { id: 'BAD id', junk: 1 }] }));
  const r = new AppRegistry(d);
  r.upsert(mk({ id: 'b', runner: { type: 'transient', exec: ['/bin/true'] } }));
  r.upsert({ ...r.get('a'), title: 'renamed', updatedAt: 2 });
  const out = JSON.parse(readFileSync(file, 'utf-8'));
  const a = out.apps.find((x) => x.id === 'a');
  t('unknown key on an entry survives a write and an edit of that entry', a.group === 'tools' && a.title === 'renamed');
  t('unknown top-level key survives a write', out.theme === 'dark');
  t('an entry this build cannot parse is kept verbatim', out.rejected?.[0]?.id === 'BAD id' && out.rejected[0].junk === 1);
  r.remove('a');
  t('removing an app drops its unknown keys with it', !JSON.stringify(JSON.parse(readFileSync(file, 'utf-8')).apps).includes('tools'));
}

// ---- unreadable file ----
{
  const d = tmp();
  const file = join(d, 'apps.json');
  writeFileSync(file, '{"schemaVersion": 1, "apps": [');
  const r = new AppRegistry(d);
  let threw = false;
  try { r.upsert(mk({ id: 'b', runner: { type: 'transient', exec: ['/bin/true'] } })); } catch { threw = true; }
  t('a broken file is never overwritten', r.readOnly !== null && threw && readFileSync(file, 'utf-8') === '{"schemaVersion": 1, "apps": [');
  t('no backup is made of a file that was not migrated', !existsSync(`${file}.bak-v1`));
}

// ---- legacy service unit names ----
t('a slug name keeps its name', serviceUnit('web-api') === 'hx-app-svc-web-api.service');
t('other names get a hash so they never share a unit', serviceUnit('Web_API') !== serviceUnit('web-api') && /^hx-app-svc-web-api-[0-9a-f]{6}\.service$/.test(serviceUnit('Web_API')));
t('a long name still makes a valid unit', /^hx-app-svc-[a-z0-9.-]{1,50}-[0-9a-f]{6}\.service$/.test(serviceUnit('X'.repeat(200))));
const args = transientArgs({ unit: 'hx-app-svc-web.service', description: 'd', exec: ['/bin/true'], restart: 'no', restartSec: 1, syslogId: 's', specHash: '', remainAfterExit: true });
t('service units keep their cgroup after the main process exits', args.includes('--property=RemainAfterExit=yes') && args.includes('--property=Restart=no'));

// ---- claims ----
{
  const d = tmp();
  const reg = new AppRegistry(d);
  reg.upsert(mk({ id: 'hako', kind: 'desktop', runner: { type: 'transient', exec: ['/opt/hako'] } }));
  reg.upsert(mk({ id: 'island', kind: 'desktop', runner: { type: 'unit', unit: 'hx-island.service' } }));
  const units = new Map();
  const add = (unit) => units.set(unit, { unit, loaded: true, active: 'active', sub: 'running', mainPid: 1, nRestarts: 0, memoryBytes: null, cpuNs: null, since: 0, result: 'success', specHash: null, controlGroup: null });
  ['hx-app-hako.service', 'hx-island.service', 'hx-app-svc-web.service', 'hx-app-stray.service'].forEach(add);
  const driver = {
    async probe() { return { available: true }; },
    async show(p) { const re = p.map((x) => new RegExp(`^${x.replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`)); return [...units.values()].filter((u) => re.some((r) => r.test(u.unit))); },
    bootId() { return 'b1'; },
  };
  const services = [{ name: 'web', unit: 'hx-app-svc-web.service', pid: 1 }, { name: 'api', unit: 'hxwebx-api-k2.scope', pid: 2 }];
  const ctl = new AppControl({ registry: reg, driver, dataDir: d, services: () => services });
  const before = await ctl.claims();
  t('claims are not ready before boot adopted', before.ready === false);
  await ctl.boot();
  const c = await ctl.claims();
  t('claims are ready after boot', c.ready === true && c.systemd.available);
  t('claims list app units, installed units and service units', JSON.stringify(c.units) === JSON.stringify(['hx-app-hako.service', 'hx-app-svc-web.service', 'hx-island.service', 'hxwebx-api-k2.scope']), JSON.stringify(c.units));
  t('a service unit is not an orphan; a unit nobody declared is', JSON.stringify(c.orphans) === JSON.stringify(['hx-app-stray.service']), JSON.stringify(c.orphans));
  t('claims name each service', c.services.length === 2 && c.services[1].unit === 'hxwebx-api-k2.scope');
}

for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
