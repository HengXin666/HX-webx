// Autostart plan: migrated from group flags once, stable on reload, group flags stay the single fact
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GroupStore } from '../dist/groups.js';
import { AutostartPlanStore, BootLog, parsePlanItems } from '../dist/autostartPlan.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const dir = mkdtempSync(join(tmpdir(), 'autostarttest-'));
const groups = new GroupStore(dir);
const g = (name, order, autostart) => groups.upsert({ name, order, autostart, members: [], source: 'manual', createdAt: 1, updatedAt: 1 });
g('backend', 1, true);
g('tools', 2, false);
g('frontend', 3, true);
const names = (plan) => plan.items.map((i) => `${i.kind}:${i.name}`).join(',');
const planFile = join(dir, 'autostart-plan.json');

console.log('① first load migrates flagged groups in group order');
const p1 = new AutostartPlanStore(dir).get(groups.list());
t('flagged groups only, ordered', names(p1) === 'group:backend,group:frontend');
t('defaults: no delay, wait for ready', p1.items.every((i) => i.delayMs === 0 && i.waitReady === true));
const firstBytes = readFileSync(planFile, 'utf-8');

console.log('② loading again is a no-op');
const p2 = new AutostartPlanStore(dir).get(groups.list());
t('same items after reload', names(p2) === names(p1));
t('file bytes unchanged', readFileSync(planFile, 'utf-8') === firstBytes);

console.log('③ user order, delays and service items survive reloads');
const store = new AutostartPlanStore(dir);
store.save({ version: 1, items: [
  { kind: 'service', name: 'db', delayMs: 0, waitReady: true, readyTimeoutMs: 20000 },
  { kind: 'group', name: 'frontend', delayMs: 5000, waitReady: false, readyTimeoutMs: 30000 },
  { kind: 'group', name: 'backend', delayMs: 0, waitReady: true, readyTimeoutMs: 30000 },
] });
const p3 = new AutostartPlanStore(dir).get(groups.list());
t('order kept', names(p3) === 'service:db,group:frontend,group:backend');
t('delay kept', p3.items[1].delayMs === 5000 && p3.items[1].waitReady === false);

console.log('④ the group flag decides membership');
groups.upsert({ ...groups.get('frontend'), autostart: false });
g('later', 4, true);
const p4 = new AutostartPlanStore(dir).get(groups.list());
t('unflagged group leaves the plan', !names(p4).includes('group:frontend'));
t('newly flagged group is appended', names(p4) === 'service:db,group:backend,group:later');
t('and that is stable too', names(new AutostartPlanStore(dir).get(groups.list())) === names(p4));

console.log('⑤ a duplicated or hand-edited file converges');
const raw = JSON.parse(readFileSync(planFile, 'utf-8'));
raw.items.push(raw.items[0]);
writeFileSync(planFile, JSON.stringify(raw));
t('duplicates collapse', names(new AutostartPlanStore(dir).get(groups.list())) === names(p4));

console.log('⑥ PUT validation');
const known = { group: (n) => groups.has(n), service: (n) => n === 'db' };
let err = '';
try { parsePlanItems([{ kind: 'service', name: 'ghost' }], known); } catch (e) { err = e.name; }
t('unknown service is refused', err === 'PlanError');
err = '';
try { parsePlanItems([{ kind: 'group', name: 'backend' }, { kind: 'group', name: 'backend' }], known); } catch (e) { err = e.name; }
t('duplicate item is refused', err === 'PlanError');
t('defaults filled', parsePlanItems([{ kind: 'service', name: 'db' }], known)[0].readyTimeoutMs === 30000);

console.log('⑦ boot reports, newest first');
const boots = new BootLog(dir);
boots.append({ at: 1, trigger: 'boot', ok: true, durationMs: 5, note: 'a', items: [] });
boots.append({ at: 2, trigger: 'manual', ok: false, durationMs: 7, note: 'b', items: [] });
t('list is newest first', boots.list(5).map((b) => b.at).join(',') === '2,1');
t('last survives a restart', new BootLog(dir).last().at === 2);

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
