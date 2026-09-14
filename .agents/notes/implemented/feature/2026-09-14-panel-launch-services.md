# Agent Note: 面板可以直接启动服务, 且只能停自己启动的那些

Status: implemented

## Problem

HX-Webx 最初只是一个注册中心: 服务由 AI 或人手工起好之后登记进来, 面板能看、能代理、能杀,
唯独不能起。注册项里的 `workdir` 与 `startCommand` 只够往剪贴板复制一条命令 ——
每次改完代码要重启服务, 都得切回终端。而 HX-Webx 本身跑在容器 `hx-webx` 里,
容器里既没有 `uv`, 也没有宿主用户和宿主路径, 所以"在面板上起服务"不能简单地等于
在服务端进程里 `child_process.spawn` —— 那样起的进程会落在容器命名空间里,
用错工具链、写错目录、而且死在容器生命周期上。

## Decision

服务端新增宿主执行适配器 `server/src/launcher.ts`, 三件事分开:

1. **通道探测** (`detectHostContext`): 服务端在宿主上直跑就走 `host`;
   在容器里就把命令交给 `nsenter -t 1 -m -p -i -u -n` 进入宿主命名空间,
   再用 `setpriv --reuid=<uid> --regid=<gid> --init-groups` 降权回宿主用户;
   两条都不成立就报 `unavailable` 并说明缺什么 —— 不静默失败。
   宿主侧 uid/gid/HOME 由 `HX_WEBX_HOST_UID` / `_GID` / `_HOME` / `_PID` 配置。
   **`HOME` 必须显式注入**: `setpriv` 只换 uid/gid 不改 `HOME`,
   否则 `uv`/`npm` 全部会去写容器的 `/root/.cache` 而失败。
2. **路径翻译** (`hostPath`): 注册项里的 `workdir` 是宿主路径, 在容器里访问要套
   `/proc/1/root` 前缀。这条只对**项目文件**成立: 日志文件是服务端自己读写的容器路径,
   绝不能套前缀 —— 同一个进程里两种路径并存, 是这块最容易写错的地方。
3. **启动/停止语义** (`server/src/serviceControl.ts`):
   - 启动后在 8s 宽限期内真把端口探通才算 ready; 进程退出就报失败并把日志尾巴回传。
   - 端口被占 / 未配 `startCommand` / 未配 `workdir` / 已在运行, 分别以 409/400/409/409 拒绝。
   - 命令用 `bash -lc "cd <workdir> && exec /bin/bash -c '<cmd>'"` 执行:
     外层 `exec` 保证追踪到的 PID 就是服务本体, 内层 shell 保证用户写的命令列表
     (`id; sleep 5`) 全部执行 —— 直接 `exec <cmd>` 只会跑第一条。
   - 子进程 `detached: true` 自成进程组, 停止时杀**整组** (`kill -<pgid>`),
     先 SIGTERM 再 SIGKILL; 只杀 PID 会留下孤儿占着端口。
   - stdout/stderr 落盘 `data/logs/<name>.log` (5MB 轮转), 前端 3s 轮询读 tail。
     nsenter 起的进程不属于容器日志命名空间, `docker logs` 抓不到它, 只有落盘才看得到。
   - 运行态存 `data/runtime.json` (带 `version`), 与声明式的 `registry.json` 分开;
     启动时与每次列表请求都对账 PID, 死了就改判 `failed`, 不假装还在跑。

**停止只针对面板自己启动的进程组**。手工在终端起的服务不写托管记录,
`POST /api/services/:name/stop` 会明确拒绝, 而不是去按端口乱杀。
要按端口清理由是 `/kill` 的职责。

启动/停止复用 `KILL_ENABLED` 开关; `GET /api/info` 如实报出 `execMode` 与宿主身份。

## Alternatives considered

- **服务端在容器内直接 spawn** — 最省事, 不需要 nsenter 和降权。不可行: 宿主项目
  依赖 `uv` 与宿主路径, 容器内既没有也没挂载, 只有纯 node 项目能碰巧跑起来。
- **把宿主目录挂进容器, 再在容器里跑** — 能解决路径问题, 但工具链(uv/宿主 node 版本)
  仍要在容器里再装一份, 且挂载列表得随项目增长而维护。降权后写文件还会产生宿主侧
  root 所有的产物。nsenter 是"进入宿主"而不是"把宿主搬进容器", 语义更简单。
- **按端口反查 PID 来停止** — 复用已有的 `/kill` 路径, 不用维护托管记录。
  否决: 那等于"任何占用该端口的进程都能被面板杀掉", 用户自己在终端起的服务会遭殃。
  托管记录换来的是「只动自己拉起来的东西」这条边界。
- **抓子进程 stdout 直接回传, 不落盘** — 少写一个文件。否决: 前端轮询需要历史,
  且服务端重启后进程可能还活着, 内存里的缓冲会丢。
- **运行态塞进 `registry.json`** — 少一个文件。否决: 注册信息是声明、要长期保留,
  运行态是派生、每次重启都要对账, 两者版本与生命周期不同, 混在一起会让
  「升级后旧文件怎么读」变成一个必须处理的问题。
- **什么都不做, 继续只复制启动命令** — 用户自己粘到终端也能起。但这正是这套面板
  存在的意义 (见 README 开头): 把"服务在哪、怎么起、起没起"收敛到一处;
  复制命令只解决了一半, 用户仍要切窗口。

## Consequences

- 容器镜像 runtime 层必须带 `nsenter`(容器内 util-linux/busybox) 与宿主侧 `setpriv`;
  缺任一个, 面板启动整体不可用 (会如实报 `unavailable`)。检查:
  `curl -s localhost:36000/api/info` 看 `execMode`。
- 换机器或换宿主用户, 必须同步改 compose 里的 `HX_WEBX_HOST_UID/GID/HOME`,
  容器内 `getent passwd <uid>` 查不到属正常 —— 那是宿主的账号。
- **容器重启会带走面板启动的进程**。它们虽然自成进程组, cgroup 仍在
  `docker-<id>.scope` 里, `docker restart` 连同子进程一起清掉; 它不写
  `registry.json`, 所以重启前需要自己记下发卡。彻底解决要把进程从容器 cgroup 里挪出去,
  那是另一条决策, 这次没做。
- 服务被注销后如果进程还活着, 托管记录**故意保留**, 否则用户就再没有从面板停掉它的手段;
  只清理"进程已死"的记录 (注销时 + 每 15s 扫描)。
- 没有命令白名单: 启动命令来自注册项, 而注册项由本机操作者自己写。
  安全边界仍然是 HX-Webx 既有的"本机管理面 + `KILL_ENABLED` 开关", 这次没有放宽。

## Testing

`npm run typecheck` + `npm run build`; 端到端靠 `docs/AI-INTEGRATION.md` 里的 curl 序列:
注册一个带 `workdir`/`startCommand` 的服务 → `POST /start` → 校验
`ps -o user` 为宿主用户、`/proxy/<name>/` 可访问、`GET /logs` 有内容 →
`POST /stop` → 进程与端口都消失。异常路径: 端口被占 409、未配命令 400、
命令不存在时错误信息里带日志尾巴。重启容器后运行态从 `running` 改判 `failed`。
