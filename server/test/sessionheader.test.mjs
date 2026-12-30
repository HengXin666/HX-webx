// sessionOnly 头凭据: 只有口令登录会话经 /proxy 的请求被注入, Bearer / api key / 未登录都不注入, 客户端伪造的同名头被剥掉
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import express from 'express';
import { Auth, SESSION_COOKIE } from '../dist/auth.js';
import { createGuard } from '../dist/guard.js';
import { CredentialStore } from '../dist/credentials.js';
import { SessionBroker } from '../dist/broker.js';
import { Registry } from '../dist/registry.js';
import { HealthMonitor } from '../dist/health.js';
import { createProxyRouter } from '../dist/routes/proxy.js';

process.env.HX_WEBX_AUTH_PASSWORD = 'test-password';
let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name); } };

const HEADER = 'x-bcp-webx-human';
const SECRET = 'webx-secret-placeholder';
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

const echo = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.headers));
});
const echoPort = await listen(echo);

const dir = mkdtempSync(join(tmpdir(), 'webx-session-header-'));
const auth = new Auth({ dataDir: dir });
const registry = new Registry(dir);
const now = Date.now();
registry.register({ name: 'hx-browser', host: '127.0.0.1', port: echoPort, protocol: 'http', source: 'manual', createdAt: now, updatedAt: now, ttlMs: 0 });
registry.register({ name: 'plain', host: '127.0.0.1', port: echoPort, protocol: 'http', source: 'manual', createdAt: now, updatedAt: now, ttlMs: 0 });
const credentials = new CredentialStore(dir);
credentials.set('hx-browser', { type: 'header', name: HEADER, value: SECRET, sessionOnly: true });
const app = express();
app.use(createGuard({ auth, enabled: true }));
app.use('/proxy', createProxyRouter({ registry, health: new HealthMonitor(async () => true), credentials, broker: new SessionBroker(), agentToken: auth.agentToken, auth }));
const webx = http.createServer(app);
const port = await listen(webx);

const session = `${SESSION_COOKIE}=${encodeURIComponent(auth.issueSession())}`;
const get = async (svc, headers) => {
  const r = await fetch(`http://127.0.0.1:${port}/proxy/${svc}/api/v1/lane/session`, { headers });
  return r.json();
};

console.log('① 口令登录会话: 注入共享密钥');
let h = await get('hx-browser', { cookie: session });
t('会话请求带上 x-bcp-webx-human', h[HEADER] === SECRET);
t('HX-WebX 会话 Cookie 不转发给下游', !String(h.cookie ?? '').includes(SESSION_COOKIE));
h = await get('hx-browser', { cookie: session, [HEADER]: 'forged' });
t('会话请求里客户端自带的同名头被换成真值', h[HEADER] === SECRET);

console.log('② Bearer / api key 请求: 不注入');
h = await get('hx-browser', { authorization: `Bearer ${auth.agentToken}`, cookie: session });
t('agent token 加会话 Cookie 仍不注入', h[HEADER] === undefined);
h = await get('hx-browser', { authorization: 'Bearer downstream-key', cookie: session });
t('下游 Bearer 加会话 Cookie 不注入', h[HEADER] === undefined);
h = await get('hx-browser', { 'x-api-key': 'k', cookie: session });
t('x-api-key 加会话 Cookie 不注入', h[HEADER] === undefined);

console.log('③ 伪造: 没有有效会话时同名头被剥掉');
h = await get('hx-browser', { [HEADER]: 'forged' });
t('回环免登录的请求不注入, 伪造头被剥', h[HEADER] === undefined);
h = await get('hx-browser', { cookie: `${SESSION_COOKIE}=bad.sig`, [HEADER]: 'forged' });
t('无效会话 Cookie 不注入, 伪造头被剥', h[HEADER] === undefined);
h = await get('hx-browser', { authorization: `Bearer ${auth.agentToken}`, [HEADER]: SECRET });
t('agent 自带真值也被剥', h[HEADER] === undefined);

console.log('④ 其它服务不受影响');
h = await get('plain', { cookie: session });
t('未配置 sessionOnly 的服务不出现这个头', h[HEADER] === undefined);

console.log('⑤ 面板只看到掩码');
const listed = credentials.listForPanel().find((c) => c.service === 'hx-browser');
t('列表不含明文', listed && !listed.hint.includes(SECRET) && listed.hint.includes('仅登录会话'));

webx.close();
echo.close();
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
