// preStart and redeploy: a failing build never spawns the service and never stops a running one
import net from 'node:net';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../dist/registry.js';
import { RuntimeStore } from '../dist/runtime.js';
import { ServiceControl, ServiceError } from '../dist/serviceControl.js';
import { EventStore } from '../dist/events.js';
import { Redeployer } from '../dist/deploy.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const dir = mkdtempSync(join(tmpdir(), 'deploytest-'));
const work = mkdtempSync(join(tmpdir(), 'deploywork-'));
const control = new ServiceControl(new Registry(dir), new RuntimeStore(dir), { killEnabled: true, dataDir: dir });
const failures = [];
control.setHooks({ onLaunchAttempt() {}, onLaunched() {}, onStartFailed: (n, v, r) => failures.push(r), onStopped() {}, onKilled() {} });
if (control.host.mode !== 'host') {
  console.log(`跳过: 需要宿主直跑通道, 当前 ${control.host.mode}`);
  process.exit(0);
}
const svc = (port, extra) => ({
  name: 'demo', host: '127.0.0.1', port, protocol: 'http', healthPath: '/', workdir: work,
  source: 'manual', createdAt: 1, updatedAt: 1, ttlMs: 0, readyTimeoutMs: 5000, env: { FOO: 'bar' }, ...extra,
});
const server = `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT,'127.0.0.1')"`;
const logOf = () => readFileSync(control.logFileFor('demo'), 'utf-8');

console.log('① preStart failure aborts the start');
const p1 = await freePort();
let err = null;
try {
  await control.start(svc(p1, { preStart: 'echo boom-$FOO; exit 3', startCommand: 'touch started.flag; sleep 30' }));
} catch (e) { err = e; }
t('start rejects with a ServiceError', err instanceof ServiceError && err.status === 502);
t('the error names preStart and the exit code', err?.message.includes('preStart') && err.message.includes('3'));
t('the error carries the output tail', err?.message.includes('boom-bar'));
t('startCommand never ran', !existsSync(join(work, 'started.flag')));
t('preStart output, with env, is in the service log', logOf().includes('boom-bar'));
t('recorded once as a start failure', failures.length === 1);

console.log('② preStart success, env reaches both steps');
const p2 = await freePort();
const ok = await control.start(svc(p2, { preStart: 'echo "$FOO" > built.txt', startCommand: server }));
t('service came up', ok.online === true);
t('preStart ran in workdir with env', readFileSync(join(work, 'built.txt'), 'utf-8').trim() === 'bar');

console.log('③ redeploy with a failing build leaves the running instance alone');
const events = new EventStore(dir);
const alerts = [];
const deployer = new Redeployer({ control, events, notify: async (a) => alerts.push(a) });
const bad = await deployer.redeploy(svc(p2, { preStart: 'exit 4', startCommand: server }), { pull: false });
t('redeploy reports failure at preStart', bad.ok === false && bad.steps.at(-1).step === 'preStart');
t('no stop step was attempted', !bad.steps.some((s) => s.step === 'stop'));
t('old instance still answers', (await fetch(`http://127.0.0.1:${p2}/`).then((r) => r.text()).catch(() => '')) === 'ok');
t('failure is routed as an alert', alerts.length === 1 && alerts[0].kind === 'deploy.failed');
t('steps are in the event log', events.list().filter((e) => e.type === 'deploy.step').length === 1);

console.log('④ redeploy success restarts it');
const good = await deployer.redeploy(svc(p2, { preStart: 'echo rebuilt', startCommand: server }), { pull: false });
t('steps preStart, stop, start all ok', good.ok && good.steps.map((s) => s.step).join(',') === 'preStart,stop,start');
t('service is online again', good.online === true);

await control.stop(svc(p2, { startCommand: server }), 'SIGKILL');
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
