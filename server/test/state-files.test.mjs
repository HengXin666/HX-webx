// Lossless state files: groups.json and reminders.json survive upgrade -> downgrade -> upgrade, a newer or broken
// file is never rewritten, an older one is migrated with a .bak-v<N> kept, unknown keys survive a write
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GroupStore, GROUPS_VERSION } from '../dist/groups.js';
import { ReminderEngine, REMINDERS_VERSION } from '../dist/reminders.js';
import { loadVersioned, versionKey } from '../dist/versionedJson.js';

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name, extra); } };
const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'hx-webx-state-')); dirs.push(d); return d; };
const read = (f) => readFileSync(f, 'utf-8');
const threw = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const notifier = { send: async () => ({ ok: true }), desktopEnv: () => null };
const host = { mode: 'host', uid: 1000, gid: 1000, home: '/nonexistent', hostPid: 1, hostRoot: '', detail: 'test' };
const engine = (dir) => new ReminderEngine({ dataDir: dir, notifier, host });
const group = (name, members = []) => ({ name, order: 0, members, source: 'manual', createdAt: 1, updatedAt: 1 });
const reminder = (id) => ({ id, name: id, enabled: true, intervalMinutes: 40, title: id, body: '', sound: { kind: 'none' }, sticky: true, deliver: 'webx', createdAt: 1, updatedAt: 1, lastFiredAt: 1, fireCount: 0 });

try {
  // ---- groups: upgrade -> downgrade -> upgrade ----
  {
    const d = tmp();
    const file = join(d, 'groups.json');
    const g1 = new GroupStore(d);
    g1.upsert(group('dev', ['api']));
    t('groups.json is written at the current version', JSON.parse(read(file)).version === GROUPS_VERSION);

    // A newer webx adds keys and bumps the version
    const newer = JSON.parse(read(file));
    newer.version = GROUPS_VERSION + 1;
    newer.groups[0].color = 'teal';
    newer.layout = 'grid';
    writeFileSync(file, JSON.stringify(newer, null, 2));
    const bytes = read(file);

    const g2 = new GroupStore(d);
    t('downgrade: a newer groups.json is still read', g2.get('dev')?.members[0] === 'api');
    t('downgrade: the store is read-only and says why', g2.readOnly?.includes(`v${GROUPS_VERSION + 1}`), g2.readOnly);
    const e = threw(() => g2.upsert(group('new')));
    t('downgrade: a write is refused with 409', e?.status === 409 && !g2.get('new'));
    t('downgrade: deleting is refused too', threw(() => g2.delete('dev'))?.status === 409);
    t('downgrade: unregistering a member does not touch the file', g2.removeMemberEverywhere('api').length === 0);
    t('downgrade: the newer file keeps every byte', read(file) === bytes);
    t('upgrade again: the newer webx finds its data intact', JSON.parse(read(file)).groups[0].color === 'teal' && JSON.parse(read(file)).layout === 'grid');
  }

  // ---- groups: same version, unknown keys survive a write ----
  {
    const d = tmp();
    const file = join(d, 'groups.json');
    writeFileSync(file, JSON.stringify({ version: GROUPS_VERSION, layout: 'grid', groups: [{ ...group('dev', ['api']), color: 'teal' }, 42] }));
    const g = new GroupStore(d);
    g.upsert({ ...group('dev', ['api', 'web']) });
    const out = JSON.parse(read(file));
    t('unknown key on a group survives an edit of that group', out.groups.find((x) => x.name === 'dev')?.color === 'teal');
    t('unknown top-level key survives a write', out.layout === 'grid');
    t('an entry this build cannot read is kept verbatim', out.groups.includes(42));
  }

  // ---- groups: broken and versionless files ----
  {
    const d = tmp();
    const file = join(d, 'groups.json');
    writeFileSync(file, '{"version": 1, "groups": [');
    const g = new GroupStore(d);
    t('a broken groups.json makes the store read-only', g.readOnly !== null && g.list().length === 0);
    t('a broken groups.json is never overwritten', threw(() => g.upsert(group('x')))?.status === 409 && read(file) === '{"version": 1, "groups": [');
    t('no .corrupt or .bak copy is made of a file that was not migrated', !existsSync(`${file}.bak-v1`));

    const d2 = tmp();
    const f2 = join(d2, 'groups.json');
    writeFileSync(f2, JSON.stringify({ groups: [group('old')] }));
    const g2 = new GroupStore(d2);
    t('a versionless groups.json migrates instead of being dropped', g2.get('old') && JSON.parse(read(f2)).version === GROUPS_VERSION);
    t('its original is kept as .bak-v0', JSON.parse(read(`${f2}.bak-v0`)).groups[0].name === 'old');
  }

  // ---- reminders: upgrade -> downgrade -> upgrade ----
  {
    const d = tmp();
    const file = join(d, 'reminders.json');
    const e1 = engine(d);
    const r = e1.create({ name: 'water' });
    const newer = JSON.parse(read(file));
    newer.version = REMINDERS_VERSION + 1;
    newer.reminders[0].quietHours = [22, 8];
    newer.profile = 'work';
    writeFileSync(file, JSON.stringify(newer, null, 2));
    const bytes = read(file);

    const e2 = engine(d);
    t('downgrade: a newer reminders.json is still loaded', e2.get(r.id)?.name === 'water');
    t('downgrade: reminders are read-only and say why', e2.readOnly?.includes(`v${REMINDERS_VERSION + 1}`), e2.readOnly);
    t('downgrade: create is refused with 409', threw(() => e2.create({ name: 'x' }))?.status === 409);
    t('downgrade: update and remove are refused', threw(() => e2.update(r.id, { name: 'y' }))?.status === 409 && threw(() => e2.remove(r.id))?.status === 409);
    await e2.fire(r.id, 'manual');
    t('downgrade: a reminder still fires and counts in memory', e2.get(r.id).fireCount === 1);
    e2.markFired(r.id);
    t('downgrade: firing never writes the newer file', read(file) === bytes);
    t('downgrade: no stray .bak is written', !existsSync(`${file}.bak`));
    t('upgrade again: the newer webx finds its data intact', JSON.parse(read(file)).reminders[0].quietHours[1] === 8 && JSON.parse(read(file)).profile === 'work');
  }

  // ---- reminders: unknown keys, broken file, versionless file ----
  {
    const d = tmp();
    const file = join(d, 'reminders.json');
    writeFileSync(file, JSON.stringify({ version: REMINDERS_VERSION, profile: 'work', reminders: [{ ...reminder('rem_a'), quietHours: [22, 8] }, 'junk'] }));
    const e = engine(d);
    e.update('rem_a', { intervalMinutes: 20 });
    const out = JSON.parse(read(file));
    t('unknown key on a reminder survives an edit', out.reminders[0].quietHours?.[0] === 22 && out.reminders[0].intervalMinutes === 20);
    t('unknown top-level key and unreadable entries survive', out.profile === 'work' && out.reminders.includes('junk'));

    const d2 = tmp();
    const f2 = join(d2, 'reminders.json');
    writeFileSync(f2, '{"version":1,"reminders":[{"id":');
    const e2 = engine(d2);
    t('a broken reminders.json is read-only and never overwritten', e2.readOnly !== null && threw(() => e2.create({ name: 'x' }))?.status === 409 && read(f2) === '{"version":1,"reminders":[{"id":');

    const d3 = tmp();
    const f3 = join(d3, 'reminders.json');
    writeFileSync(f3, JSON.stringify({ reminders: [reminder('rem_old')] }));
    const e3 = engine(d3);
    t('a versionless reminders.json migrates with .bak-v0', e3.get('rem_old') && JSON.parse(read(f3)).version === REMINDERS_VERSION && existsSync(`${f3}.bak-v0`));
  }

  // ---- the shared loader: a migration step, its snapshot kept once ----
  {
    const d = tmp();
    const file = join(d, 'x.json');
    const spec = { current: 2, migrations: { 1: (raw) => ({ ...raw, items: (raw.list ?? []).map((n) => ({ n })), list: undefined }) }, versionOf: versionKey('version') };
    writeFileSync(file, JSON.stringify({ version: 1, list: [1, 2] }));
    const l = loadVersioned(file, spec, 'version');
    t('an older file is migrated step by step', l.state === 'ok' && l.migratedFrom === 1 && l.body.version === 2 && l.body.items[1].n === 2);
    t('the snapshot holds the original bytes', JSON.parse(read(`${file}.bak-v1`)).list[0] === 1);
    writeFileSync(file, JSON.stringify({ version: 1, list: [9] }));
    loadVersioned(file, spec, 'version');
    t('an existing snapshot is never overwritten', JSON.parse(read(`${file}.bak-v1`)).list[0] === 1);
    writeFileSync(file, JSON.stringify({ version: 'two' }));
    t('a version that is not a number is read-only', loadVersioned(file, spec, 'version').state === 'readOnly');
    writeFileSync(file, JSON.stringify({ version: 0 }));
    t('a failed migration leaves the file read-only rather than guessing', loadVersioned(file, spec, 'version').state === 'readOnly');
  }
} catch (err) {
  fail++;
  console.log('  FAIL', err.stack);
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
