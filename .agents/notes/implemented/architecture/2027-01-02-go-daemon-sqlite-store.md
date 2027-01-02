# Agent Note: Go 守护进程 hx-webxd 和一个 SQLite 库取代 Node 服务端的 JSON 文件

Status: implemented

## Problem

HX-webx 要变成常驻本机, 管两类东西 (Web 服务和 HX-* 桌面应用) 的守护进程, 每个进程归自己的 systemd --user unit (#47)。
现在的 Node 服务端跑在 `privileged` + `pid: host` 的容器里, 重部署它断过 hxoa; 状态散在 `data/` 下十来个 JSON 文件里,
每个文件各自一套 "读不懂怎么办" 的规则 (registry.json 丢坏条目后整份覆盖, credentials.json 读坏按空处理, runtime.json 版本不符就丢),
只有 groups/reminders/apps 三个按 `wiki/shared/upgrade-contract.md` 第 3 条做了版本和只读。常驻进程的内存也不小。

## Decision

1. **一个 Go 二进制** `cmd/hx-webxd`, 子命令 `serve` / `import` / `check`, 代码按领域分包在 `internal/`:
   `service` `group` `app` `notify` `secret` `event` 是领域模型, 每个包的 `Parse` 在边界把 JSON 解析成类型, 错误只说字段不带值;
   `store` 是 SQLite; `legacy` 读 Node 的数据目录; `daemon` 是 HTTP。依赖只有 `modernc.org/sqlite` (纯 Go, 不要 cgo, 与 hx-pxy 同一个驱动)
2. **一个 SQLite 库** `<数据目录>/hx-webxd.db`, 数据目录默认 `$XDG_DATA_HOME/hx-webx`, 库和目录 0600 / 0700:
   - WAL, `busy_timeout` 5s, 单连接, `STRICT` 表, CHECK 约束兜住端口范围, 枚举和布尔
   - `schema_version` 表每次迁移一行, 每步迁移和它的版本行在同一个事务里; 迁移只加不删 (契约第 4 条)
   - 已有数据的库迁移前先 `VACUUM INTO <数据目录>/snapshots/`, 留最新 3 份
   - 库的版本比二进制新: 照样启动, `PRAGMA query_only` 只读, `/health/ready` 带 `readOnly` 原因; 不当空库跑
   - 条目上不认识的字段存进 `extra` 列, 降级再升级不丢
   - 数据目录里的 `hx-webxd.lock` 用 flock 保证只有一个 `serve` 或 `import` 在写
3. **导入** `hx-webxd import --from <旧数据目录> [--dry-run]`:
   - 只读旧文件, 从不写; 先把所有文件解析完, 再一个事务写进库, 每条按主键覆盖, 所以重复导入收敛到同一个状态
   - 整个文件读不懂, 顶层形状不对, 或版本比导入器新: 这个文件整份拒收, 一条都不进库; 单条坏了只拒收那条
   - 事件按 `<日文件>:<行号>` 去重, 日文件后来追加的行再导一次只进新行
   - 提醒不导入, 已移到 HX-Island, 只报数量; `runtime.json` / `launcher-state.json` / `resources.json` 是派生状态, 不导入
   - 没跑过 Node `pinned-v1` 迁移的目录, 导入时按同一规则推出 pinned; `critical` 不进新模型
   - 有拒收就退出码 1; 输出只有文件名, 条目名和原因, 从不打印凭据, 令牌, 命令或环境变量的值
4. `hx-webxd check` 只读打开库, 做 `quick_check`, 有待跑的迁移就在临时副本上演练一遍; 库比二进制新或演练失败时退出码 1, 给以后的升级脚本用
5. `hx-webxd serve` 先监听再开库, 所以迁移期间 `/health/live` 就能答, 开库和迁移完成后 `/health/ready` 才是 200; SIGTERM 时排空连接, checkpoint WAL 后退出

## Consequences

- 这是第一步: 只有骨架, 库和导入; unit 驱动, API 和前端在后面的 PR, Node 代码也到那时才删
- 版本记在 `schema_version` 表, 不在契约写的 `PRAGMA user_version`; 两者作用相同, 表多记了每步的时间
- 凭据和面板登录以明文存在库里, 与 Node 的 0600 文件同等保护; 库文件本身就是要保护的东西
- 没有 `-shm` 又不可写的数据目录, `check` 打不开 WAL 库 (SQLite 的限制); 正常数据目录可写, 不受影响
- 空闲的 `serve` 在沙箱里实测 VmRSS 约 9.4 MB (导入 45 个服务后), 目前 serve 不把服务读进内存

## Alternatives considered

- **什么都不做, 继续用 Node + JSON 文件**: 不用重写, 现有行为都被测试覆盖。但 #47 要的是不在容器里, 每个进程归自己 unit 的常驻守护进程,
  Node 服务端正是要被替换的东西; 十来个 JSON 文件各自的容错规则也会跟着搬过去
- **复用现有的 `versionedJson.ts` 模式, 在 Go 里继续写 JSON 文件**: 格式不变, 旧版本能直接读, 回滚最简单。
  但每个文件要各写一遍备份, 迁移, 只读和原子写, 多个文件之间没有事务, 一次改服务又改组会停在一半; 事件的 JSONL 也没法按服务或时间查
- **用 cgo 的 `mattn/go-sqlite3`**: 更快, 更常见。但要 C 工具链, 交叉编译和 CI 都更麻烦, 而这里的负载是几十行配置和事件, 速度不是瓶颈; hx-pxy 已经用纯 Go 驱动跑了很久
- **bbolt 一类的 KV 库**: 依赖更小, 没有 SQL。但约束 (端口范围, 枚举, 唯一性) 和按时间查事件都要自己写, SQLite 的 CHECK 和索引白给
- **把库放在旧的 `data/` 目录里原地升级**: 少一个路径。但旧目录属于容器挂载, 两边同时写会打架; 新目录按 XDG 放, 导入只读旧目录, 旧版随时能回去
