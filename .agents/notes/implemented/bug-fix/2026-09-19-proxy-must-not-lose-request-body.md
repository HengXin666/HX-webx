# Agent Note: express.json 不得全局挂载, 否则 /proxy 的请求体被读空

Status: implemented

## Problem

`app.use(express.json())` 挂在全局时, 它在 `app.use('/proxy', …)` **之前**执行, 于是所有
经 `/proxy/<name>/` 转发的请求在到达代理中间件前**请求体已被消费**。http-proxy-middleware
拿到的是一个已耗尽的流, 转发出去变成 `000` (连接被重置) 或 502。

实测对照 (同一份 JSON, 同一服务):

    POST /proxy/gh-registrar-api/api/health/check  -> 000
    POST 127.0.0.1:28317/api/health/check          -> 200 {"ok":true,"job_id":174}

症状是**面板能看不能操作**: 卡片、在线态、日志都正常, 但注册 / 轮换 / 改设置全部静默失败。
因为读操作是 GET (无 body), 只有写操作受影响 —— 所以它不会在健康检查里暴露。

影响面不止一个服务: 实测经代理 POST 到 freebuff-rotator 同样是 `000`。

## Decision

把 json 解析器**收窄到 `/api` 前缀**: `app.use('/api', express.json({limit:'256kb'}))`。

面板自己的写接口全在 `/api` 下 (`POST /api/services`, `/api/groups`, `.../kill`,
`.../stop`), 收窄后行为不变; `/proxy` 不再被读体, 请求体原样透传给上游。

## Alternatives considered

**什么都不做, 让用户直连服务端口写操作.**
零改动, 且直连确实正常. 否决: 注册中心的入口就是 `/proxy/<name>/`, 用户从 36000 面板点进去
是默认路径; 要求用户为了写操作换端口, 等于这个入口只读.

**在适配层把 JSON 请求体改成 `text/plain` 绕过.**
已验证可行且对 Go 后端无损 (HX-ProxyGroup 的适配层就是这么做的). 否决: 它**依赖上游按内容
解析而非按 content-type 解析**。对 FastAPI 后端实测直接 422:
`Input should be a valid dictionary or object to extract fields from`。
把"能不能写"挂在上游的解析宽容度上, 是给错误层打补丁 —— 同一个补丁会打爆一半的服务。

**把 `/proxy` 挪到 `express.json()` 之前挂载.**
能解决 body 问题, 但会让 `/proxy` 先于 `/api` 匹配, 且与图标路由、SPA 兜底的相对顺序
纠缠在一起. 收窄 json 的作用域只动一行, 语义也更准确: 需要解析 JSON 的**只有面板自己的 API**.

## Consequences

- 经 `/proxy/<name>/` 的写请求恢复可用 (注册/轮换/改配置/启停)。
- 面板自身的 `/api/*` 行为不变。
- 上游服务仍然要自己处理 content-type —— 注册中心不再替它们改动语义。
- 以后新增需要 body 的面板接口, 必须挂在 `/api` 下才拿得到 `req.body`。
