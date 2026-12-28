# 端口预检, 计划操作与发布

给 AI 与脚本的接口说明, 鉴权与响应格式同 [AI-INTEGRATION.md](AI-INTEGRATION.md) (`{ ok, data?, error? }`)。
设计取舍见 `.agents/notes/implemented/feature/2026-12-19-graceful-release.md`。

## 端口预检

每次启动 (面板, 开机, 看护, 重启, 发布) 前检查注册项的 `port` 与 `ports` (服务额外绑定的端口)。
被不属于本服务的进程占着时不启动, 返回 409, `data.holders` 是 `[{ port, pid, command, cmdline }]`。
属于本服务指: 同进程组, 同 systemd scope, 或托管 pid 的后代。

看护遇到端口被占不计崩溃, 不熔断: 记一条 `service.port_blocked` 事件并发**一次**通知, 之后按 5s, 15s, 30s, 60s 退避复查,
端口释放后记 `service.port_freed` 并照常拉起。

## 计划操作

`stop`, `restart`, `release` 执行期间持有该服务的操作锁, 看护跳过它, 期间的退出不计崩溃;
同一服务的另一次启动, 停止或发布得到 409。`GET /api/services/:name` 的 `run.operation` 显示正在进行的操作。
操作结束 (成功或失败) 即释放锁, 之后的退出按正常看护处理, 常驻服务会继续退避重试。

**计划重启** `POST /api/services/:name/restart`, 无体: 停止 (面板托管且在跑时) 再启动, 在同一把锁内完成。成功 200, `data` 为 `{ stop, start }`。

## 发布

`POST /api/services/:name/release`, 体 (全部可选):

| 字段 | 说明 |
| --- | --- |
| `command` | 新的 startCommand, 缺省沿用注册值 |
| `prepare` | 旧进程仍在服务时, 在 workdir 下用新 env 执行, 如构建; 失败则什么都不碰 |
| `canary` | `{ command?, env?, healthUrl?, timeoutMs?, port? }`, 见下 |
| `preStart` | 旧进程退出后, 新进程启动前执行, 如备份 + 迁移 (要独占数据目录的命令只能放这里) |
| `env` | 叠加到注册 env 上, 值为 `null` 表示删掉该键; **只有发布成功才写回注册表** |
| `rollbackCommand` | 覆盖注册项的 `rollbackCommand` |
| `stopTimeoutMs` | 旧进程 SIGTERM 宽限, 超时 SIGKILL, 缺省注册值或 5000 |
| `readyTimeoutMs` | 新进程等健康检查就绪的时长, 缺省注册值或 8000 |
| `settleMs` | 就绪后须持续存活且健康的时长, 缺省 3000 |

金丝雀: 在空闲端口 (或 `canary.port`) 上先起一份新版本, `PORT` 设为该端口, 另设 `HX_WEBX_CANARY=1`;
`canary.command` 与 `canary.env` 的值里 `{port}` 换成该端口; `healthUrl` 可含 `{port}`, 缺省 `http://127.0.0.1:{port}<healthPath>`。
健康后停掉; 不健康或提前退出则发布失败, 旧进程不受影响。输出在 `data/logs/<name>.canary.log`, 失败时尾部抄进服务日志。
服务的其它端口 (数据目录, 第二个监听端口) 要靠 `canary.env` 挪开, 否则金丝雀会撞端口而失败。

顺序:

1. 端口预检: 有外部进程占着声明的端口则 409, 什么都不做
2. `prepare`
3. 金丝雀
4. 停旧进程: SIGTERM 整个进程组, 超时 SIGKILL; 再清理旧进程树里逃出进程组的监听者; 等端口释放
5. `preStart`
6. 用新命令和新 env 启动, 等就绪
7. 稳定期复查 (`settleMs`)
8. 新命令与 env 写回注册表

回滚: 第 4 步之后任何一步失败, 先停掉新进程, 再执行 `rollbackCommand` (环境里有 `HX_WEBX_RELEASE_FAILED_STEP`),
再用原命令和原 env 拉起旧版本。第 4 步之前失败 (预检, prepare, 金丝雀) 不跑回滚命令, 旧进程一直在服务。

每步一行写进服务日志 (`[hx-webx] ... release <步骤> ok|failed: ...`), 一条 `release.step` 事件; 开始与结束各一条
`release.started` / `release.finished`; 失败按通知路由发 `release.failed`。
成功 200, 失败 502, 都带 `data`: `{ name, ok, failedStep, previousRunning, steps: [{ step, ok, durationMs, message }], pid, canaryPort }`。
`previousRunning` 表示失败后旧版本是否在服务 (未被碰过或已恢复)。

## 例: hx-pxy 合一上线

hx-pxy 的注册端口是适配层 28340, 栈前端 28341, 后端 127.0.0.1:19090, 先把后两个登记为 `ports`, 让预检覆盖后端端口:

```sh
B=http://127.0.0.1:36000; H="Authorization: Bearer $(cat ~/.hxwebx/agent-token)"
curl -s -H "$H" $B/api/services/hx-pxy | jq '.data | {port,host,protocol,path,healthPath,description,workdir,startCommand,icon,source,ttlMs,pinned} + {ports:[28341,19090]}' \
  | curl -s -X PUT -H "$H" -H 'content-type: application/json' $B/api/services/hx-pxy -d @- | jq '.data.ports'
```

发布体 (`prepare` 在 /tmp 构建新二进制, 不动线上检出; 金丝雀用数据目录快照, 并在快照上演练 adopt; `preStart` 在旧进程退出后备份, 切代码, 停客户端守护进程并 adopt):

```json
{
  "prepare": "export PATH=/home/hx/.local/toolchains/go/bin:$PATH; git fetch origin && rm -rf /tmp/hxpxy-next && mkdir -p /tmp/hxpxy-next/src && git archive origin/main | tar -x -C /tmp/hxpxy-next/src && cd /tmp/hxpxy-next/src && go build -o /tmp/hxpxy-next/hx-pxyd ./cmd/hx-pxyd",
  "canary": {
    "command": "D=.tmp/hxwebx/rundata; C=$HOME/.local/share/hx-pxy-client; rm -rf /tmp/hxpxy-canary /tmp/hxpxy-csnap && mkdir -p /tmp/hxpxy-canary /tmp/hxpxy-csnap && sqlite3 $D/hx-pxy.db \".backup /tmp/hxpxy-canary/hx-pxy.db\" && cp -p $D/master.key /tmp/hxpxy-canary/ && sqlite3 $C/hx-pxy.db \".backup /tmp/hxpxy-csnap/hx-pxy.db\" && cp -p $C/master.key /tmp/hxpxy-csnap/ && /tmp/hxpxy-next/hx-pxyd adopt --from /tmp/hxpxy-csnap --data-dir /tmp/hxpxy-canary && exec /tmp/hxpxy-next/hx-pxyd",
    "env": {
      "HX_PXY_DATA_DIR": "/tmp/hxpxy-canary",
      "HX_PXY_CONFIG": "/tmp/hxpxy-canary/config.yaml",
      "HX_PXY_LISTEN": "127.0.0.1:{port}",
      "HX_PXY_MIHOMO": "/nonexistent",
      "HX_PXY_TERMINAL": "0",
      "HX_PXY_ENTRY_LISTEN": ""
    },
    "healthUrl": "http://127.0.0.1:{port}/health/ready",
    "timeoutMs": 60000
  },
  "preStart": "D=.tmp/hxwebx/rundata; rm -f $D/hx-pxy.db.pre-unify $D/release.prev-commit; git rev-parse HEAD > $D/release.prev-commit && sqlite3 $D/hx-pxy.db \".backup $D/hx-pxy.db.pre-unify\" && git checkout --detach origin/main && XDG_RUNTIME_DIR=/run/user/1000 systemctl --user disable --now hx-pxy-client-daemon.service && /tmp/hxpxy-next/hx-pxyd adopt --from $HOME/.local/share/hx-pxy-client --data-dir $D",
  "rollbackCommand": "D=.tmp/hxwebx/rundata; if [ -f $D/hx-pxy.db.pre-unify ]; then cp $D/hx-pxy.db.pre-unify $D/hx-pxy.db && rm -f $D/hx-pxy.db-wal $D/hx-pxy.db-shm; fi; [ -f $D/release.prev-commit ] && git checkout --detach $(cat $D/release.prev-commit); XDG_RUNTIME_DIR=/run/user/1000 systemctl --user enable --now hx-pxy-client-daemon.service || true",
  "env": { "HX_PXY_CLIENT_LAYER": "1" },
  "stopTimeoutMs": 15000,
  "readyTimeoutMs": 180000,
  "settleMs": 10000
}
```

前提: 运行 HX-Pxy 桌面应用的话先在托盘里退出 (还原代理); 需要 TUN 时 mihomo 的 setcap 要先手动做 (要 sudo)。
`readyTimeoutMs` 要覆盖 `run.sh` 构建与前端起来的时间。切换本身仍有几秒停机: 控制面独占数据目录锁与 19090, 两代进程不能同时在一份数据上跑。
