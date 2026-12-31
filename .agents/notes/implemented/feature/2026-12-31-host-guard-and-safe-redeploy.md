# Agent Note: 宿主守护拉回面板, 重建先过健康闸门再切换, 失败回滚

Status: implemented

## Problem

面板容器 hx-webx 挂了以后, 没有任何东西保证它回来:

- `restart: unless-stopped` 只管 node 真崩溃 (宿主 `kill -9` node 主进程, 10s 内拉回)。`docker kill`, `docker kill -s TERM`,
  `docker stop` 都被当作人为停止, 不拉回; 对 **只 create 从未 start** 的容器无效; Dockerfile 的 HEALTHCHECK 只把容器标成
  unhealthy, 不重启。这些都在 docker 29.10 / compose 5.8 上实测过。
- 旧的重建方式 `docker compose up -d --build` 一步做完构建和切换, 中途失败就留半截状态。2026-12-30 23:59 一次重建在 recreate 时撞了
  `The container name "/hx-webx" is already in use`, rc=1, 新容器只 create 没 start, 面板停到 00:08 有人手动 `docker start`。
  撞名在测试机上能稳定复现的来源: 同名容器被另一个 compose 项目或裸 `docker create` 占着, 或两次重建并发
  (recreate 时的中间名 `<旧id前缀>_hx-webx` 互撞)。
- 没有可回滚的镜像: `hx-webx:latest` 在构建那一刻就被新镜像覆盖, 新镜像起不来时旧的已经没有名字了。
- 跑错镜像没有信号: `/api/info` 的版本号写死, 看不出容器里跑的是哪个提交。

服务随面板一起死是另一半问题, 见 .agents/notes/implemented/architecture/2026-12-10-managed-services-outside-container-cgroup.md。

## Decision

1. **宿主守护** `scripts/guard.sh`, 由用户级 `hx-webx-guard.timer` 每 30s 跑一遍 (开机 30s 后开始), 每遍按容器状态做一件事:
   - 不存在 → `docker compose up -d --no-build` (用 `hx-webx:latest`, 即最后一个过了健康闸门的镜像);
   - `created` / `exited` → `docker start`; `dead` → `docker rm -f` 再 up;
   - `running` / `paused` → 宿主 `curl /healthz`, 连续 3 次失败 (约 90s) 才 `docker restart` (paused 先 unpause);
     **冷却 5 分钟只对 restart 生效**, 容器没了或停了随时拉;
   - `restarting` / `removing` 不插手, docker 正在处理。
   每次动作一行写进 `~/.local/state/hx-webx/guard.log` (原因, 动作, 结果); 每遍都重复的状况 (docker 不可达, 冷却中) 只在变化时记一行。
   `touch ~/.local/state/hx-webx/guard.disabled` 暂停守护, 删掉即恢复。
2. **安装** `scripts/install-guard.sh` (幂等, `--uninstall` 卸载): 写 unit 文件, `enable --no-reload` + `start`,
   **不跑 `systemctl --user daemon-reload`** (重载用户 manager 属于会话基础设施, 不由脚本动); unit 已加载且磁盘上改过时只提示用户自己 reload。
   还检查用户 manager 里能否访问 docker (manager 启动后才加入 docker 组的要重新登录), 以及 linger 是否打开。
3. **安全重建** `scripts/redeploy.sh` 取代 `docker compose up -d --build`:
   - 默认放进一个临时 `systemd-run --user` unit (`hx-webx-redeploy-<时间>`) 里跑, 这样从面板里触发的重建不会随面板停机而中断;
     `--foreground` 在当前 shell 跑。日志在 `~/.local/state/hx-webx/redeploy.log`。
   - 先取到新镜像, 不动正在跑的容器: 拉 CI 发布的 `ghcr.io/hengxin666/hx-webx:<sha>` 并打本地 tag `hx-webx:<短 sha>`, 见 `.agents/notes/implemented/process/2027-01-01-image-built-in-ci.md`。
   - **previous 只记健康且不同的镜像**: 正在跑的容器 `/healthz` 通过且镜像与新的不同 → 记为 `hx-webx:previous`;
     否则保留已有的 previous; 都没有时退而用与新镜像不同的 latest。
   - 切换用 `up -d --no-build --force-recreate`; 撞名时 `docker rm -f` 占着名字的容器 (同名容器和 compose 残留的 `<id>_hx-webx`) 后**只重试一次**;
     up 之后容器不在运行就显式 `docker start` (就是那晚的故障形态)。
   - 健康闸门: 默认 120s 内容器的镜像 id 等于目标且 `/healthz` 通过。**`hx-webx:latest` 只在闸门通过后才指向新镜像**。
     `/healthz` 之后还有接管闸门: 新 webx 要认领旧 webx 管的、仍在跑的每个 unit, 见 `2027-01-01-lossless-webx-upgrade.md`。
   - 闸门不过 → 切回 previous 并再过一次闸门, 成功则 latest 也指回 previous, 退出码 1; previous 也不健康 → 退出码 2, 交给守护按 latest 继续拉。
   - 任何一步崩掉, latest / previous 都仍指向跑通过的镜像, 再跑一次就收敛。
4. **互斥**: redeploy 与 guard 共用 `~/.local/state/hx-webx/redeploy.lock` (flock); 守护在重建 unit 活着或锁被占时整遍跳过,
   不会在切换中途 "修" 容器。两次重建也因此串行, 避免并发 recreate 撞中间名。
5. **compose 固定项目名** `name: hx-webx` (与本机现有项目名一致: 容器 `hx-webx`, 卷 `hx-webx_hx-webx-data`)。
   从别的目录 (git worktree) 跑 compose 时项目名不随目录变, 认得同一个容器和同一个数据卷。镜像名走 `${HX_WEBX_IMAGE:-hx-webx:latest}`,
   回滚就是换这个变量。
6. **镜像带提交号**: 构建参数 `GIT_SHA` 写进 `HX_WEBX_GIT_SHA`, `/api/info` 的 `build.commit` 读它 (不是这样构建的镜像为 null);
   重建成功后脚本打印 `build.commit` 与 `cgroupTrapped`。

## Consequences

- 面板被 stop, kill, 删除, 只 create 没 start, 卡死不应答, 守护都会在约 30s (卡死约 90s) 内拉回; 测试机实测 `docker kill` 与
  `docker rm -f` 后 33s 回来, `docker pause` 后 90s 由 unpause + restart 拉回, 冷却内再次卡死则等冷却结束。
- 重建失败不再留下停着的面板: 新镜像起不来就回到 previous (测试机上把 CMD 换成 `sleep infinity`, 30s 闸门超时后 2s 回滚到健康的旧镜像)。
- 有意 `docker stop hx-webx` 做维护时要先 `touch guard.disabled`, 否则 30s 内会被拉回。
- 守护跑在用户 manager 里: 没有 linger 时只在用户登录期间生效; 用户要在 docker 组里, 且是 manager 启动前加入的。
- 本机要装 `flock`, `curl`; 每遍一次 `docker inspect` 加一次本地 HTTP, 开销可忽略。
- 镜像会按提交累积 (`hx-webx:<sha>`), 清理旧标签由人做, 脚本不删镜像。
- 撞名时脚本会 `docker rm -f` 名为 `hx-webx` 的任何容器, 包括别的项目留下的; 这个名字在本机就是面板专用的。

## Alternatives considered

- **什么都不做, 继续 `docker compose up -d --build` 并靠人发现**: 零新代码, 零新依赖, 重建在绝大多数时候是成功的。
  但失败那一次就是全部托管服务一起停 9 分钟, 而且发生在深夜没人看的时候; 半截状态没有任何东西会纠正。
- **只靠 docker 的 restart 策略 (或改成 `restart: always`)**: 内建, 无需宿主安装任何东西, 对 node 真崩溃已经有效。
  但实测它不管 `docker kill` / `stop`, 不管从未 start 的容器 (正是那晚的状态), 也不因 unhealthy 重启; `always` 同样只在 daemon 重启时
  才拉回被停的容器。它覆盖不到需要覆盖的几种情况, 而且与重建流程无关, 解决不了回滚。
- **用 autoheal 这类容器 (监听 docker 事件, 重启 unhealthy 容器)**: 现成方案, 配一个 label 就行, 不用写脚本, 也不用宿主的 systemd。
  但它只处理 "在跑但 unhealthy", 不管容器不存在, exited 或只 create 的情况; 它本身是又一个要挂 docker.sock 的特权容器,
  docker 出问题时和面板一起失效; 也不提供重建的闸门与回滚。宿主 timer + 一个 bash 脚本覆盖全部状态, 依赖更少。
- **面板改成宿主 systemd 直跑 (不用容器)**: systemd 的 `Restart=always` 对所有退出都拉回, cgroup 归属问题也一次消失, 是最 "原生" 的方案。
  但放弃了镜像化部署, 依赖隔离和按镜像回滚, 宿主要装对版本的 node 与构建链; 面板现在依赖的 `pid: host` + nsenter 模型也要整体重写。
  代价远大于在现有容器外加一层守护。
- **守护每遍都无条件 restart 不健康的容器, 不设冷却**: 恢复更快。但一个启动就卡死的镜像会被每 90s 重启一次, 日志与事件被刷屏;
  冷却只限 restart, 不健康以外的状况照常立即处理。
- **install-guard 自动 `daemon-reload`**: 更省事。但重载用户 manager 会波及整个会话的单元, 不该由一个面板的安装脚本做; 新 unit 由 `start` 按需加载已足够。
