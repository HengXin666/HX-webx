// Real systemd --user: a panel service in hx-app-svc-<name>.service that crashes is restarted by systemd, with webx up
// (the watchdog follows the new MainPID and starts no second copy) and with webx SIGKILLed (the next webx adopts the
// new pid without a restart and the redeploy gate passes). Once systemd gives up at its start limit the watchdog
// brings it back. HX_WEBX_REQUIRE_SYSTEMD=1 makes a missing manager fail
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const t = (name, cond, extra = '') => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (...args) => { try { return execFileSync(args[0], args.slice(1), { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (e) { return (e.stdout ?? '').toString().trim(); } };

const manager = sh('systemctl', '--user', 'is-system-running');
if (!['running', 'degraded', 'starting'].includes(manager)) {
  const required = process.env.HX_WEBX_REQUIRE_SYSTEMD === '1';
  console.log(`${required ? 'FAIL' : 'SKIP'}: no systemd --user manager (${manager || 'unreachable'})`);
  process.exit(required ? 1 : 0);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'hx-webx-restart-'));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const svcPort = await freePort();
const name = `crashy${process.pid}`;
const unit = `hx-app-svc-${name}.service`;
const base = `http://127.0.0.1:${port}/api`;
const dataDir = join(dir, 'data');
const prop = (p) => sh('systemctl', '--user', 'show', unit, '-p', p, '--value');
const mainPid = () => Number(prop('MainPID')) || 0;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const answers = async () => { try { return (await fetch(`http://127.0.0.1:${svcPort}/`)).ok; } catch { return false; } };
const command = `exec python3 -u -m http.server ${svcPort} --bind 127.0.0.1`;

let server = null;
const startServer = async () => {
  const log = openSync(join(dir, 'server.log'), 'a');
  server = spawn(process.execPath, [join(root, 'server/dist/index.js')], {
    stdio: ['ignore', log, log],
    env: { ...process.env, PORT: String(port), HX_WEBX_DATA_DIR: dataDir, HX_WEBX_AUTH: 'off', HX_WEBX_HOST_TOKEN_PATH: join(dir, 'agent-token'), HX_WEBX_RESOURCES: 'false', HX_WEBX_AUTOSTART: 'false', HX_WEBX_APP_TICK_MS: '1000', OPEN_BROWSER: 'false', KILL_ENABLED: 'true' },
  });
  closeSync(log);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return; } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server did not come up:\n${readFileSync(join(dir, 'server.log'), 'utf-8').slice(-2000)}`);
};
const killServer = async () => {
  server.kill('SIGKILL');
  await new Promise((r) => server.once('exit', r));
};
const api = async (method, path, body) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
const claims = async () => {
  let c;
  for (let i = 0; i < 100; i++) { c = await api('GET', '/apps/claims'); if (c.data?.ready) break; await sleep(100); }
  return c;
};
const events = async (type) => ((await api('GET', `/ops/events?service=${name}&limit=200`)).data?.events ?? []).filter((e) => e.type === type);
/** Waits for systemd to run the service under a pid other than `from`, answering on its port */
const restartedFrom = async (from, ms = 20_000) => {
  for (let i = 0; i < ms / 200; i++) {
    const pid = mainPid();
    if (pid > 0 && pid !== from && prop('ActiveState') === 'active' && (await answers())) return pid;
    await sleep(200);
  }
  return 0;
};
const gate = (pre, post) => {
  writeFileSync(join(dir, 'pre-raw.json'), JSON.stringify(pre));
  writeFileSync(join(dir, 'post.json'), JSON.stringify(post));
  writeFileSync(join(dir, 'live'), sh('systemctl', '--user', 'list-units', '--plain', '--no-legend', '--state=active,reloading,activating,deactivating').split('\n').map((l) => l.split(/\s+/)[0]).join('\n'));
  const req = spawnSync('python3', [join(root, 'scripts/adoption.py'), 'required', '--claims', join(dir, 'pre-raw.json')], { encoding: 'utf-8' });
  writeFileSync(join(dir, 'pre.json'), req.stdout);
  return spawnSync('python3', [join(root, 'scripts/adoption.py'), 'check', '--pre', join(dir, 'pre.json'), '--post', join(dir, 'post.json'), '--live', join(dir, 'live')], { encoding: 'utf-8' });
};

try {
  await startServer();
  const reg = await api('POST', '/services', { name, port: svcPort, host: '127.0.0.1', workdir: dir, startCommand: command, source: 'manual' });
  t('service registered', reg.ok, JSON.stringify(reg).slice(0, 300));
  const started = await api('POST', `/services/${name}/start`);
  const pid1 = started.data?.pid;
  t('start runs it in its unit', started.ok && mainPid() === pid1, JSON.stringify(started).slice(0, 400));
  t('the unit restarts on failure, with a start limit', prop('Restart') === 'on-failure' && prop('StartLimitBurst') === '5' && /^60s?$|^1min$/.test(prop('StartLimitIntervalUSec')), `${prop('Restart')} ${prop('StartLimitBurst')} ${prop('StartLimitIntervalUSec')}`);

  // ---- crash with webx up ----
  process.kill(pid1, 'SIGKILL');
  const pid2 = await restartedFrom(pid1);
  t('webx up: systemd restarts the crashed service', pid2 > 0, `MainPID ${mainPid()} ${prop('ActiveState')}/${prop('SubState')}`);
  await sleep(7000); // more than one watchdog tick
  let view = (await api('GET', `/services/${name}`)).data;
  t('webx up: the watchdog follows the new MainPID', view?.run.state === 'running' && view.run.pid === pid2, JSON.stringify(view?.run).slice(0, 300));
  t('webx up: no second start: the same process still runs, restarted once', mainPid() === pid2 && prop('NRestarts') === '1', `MainPID ${mainPid()} NRestarts ${prop('NRestarts')}`);
  t('webx up: the restart is in the event log', (await events('service.systemd_restarted')).length === 1);
  t('webx up: the watchdog did not start it itself', !(await events('service.started')).some((e) => e.detail?.via === 'watchdog'));

  const pre = await claims();
  t('claims name the unit before the switch', pre.data?.units.includes(unit), JSON.stringify(pre.data));

  // ---- crash with webx down ----
  await killServer();
  process.kill(pid2, 'SIGKILL');
  const pid3 = await restartedFrom(pid2);
  t('webx down: systemd restarts the crashed service on its own', pid3 > 0 && alive(pid3), `MainPID ${mainPid()} ${prop('ActiveState')}/${prop('SubState')}`);

  await startServer();
  const post = await claims();
  view = (await api('GET', `/services/${name}`)).data;
  t('the next webx adopts the new pid as running', view?.run.state === 'running' && view.run.pid === pid3, JSON.stringify(view?.run).slice(0, 300));
  t('the next webx did not restart it', mainPid() === pid3 && prop('NRestarts') === '2', `MainPID ${mainPid()} NRestarts ${prop('NRestarts')}`);
  t('claims after the restart still name the unit', post.data?.ready && post.data.units.includes(unit), JSON.stringify(post.data));
  const g = gate(pre, post);
  t('redeploy adoption gate passes', g.status === 0, `${g.stdout}${g.stderr}`);
  t('the restart while webx was down is logged at boot', (await events('service.systemd_restarted')).length >= 1);

  // ---- systemd gives up, the watchdog takes over ----
  let last = pid3;
  for (let i = 0; i < 8 && prop('ActiveState') !== 'failed'; i++) {
    if (last > 0 && alive(last)) process.kill(last, 'SIGKILL');
    for (let j = 0; j < 30; j++) {
      await sleep(200);
      const pid = mainPid();
      if (prop('ActiveState') === 'failed' || (pid > 0 && pid !== last)) { last = pid; break; }
    }
  }
  let back = 0;
  for (let i = 0; i < 100 && !back; i++) {
    await sleep(200);
    const pid = mainPid();
    // service.started via watchdog is logged once the watchdog's own start finished its ready wait
    const byWatchdog = (await events('service.started')).some((e) => e.detail?.via === 'watchdog');
    if (byWatchdog && prop('ActiveState') === 'active' && pid > 0 && (await events('service.systemd_gave_up')).length > 0 && (await answers())) back = pid;
  }
  t('after systemd gives up the watchdog logs it and brings the service back', back > 0, `${prop('ActiveState')}/${prop('SubState')} events ${JSON.stringify((await events('service.systemd_gave_up')).length)}`);
  view = (await api('GET', `/services/${name}`)).data;
  t('the watchdog restart is the run of record', view?.run.state === 'running' && view.run.pid === back, JSON.stringify(view?.run).slice(0, 300));

  // ---- a user stop is final ----
  const stop = await api('POST', `/services/${name}/stop`, { signal: 'SIGTERM' });
  await sleep(3000);
  t('a stop is not undone by systemd', stop.ok && prop('ActiveState') !== 'active' && !(await answers()), `${prop('ActiveState')}/${prop('SubState')}`);
  const again = await api('POST', `/services/${name}/start`);
  const kpid = again.data?.pid ?? 0;
  t('start again after the stop', again.ok && kpid > 0 && mainPid() === kpid, JSON.stringify(again).slice(0, 400));
  const killed = await api('POST', `/services/${name}/kill`, { signal: 'SIGKILL' });
  await sleep(3500);
  t('a SIGKILL from the panel is not undone by systemd', killed.ok && kpid > 0 && !alive(kpid) && prop('ActiveState') !== 'active' && !(await answers()), `${prop('ActiveState')}/${prop('SubState')} MainPID ${mainPid()} ${JSON.stringify(killed).slice(0, 300)}`);
} catch (err) {
  fail++;
  console.log('  FAIL', err.stack);
} finally {
  sh('systemctl', '--user', 'stop', unit);
  sh('systemctl', '--user', 'reset-failed', unit);
  if (server && server.exitCode === null) server.kill('SIGKILL');
  if (fail > 0) console.log(readFileSync(join(dir, 'server.log'), 'utf-8').slice(-4000));
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
