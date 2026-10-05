# Agent Note: HX-WebX 作为本地统一认证中心

Status: implemented

## Problem

用户的要求是: 「hx-webx 直接就充当本地的认证中心。这样走的话，我去其他的那些网站，
我都不需要搞什么认证了，直接在他这里统一认证。」

而动手前的取证暴露了两件必须先说清的事:

**① HX-WebX 当时是零认证的。** `/api/services` 的注册、启动、停止、`kill`，
以及 `/api/services/:name/logs`（日志里含凭据）全部没有凭据校验，
`/proxy/<name>/` 也是敞开的。更关键的是它的启动通道:

```
docker-compose.yml: privileged + pid: host + network_mode: host
launcher.ts: nsenter -t 1 -m -p -i -u -n ... setpriv --reuid=1000
```

也就是「能访问 36000 = 能在宿主上以 uid=1000 执行任意命令」。实测该端口绑在
`*:36000`（非仅回环），本机 LAN 地址 `192.168.5.188` 上同网段任何设备都够得着。

所以"给它加统一认证"有个前提顺序: **它自己得先是一个登不进去就什么都干不了的进程**。
否则等于给一扇敞开的门配了把挂在门上的钥匙。

**② 各服务的认证方式互不相同，"统一"不能是一套 header 通吃。** 实测:

| 服务 | 认证形态 | 能否改它 |
|---|---|---|
| gh-pool | `Authorization: Bearer <key>` | 能（本仓项目）|
| hx-pxy 控制面 | `Authorization: Bearer <key>` | 能 |
| hx-email | HTTP Basic | 能 |
| qBittorrent | 表单登录 → `Set-Cookie: SID` | **不能**（`linuxserver/qbittorrent` 第三方镜像）|

第四条直接排除了"改下游服务让它信任 HX-WebX"这条路线 —— 那面墙改不动。
它决定了架构必须是**反代侧代填**，而不是"下游配合 SSO"。

## Decision

三层，缺一层则"统一认证"不成立:

1. **HX-WebX 自己的身份** (`server/src/auth.ts` + `guard.ts` + `routes/auth.ts`)
   - 人: 用户名 + 口令, `scryptSync(N=16384)` 存哈希, `timingSafeEqual` 校验,
     `data/auth.json` 0600。首次启动生成随机口令, **明文只**打印到 stdout 与
     `data/INITIAL-PASSWORD.txt`（读后删）—— 哈希不可逆, 这是唯一一次能拿到它的机会。
   - 会话: 无状态 HMAC 签名 Cookie (`payload.hmac`)。无状态是刻意的 ——
     这个容器会被频繁重建, 有状态会话会让每次重建都把所有人踢下线。
   - 机器: `Authorization: Bearer <agentToken>`, 供 `run.sh webx` / `webx_onboard.py`
     这类脚本用。不给机器一条合法通道, 加门禁就等于把既有自动化全打断,
     而"打断"的表现是脚本静默 401（它们大多 `-fsS` 后不检查返回值）。
     容器经 `/proc/1/root` 把 token 写到宿主 `~/.hxwebx/agent-token`（0600, chown 给宿主 uid）。
   - **门禁用白名单不是黑名单**: 默认拒绝, 只放行 `/api/auth/*` 与面板静态壳。
     黑名单会随新增路由静默失效 —— 那种漏洞没有任何症状, 不会有人来报。
     受控的是 `/api` 与 `/proxy` **两个前缀**, 所以今后新增的有副作用端点自动被守住。
   - 登录节流: 同 IP 连败 5 次起递增等待（上限 10s）。面板绑在 `*`, 不该留爆破口子,
     而引入 Redis 为这点需求过重 —— 进程内计数足够（单实例部署）。
   - `HX_WEBX_AUTH=off` 是排障开关, 启动时显著告警。它存在的理由是"把用户锁在门外时得有退路",
     但默认必须是 `on`。

2. **代填** (`server/src/credentials.ts` + `broker.ts` + `routes/proxy.ts`)
   - `bearer` / `basic` / `header`: 反代注入请求头, 一句话的事。
   - `form-login`（qBittorrent 这类改不动的）: **HX-WebX 自己扮演客户端**去
     `POST /api/v2/auth/login` 换 `SID`, 把票留在服务端, 再注入到转发请求上。
     下游完全不知道有中间人 —— 它看到的就是一次正常的表单登录 + 一堆带 SID 的请求。
     票缓存 1h, 收到下游 401/403 时作废下轮重取, 并发登录用 in-flight promise 合并。
   - **不给浏览器发下游 Cookie**。浏览器只看到 HX-WebX 自己的会话 Cookie。
     这既避免把下游凭据外泄给前端, 也避免多个服务的 Cookie 在同一域下互相覆盖 ——
     localhost 下**所有端口共享 Cookie 空间**, 那是真实的冲突面。
   - 代填只在 `/proxy/<name>/` 且**已登录**时生效（门禁在前）。
   - **剥掉两个自己的凭据再转发**: HX-WebX 的会话 Cookie 与 agent token。
     后者是脚本经代理调下游时暴露的 —— 不剥就等于把本中心的全权凭据泄给每个下游,
     而下游日志会记下它。只剥"确实是本中心那枚值"的, 下游自己的 Bearer 不动。
   - **`cookie` 与 `authorization` 各自只有一个写入方**。这是实现中被实测逼出来的:
     早先"凭据经 `options.headers` 注入、剥 SSO 凭据在 `proxyReq` 里做"的写法,
     两者操作同一个头, 于是**互相覆盖** —— 浏览器请求带 SSO Cookie 时,
     剥离逻辑算完剩余 cookie 为空就 `removeHeader('cookie')`, 顺手把 broker 刚换来的
     下游 SID 也删了, 表现为"票换到了却仍然 403 要登录"; 而没有 Cookie 的脚本请求
     因为不触发剥离, 反而一切正常。**"只有某种客户端才坏"的差异极难猜**,
     所以现在把两个头的组装收敛进 `buildForwardHeaders` 一处。
   - **WS 升级也要注入** (`proxyReqWs` 复用同一函数)。只挂 `proxyReq` 的漏网表现是
     "页面能开, 但实时数据流永远空着" (qBittorrent 的传输列表)。

3. **配置面** (`routes/credentials.ts` + `scripts/seed-credentials.mjs`)
   - `GET /api/credentials` **永不回显明文**, 只回 type + 掩码。
     理由不是洁癖: 面板在浏览器里, 一次 XSS 或一次"顺手复制分享"会带走**全部**下游凭据
     （gh-pool 账号池 / hx-pxy 出口 / qBittorrent）。
   - `GET /api/credentials/coverage` 把注册表与凭据库对账, 把"哪些还没接"变成可见缺口。
     缺口必须可见, 否则用户以为统一认证已开、点进去还要登录, 会归因为"统一认证坏了"。
   - 播种脚本从既有权威源（`.secrets/credentials.json`）**翻译**成代填格式, 已存在的不覆盖
     （面板里手工调过的值优先, 否则每次播种都会把用户的调整冲掉）。

## Consequences

- **本机回环免认证**（`guard.ts` 的 `isLoopbackRequest`）。这是对第一版设计错误的修正,
  用户的原话是「如果他默认就没有健全的，你就无法登录了吗？我真的是服了，你就甚至连启动，
  你都无法启动了吗？你怎么设计的？」。
  第一版**要求本机用户也登录**, 于是产生一串荒谬后果: 会话过期(7天)或密钥轮换后
  **连自己机器的服务都启动不了**; 忘掉口令就只能删 `auth.json` 重启 —— 而那时连
  "重启"这个动作都点不了; 登录只是让"我自己"向"我自己"证明"我是我自己"。
  判据错在**把安全措施放在了没有威胁模型的位置**: 本机回环上不存在"未授权的他人" ——
  能连 `127.0.0.1:36000` 的进程本来就与 HX-WebX 同权限(它甚至能直接 `nsenter` 进宿主,
  根本不需要经过这个面板)。认证的目的是挡住**同网段的人**(它绑在 `*:36000`)。
  判据用 `req.socket.remoteAddress`, **不看 `X-Forwarded-For`**（那玩意客户端可伪造,
  拿它做鉴权等于没鉴权）。**注意**: 本机 36000 目前无前置反代(实测), 若将来加了,
  这条白名单会让所有请求都看起来来自 127.0.0.1 —— 那时必须同步改这里。
- `/api/auth/status` 回 `local` 字段; 界面在本机免登录时显示「本机（免登录）」并
  **隐藏「退出登录」**（退出对回环无效, 留着会让人以为"退出了却又进去了")。
- 未登录**从别的机器**访问 `/api/*` 与 `/proxy/*` 仍一律 401 `{needLogin:true}`;
  静态壳仍可下载（登录页打包在里面, 不放行则登录页自己也加载不出来 —— 死锁）。前端 `request()` 在 401 时
  广播信号, `useAuth` 切登录页。**不在挂载时只探一次**: 会话会中途失效, 只探一次的表现是
  "面板还开着但点什么都报错", 用户会以为服务坏了。
- **宿主 agent token 每次启动都重写**（含 chown 给宿主 uid）。引导只发生一次
  （`auth.json` 存在就 early return），若只在那次写，写坏了就**永远修不回来** ——
  实测踩过: 首次启动时一个缺陷让 chown 抛错并被 catch 吞掉, token 落成 root 属主,
  宿主读不到; 修好代码重启后因为不再重写, 症状是"脚本一直 401, 但代码看起来是对的"。
  那次失败日志也从 `warn` 提到 `error`: 它会让**全部**宿主脚本静默 401（它们大多不检查返回值）。
- 登录成功/失败进事件流（`auth.login` / `auth.login_failed`）。面板绑在 `*`, 爆破要留痕 ——
  这是认证中心的基本审计面。
- **第一次启动会打印初始口令**。这是唯一一次; `auth.json` 只有哈希。
  忘了就删 `data/auth.json` 重启（会重新生成, 同时作废所有现存会话）。
- 所有既有脚本调用方需要 agent token: `run.sh` 的 `webx_register`、
  `webx_onboard.py` 的 `_req` 与两处代理检查。onboard 脚本的凭据注入**按 URL 前缀自动判定**,
  指向直连地址的检查不带 —— 否则会把本中心 token 发到不认识它的下游。
- `/proxy/` 的会话 Cookie 空间不再被下游污染（HX-WebX 的 Cookie 被剥掉后转发）。
- 本文件与 `data/credentials.json` 属内部服务凭据, 按 AGENTS.md 不进 `kotae/` 也不入 git。

## Alternatives considered

- **什么都不做, 让各服务继续各自登录**: 零改动, 且各服务现状都能用。
  否决: 用户要的正是消除这个重复; 且 HX-WebX 零认证本身是比"重复登录"严重得多的问题 ——
  它能启停宿主进程。这条同时否决了"只修 jungle-web 那一处"。
- **改下游服务让它信任 HX-WebX 的 header（真 SSO 协议）**: 架构上最"正统",
  一次性解决所有服务。否决: **qBittorrent 是第三方镜像, 改不动**; 而且能改的那些
  （gh-pool / hx-pxy / hx-email）也要各自改代码+测试, 侵入面是整个服务面。
  反代侧代填把改动收敛到 HX-WebX 一处, 且对下游零要求。
- **由 HX-WebX 直接读 `.secrets/credentials.json`**, 不做播种**: 少一步, 少一份文件。
  否决: 两个文件的**读者与生命周期不同** —— 那份是给人/脚本查的台账（带 purpose/usage/added）,
  这份是运行时配置（面板要列它、删它、`form-login` 还要记票）。合并会让
  "我改了这个会不会影响那个"永远说不清。
- **有状态会话（服务端存 session 表）**: 能实现"立即踢下线"。否决: 该容器会被频繁重建,
  有状态会话会让每次 `docker compose up --build` 把所有已登录的人踢下线;
  无状态 HMAC 的代价是登出只能清浏览器 Cookie（服务端无法单方面吊销）——
  对本机单人使用的场景, 这个代价可接受。
- **把口令写死在 docker-compose.yml**: 省掉"第一次去日志里找口令"。否决:
  那等于把明文口令放进一个会进 git 的文件。默认生成随机口令并打印, 只在排障时
  才用 `HX_WEBX_AUTH_PASSWORD` 显式覆盖。
- **给 `/proxy/` 单独放行（不加门禁）**: 能让"看下游 UI"不需要登录。否决:
  `/proxy/<name>/` 正是代填生效的地方, 放行等于把已经配好凭据的代理变成公开入口 ——
  比放行 `/api` 更糟。

## Verification

- 双端 `npm run typecheck` 通过; `npm run build` 通过。
- 未登录: `curl :36000/api/services` → 401 `{ok:false,needLogin:true}`;
  `curl :36000/proxy/jungle-web/` → 401（不透传下游内容）。
- 用 agent token: `curl -H "Authorization: Bearer <token>" :36000/api/services` → 200。
- 登录: `POST /api/auth/login` 正确口令 → `Set-Cookie: hxwebx_session=...`（无 Domain 属性,
  即 host-only）; 带该 Cookie 再请求 `/api/services` → 200。错误口令 → 401 且进事件流。
- Cookie 跨端口前提: 域不含端口（RFC 6265 §8.5）, 所以 `localhost:36000` 的会话
  `localhost:28218` 等任意端口可见 —— 这是本机 SSO 的实现基础。
- 代填: `GET /api/credentials/coverage` 报出已配 6 个、未配的缺口（含 qBittorrent 的
  `form-login` 票状态）; `:36000/proxy/qbittorrent/` 未登录时 401、登录后可打开 WebUI
  而**没有**出现 qBittorrent 自己的登录框。
