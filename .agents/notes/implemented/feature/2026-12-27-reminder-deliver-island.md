# Agent Note: 提醒可以交给灵动岛来响

Status: implemented

## Problem

HX-Island (桌面灵动岛) 也要显示提醒卡片并出声. 它按 `reminders.ts` 同一判据自己排程,
但 webx 照旧在同一时刻 `notify-send` + 放声音, 于是一条提醒响两遍; 岛只好对 webx 来源的提醒
默认静音, 只出卡片. 另外 webx 没有写回触发时刻的接口 (`PUT /:id` 保留 `lastFiredAt` 与
`fireCount`), 岛响过之后面板上的「还有多久」和「已提醒 N 次」都不动. 主人要提醒走岛.

## Decision

- 每条提醒多一个 `deliver: 'webx' | 'island'`, 缺省 `webx` (旧行为不变). 读盘时旧条目补成 `webx`,
  存储版本不变: 这是加字段, 升 `REMINDERS_VERSION` 会把用户手输的提醒整份挪到 `.bak`.
- `deliver = island` 时调度器 (`tick` / `dueAt`) 跳过它: 不弹通知, 不放声音, 也不记次.
  到期时刻照旧由 `lastFiredAt` + 间隔算出, `GET /api/reminders` 的 `nextInMs` 不变.
- 新增 `POST /api/reminders/:id/fired` (与其他 `/api` 一样走 Bearer): `lastFiredAt` = `body.at`
  (毫秒, 可选, 晚于现在按现在) 或现在, `fireCount + 1`, 记 `reminder.fired` 事件 (`via: island`).
  岛显示卡片并出声后调它, 于是计时与计数只有 webx 这一份.
- 面板表单加「提醒方式: 系统通知 / 灵动岛」.
- 「立即提醒」(`/:id/trigger`) 不看 `deliver`, 仍由 webx 弹通知: 岛是轮询方, webx 推不到它.

## Consequences

- 岛没在跑时 `deliver = island` 的提醒不会响, 面板上 `nextInMs` 停在 0, 直到岛写回. 这是选岛的代价.
- 岛的排程判据必须继续与 `dueAt` 一致 (`now - lastFiredAt >= interval`, 错过只补一次).
- 原决策见 `2026-10-05-scheduled-reminders.md`; 两种方式的提醒共用同一份存储与记账.

## Alternatives considered

- 什么都不做, 岛对 webx 提醒保持静音只出卡片: 零改动, 不会响两遍. 否决: 声音仍是 webx 的
  `notify-send`, 主人要的是岛来提醒; 岛响过也写不回, 面板计时失真.
- 全局一个开关而不是每条一个: 设置更少. 否决: 和岛共存的过渡期里, 有的提醒要留在系统通知
  (岛不在的机器上), 每条一个字段同样能表达"全部走岛", 反过来不行.
- 让岛用 `PUT /:id` 写 `lastFiredAt`: 复用现有接口. 否决: `update` 刻意保留这两个字段,
  放开就让面板编辑也能改计数; 单独一条「响过了」语义更窄.
- webx 照常记次但不出声, 岛只读: 不用新接口. 否决: webx 10 秒一拍, 与岛的时刻不同步,
  岛把卡片推迟 (贪睡) 时计数会和真实提醒对不上.

## Verification

- `npm run build --prefix server && node server/test/reminders.test.mjs`: 新增断言覆盖 deliver 缺省与读盘补齐,
  island 不被 tick 触发, `markFired` 写回与计数, `at` 不晚于现在.
- `server/test/reminders.test.mjs` 末尾用 express 起路由验 `POST /:id/fired` 与 deliver 校验.
