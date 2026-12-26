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

// ⑨ deliver: 缺省 webx, 旧文件补齐; island 不被 tick 触发, 靠 markFired 写回
const fs = await import('node:fs');
const dir2 = mkdtempSync(join(tmpdir(), 'remtest-'));
let sent = 0;
const countingNotifier = { send: async () => { sent++; return { ok: true }; }, desktopEnv: () => null };
fs.writeFileSync(join(dir2, 'reminders.json'), JSON.stringify({ version: 1, reminders: [
  { id: 'old', name: '旧', enabled: true, intervalMinutes: 40, title: '旧', body: '', sound: { kind: 'none' },
    sticky: true, createdAt: 1, updatedAt: 1, lastFiredAt: 1, fireCount: 2 },
] }));
const e4 = new ReminderEngine({ dataDir: dir2, notifier: countingNotifier, host });
t('旧条目读盘补成 webx', e4.get('old').deliver === 'webx');
t('新建缺省 webx', e4.create({ name: '缺省' }).deliver === 'webx');
const isl = e4.create({ name: '岛', deliver: 'island', sound: { kind: 'none' } });
t('新建可选 island', isl.deliver === 'island');
t('非法 deliver 按 webx', e4.create({ name: '乱', deliver: 'x' }).deliver === 'webx');
const raw4 = JSON.parse(fs.readFileSync(join(dir2, 'reminders.json'), 'utf-8'));
raw4.reminders.find((r) => r.id === isl.id).lastFiredAt = Date.now() - 41 * 60 * 1000;
fs.writeFileSync(join(dir2, 'reminders.json'), JSON.stringify(raw4));
const e5 = new ReminderEngine({ dataDir: dir2, notifier: countingNotifier, host });
t('island 到期后 nextInMs 为 0', e5.view().find((r) => r.id === isl.id).nextInMs === 0);
const before = sent;
const fired5 = await e5.tick();
t('island 不被 tick 触发 (webx 只触发旧的那条)', fired5 === 1 && sent - before === 1 && e5.get(isl.id).fireCount === 0);
t('island 经 PUT 保持', e5.update(isl.id, { name: '岛2' }).deliver === 'island');
t('markFired 不存在返回 null', e5.markFired('nope') === null);
const m = e5.markFired(isl.id);
t('markFired 计数 +1 并重新计时', m.fireCount === 1 && e5.view().find((r) => r.id === isl.id).nextInMs > 39 * 60 * 1000);
const at = Date.now() - 5 * 60 * 1000;
t('markFired 接受 at', e5.markFired(isl.id, at).lastFiredAt === at && e5.get(isl.id).fireCount === 2);
t('at 不晚于现在', e5.markFired(isl.id, Date.now() + 3600_000).lastFiredAt <= Date.now());
t('写回落盘', new ReminderEngine({ dataDir: dir2, notifier: countingNotifier, host }).get(isl.id).fireCount === 3);

// ⑩ 路由: POST /:id/fired 与 deliver 校验
const express = (await import('express')).default;
const { createReminderRouter } = await import('../dist/routes/reminders.js');
const app = express();
app.use(express.json());
app.use('/api/reminders', createReminderRouter(e5));
const srv = app.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}/api/reminders`;
const req = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};
const g = await req('GET', '');
t('GET 带 deliver', g.json.data.items.every((r) => r.deliver === 'webx' || r.deliver === 'island'));
const f1 = await req('POST', `/${isl.id}/fired`, {});
t('POST fired 计数 +1', f1.status === 200 && f1.json.data.fireCount === 4);
const f2 = await req('POST', `/${isl.id}/fired`, { at: 1700000000000 });
t('POST fired 带 at', f2.json.data.lastFiredAt === 1700000000000);
t('POST fired 坏 at -> 400', (await req('POST', `/${isl.id}/fired`, { at: 'x' })).status === 400);
t('POST fired 不存在 -> 404', (await req('POST', '/nope/fired', {})).status === 404);
t('PUT 坏 deliver -> 400', (await req('PUT', `/${isl.id}`, { deliver: 'x' })).status === 400);
t('POST 坏 deliver -> 400', (await req('POST', '', { name: 'a', deliver: 1 })).status === 400);
const p1 = await req('PUT', `/${isl.id}`, { deliver: 'webx' });
t('PUT 切回 webx', p1.json.data.deliver === 'webx');
srv.close();

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
