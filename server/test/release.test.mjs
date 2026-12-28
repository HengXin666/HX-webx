// Planned operations, port preflight, port-blocked respawn and release with canary and rollback
import net from 'node:net';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Registry } from '../dist/registry.js';
import { RuntimeStore } from '../dist/runtime.js';
import { ServiceControl, PortConflictError } from '../dist/serviceControl.js';
import { EventStore } from '../dist/events.js';
import { HealthMonitor } from '../dist/health.js';
import { Watchdog } from '../dist/watchdog.js';
import { Releaser } from '../dist/release.js';
import { parseReleaseRequest } from '../dist/routes/release.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const hold = (port) => new Promise((resolve) => { const s = net.createServer().listen(port, '127.0.0.1', () => resolve(s)); });
const get = (port) => fetch(`http://127.0.0.1:${port}/`).then((r) => r.json()).catch(() => null);

const fake = fileURLToPath(new URL('./fixtures/fake-service.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'releasetest-'));
const work = mkdtempSync(join(tmpdir(), 'releasework-'));
const registry = new Registry(dir);
const runtime = new RuntimeStore(dir);
const events = new EventStore(dir);
const control = new ServiceControl(registry, runtime, { killEnabled: true, dataDir: dir });
if (control.host.mode !== 'host') {
  console.log(`跳过: 需要宿主直跑通道, 当前 ${control.host.mode}`);
  process.exit(0);
}
const alerts = [];
const hub = { dispatch: async (a) => { alerts.push(a); } };
const notifier = { availability: () => ({ available: false, reason: 'test' }), send: async () => ({ ok: false }) };
const health = new HealthMonitor();
const watchdog = new Watchdog({ registry, runtime, control, events, notifier, hub, health });
control.setHooks(watchdog);
const releaser = new Releaser({ control, registry, runtime, events, notify: async (a) => alerts.push(a) });

const register = (name, port, extra = {}) => registry.register({
  name, host: '127.0.0.1', port, protocol: 'http', healthPath: '/', workdir: work, startCommand: `node ${fake}`,
  source: 'manual', createdAt: 1, updatedAt: 1, ttlMs: 0, readyTimeoutMs: 5000, env: { VERSION: '1' }, ...extra,
});
const ofType = (type, service) => events.list({ service }).filter((e) => e.type === type);

console.log('① port preflight refuses a foreign holder on an extra port');
{
  const p = await freePort(), q = await freePort();
  const svc = register('pre', p, { ports: [q], startCommand: `touch pre.flag; node ${fake}` });
  const holder = await hold(q);
  let err = null;
  try { await control.start(svc); } catch (e) { err = e; }
  t('start rejects with PortConflictError (409)', err instanceof PortConflictError && err.status === 409);
  t('the error names the holder pid and its command line', err?.message.includes(`PID ${process.pid}`) && err.message.includes('release.test.mjs'));
  t('startCommand never ran', !existsSync(join(work, 'pre.flag')));
  holder.close();
}

console.log('② a planned stop pauses the watchdog and is never a crash');
{
  const p = await freePort();
  const svc = register('stopper', p, { env: { VERSION: '1', STOP_DELAY_MS: '1200' } });
  await control.start(svc);
  await watchdog.tick('manual');
  const stopping = control.stop(svc, 'SIGTERM');
  let acted = 0, sawLock = false;
  for (let i = 0; i < 15; i++) { sawLock ||= control.ops.get('stopper')?.kind === 'stop'; acted += await watchdog.tick('manual'); await sleep(100); }
  const r = await stopping;
  acted += await watchdog.tick('manual');
  t('the stop held the operation lock', sawLock);
  t('stop succeeded', r.ok);
  t('the watchdog did nothing meanwhile', acted === 0 && ofType('service.restarting', 'stopper').length === 0);
  t('no crash was counted', (runtime.get('stopper').respawn?.crashTimes ?? []).length === 0);
  t('lock released', control.ops.get('stopper') === undefined);
}

console.log('③ restart swaps the process without counting a crash');
{
  const p = await freePort();
  const svc = register('restarter', p);
  const first = await control.start(svc);
  const r = await control.restart(svc);
  t('new pid, online', r.start.pid !== first.pid && r.start.online);
  t('stopped first', r.stop?.ok === true);
  await watchdog.tick('manual');
  t('no crash counted', (runtime.get('restarter').respawn?.crashTimes ?? []).length === 0);
  await control.stop(svc, 'SIGKILL');
}

console.log('④ a foreign port holder pauses respawn with one notification, then it recovers');
{
  const p = await freePort(), q = await freePort();
  const svc = register('blocked', p, { ports: [q], env: { VERSION: '1', EXTRA_PORT: String(q) } });
  const started = await control.start(svc);
  await watchdog.tick('manual');
  process.kill(-started.pid, 'SIGKILL');
  await sleep(300);
  const holder = await hold(q);
  for (let i = 0; i < 4; i++) await watchdog.tick('manual');
  const rs = runtime.get('blocked').respawn;
  t('one port_blocked event', ofType('service.port_blocked', 'blocked').length === 1);
  t('the event names the holder', ofType('service.port_blocked', 'blocked')[0]?.message.includes(`PID ${process.pid}`));
  t('one notification', alerts.filter((a) => a.kind === 'service.port_blocked').length === 1);
  t('no crash counted, circuit closed', rs.crashTimes.length === 0 && rs.circuitOpenCount === 0);
  t('backoff recorded', rs.portBlocked?.attempts === 1 && rs.portBlocked.nextCheckAt > Date.now());
  holder.close();
  runtime.patch('blocked', { respawn: { ...rs, portBlocked: { ...rs.portBlocked, nextCheckAt: 0 } } });
  await watchdog.tick('manual');
  t('port_freed logged', ofType('service.port_freed', 'blocked').length === 1);
  t('service restarted', (await get(p))?.version === '1' && runtime.get('blocked').state === 'running');
  await control.stop(svc, 'SIGKILL');
}

console.log('⑤ release: prepare, canary, stop, preStart, start, settle, persist');
{
  const p = await freePort();
  const svc = register('rel', p);
  const old = await control.start(svc);
  const req = parseReleaseRequest({
    prepare: 'echo "built v$VERSION" > built.txt',
    preStart: `node -e "fetch('http://127.0.0.1:${p}/').then(() => console.log('up'), () => console.log('down'))" > live-during-prestart.txt; echo "backup of v$VERSION" > backup.txt`,
    canary: { timeoutMs: 8000, env: { CANARY_LISTEN: '127.0.0.1:{port}' }, command: 'echo "canary at $CANARY_LISTEN {port}"; exec node ' + fake },
    env: { VERSION: '2', HX_PXY_CLIENT_LAYER: '1' },
    settleMs: 500,
  });
  const r = await releaser.release(registry.get('rel'), req);
  t('release ok', r.ok);
  t('steps in order', r.steps.map((s) => s.step).join(',') === 'prepare,canary,stop,preStart,start,settle,persist');
  t('prepare and preStart saw the new env', readFileSync(join(work, 'built.txt'), 'utf-8').trim() === 'built v2' && readFileSync(join(work, 'backup.txt'), 'utf-8').trim() === 'backup of v2');
  t('preStart ran after the live process exited', readFileSync(join(work, 'live-during-prestart.txt'), 'utf-8').trim() === 'down');
  const canaryLog = readFileSync(control.logFileFor('rel.canary'), 'utf-8');
  t('canary ran on its own port', r.canaryPort !== p && canaryLog.includes(`listening on ${r.canaryPort}`));
  t('{port} filled in canary env and command', canaryLog.includes(`canary at 127.0.0.1:${r.canaryPort} ${r.canaryPort}`));
  t('canary is gone', (await get(r.canaryPort)) === null);
  t('new version serves', (await get(p))?.version === '2' && r.pid !== old.pid);
  t('env overlay persisted', registry.get('rel').env?.VERSION === '2' && registry.get('rel').env?.HX_PXY_CLIENT_LAYER === '1');
  const log = readFileSync(control.logFileFor('rel'), 'utf-8');
  t('every step is in the service log', ['prepare ok', 'preStart ok', 'canary ok', 'stop ok', 'start ok', 'settle ok', 'finished'].every((s) => log.includes(`release ${s}`)));
  t('events: started, 6 steps, finished ok', ofType('release.started', 'rel').length === 1 && ofType('release.step', 'rel').length === 7 && ofType('release.finished', 'rel')[0]?.detail.ok === true);
  await watchdog.tick('manual');
  t('no crash counted', (runtime.get('rel').respawn?.crashTimes ?? []).length === 0);
}

console.log('⑥ release whose new process dies after binding rolls back');
{
  const before = runtime.get('rel').pid;
  const r = await releaser.release(registry.get('rel'), parseReleaseRequest({
    env: { VERSION: '3', CRASH_AFTER_MS: '400' },
    rollbackCommand: 'echo "rolled back after $HX_WEBX_RELEASE_FAILED_STEP" > rolled.txt',
    settleMs: 1000,
  }));
  t('release failed at settle', !r.ok && r.failedStep === 'settle');
  t('rollbackCommand ran with the failed step', readFileSync(join(work, 'rolled.txt'), 'utf-8').trim() === 'rolled back after settle');
  t('previous version restored', r.previousRunning && (await get(registry.get('rel').port))?.version === '2' && runtime.get('rel').pid !== before);
  t('registry kept the previous env', registry.get('rel').env?.VERSION === '2' && !registry.get('rel').env?.CRASH_AFTER_MS);
  t('failure alert sent', alerts.some((a) => a.kind === 'release.failed' && a.service === 'rel'));
  await watchdog.tick('manual');
  t('no crash counted', (runtime.get('rel').respawn?.crashTimes ?? []).length === 0);
}

console.log('⑦ a failing preStart in the swap window rolls back to the previous version');
{
  const r = await releaser.release(registry.get('rel'), parseReleaseRequest({
    preStart: 'echo half-migrated > migrated.txt; exit 5',
    rollbackCommand: 'rm -f migrated.txt',
    env: { VERSION: '5' },
  }));
  t('failed at preStart', !r.ok && r.failedStep === 'preStart');
  t('rollback undid the migration', !existsSync(join(work, 'migrated.txt')));
  t('previous version restored', r.previousRunning && (await get(registry.get('rel').port))?.version === '2');
  t('steps stop, preStart, rollback, restore', r.steps.map((s) => s.step).join(',') === 'stop,preStart,rollback,restore');
}

console.log('⑧ a failing canary never touches the live process');
{
  const before = runtime.get('rel').pid;
  const r = await releaser.release(registry.get('rel'), parseReleaseRequest({
    env: { VERSION: '4', FAIL_AT_BOOT: '1' },
    canary: { timeoutMs: 3000 },
    rollbackCommand: 'touch rollback-should-not-run',
  }));
  t('failed at canary', !r.ok && r.failedStep === 'canary');
  t('no stop step, no rollback', !r.steps.some((s) => s.step === 'stop') && !existsSync(join(work, 'rollback-should-not-run')));
  t('live process untouched', runtime.get('rel').pid === before && (await get(registry.get('rel').port))?.version === '2');
  t('canary log tail copied to the service log', readFileSync(control.logFileFor('rel'), 'utf-8').includes('refusing to boot'));
}

console.log('⑨ release refuses a foreign holder before doing anything');
{
  const q = await freePort();
  registry.register({ ...registry.get('rel'), ports: [q] });
  const holder = await hold(q);
  const before = runtime.get('rel').pid;
  let err = null;
  try { await releaser.release(registry.get('rel'), parseReleaseRequest({ prepare: 'touch should-not-exist' })); } catch (e) { err = e; }
  t('rejected with PortConflictError', err instanceof PortConflictError);
  t('prepare never ran', !existsSync(join(work, 'should-not-exist')));
  t('live untouched, lock released', runtime.get('rel').pid === before && control.ops.get('rel') === undefined);
  holder.close();
  await control.stop(registry.get('rel'), 'SIGKILL');
}

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
