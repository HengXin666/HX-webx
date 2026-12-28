// Notification delivery: every enabled channel gets every alert, secrets are masked, the center counts unread
import http from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventStore } from '../dist/events.js';
import { NotifyHub } from '../dist/notifyHub.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

// A real HTTP receiver: what the webhook endpoint gets is the behavior under test
const received = [];
const sink = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => { received.push({ url: req.url, auth: req.headers.authorization, body: data }); res.end('ok'); });
});
sink.listen(0);
await new Promise((r) => sink.once('listening', r));
const hookUrl = `http://127.0.0.1:${sink.address().port}/topic-secret`;

const desktop = [];
let desktopReply = { ok: true };
const notifier = {
  send: async (req) => { desktop.push(req); return desktopReply; },
  availability: () => ({ available: true, source: 'test' }),
};
const dir = mkdtempSync(join(tmpdir(), 'notifytest-'));
const events = new EventStore(dir);
let clock = Date.parse('2026-12-10T12:00:00Z');
const hub = new NotifyHub({ dataDir: dir, notifier, events, now: () => clock });
const alert = (kind, level, tag) => ({ kind, level, title: `T ${kind}`, body: 'B "quoted"', service: 'svc', tag });

console.log('① default config keeps today\'s behavior: everything to the desktop');
await hub.dispatch(alert('service.restarted', 'info', 't0'));
t('desktop got the alert', desktop.length === 1 && desktop[0].urgency === 'low');

console.log('② every enabled channel gets every alert');
hub.update({
  channels: [
    { id: 'desktop', type: 'desktop', enabled: true },
    { id: 'phone', type: 'webhook', name: 'ntfy', url: hookUrl, method: 'POST', headers: { Authorization: 'Bearer s3cret' },
      bodyTemplate: '{"title":"{{title}}","message":"{{body}}","kind":"{{kind}}"}' },
  ],
});
desktop.length = 0;
await hub.dispatch(alert('service.circuit_open', 'warn', 't2'));
t('both channels got it', received.length === 1 && desktop.length === 1);
const sent = JSON.parse(received[0].body);
t('template is rendered with JSON escaping', sent.message === 'B "quoted"' && sent.kind === 'service.circuit_open');
t('stored header is sent', received[0].auth === 'Bearer s3cret' && received[0].url === '/topic-secret');
const toggle = (on) => hub.update({ channels: hub.view().channels.map((c) => (c.id === 'desktop' ? { ...c, enabled: on } : c)) });
toggle(false);
await hub.dispatch(alert('deploy.failed', 'error', 't3'));
t('a disabled channel gets nothing', desktop.length === 1 && received.length === 2);
toggle(true);

console.log('③ GET masks secrets, PUT with masks keeps them');
const view = hub.view();
const phone = view.channels.find((c) => c.id === 'phone');
t('url is not returned', phone.url === undefined && !JSON.stringify(view).includes('topic-secret'));
t('header value is masked', phone.headers.Authorization === '***' && !JSON.stringify(view).includes('s3cret'));
hub.update({ channels: view.channels.map((c) => (c.id === 'phone' ? { ...c, name: 'renamed' } : c)) });
await hub.dispatch(alert('service.circuit_open', 'warn', 't4'));
t('after a masked round trip the webhook still gets the real url and header', received.length === 3 && received[2].auth === 'Bearer s3cret' && received[2].url === '/topic-secret');
t('secrets stay on disk only', readFileSync(join(dir, 'notify.json'), 'utf-8').includes('s3cret'));

console.log('⑤ rate-limited drops come back as a digest line');
desktopReply = { ok: false, rateLimited: true, reason: 'cap' };
await hub.dispatch(alert('deploy.failed', 'error', 't8'));
await hub.dispatch(alert('deploy.failed', 'error', 't9'));
desktopReply = { ok: true };
await hub.dispatch(alert('deploy.failed', 'error', 't10'));
t('the next delivered body carries the count', desktop.at(-1).body.includes('另有 2 条'));
await hub.dispatch(alert('deploy.failed', 'error', 't11'));
t('the digest is emitted once', !desktop.at(-1).body.includes('另有'));

console.log('⑥ invalid config is rejected and nothing changes');
let threw = false;
try { hub.update({ channels: [{ id: 'x', type: 'webhook', url: 'ftp://h/' }] }); } catch { threw = true; }
t('non-http webhook is refused', threw);

console.log('⑦ center: unread counts warn/error events after the read cursor');
const base = hub.unread();
events.append({ level: 'error', type: 'service.circuit_open', service: 'svc', message: 'boom', at: clock + 1 });
events.append({ level: 'info', type: 'service.started', service: 'svc', message: 'fine', at: clock + 2 });
t('one new error is one more unread', hub.unread() === base + 1);
t('center lists newest first', hub.centerView(5).items[0].message === 'boom');
clock += 10;
t('mark read clears it', hub.markRead().unread === 0);
const reloaded = new NotifyHub({ dataDir: dir, notifier, events: new EventStore(dir), now: () => clock });
t('cursor survives a restart', reloaded.unread() === 0 && reloaded.lastReadAt === hub.lastReadAt);

sink.close();
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
