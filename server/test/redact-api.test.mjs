// Secrets in service commands, argv and env never leave /api or reach a webx-written log, for any caller; the edit form round-trips them
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Auth } from '../dist/auth.js';
import { createGuard } from '../dist/guard.js';
import { Registry } from '../dist/registry.js';
import { RuntimeStore } from '../dist/runtime.js';
import { GroupStore } from '../dist/groups.js';
import { HealthMonitor } from '../dist/health.js';
import { ServiceControl } from '../dist/serviceControl.js';
import { EventStore } from '../dist/events.js';
import { runHostCommand } from '../dist/hostExec.js';
import { createApiRouter } from '../dist/routes/api.js';
import { createSnapshotRouter } from '../dist/routes/snapshot.js';

const redact = await import('../dist/redact.js').catch(() => null);

process.env.HX_WEBX_AUTH_PASSWORD = 'test-password';
let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const KEY = 'aqbkey0123456789abcdefghijklmnopqrstuv';
const TOKEN = 'tk7'.repeat(5);
const OPENAI = `sk-${'fake'.repeat(6)}`;
const PASS = 'hunter2hunter2';
const SECRETS = [KEY, TOKEN, OPENAI, PASS];
const leaks = (text) => SECRETS.filter((s) => text.includes(s));

const dir = mkdtempSync(join(tmpdir(), 'webx-redact-'));
try {
  const auth = new Auth({ dataDir: dir });
  const registry = new Registry(dir);
  const now = Date.now();
  const startCommand = `env AQB_WORKSPACE=/srv/w AQB_API_KEY=${KEY} uv run -m quick_api --token ${TOKEN} --port 9`;
  const preStart = `curl -fsS https://bot:${PASS}@example.com/pull`;
  registry.register({
    name: 'quick', host: '127.0.0.1', port: 9, protocol: 'http', source: 'manual', createdAt: now, updatedAt: now, ttlMs: 0,
    workdir: dir, startCommand, preStart, env: { OPENAI_API_KEY: OPENAI, LOG_LEVEL: 'debug' },
  });
  const control = new ServiceControl(registry, new RuntimeStore(dir), { killEnabled: true, dataDir: dir });
  const health = new HealthMonitor(async () => false);
  const groups = new GroupStore(dir);

  const app = express();
  app.use('/api', express.json());
  app.use(createGuard({ auth, enabled: true }));
  if (redact) app.use('/api', redact.redactResponses);
  app.use('/api', createApiRouter(registry, health, control, groups, { killEnabled: true, dataDir: dir, bootedAt: now }));
  app.use('/api', createSnapshotRouter(async () => ({ services: registry.list().map((s) => ({ ...s, run: control.buildRunView(s, false) })) })));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const bearer = { authorization: `Bearer ${auth.agentToken}` };

  console.log('① no read endpoint returns a secret, with or without credentials');
  for (const [who, headers] of [['loopback without credentials', {}], ['agent token', bearer]]) {
    for (const path of ['/services', '/services/quick', '/snapshot']) {
      const text = await (await fetch(base + path, { headers })).text();
      t(`${who} GET ${path} leaks nothing (${leaks(text).length} found)`, leaks(text).length === 0 && text.includes('[REDACTED]'));
    }
  }
  const view = (await (await fetch(`${base}/services/quick`)).json()).data;
  t('non-secret parts of the command stay readable', view.startCommand?.includes('AQB_WORKSPACE=/srv/w') && view.startCommand.includes('--port 9'));
  t('non-secret env values stay readable', view.env?.LOG_LEVEL === 'debug');
  t('run.command is redacted too', typeof view.run?.command === 'string' && leaks(view.run.command).length === 0);

  console.log('② the edit form puts back what it read without losing the secrets');
  const { name: _n, run: _r, groups: _g, online: _o, lastCheckedAt: _l, failCount: _f, createdAt: _c, updatedAt: _u, ...body } = view;
  const put = await fetch(`${base}/services/quick`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, description: 'edited' }) });
  t('PUT of the redacted view is 200', put.status === 200);
  const stored = registry.get('quick');
  t('stored start command keeps the real key', stored.startCommand === startCommand);
  t('stored preStart keeps the real password', stored.preStart === preStart);
  t('stored env keeps the real value', stored.env?.OPENAI_API_KEY === OPENAI);
  t('the edit itself landed', stored.description === 'edited');
  const disk = readFileSync(join(dir, 'registry.json'), 'utf-8');
  t('registry.json never holds the placeholder', !disk.includes('[REDACTED]'));

  const changed = await fetch(`${base}/services/quick`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, startCommand: `${view.startCommand} --verbose` }) });
  t('a changed command that still carries the placeholder is refused', changed.status === 400);
  t('the refused edit left the entry alone', registry.get('quick').startCommand === startCommand);

  const fresh = await fetch(`${base}/services`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'other', port: 10, startCommand: 'run --api-key [REDACTED]' }) });
  t('a new service cannot be registered with the placeholder', fresh.status === 400);
  server.close();

  console.log('③ webx-written logs');
  const logFile = join(dir, 'logs', 'quick.log');
  await runHostCommand(control.host, { workdir: dir, command: `true --password=${PASS} API_TOKEN=${TOKEN}`, label: 'preStart', logFile, timeoutMs: 5000 });
  const log = readFileSync(logFile, 'utf-8');
  t(`hostExec command line is redacted (${leaks(log).length} found)`, log.includes('preStart: ') && leaks(log).length === 0);
  const events = new EventStore(dir);
  events.append({ level: 'error', type: 'service.start_failed', service: 'quick', message: `start failed: uv run --token ${TOKEN}`, detail: { cmd: `AQB_API_KEY=${KEY} uv run` } });
  const evDisk = readFileSync(events.fileFor(), 'utf-8');
  t('event message and detail are redacted on disk', leaks(evDisk).length === 0 && evDisk.includes('[REDACTED]'));
  t('event read back is redacted', leaks(JSON.stringify(events.list())).length === 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
