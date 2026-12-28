// POST /api/run: allocates a sticky high port, injects PORT, reuses a running instance, and the address book lists it
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.HX_WEBX_PORT_RANGE = '34500-34600';
process.env.HX_WEBX_ESCAPE_CGROUP = '0';
const { Registry } = await import('../dist/registry.js');
const { RuntimeStore } = await import('../dist/runtime.js');
const { HealthMonitor } = await import('../dist/health.js');
const { ServiceControl } = await import('../dist/serviceControl.js');
const { createRunRouter } = await import('../dist/routes/run.js');
const { createPortsRouter } = await import('../dist/routes/ports.js');

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const dir = mkdtempSync(join(tmpdir(), 'runtest-'));
const work = mkdtempSync(join(tmpdir(), 'runtest-work-'));
const registry = new Registry(dir);
const runtime = new RuntimeStore(dir);
const health = new HealthMonitor();
const control = new ServiceControl(registry, runtime, { killEnabled: true, dataDir: dir });
const app = express();
app.use(express.json());
app.use('/api', createRunRouter({ registry, control, health }));
app.use('/api', createPortsRouter({ registry, health, control }));
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const post = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const cmd = `exec node -e "require('http').createServer((q,r)=>{r.statusCode=404;r.end()}).listen(process.env.PORT,'127.0.0.1')"`;

console.log('① a new name gets a port from the range and comes up');
const a = await post('/run', { name: 'demo-a', cmd, cwd: work });
t('ok', a.ok === true);
t('port is in the configured range', a.data.port >= 34500 && a.data.port <= 34600);
t('a 404 answer counts as online', a.data.online === true && a.data.reused === false);
t('url and logs are given', a.data.url.includes(`:${a.data.port}`) && a.data.logs === '/api/services/demo-a/logs');

console.log('② same command again reuses the running instance and the port');
const again = await post('/run', { name: 'demo-a', cmd, cwd: work });
t('reused, same port', again.data.reused === true && again.data.port === a.data.port);

console.log('③ a second name gets a different port; allocation is sticky by name');
const b = await post('/run', { name: 'demo-b', cmd, cwd: work });
t('different port', b.ok && b.data.port !== a.data.port);
const sticky = await post('/ports/allocate', { name: 'demo-a' });
t('allocate returns the registered port for a known name', sticky.data.port === a.data.port && sticky.data.sticky === true);

console.log('④ the address book lists both');
const ports = await (await fetch(`${base}/ports`)).json();
const row = ports.data.rows.find((r) => r.port === a.data.port);
t('row carries the service and is listening', row && row.service === 'demo-a' && row.listening === true && row.inRange === true);

console.log('⑤ bad input is refused');
t('relative cwd is refused', (await post('/run', { name: 'x', cmd, cwd: 'rel' })).ok === false);
t('missing cmd is refused', (await post('/run', { name: 'x', cwd: work })).ok === false);

console.log('⑥ stop frees the port');
for (const n of ['demo-a', 'demo-b']) await control.stopAny(registry.get(n));
const after = await (await fetch(`${base}/ports`)).json();
t('nothing listens any more', !after.data.rows.find((r) => r.port === a.data.port).listening);

server.close();
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
