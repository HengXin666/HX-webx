// What the redactor hides and what it leaves readable, and that a redacted value restores only when unchanged
import { REDACTED, redactArgv, redactCommand, redactEnv, redactMessage, redactPayload, restoreRedacted, RedactedValueError } from '../dist/redact.js';

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; console.log('  OK  ', name); } else { fail++; console.log('  FAIL', name, cond); } };
const R = REDACTED;

console.log('① commands');
const cases = [
  ['inline env assignment', 'env AQB_API_KEY=abc123def uv run app', `env AQB_API_KEY=${R} uv run app`],
  ['export with quotes', 'export GH_TOKEN="ghp_x y"; run', `export GH_TOKEN="${R}"; run`],
  ['--flag=value', 'app --api-key=abc --port=8080', `app --api-key=${R} --port=8080`],
  ['--flag value', 'app --token abc --port 8080', `app --token ${R} --port 8080`],
  ['--flag quoted', "app --password 'p w' -v", `app --password '${R}' -v`],
  ['camelCase flag', 'app --clientSecret s3cr3t', `app --clientSecret ${R}`],
  ['URL password', 'git clone https://bot:pa55@github.com/x.git', `git clone https://bot:${R}@github.com/x.git`],
  ['Bearer header', `curl -H 'Authorization: Bearer abcdef123'`, `curl -H 'Authorization: Bearer ${R}'`],
  ['query string', 'curl "https://x/y?api_key=abc&page=2"', `curl "https://x/y?api_key=${R}&page=2"`],
  ['JSON body', `curl -d '{"apiKey":"abc","n":1}'`, `curl -d '{"apiKey":"${R}","n":1}'`],
  ['known key shape', 'run sk-abcdefghijklmnopqrstuv', `run ${R}`],
  ['GitHub token shape', `run ghp_${'a1'.repeat(15)}`, `run ${R}`],
  ['long opaque token', `run ${'Ab1'.repeat(12)}`, `run ${R}`],
];
for (const [name, input, want] of cases) t(name, redactCommand(input) === want || redactCommand(input));

const keep = [
  'npm run dev -- --port 5173',
  'uv run -m quick_api --host 127.0.0.1',
  'node server.js --key-file /etc/app/key.pem TOKEN_PATH=/run/token',
  './run.sh start my-very-long-service-name-v2-production',
  'python3 -m http.server --no-auth serve',
  'cd /home/hx/Loli/code/HXLoLis/apps/some-project-with-a-long-name && ./run.sh',
];
for (const c of keep) t(`unchanged: ${c}`, redactCommand(c) === c);
t('already redacted is stable', redactCommand(redactCommand('a --token x')) === redactCommand('a --token x'));
t('messages keep commit hashes', redactMessage('deployed 0123456789abcdef0123456789abcdef01234567') === 'deployed 0123456789abcdef0123456789abcdef01234567');
t('messages still hide named secrets', redactMessage('failed: API_TOKEN=abc') === `failed: API_TOKEN=${R}`);

console.log('② argv and env');
t('argv flag then value', JSON.stringify(redactArgv(['app', '--token', 'abc', '--port', '1'])) === JSON.stringify(['app', '--token', R, '--port', '1']));
t('argv --flag=value', JSON.stringify(redactArgv(['app', '--secret=abc'])) === JSON.stringify(['app', `--secret=${R}`]));
t('argv flag followed by a flag keeps it', JSON.stringify(redactArgv(['app', '--auth', '--verbose'])) === JSON.stringify(['app', '--auth', '--verbose']));
const env = redactEnv({ OPENAI_API_KEY: 'x', DB_PASSWORD: 'y', LOG_LEVEL: 'debug', DSN: 'postgres://u:pw@h/db', OPAQUE: 'sk-abcdefghijklmnopqrstuv', EMPTY_TOKEN: '' });
t('env secret names hidden', env.OPENAI_API_KEY === R && env.DB_PASSWORD === R);
t('env plain value kept', env.LOG_LEVEL === 'debug');
t('env URL password hidden', env.DSN === `postgres://u:${R}@h/db`);
t('env secret-shaped value hidden', env.OPAQUE === R);
t('empty value stays empty', env.EMPTY_TOKEN === '');

console.log('③ payload walk');
const body = {
  ok: true,
  data: {
    services: [{ name: 'a', startCommand: 'x --token t', description: 'uses --token t', run: { command: 'x --token t', recentLog: 'API_KEY=k' } }],
    apps: [{ spec: { runner: { type: 'transient', exec: ['/bin/x', '--api-key', 'k'], env: { A_SECRET: 's' } } } }],
    processes: [{ pid: 1, command: 'x --password p', args: ['--password', 'p'] }],
    at: 5,
  },
};
const out = redactPayload(body);
t('startCommand', out.data.services[0].startCommand === `x --token ${R}`);
t('free fields such as description are untouched', out.data.services[0].description === 'uses --token t');
t('run.command and recentLog', out.data.services[0].run.command === `x --token ${R}` && out.data.services[0].run.recentLog === `API_KEY=${R}`);
t('app runner exec and env', out.data.apps[0].spec.runner.exec[2] === R && out.data.apps[0].spec.runner.env.A_SECRET === R);
t('process argv', out.data.processes[0].args[1] === R && out.data.processes[0].command === `x --password ${R}`);
t('numbers and booleans pass through', out.data.at === 5 && out.ok === true);
t('input is not mutated', body.data.services[0].startCommand === 'x --token t');

console.log('④ restore');
const stored = { startCommand: 'env K_TOKEN=real run', env: { A_KEY: 'real', B: 'b' }, runner: { exec: ['x', '--token', 'real'] } };
const view = redactPayload(stored);
const back = restoreRedacted({ ...view, description: 'd' }, stored);
t('unchanged command restores', back.startCommand === stored.startCommand);
t('unchanged env restores', back.env.A_KEY === 'real' && back.env.B === 'b');
t('unchanged argv restores', JSON.stringify(back.runner.exec) === JSON.stringify(stored.runner.exec));
const throws = (fn) => { try { fn(); return false; } catch (e) { return e instanceof RedactedValueError; } };
t('edited command with placeholder throws', throws(() => restoreRedacted({ startCommand: `${view.startCommand} -v` }, stored)));
t('placeholder on a new env key throws', throws(() => restoreRedacted({ env: { C_KEY: R } }, stored)));
t('placeholder without a stored entry throws', throws(() => restoreRedacted({ startCommand: `run --token ${R}` }, undefined)));
t('a real new value is taken as is', restoreRedacted({ startCommand: 'run --token new' }, stored).startCommand === 'run --token new');
t('placeholder in a free text field is left alone', restoreRedacted({ description: `see ${R}` }, stored).description === `see ${R}`);

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
