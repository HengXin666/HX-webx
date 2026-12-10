// Data migration: pinned from autostart groups, the plan and critical flags; idempotent, backed up, ports untouched
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDataDir } from '../dist/migrate.js';
import { escapeArgs, buildNsenterArgs } from '../dist/launcher.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const dir = mkdtempSync(join(tmpdir(), 'migratetest-'));
const svc = (name, port, extra = {}) => ({ name, port, host: '127.0.0.1', protocol: 'http', source: 'ai', ttlMs: 0, createdAt: 1, updatedAt: 1, ...extra });
writeFileSync(join(dir, 'registry.json'), JSON.stringify({ version: 1, services: [
  svc('api', 8001, { critical: false }), svc('web', 8002), svc('pxy', 8003, { critical: true }), svc('hx-pxy', 8004),
  svc('hxcp', 8005, { critical: false }), svc('solo', 8006), svc('loose', 8007),
] }));
writeFileSync(join(dir, 'groups.json'), JSON.stringify({ version: 1, groups: [
  { name: 'app', members: ['api', 'web'], autostart: true }, { name: 'off', members: ['loose'], autostart: false },
] }));
writeFileSync(join(dir, 'autostart-plan.json'), JSON.stringify({ version: 1, items: [{ kind: 'service', name: 'solo' }] }));

console.log('① first run');
const log = migrateDataDir(dir);
const reg = () => JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf-8')).services;
const pinned = reg().filter((s) => s.pinned).map((s) => s.name).sort().join(',');
t('pinned = autostart group members, plan items, critical:true and legacy names', pinned === 'api,hx-pxy,pxy,solo,web');
t('explicit critical:false on a legacy name is respected', !reg().find((s) => s.name === 'hxcp').pinned);
t('critical field is gone', reg().every((s) => !('critical' in s)));
t('ports unchanged', reg().map((s) => s.port).join(',') === '8001,8002,8003,8004,8005,8006,8007');
t('registry backed up', existsSync(join(dir, 'registry.json.pinned-v1.bak')));
t('plan archived', !existsSync(join(dir, 'autostart-plan.json')) && existsSync(join(dir, 'autostart-plan.json.migrated')));
t('log says what was pinned', log.some((l) => l.includes('pinned:')));

console.log('② second run is a no-op');
const before = readFileSync(join(dir, 'registry.json'), 'utf-8');
t('nothing logged', migrateDataDir(dir).length === 0);
t('registry bytes unchanged', readFileSync(join(dir, 'registry.json'), 'utf-8') === before);
t('backup still holds the original', JSON.parse(readFileSync(join(dir, 'registry.json.pinned-v1.bak'), 'utf-8')).services[0].critical === false);

console.log('③ empty data dir');
const empty = mkdtempSync(join(tmpdir(), 'migratetest-empty-'));
migrateDataDir(empty);
t('ledger written, nothing else', existsSync(join(empty, 'migrations.json')) && !existsSync(join(empty, 'registry.json')));

console.log('④ cgroup escape arguments');
const ctx = { mode: 'container-nsenter', uid: 1000, gid: 1000, home: '/home/hx', hostPid: 1, hostRoot: '/proc/1/root', detail: '' };
const args = buildNsenterArgs(ctx, '/w', 'run', 'hxwebx-a-1');
t('nsenter does not enter the pid namespace (no fork left in the container cgroup)', !args.includes('-p'));
t('systemd-run scope wraps the service', args.join(' ').includes('systemd-run --user --scope') && args.includes('hxwebx-a-1'));
t('no unit means no escape (host probes and preStart)', !buildNsenterArgs(ctx, '/w', 'run').join(' ').includes('systemd-run'));
process.env.HX_WEBX_ESCAPE_CGROUP = '0';
t('HX_WEBX_ESCAPE_CGROUP=0 turns it off', escapeArgs(ctx, 'u').length === 0);

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
