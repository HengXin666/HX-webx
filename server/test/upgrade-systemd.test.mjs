// Real systemd --user: a service started by an older webx into an hxwebx-*.scope is adopted untouched, moves to
// hx-app-svc-<name>.service on its next start, survives a webx SIGKILL in that unit, and the redeploy adoption
// gate (scripts/adoption.py) passes on what the next webx claims. HX_WEBX_REQUIRE_SYSTEMD=1 makes a missing manager fail
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, openSync, closeSync } from 'node:fs';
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
const dir = mkdtempSync(join(tmpdir(), 'hx-webx-upg-'));
const freePort = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const svcPort = await freePort();
const name = `legacy${process.pid}`;
const unit = `hx-app-svc-${name}.service`;
const scope = `hxwebx-${name}-${Date.now().toString(36)}.scope`;
const base = `http://127.0.0.1:${port}/api`;
const dataDir = join(dir, 'data');
const prop = (u, p) => sh('systemctl', '--user', 'show', u, '-p', p, '--value');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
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
const api = async (method, path, body) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
const claims = async () => {
  let c;
  for (let i = 0; i < 50; i++) { c = await api('GET', '/apps/claims'); if (c.data?.ready) break; await sleep(100); }
  return c;
};
const gate = (pre, post) => {
  writeFileSync(join(dir, 'pre-raw.json'), JSON.stringify(pre));
  writeFileSync(join(dir, 'post.json'), JSON.stringify(post));
  writeFileSync(join(dir, 'live'), sh('systemctl', '--user', 'list-units', '--plain', '--no-legend', '--state=active,reloading,activating,deactivating').split('\n').map((l) => l.split(/\s+/)[0]).join('\n'));
  const req = spawnSync('python3', [join(root, 'scripts/adoption.py'), 'required', '--claims', join(dir, 'pre-raw.json')], { encoding: 'utf-8' });
  writeFileSync(join(dir, 'pre.json'), req.stdout);
  return spawnSync('python3', [join(root, 'scripts/adoption.py'), 'check', '--pre', join(dir, 'pre.json'), '--post', join(dir, 'post.json'), '--live', join(dir, 'live')], { encoding: 'utf-8' });
};

let legacy = null;
try {
  // What a webx from before the launcher left behind: a service in its own scope, recorded by pid
  legacy = spawn('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--unit', scope, '--', '/bin/bash', '-c', command], { cwd: dir, detached: true, stdio: 'ignore' });
  legacy.unref();
  for (let i = 0; i < 50 && prop(scope, 'ActiveState') !== 'active'; i++) await sleep(100);
  await sleep(500);
  const pid0 = legacy.pid;
  t('legacy service runs in its hxwebx scope', prop(scope, 'ActiveState') === 'active' && readFileSync(`/proc/${pid0}/cgroup`, 'utf-8').includes(scope));
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'runtime.json'), JSON.stringify({ version: 1, updatedAt: Date.now(), runs: { [name]: { pid: pid0, pgid: pid0, startedAt: Date.now(), logFile: join(dataDir, 'logs', `${name}.log`), command, mode: 'host', state: 'running' } } }));

  await startServer();
  const reg = await api('POST', '/services', { name, port: svcPort, host: '127.0.0.1', workdir: dir, startCommand: command, source: 'manual' });
  t('service registered', reg.ok, JSON.stringify(reg).slice(0, 300));
  let view = (await api('GET', `/services/${name}`)).data;
  t('new webx adopts the scope run by pid, untouched', view?.run.state === 'running' && view.run.pid === pid0 && alive(pid0) && !view.run.unit, JSON.stringify(view?.run).slice(0, 300));
  let c = (await claims()).data;
  t('claims name the legacy scope from its cgroup', c?.units.includes(scope) && c.services.some((s) => s.name === name && s.unit === scope), JSON.stringify(c));

  // The user restarts it: stop the scope run, start again into a unit
  const stopped = await api('POST', `/services/${name}/stop`, { signal: 'SIGTERM' });
  t('stop ends the legacy run', stopped.ok && !alive(pid0), JSON.stringify(stopped).slice(0, 300));
  const started = await api('POST', `/services/${name}/start`);
  t('start succeeds', started.ok && started.data.online, JSON.stringify(started).slice(0, 500));
  const pid1 = started.data?.pid;
  t(`start runs it in ${unit}`, prop(unit, 'ActiveState') === 'active' && Number(prop(unit, 'MainPID')) === pid1 && readFileSync(`/proc/${pid1}/cgroup`, 'utf-8').includes(unit));
  t('the old scope is gone', prop(scope, 'ActiveState') !== 'active');
  view = (await api('GET', `/services/${name}`)).data;
  t('the run records its unit', view?.run.unit === unit && view.run.state === 'running');
  const pre = await claims();
  t('claims name the unit; the launcher does not list it as an orphan', pre.data.units.includes(unit) && !pre.data.orphans.includes(unit), JSON.stringify(pre.data));

  server.kill('SIGKILL');
  await new Promise((r) => server.once('exit', r));
  await sleep(500);
  t('after webx SIGKILL the service unit still runs the same process', prop(unit, 'ActiveState') === 'active' && alive(pid1));

  await startServer();
  const post = await claims();
  view = (await api('GET', `/services/${name}`)).data;
  t('the next webx adopts it without a restart', view?.run.state === 'running' && view.run.pid === pid1 && Number(prop(unit, 'MainPID')) === pid1);
  const g = gate(pre, post);
  t('redeploy adoption gate passes on the real claims', g.status === 0, `${g.stdout}${g.stderr}`);
  const g2 = gate(pre, { ok: true, data: { ...post.data, units: post.data.units.filter((u) => u !== unit) } });
  t('the gate fails when the next webx drops the unit', g2.status === 1 && g2.stdout.includes(unit), g2.stdout);
  const logs = await api('GET', `/services/${name}/logs?tail=50`);
  t('logs of a unit run come from journald', logs.ok && logs.data.logFile === `journal:${unit}` && /Serving HTTP/.test(logs.data.content), JSON.stringify(logs).slice(0, 400));

  const stop2 = await api('POST', `/services/${name}/stop`, { signal: 'SIGTERM' });
  t('stop ends the unit', stop2.ok && !alive(pid1) && prop(unit, 'ActiveState') !== 'active', JSON.stringify(stop2).slice(0, 300));
} catch (err) {
  fail++;
  console.log('  FAIL', err.stack);
} finally {
  sh('systemctl', '--user', 'stop', unit, scope);
  sh('systemctl', '--user', 'reset-failed', unit);
  if (server && server.exitCode === null) server.kill('SIGKILL');
  if (fail > 0) console.log(readFileSync(join(dir, 'server.log'), 'utf-8').slice(-3000));
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
