// 引擎级判据测试: 不起通知、不碰桌面, 只验调度逻辑
import { ReminderEngine, MIN_INTERVAL_MINUTES } from '../dist/reminders.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'remtest-'));
// 测试替身必须实现 Notifier 被引擎用到的**全部**方法。
// 曾经只实现 send(), 于是引擎改用 desktopEnv() 后测试立刻炸 ——
// 这正是替身该有的作用: 接口一变就红, 而不是等线上听不到声音才发现。
const fakeNotifier = {
  send: async () => ({ ok: true }),
  desktopEnv: () => null,
};
const host = { mode: 'host', uid: 1000, gid: 1000, home: '/home/hx', hostPid: 1, hostRoot: '', detail: 'test' };
const eng = new ReminderEngine({ dataDir: dir, notifier: fakeNotifier, host });

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

// ① 默认间隔 40 分钟
const a = eng.create({ name: '喝水' });
t('默认间隔 40 分钟', a.intervalMinutes === 40);
t('默认必须手动关闭', a.sticky === true);
t('新建后不会立刻到期', eng.view().find(r=>r.id===a.id).nextInMs > 39*60*1000);

// ② 间隔下限被 clamp
const b = eng.create({ name: '太快', intervalMinutes: 0 });
t('间隔被夹到下限 1', b.intervalMinutes === MIN_INTERVAL_MINUTES);
const c = eng.create({ name: '负数', intervalMinutes: -5 });
t('负间隔也被夹住', c.intervalMinutes === MIN_INTERVAL_MINUTES);

// ③ 到期判据: 手动把 lastFiredAt 拨回去
const list = eng.list();
const i = list.findIndex(r => r.id === a.id);
eng.update(a.id, {}); // 触发一次持久化路径
const raw = JSON.parse((await import('node:fs')).readFileSync(join(dir,'reminders.json'),'utf-8'));
raw.reminders.find(r=>r.id===a.id).lastFiredAt = Date.now() - 41*60*1000;
(await import('node:fs')).writeFileSync(join(dir,'reminders.json'), JSON.stringify(raw));
const eng2 = new ReminderEngine({ dataDir: dir, notifier: fakeNotifier, host });
t('过期 41 分钟 -> 到期', eng2.view().find(r=>r.id===a.id).nextInMs === 0);

// ④ 暂停后不到期
eng2.update(a.id, { enabled: false });
t('暂停后 nextInMs 仍算出但不触发', eng2.list().find(r=>r.id===a.id).enabled === false);
const fired = await eng2.tick();
t('暂停的不会被 tick 触发', fired === 0);

// ⑤ 启用后 tick 会触发
eng2.update(a.id, { enabled: true });
const fired2 = await eng2.tick();
t('启用且到期 -> tick 触发 1 条', fired2 === 1);
t('触发后计数 +1', eng2.get(a.id).fireCount === 1);
t('触发后重新计时(不会连发)', eng2.view().find(r=>r.id===a.id).nextInMs > 39*60*1000);

// ⑥ 持久化往返
const eng3 = new ReminderEngine({ dataDir: dir, notifier: fakeNotifier, host });
t('重启后提醒仍在', eng3.list().length === 3);
t('重启后 fireCount 保留', eng3.get(a.id).fireCount === 1);
t('重启后 sticky 保留', eng3.get(a.id).sticky === true);

// ⑦ 删除
t('删除成功', eng3.remove(b.id) === true);
t('删除不存在的返回 false', eng3.remove('nope') === false);
t('删除后列表少一条', eng3.list().length === 2);

// ⑧ 音效清单只给真实存在的
t('可选音效非空', eng3.availableSounds().length > 0);

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
