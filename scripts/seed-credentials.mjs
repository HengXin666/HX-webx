#!/usr/bin/env node
/**
 * 把凭据播种进 HX-WebX 的代填库。
 *
 * ## 为什么是"播种"而不是"让 HX-WebX 直接读那个文件"
 *
 * 凭据的**权威源**是本仓的 `.secrets/credentials.json` (见 AGENTS.md: 内部服务凭据
 * 统一登记在那里, 被 gitignore 挡住)。而 HX-WebX 需要的是**另一种形状**:
 * 它要的是"注入用的头长什么样"(bearer / basic / form-login), 不是"这条凭据的用途说明"。
 *
 * 所以这里做一次**翻译**: 读权威源 → 转成 HX-WebX 的代填格式 → 写进它的 data 目录。
 * 不把两个文件合并成一个的理由: 它们的生命周期与读者都不同 —— `credentials.json`
 * 是给人/脚本查的台账 (带 purpose/usage/added), 而 HX-WebX 那份是**运行时配置**,
 * 面板会去列它、删它。混在一起会让"我改了这个会不会影响那个"永远说不清。
 *
 * ## 用法
 *
 *   node scripts/seed-credentials.mjs --data-dir <HX-WebX 容器 data 目录> \
 *        --source <本仓 .secrets/credentials.json>
 *
 * 已存在的条目**不覆盖** —— 面板里手工调过的值优先于播种值, 否则每次播种都会
 * 把用户的调整冲掉 (那种"改了又变回去"最难查)。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!k?.startsWith('--')) throw new Error(`无法识别的参数: ${k}`);
    out[k.slice(2)] = v;
  }
  return out;
}

/**
 * 从**扁平台账**翻译成 HX-WebX 的代填格式。
 *
 * 台账的形状是 `<service>.<key> = {value, service, purpose, usage}` (扁平, 一条一个文件项),
 * 而 HX-WebX 要的是 `<service> = {type, ...}` (一个服务一条, 含注入方式)。这里的映射
 * 是**按后缀约定**的 —— 它是本仓既有的命名约定, 不是这里新发明的:
 *   `*.api_key` / `*.admin_auth` / `*.custom_auth` → bearer (或自定义 header)
 *   `*.user` + `*.pass`                          → basic
 *   `qbittorrent.webui_*`                        → form-login
 */
function translate(flat) {
  const byService = new Map();
  for (const [key, entry] of Object.entries(flat)) {
    const dot = key.indexOf('.');
    if (dot < 0) continue;
    const svc = key.slice(0, dot);
    const field = key.slice(dot + 1);
    if (!byService.has(svc)) byService.set(svc, {});
    byService.get(svc)[field] = entry?.value;
  }

  const out = {};
  for (const [svc, f] of byService) {
    // qBittorrent: 表单登录换 SID (改不动的第三方镜像, 只能代它去登录)
    if (f.webui_user && f.webui_pass) {
      out[svc === 'qbittorrent' ? 'qbittorrent' : svc] = {
        type: 'form-login',
        loginPath: f.login_path ?? '/api/v2/auth/login',
        username: f.webui_user,
        password: f.webui_pass,
        cookieName: 'SID',
        note: 'HX-WebX 代登录换 SID 后注入 (下游零改动)',
      };
      continue;
    }
    // Basic: 有 user + pass
    if (f.user && f.pass) {
      out[svc] = { type: 'basic', username: f.user, password: f.pass, note: 'HTTP Basic 代填' };
      continue;
    }
    // Bearer: api_key / admin_auth
    const token = f.api_key ?? f.admin_auth ?? f.custom_auth;
    if (token) {
      out[svc] = { type: 'bearer', token, note: 'Authorization: Bearer 代填' };
    }
  }
  // 服务名对齐 HX-WebX 的**注册名**: 代填是按注册名查的, 名字对不上就等于没配。
  // 这里做一次显式改名, 而不是让注册名去迁就凭据名。
  const aliases = {
    'hx-email': 'hx-email',
    'gh-pool': 'gh-pool-api',
    'hx-pxy': 'hx-pxy',
    qbittorrent: 'qbittorrent',
  };
  const renamed = {};
  for (const [svc, cred] of Object.entries(out)) {
    const target = aliases[svc] ?? svc;
    renamed[target] = cred;
  }
  return renamed;
}

const args = parseArgs(process.argv);
const dataDir = args['data-dir'];
const source = args.source;
if (!dataDir || !source) {
  console.error('用法: node scripts/seed-credentials.mjs --data-dir <dir> --source <credentials.json>');
  process.exit(2);
}
if (!existsSync(source)) {
  console.error(`权威凭据源不存在: ${source}`);
  process.exit(2);
}

const flat = JSON.parse(readFileSync(source, 'utf-8'));
const incoming = translate(flat);

const target = join(dataDir, 'credentials.json');
mkdirSync(dirname(target), { recursive: true });
const existing = existsSync(target) ? JSON.parse(readFileSync(target, 'utf-8')) : {};

const added = [];
const kept = [];
for (const [svc, cred] of Object.entries(incoming)) {
  if (svc in existing) kept.push(svc);
  else {
    existing[svc] = cred;
    added.push(svc);
  }
}

writeFileSync(target, JSON.stringify(existing, null, 2), { mode: 0o600 });
chmodSync(target, 0o600);

console.log(`已播种: ${added.length} 个新条目${added.length ? ` (${added.join(', ')})` : ''}`);
if (kept.length) console.log(`跳过已存在 (保持不变): ${kept.join(', ')}`);
console.log(`当前共 ${Object.keys(existing).length} 个服务已接代填`);
console.log('注意: 需重启 HX-WebX 服务端才会加载新条目 (它在启动时读一次)。');
