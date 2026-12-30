# Agent Note: 只给口令登录会话注入的凭据头 (sessionOnly)

Status: implemented

## Problem

HX-BCP 控制台经 `/proxy/hx-browser/` 打开时, 人已经用口令登录了 HX-WebX, 控制台仍弹「解锁人类通道」要本机令牌. 维护者的威胁模型: 完全控制本机的进程本来就能伪造任何东西, 不防; 要防的是 HX-WebX 把人类凭据主动交给 Agent 通道 (agent token / Bearer / api key 请求, 接口, 配置, 日志).

现有的头凭据 (`bearer` / `basic` / `header`) 对所有经过代理的请求都注入, 包括 agent token 发起的, 不能用来承载人类身份.

## Decision

- `HeaderCredential.sessionOnly: true`: `headersFor` 不再无条件注入它; 由 `routes/proxy.ts` 的 `applyInject` 对每个请求 (HTTP 与 WS 升级同一处) 调 `guard.isPasswordSession`: 会话 Cookie 签名有效, 且请求不带 `Authorization` 和 `x-api-key`, 才注入; 否则 `removeHeader` 剥掉客户端自带的同名头, 防止经代理伪造.
- 判定读请求自己的头, 不读 `req.authVia`: WS 升级不经过 guard, 而回环免登录在 guard 里被记成 `session`, 它分不出人和本机脚本, 不能当人类证明.
- 密钥只在 `credentials.json` (0600); `/api/credentials` 只回掩码, 并标 `(仅登录会话)`.
- 第一个用户是 HX-BCP: `hx-browser` 配 `x-bcp-webx-human`, 值等于 `~/.bcp/webx.secret`, BCP 侧见它的 `.agents/notes/implemented/feature/2026-12-30-webx-human-lane.md`.

## Alternatives considered

- **什么都不做, 继续每 12 小时在控制台粘令牌**: 零改动; 但人已经在 HX-WebX 登录过, 维护者明确要去掉这一步.
- **复用普通 `header` 凭据**: 不用改代码; 但 agent token 请求也会被注入, 等于把人类身份交给 Agent 通道.
- **按 `req.authVia === 'session'` 判**: 少一次 HMAC; 但回环免登录也被记成 session, 且 WS 升级根本不带它.
- **只靠 `X-HX-Webx-Proxied-For` 让下游信任**: 任何客户端都能写这个头, 不是证明.

## Consequences

- 本机未登录直接用 `localhost:36000` 的访问不注入, BCP 控制台仍会要解锁; 登录一次 HX-WebX 即可.
- 撤销: 删 `hx-browser` 的凭据条目, 或在 BCP 侧重跑 `bcp-lane webx-issue` 让旧值失效.

## Verification

`server/test/sessionheader.test.mjs` (CI `npm run test:sessionheader`): 会话注入, 伪造头在会话请求里被换成真值; agent token / 下游 Bearer / x-api-key 加会话 Cookie 都不注入; 无会话或坏会话时伪造头被剥; 其它服务不出现这个头; 面板列表不含明文.
