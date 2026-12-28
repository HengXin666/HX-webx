# HX-Webx 给 Agent 的接入说明

HX-Webx 让本机并行跑很多个开发服务而互不干扰。你只要知道它存在, 本地服务一律交给它起。

## 端口异化 (最重要的一条)

不要自己挑端口, 不要用 3000 / 5173 / 8000 / 8080 这类框架默认端口。面板从 20000-39999 里给每个服务分配一个专属端口,
同名服务永远拿回同一个端口。命令里用 `$PORT` (或写 `{port}`) 取它。

## 三条命令

```bash
webx run <名字> -- <启动命令>        # 在当前目录注册并启动; 已在跑且命令没变就直接返回
webx ls                              # 看所有服务: 名字, 端口, 状态
webx stop <名字>    webx rm <名字>   # 停止 (先 SIGTERM, 超时 SIGKILL); rm = 停止 + 注销
```

例子: `webx run blog-web -- npm run dev -- --port $PORT --host 127.0.0.1`,
`webx run blog-api -- uv run uvicorn app:app --port $PORT`。返回里有 `url` (直连地址), `logs`, `project`。
同一个 git 仓库下的服务自动归为一个项目, 不用配组。起不来时返回日志尾巴; 多半是命令没用 `$PORT`。

- 要开机自动拉起并且崩溃后一直重试: `webx run <名字> --pin -- ...`
- 看日志: `webx logs <名字>`; 在浏览器打开: `webx open <名字>`
- 一个服务必须用固定端口 (比如对接外部回调) 才传 `--port N`; 落在默认端口上会收到提醒

## HTTP (CLI 就是它的薄壳)

地址在 `~/.hxwebx/url`, 令牌在 `~/.hxwebx/agent-token`, 请求带 `Authorization: Bearer <令牌>`。
`POST /api/run {name, cmd, cwd, port?, pinned?}` → `{name, port, url, proxy, logs, project, online, warnings}`;
`GET /api/services`, `POST /api/services/<名字>/stop`, `DELETE /api/services/<名字>`, `GET /api/ports` (地址簿)。
只登记一个不由面板启动的外部服务: `POST /api/services {name, port}`。
