// Prompt copied for AI agents; the full contract is docs/AI-INTEGRATION.md
export const AI_PROMPT = `【本机服务交给 HX-Webx】
本机跑开发服务一律用 webx, 不要自己起进程, 不要自己挑端口。
端口异化: 不要用 3000 / 5173 / 8000 / 8080 这类默认端口; 面板从高位段给每个服务分配专属端口, 同名永远拿回同一个, 命令里用 $PORT (或 {port}) 取它。
用名字找服务, 不要记端口。

webx run <名字> -- <启动命令>     在当前目录注册并启动, 返回 url / logs / project
webx ls                           看所有服务
webx stop <名字>  |  webx rm <名字>   停止 (超时自动 SIGKILL) / 停止并注销

例: webx run blog-web -- npm run dev -- --port $PORT --host 127.0.0.1
起不来时返回日志尾巴, 多半是命令没用 $PORT。要开机拉起并且崩溃一直重试加 --pin。
同一个 git 仓库下的服务自动归为一个项目。没有 webx 命令时用 HTTP: POST /api/run {name, cmd, cwd}, 细节见 docs/AI-INTEGRATION.md。`;
