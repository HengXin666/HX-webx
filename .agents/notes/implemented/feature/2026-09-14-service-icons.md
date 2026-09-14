# Agent Note: 服务图标由服务端自动发现, 面板只负责渲染

Status: implemented

## Problem

面板上的每个服务卡此前只有一个状态点加一行注册名, 长得一模一样的卡片排在一起,
"哪个是邮箱台、哪个是注册机"要靠读文字。而这些服务**本来就有自己的图标**
(favicon / PWA manifest), 让每个注册方在注册时再手填一遍是重复劳动,
不填又只能空着。

难处在于图标没有统一位置: 可能在 `<link rel="icon">`、可能在 `manifest.webmanifest`、
可能只有老式的 `/favicon.ico`, 还有的只在 `og:image` 里。而且**大部分注册服务当时是离线的**,
拿不到图标不能算错误, 更不能让卡片挂一个破图。

## Decision

图标作为**派生数据**由服务端发现并缓存, 前端只渲染:

1. `server/src/favicon.ts` 按优先级发现:
   注册项显式 `icon` → PWA manifest → `<link rel="icon">` → `/favicon.ico` → `og:image`。
   页面候选按 **根路径 → 注册的 path 前缀 → healthPath** 依次试。
2. 发现结果**必须过魔数校验** (`sniffImageType`) 才认: 只信 Content-Type 会踩坑 ——
   Vite dev server 对未知路径回 `index.html` 且是 200, `/favicon.ico` 拿到的其实是一整页 HTML。
   体积上限 512KB、超时 3.5s, 超了就当没有。
3. 结果在内存里缓存: 成功 30 分钟、**失败只有 10 秒**。失败缓存必须短 ——
   服务刚启动时第一次请求多半失败, 缓存久了会让卡片在服务起来之后还挂着占位字母。
4. `GET /api/services/:name/icon` 提供字节 (ETag + 304), 找不到回 404 ——
   **404 不是错误**, 前端就地回退成"注册名首字母 + 渐变底"的占位。
5. 前端 `ServiceIcon` 自己在失败后按 2s/4s/8s/16s/32s 退避重试 (换 nonce 绕开浏览器对失败
   URL 的记忆), 一旦健康检查把它标成在线就重来一轮。两层自愈: 服务端 10 秒的失败缓存 + 前端退避。
6. `/favicon.ico` 由面板自己响应, 回构建产物里的 `web/public/favicon.svg`, 顺手消掉浏览器那条 404。

## Alternatives considered

- **让注册方手填图标 URL** — 最直接, 服务端一行都不用写。但把"我该填什么"推给了每个接入方,
  而它们本来就有 favicon; 结果是大部分注册项空着, 问题原样保留。显式字段仍然保留,
  降级为**覆盖**手段 (有些服务的 favicon 就是默认的 Vite 图标, 那时才需要填)。
- **前端浏览器直接 `<img src="http://127.0.0.1:8912/favicon.ico">`** — 零服务端代码,
  但要跨源 (服务端不一定有 CORS 头), 且代理场景下用户访问的是面板域名、直连地址可能不可达。
  服务端代理一份则永远同源。
- **把图标 bytes 存进 `registry.json`** — 卡片渲染快, 不用每次回源。否决:
  注册表是用户手写的声明, 塞进 base64 图标会让它既难读又难 diff;
  而且图标本来就是可以从来源重建的派生数据 (见 `runtime.json` 同样的取舍)。
- **failed 也不缓存, 每次请求都重新发现** — 能保证服务一起来就有图标。但每张卡片每次
  前端重渲染都会打一遍目标服务, 一个离线服务会持续贡献多次超时。折中成 10 秒。
- **manifest 里挑最大的图标** — 图像质量优先, 听起来对。实测 HX-Email 的 manifest
  同时给了 192 (77KB) 与 512 (375KB), 而后端是 hx-email-server:latest, 卡片显示尺寸 38px —
  挑最大会让每个卡片多下约 300KB。改成"离 192px 最近"。
- **什么都不做, 保持纯文字卡片** — 面板在功能上完全够用。但用户是来看"我有哪些服务在跑"的,
  图标是最省认知成本的那一列信息, 而获取它的成本只是服务端一个只读端点和一张缓存表。

## Consequences

- 首次请求某个服务图标会发起最多 4 次外部 HTTP (页面 → manifest → 图标 → favicon.ico 兜底),
  最坏情况约 4×3.5s。之后命中缓存, 不再回源。
- 图标发现完全依赖目标服务的 HTTP 可达性。服务离线时没有图标, 这是设计而非缺陷 ——
  卡片会显示占位字母, 服务起来后自动换成真图标。
- 图标只按 `{name}|{origin}|{healthPath}|{icon}` 作缓存键, 不看内容变化:
  服务换了图标而 key 没变时, 最长 30 分钟后才更新。
- `ServiceIcon` 的双重自愈 (服务端短失败缓存 + 前端退避) 意味着用户可能在几秒内看到
  占位字母再变成真图标; 这是刻意的取舍, 换取"服务晚几秒起来也能自愈"。
- 面板自己的图标换成了新的 favicon.svg (三格网格, 表达"多个服务被统一纳管")。

## Testing

`npm run typecheck` + `npm run build`。手工验证 (`curl -o /dev/null -w '%{http_code} %{size_download}'`):

- 有图标: `hx-email` (manifest → icon-192.png, 77KB)、`freebuff-rotator` (link icon → favicon.svg)
- 无图标 (服务离线): 其余注册项回 404, 前端应显示占位字母而不是破图
- 反例 (必须被拦住): SPA 的 HTML 兜底 —— `curl /favicon.ico` 返回 200 text/html 时,
  `sniffImageType` 返回 null, 接口仍回 404
