// A service declares the hx-pxy egress group it goes out through; re-registering without it keeps it, null clears it
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Registry } from '../dist/registry.js';
import { RuntimeStore } from '../dist/runtime.js';
import { GroupStore } from '../dist/groups.js';
import { HealthMonitor } from '../dist/health.js';
import { ServiceControl } from '../dist/serviceControl.js';
import { createApiRouter } from '../dist/routes/api.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const dir = mkdtempSync(join(tmpdir(), 'webx-egress-'));
try {
  const registry = new Registry(dir);
  const control = new ServiceControl(registry, new RuntimeStore(dir), { killEnabled: false, dataDir: dir });
  const app = express();
  app.use('/api', express.json());
  app.use('/api', createApiRouter(registry, new HealthMonitor(async () => false), control, new GroupStore(dir), { killEnabled: false, dataDir: dir, bootedAt: Date.now() }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const send = (method, path, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  t('register with a group is 2xx', (await send('POST', '/services', { name: 'blog', port: 18080, egressGroup: ' 美国落地 ' })).ok);
  t('the group is stored trimmed', registry.get('blog')?.egressGroup === '美国落地');
  await send('POST', '/services', { name: 'blog', port: 18080, description: 'again' });
  t('re-registering without it keeps it', registry.get('blog')?.egressGroup === '美国落地');
  await send('PUT', '/services/blog', { port: 18080, egressGroup: null });
  t('null clears it', registry.get('blog')?.egressGroup === undefined);
  await send('PUT', '/services/blog', { port: 18080, egressGroup: 'x'.repeat(80) });
  t('a long name is cut to 64', registry.get('blog')?.egressGroup?.length === 64);
  const view = await (await fetch(`${base}/services/blog`)).json();
  t('the service view carries it', view.data.egressGroup?.length === 64);
  server.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
