# Agent Note: README 卡片由 showcase.json 生成, 进展卡由工作流从 git 历史重画

Status: implemented

## Problem

README 的头图和特性说明是手画的一张 SVG (`docs/assets/readme/banner.svg`, `scripts/readme-banner.py`), 不会动, 和机主其他仓库的 README 也没有共同的做法; 想在首页展示项目进展 (提交, 合入的 PR, 净代码行), 手填的数字会过期, 而且没人记得更新

## Decision

- 卡片 (`docs/assets/{hero,features,flow,terminal,metrics}.svg`) 由 `docs/assets/showcase.json` 经 HX-Home 的 `hx-readme-showcase` skill 生成, 不手改 SVG; 文案和配色只改 `showcase.json`
- 进展卡由 `.github/workflows/readme-stats.yml` 跑 `.github/readme-stats/stats_card.py` (skill 里那份的单文件副本, 只用 Python 标准库) 从 git 历史重画, 推到孤儿分支 `readme-stats`; README 用 `https://raw.githubusercontent.com/HengXin666/HX-webx/readme-stats/stats.svg` 引用. 触发: main 推送, 同仓 PR, 每周一 03:17 UTC, 手动
- 工作流要 `contents: write` 只为推 `readme-stats` 分支, 不碰 main; fork 来的 PR 不跑 (拿不到写权限)
- `stats.exclude` 去掉 `docs/assets/*`, `*package-lock.json`, `web/vendor/*`, 否则净增行数被生成物撑大

## Alternatives considered

- **不做进展卡, 只留静态卡片**: 最省事, 也没有写权限的工作流. 但进展是首页最能说明 "这个项目还活着" 的东西, 手填一次就过期; 本仓已合入 8 个 PR, 第一次提交在 2026-08-30, 够 skill 的门槛
- **用第三方服务 (github-readme-stats 一类) 的图**: 不用自己维护工作流. 但数据按账号聚合, 不能按本仓排除生成物, 外链挂了首页就裂, 风格也和其他卡片对不上
- **把 stats.svg 提交进 main**: 不需要孤儿分支. 但每次重画都在 main 上多一个机器人提交, 还会触发 gates; 放孤儿分支与主线历史分开
- **沿用手画 banner**: 改动最小. 但它不会动, 与 skill 生成的其他仓库长相不统一, 改文案要改 Python 脚本里的坐标

## Consequences

- 改 README 卡片的流程是 改 `showcase.json` -> 用 skill 重新生成 -> 提交 SVG; 贡献一节写了这条
- skill 里的 `stats_card.py` 更新后, 本仓的副本不会跟着变, 需要时再拷一次
- 旧的 `docs/assets/readme/banner.svg` 与 `scripts/readme-banner.py` 不再被 README 引用, 暂时保留
