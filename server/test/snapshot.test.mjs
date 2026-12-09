// GET /api/snapshot: a strong ETag from the body, 304 on If-None-Match, a new tag when the content moves
import express from 'express';
import { createSnapshotRouter } from '../dist/routes/snapshot.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

let state = { version: 1, services: [{ name: 'a', online: true }] };
const app = express();
app.use('/api', createSnapshotRouter(async () => state));
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}/api/snapshot`;

const first = await fetch(url);
const etag = first.headers.get('etag');
const body = await first.json();
t('first read is 200', first.status === 200);
t('payload is wrapped as { ok, data }', body.ok === true && body.data.services[0].name === 'a');
t('ETag is strong (no W/ prefix)', typeof etag === 'string' && etag.startsWith('"') && !etag.startsWith('W/'));

const again = await fetch(url, { headers: { 'if-none-match': etag } });
t('same content with If-None-Match is 304', again.status === 304);
t('304 has no body', (await again.text()) === '');

const other = await fetch(url, { headers: { 'if-none-match': '"something-else"' } });
t('a stale tag gets the full body', other.status === 200);

state = { version: 1, services: [{ name: 'a', online: false }] };
const changed = await fetch(url, { headers: { 'if-none-match': etag } });
t('changed content is 200 even with the old tag', changed.status === 200);
t('changed content has a new tag', changed.headers.get('etag') !== etag);

server.close();
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
