# Agent Note: /api 回显的命令与 env 统一脱敏

Status: implemented

## Problem

`GET /api/services`, `/api/services/:name`, `/api/snapshot`, `/api/groups*`, `/api/apps/:id`, `/api/apps/discover`, `/api/ports/:port` 原样回 `startCommand`, `preStart`, `env`, `run.command` 和进程 argv. 门禁对回环请求免登录 (`server/src/guard.ts`, 主人定的规则), 所以本机任何进程一条裸 `curl` 就拿到全部命令. 实测主人机器上有两个服务把 API key 以内联 `NAME=value` 写在启动命令里, 它们因此暴露给本机所有调用方, 也会被 Agent 把 `/api/services` 的输出贴进对话和日志.

webx 自己写的日志也带命令: `hostExec` 把 `[hx-webx] <时间> preStart: <命令>` 追加进服务日志, 再经 `/api/services/:name/logs` 和 `run.recentLog` 回给面板.

## Decision

- `server/src/redact.ts` 是唯一的脱敏器. 命令串里按名字遮住值: 名字的最后一个词是 key, token, secret, password, auth, credential, cookie 一类时 (`--api-key x`, `--token=x`, `AQB_API_KEY=x`, `"apiKey":"x"`, `?api_key=x`), 另外遮 URL 里的口令, `Bearer`/`Basic` 后的值, 已知密钥形状 (`sk-`, `ghp_`, `xox?-`, `AKIA`, `AIza`, `hxw_`, JWT) 和 32 位以上混有数字的不透明串. 占位符是 `[REDACTED]`
- 在 `/api` 出口统一做: 门禁之后挂 `redactResponses` 包住 `res.json`, snapshot 路由自己拼正文所以显式调 `redactPayload`. 按字段名生效 (`startCommand`, `preStart`, `command`, `cmdline`, `args`, `exec`, `env`, `recentLog`), 不管字段在第几层, 所以以后新增的路由默认被覆盖, 和门禁选白名单是同一个理由
- 所有调用方看到同一份脱敏结果, 带 agent token 或会话也一样. 不提供 reveal 接口: 面板唯一要原值的地方是编辑表单, 它靠下一条回写; 真要看原值的人在宿主上读 `registry.json`
- 回写: 编辑表单把读到的整项 PUT 回来. `restoreRedacted` 对每个上述字段比较: 等于 `redact(原值)` 就换回原值; 带占位符但不等 (改了命令却留着占位符, 或新建时就带) 返回 400. 所以保存永远不会把 `[REDACTED]` 写进 `registry.json` / `apps.json`. 服务的 POST/PUT 和 APP 的 POST/PUT 都走它
- 日志: `hostExec` 的命令行写入前脱敏; 事件的 `message` 和字符串 `detail` 在 `EventStore.append` 时脱敏; `/api/services/:name/logs` 的 `content` 回给调用方前脱敏. 事件和日志用 `redactMessage`, 不做不透明长串的猜测, 否则提交哈希也会被遮
- `scripts/redeploy.sh` 的接管闸门本来就带 agent token, 只读 `units`, `run.unit`, `run.cgroup.path`, 这些不受影响. 测试里的假 webx 现在没有正确 token 就回 401

## Consequences

- 已经泄露过的 key 不会因为这次修复变安全, 要轮换: 主人机器上 `amazon-quick-api` 和 `mmai-register` 的启动命令各带一个
- 本机面板卡片和概览显示脱敏后的命令, 「复制启动命令」复制到的也是脱敏版; 要原文去宿主读 `registry.json`
- 名字规则会多遮少数无害的值 (`--auth none` 一类), 也会漏掉既不叫 key/token 也不像密钥的秘密, 比如位置参数里的短口令; 脱敏只是兜底
- 回环免登录不变, 本机进程仍能注册并启动命令; 这一层边界由 guard.ts 的规则决定

## Alternatives considered

- **什么都不做, 让服务别把 key 写进命令**: 最干净, 应该做 (key 放 env 文件或 `.secrets/`). 但面板不能靠每个注册方自觉; 已经写进去的两条今天就在泄露, 而且注册方多是脚本和 Agent
- **回环也要凭据才能读命令**: 最直接回应 "未登录的本机请求能读到", 但和主人定的回环免登录冲突 (见 guard.ts 里引的原话): 本机面板不登录, 读接口一要凭据面板就拿不到服务列表. 而且回环调用方本来就能注册并启动任意命令再读它的日志, 只锁读接口挡不住它, 只会让主人自己的面板变差. 回环这条规则本身才是边界, 要改得主人点头
- **只给未认证调用方去掉整段命令, 认证调用方给原文**: 本机面板就是未认证调用方, 卡片和概览会全是占位符, 编辑表单保存时还会把命令清空. 认证调用方 (脚本, Agent) 恰恰是把输出贴进对话的那一方, 给它们原文等于没修
- **每个路由各自脱敏**: 路由有十几个且还在增加, 漏一个没有任何症状. 和门禁一样选默认覆盖
- **对响应里所有字符串做脱敏**: 会误伤 `description`, 图标路径, 部署结果里的提交哈希. 只按命令类字段名生效, 自由文本只在事件和日志里用不猜长串的那一档
- **加 reveal 接口**: 面板没有用处 (本机面板是未认证的, 拿不到 reveal 权限; 编辑靠回写), 多一个能拿到原文的口子不值得
