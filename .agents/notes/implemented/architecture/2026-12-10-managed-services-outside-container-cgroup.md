# Agent Note: 托管服务移出面板容器的 cgroup, 没移出去的看得见

Status: implemented

## Problem

面板托管的服务经 nsenter 进入宿主的 mount, ipc, uts, net 命名空间, 但不进 cgroup 命名空间,
只靠 nsenter 时它们留在 hx-webx 容器的 cgroup 里。那样一来:

- `docker stop`, `docker restart`, 以及重建容器都会杀掉整组服务, 升级面板就是整机服务的一次停机;
- 容器的内存与 CPU 上限没法设, 设了就是限整个服务群;
- `docker stats hx-webx` 看不到面板自己的真实占用。

脱离本身还会静默失败: 宿主没有 user bus (开机时用户 session 还没起来, 或没有 linger) 时,
服务照样起来, 只是留在容器 cgroup 里, 下一次面板停机才暴露。2026-12-30 的事故里, 面板跑的是脱离落地前的镜像,
一次重建撞名后容器停了 9 分钟, 托管的 hxoa, hark2api 等全部跟着死, 事前没有任何信号。

## Decision

1. **脱离**: 托管服务经 `systemd-run --user --scope --collect --unit hxwebx-<name>-<ts>` 进入宿主用户的
   `user@<uid>.service/app.slice/` 下各自的 scope (launcher.ts `escapeArgs`)。启动链全是 exec,
   记录的 pid 就是服务本体; 停止, 杀死, 看护, 对账仍按 pid 与进程组走, 不改成 unit 语义。
   nsenter 不带 `-p` 的原因, `HX_WEBX_ESCAPE_CGROUP=0` 开关, 以及短命令 (preStart, git pull, 宿主探测) 不脱离,
   见 .agents/notes/implemented/feature/2026-12-10-pinned-one-owner.md 的 Decision 4, 这里不重复。
   没有 `$XDG_RUNTIME_DIR/bus` 或没有 systemd-run 时原地运行: 服务能起来比必须脱离更重要。
2. **可见性** (server/src/cgroup.ts): 原地运行不再静默。
   - 判据是 **trapped = 服务 pid 仍在面板自己的 cgroup 子树里** (与 `/proc/self/cgroup` 比较, 同一进程读两份,
     路径都相对面板的 cgroup 命名空间; 带 `..` 的路径就在命名空间之外, 即已脱离)。
     不用 "不在 `hxwebx-*.scope` 里" 作判据: 用户自己在别处拉起再被接管的进程, 或换了 unit 命名, 都不在
     hxwebx scope 里却不会随面板死; 只有留在面板子树里才是真风险。读不到 v2 路径记 `unknown`, 不算 trapped。
   - **何时检查**: 每次启动在就绪等待之后 (systemd-run 只在 scope 建好后才 exec 服务, 端口有应答时 pid 早已移走,
     不会把迁移中的瞬间误判为 trapped); 以及服务端启动对账后, 对接管的每条运行记录各查一次。
     结果存进运行记录的 `cgroup` 字段 (`escaped | trapped | unknown` + `checkedAt`)。
   - **表达**: trapped 时写 `service.cgroup_trapped` 警告事件 (启动时每服务一条, 开机对账时汇总一条),
     `GET /api/info` 的 `cgroupTrapped` 列出仍在跑且 trapped 的服务名。事件里的原因
     (`HX_WEBX_ESCAPE_CGROUP=0`, 宿主没有 user bus, systemd-run 没建成 scope) 是**检查当下**读的, 不是启动那一刻的记录,
     所以是 "最可能的原因", 不是确证。
   - **只可见, 不自动迁移**: 面板不把 trapped 的服务停掉重起, 也不写 `cgroup.procs` 搬家。修法是让用户 bus 可用后在面板里重启该服务。
3. **开机等 user bus**: 常驻服务的开机拉起 (watchdog.ts `bootPinned`) 在启动前最多等 `HX_WEBX_BUS_WAIT_MS`
   (默认 60s) 让 `/run/user/<uid>/bus` 出现, 出现即停等; 超时照常启动, 结果会被标成 trapped。
   等待结果记在 `boot.finished` 事件的 `busReady` / `busWaitMs`。脱离关闭或面板无法启动服务时不等。
4. **面板自己挂了怎么回来, 重建失败怎么回滚**, 是宿主侧的另一条决策, 见
   .agents/notes/implemented/feature/2026-12-31-host-guard-and-safe-redeploy.md。两者合起来, 面板停机不再连带服务。

## Consequences

- 面板容器停止或重建时, 已脱离的服务进程与端口都还在; 新面板对账看到 pid 仍活着就直接接管, 看护不记成崩溃。
- `docker stats hx-webx` 只反映面板自己, 加上仍 trapped 的服务。
- 依赖宿主用户的 systemd manager; 无图形登录的机器要 `loginctl enable-linger <user>`, 否则登出后 manager 退出,
  后续启动都会原地运行并被标成 trapped。
- 脱离落地前由旧镜像拉起的进程, 在旧容器停止时仍会一起死一次; 之后由新代码拉起的才活过重建。
- 回到不认识 scope 的旧版面板时, 这些服务仍按 pid 被接管, 只是不再检查 cgroup。
- 判定 trapped 是只读的 `/proc` 读取, 每服务每次启动一次, 开销可忽略。

## Alternatives considered

- **什么都不做**: 零风险, 零代码。但每次升级或重启面板都是全量停机, 2026-12-30 的 9 分钟停机就是这样连带了所有服务;
  对一个部署平台这是最该避免的事。
- **nsenter 加 `-C` 并把 PID 写进宿主某个 cgroup 的 `cgroup.procs`**: 不依赖 systemd, 无 bus 的宿主也能脱离。
  但要 root 与对 cgroup 树的写权限, 要自己管子树的创建与清理, 等于重写一个简陋的 systemd, 且没有 unit 名可查
  (`journalctl --user -u 'hxwebx-*'` 这类排查就没了)。
- **脱离失败时拒绝启动**: 保证 "跑着的都脱离了", 不会有 trapped。但开机早期 bus 还没起来时常驻服务全部起不来,
  比 "起来了但下次面板停机会被带走" 更糟; 可见性加开机等 bus 已覆盖这段窗口。
- **发现 trapped 自动停掉重起到 scope 里**: 能自愈, 但会在用户不知情时重启正在用的服务 (而且原因若是 bus 不在, 重起也还是 trapped);
  只可见, 让用户挑时机重启。
- **用 "pid 不在 `hxwebx-*.scope` 里" 判 trapped**: 实现更直观。但会把用户自己起后被接管, 或在别的 unit 里的进程误报成 trapped,
  而它们并不随面板死; 风险的定义就是 "在面板的 cgroup 子树里", 判据直接比这个。
- **面板改为宿主直跑 (systemd 单元), 不再用容器**: 一次解决归属问题, 但放弃了镜像化部署, 依赖隔离与一键回滚,
  且宿主要装对版本的 node; 这条也在宿主守护 note 里被否决。
- **每个服务一个 docker 容器**: 隔离最好, 但服务依赖宿主工具链 (uv, node 版本, 项目路径), 容器化每个服务远超这个面板的范围。
