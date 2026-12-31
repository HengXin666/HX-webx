# Agent Note: hx-webx 镜像只在 CI 构建, 主人机器只拉取, 校验, 切换

Status: implemented

## Problem

`scripts/redeploy.sh` 的第一步是在主人机器上 `docker compose build`: 编译吃主人的 CPU, 结果取决于本机 HX-UI 检出当时的状态
(`additional_contexts`), 同一个提交在两次部署里可能是两份不同的镜像。HX-Home `wiki/shared/upgrade-contract.md` 第 8 条要求产物来自 CI,
主人机器上的 install/update 只负责下载, 校验, 切换。

## Decision

1. **CI 出镜像**: `.github/workflows/gates.yml` 的 `image` 作业 `needs: gates`。PR 上只构建, 证明 Dockerfile 在干净环境能过;
   main 上的提交过了 gates 就推 `ghcr.io/hengxin666/hx-webx:<完整 sha>` 和 `:main`, 带标签 `org.opencontainers.image.revision=<sha>`,
   构建参数 `GIT_SHA=<sha>` (即 `/api/info` 的 `build.commit`)。推送用 `GITHUB_TOKEN` 的 `packages: write`, 不需要另配密钥
2. **HX-UI 用锁定的 Release**: CI 下载 `HX_UI_VERSION` 那一版的 `hx-ui-<版本>.tgz`, 解开后 `npm install --omit=dev`,
   作为 `hxui` 构建上下文传进同一个 Dockerfile, 布局与本机检出一样 (包 + 它自己的 node_modules)。换 HX-UI 版本改 workflow 里这一行
3. **redeploy.sh 按版本拉**: `redeploy.sh [<提交>]`, 默认当前检出的 HEAD, 短 sha 或分支名在本检出里解析成完整 sha。
   `docker pull` 后核对 revision 标签等于要的 sha, 再打本地 tag `hx-webx:<短 sha>`; 没发布 (不在 main 上, CI 没跑完) 或标签不符就退出码 1,
   容器, `:latest`, `:previous` 都不动。之后的 `:previous` 记录, 接管闸门, 回滚与以前一样; 本机检出有未提交改动时只警告, 镜像里没有它们
4. `docker-compose.yml` 的 `build:` 段留给本地开发; 部署路径上没有任何构建

## Consequences

- 主人机器不再编译; 同一个 sha 永远是同一份镜像, 回滚可以直接 `redeploy.sh <旧 sha>`
- 部署要等 CI: push 到 main 后 gates + image 跑完 (几分钟) 才能 redeploy 这个提交
- 仓库是公开的, GHCR 包按仓库可见性公开时无需登录即可拉; image 作业最后一步匿名查 manifest, 拉不到就出警告, 那时主人要在包设置里设成 Public 一次 (或在本机 `docker login ghcr.io`)
- `scripts/test/test-redeploy.sh` 的假 docker 不再接受 `compose build`, 覆盖拉取切换, 没发布不动, revision 不符不动

## Alternatives considered

- **什么都不做, 继续本机构建**: 零改动, 构建失败时也什么都不切。但违反契约第 8 条, 编译负载落在主人机器上, 产物也不可复现
- **镜像打成 tar 挂到 GitHub Release, redeploy 下载后 `docker load`**: 不依赖 registry, 下载能用 SHA256SUMS 校验。但每个提交上百 MB 的附件, 要自己管保留和清理; registry 按 digest 校验内容, revision 标签对上提交, 已经满足 "校验"
- **只在打 tag 时发版**: 版本号更好读。但本仓没有版本发布流程, 主人一直是 "合了就部署"; 按提交 sha 拉不增加一套发版仪式, 以后加 tag 只是多一个镜像 tag
- **CI 里 checkout HX-UI 源码现场构建**: 跟本机一样用源码。但要跑 HX-UI 整套构建, 而且拿到的是它 main 的随便哪个提交; Release tgz 是 HX-UI 规定的消费方式, 版本也锁得住
