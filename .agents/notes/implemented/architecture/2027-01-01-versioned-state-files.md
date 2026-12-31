# Agent Note: 用户写的状态文件按版本迁移, 读不懂就只读, 不覆盖

Status: implemented

## Problem

`groups.json` 和 `reminders.json` 是用户手写的配置, 别处没有副本。它们的加载规则是 "版本不符就丢弃重建": groups 当空数据启动,
reminders 写一份会被反复覆盖的 `reminders.json.bak` 后以空列表启动, JSON 坏了两者都按空处理。下一次写就把原文件整份覆盖。
回滚到旧 webx 时, 只要新版把版本号加过 1, 旧版就会抹掉用户的组和提醒, 违反 HX-Home `wiki/shared/upgrade-contract.md` 第 3 条。
`apps.json` 已经按契约做了, 但逻辑写在 `apps/registry.ts` 里, 别的文件用不上。

## Decision

1. **一个加载器** `server/src/versionedJson.ts` 的 `loadVersioned(file, spec, key)`, 三个文件共用:
   - 版本比本版旧: 先复制成 `<文件>.bak-v<N>` (已存在就不动, 每个版本只留第一份), 再按 `spec.migrations` 逐级迁移, 调用方写回
   - 版本相同: 照常读
   - 版本比本版新, 版本号不是非负整数, 不是对象, JSON 坏了, 或迁移步骤缺失/抛错: `readOnly`, 带原因; 能读的内容照样加载
   - 写入一律 tmp + fsync + rename (`writeAtomic`)
2. **只读的含义**: 改配置的操作抛 `ReadOnlyStoreError`, 路由回 409 和原因; 文件字节不动。启动时进事件流
   (`state.read_only`, 迁移过的记 `state.migrated`)。提醒在只读时照样按时响, 次数和上次时间只记在内存
3. **不认识的东西原样写回**: 顶层不认识的键, 条目上不认识的键 (组靠 `normalizeGroup` 的展开, 提醒本来就整条保留),
   读不懂的条目 (没有 name / id) 都在写回时保留
4. 没有版本键的文件算 v0, 形状与 v1 相同 (两个文件从第一版起就带 `version: 1`), 迁移是原样升上来

## Consequences

- 降级再升级不丢组和提醒; 代价是旧版跑在新文件上时面板里改不了它们 (409), 要回到认得这个文件的版本再改
- 以后改结构: `GROUPS_VERSION` / `REMINDERS_VERSION` 加 1, 在 `migrations` 里补上一级的纯函数, 只加不删 (契约第 4 条)
- `server/test/state-files.test.mjs` 覆盖升级 -> 降级 -> 升级, 更新/坏文件不被覆盖, 快照只写一次, 只读时仍触发提醒
- `registry.json` 还是 `migrate.ts` 的一次性步骤, 不在本次范围

## Alternatives considered

- **什么都不做, 保留丢弃重建**: 版本号至今没变过, 实际还没丢过数据。但规则本身就是定时炸弹, 第一次改结构或第一次回滚就会抹掉用户数据, 契约明确禁止 "当作空数据继续跑"
- **只把 `.bak` 改成按版本命名, 仍以空数据启动**: 改动最小, 数据能手工抢救。但空数据启动后的第一次写仍覆盖原文件, 降级后用户看到的是 "组全没了", 不是可接受的只读
- **读坏文件时改名为 `.corrupt-<时间>` 再以空数据继续** (契约里的另一种写法): 面板能继续改配置。但 apps.json 已选了只读, 三个文件行为不一致更难懂; 坏文件多半是手改出错, 只读加事件提示让用户修好原文件更直接
- **每个 store 各写一份迁移代码**: 不用抽模块。但同一套 "备份一次, 新版只读, 坏文件只读" 规则抄三遍, 早晚会有一份漏掉一条
