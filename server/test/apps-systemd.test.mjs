// Real systemd --user: webx is SIGKILLed, the app it started keeps running, systemd restarts it while webx is
// gone, and the next webx adopts it without restarting it. HX_WEBX_REQUIRE_SYSTEMD=1 turns a missing manager into a failure
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, openSync, closeSync } from 'node:fs';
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
const dir = mkdtempSync(join(tmpdir(), 'hx-webx-sd-'));
const id = `ci-${process.pid}`;
const unit = `hx-app-${id}.service`;
const port = await new Promise((r) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}/api`;
const prop = (p) => sh('systemctl', '--user', 'show', unit, '-p', p, '--value');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ancestors = (pid) => {
  const out = [];
  for (let p = pid; p > 1; ) {
    const m = /PPid:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, 'utf-8'));
    p = Number(m?.[1] ?? 0);
    out.push(p);
  }
  return out;
};

let server = null;
const startServer = async () => {
  const log = openSync(join(dir, 'server.log'), 'a');
  server = spawn(process.execPath, [join(root, 'server/dist/index.js')], {
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      PORT: String(port),
      HX_WEBX_DATA_DIR: join(dir, 'data'),
      HX_WEBX_AUTH: 'off',
      HX_WEBX_HOST_TOKEN_PATH: join(dir, 'agent-token'),
      HX_WEBX_RESOURCES: 'false',
      HX_WEBX_APP_TICK_MS: '1000',
      OPEN_BROWSER: 'false',
    },
  });
  closeSync(log);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return; } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server did not come up:\n${readFileSync(join(dir, 'server.log'), 'utf-8').slice(-2000)}`);
};
const api = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return res.json();
};
const appView = async () => (await api('GET', '/apps')).data.apps.find((a) => a.id === id);

try {
  await startServer();
  const created = await api('POST', '/apps', {
    id, title: 'CI app', kind: 'service',
    runner: { type: 'transient', exec: ['/bin/sh', '-c', 'echo hello-from-app; exec sleep 600'], restart: 'on-failure', restartSec: 1 },
  });
  t('app registered', created.ok, JSON.stringify(created));
  const started = await api('POST', `/apps/${id}/start`);
  t('start returns running', started.ok && started.data.state === 'running', JSON.stringify(started));
  const pid1 = started.data?.mainPid;
  t('main pid is known', Number.isInteger(pid1) && alive(pid1));
  t('app is not a descendant of webx', !ancestors(pid1).includes(server.pid));
  const cg = readFileSync(`/proc/${pid1}/cgroup`, 'utf-8');
  const serverCg = readFileSync(`/proc/${server.pid}/cgroup`, 'utf-8').trim().split(':').pop();
  t('app runs in its own unit cgroup, outside webx', cg.includes(unit) && !cg.includes(`${serverCg}/`), cg);

  server.kill('SIGKILL');
  await new Promise((r) => server.once('exit', r));
  await sleep(500);
  t('after webx SIGKILL the unit is still active', prop('ActiveState') === 'active');
  t('after webx SIGKILL the same process still runs', alive(pid1) && Number(prop('MainPID')) === pid1);

  process.kill(pid1, 'SIGKILL');
  let pid2 = 0;
  for (let i = 0; i < 100 && !(pid2 > 0 && pid2 !== pid1 && prop('ActiveState') === 'active'); i++) { await sleep(100); pid2 = Number(prop('MainPID')); }
  t('systemd restarts the crashed app while webx is down', pid2 > 0 && pid2 !== pid1 && Number(prop('NRestarts')) === 1, `pid2=${pid2} restarts=${prop('NRestarts')}`);

  await startServer();
  let v;
  for (let i = 0; i < 50; i++) { v = await appView(); if (v?.adoptedAt) break; await sleep(100); }
  t('new webx adopts the running app', v?.state === 'running' && v.adoptedAt !== null && v.origin === 'launcher', JSON.stringify(v));
  t('adoption keeps the same process', v?.mainPid === pid2 && alive(pid2));
  await sleep(1500);
  t('adoption did not restart anything', Number(prop('NRestarts')) === 1 && Number(prop('MainPID')) === pid2);
  t('memory usage is read from the unit', v?.memoryBytes === null || v.memoryBytes > 0);
  const logs = await api('GET', `/apps/${id}/logs?lines=50`);
  t('logs come from journald', logs.ok && logs.data.lines.some((l) => l.includes('hello-from-app')), JSON.stringify(logs).slice(0, 400));

  const stopped = await api('POST', `/apps/${id}/stop`);
  t('stop ends the unit', stopped.ok && stopped.data.state === 'stopped' && !alive(pid2));
} catch (err) {
  fail++;
  console.log('  FAIL', err.message);
} finally {
  sh('systemctl', '--user', 'stop', unit);
  sh('systemctl', '--user', 'reset-failed', unit);
  if (server && server.exitCode === null) server.kill('SIGKILL');
  if (fail > 0) console.log(readFileSync(join(dir, 'server.log'), 'utf-8').slice(-3000));
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
