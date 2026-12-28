// Fake managed service for lifecycle tests: answers on PORT (and EXTRA_PORT) with its VERSION
import http from 'node:http';

const port = Number(process.env.PORT);
const version = process.env.VERSION ?? '1';
const stopDelay = Number(process.env.STOP_DELAY_MS ?? 300);
const serve = (p) =>
  http
    .createServer((_q, s) => s.end(JSON.stringify({ version, port: p, canary: process.env.HX_WEBX_CANARY === '1' })))
    .listen(p, '127.0.0.1');

if (process.env.FAIL_AT_BOOT === '1') {
  console.log('fake-service: refusing to boot');
  process.exit(7);
}
serve(port);
if (process.env.EXTRA_PORT) serve(Number(process.env.EXTRA_PORT));
console.log(`fake-service v${version} listening on ${port}`);
if (process.env.CRASH_AFTER_MS) setTimeout(() => process.exit(9), Number(process.env.CRASH_AFTER_MS));
process.on('SIGTERM', () => {
  console.log('fake-service: SIGTERM, draining');
  setTimeout(() => process.exit(0), stopDelay);
});
