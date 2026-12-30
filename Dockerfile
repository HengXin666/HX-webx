# syntax=docker/dockerfile:1
# ============================================================
# HX-Webx 多阶段构建
# 注意：容器须以 host 网络运行（见 docker-compose.yml），
#      以便发现/代理/终止宿主上 AI 启动的本地服务。
#
# ## 为什么要 additional_contexts 挂 HX-UI（2026-10-05）
#
# 前端依赖 `@hx/ui` 是**仓库外**的 file: 依赖（指向
# /home/hx/Loli/code/HXLoLis/components/HX-UI）。`docker build` 的构建上下文
# 只有本仓库目录，所以 `npm ci` 在容器里**找不到那个路径** -> 构建直接失败，
# 报的却是含糊的 "The `npm ci` command can only install with an existing
# package-lock.json"（真相是 lock 里那条 file: 依赖解析不到）。
#
# 解法是 BuildKit 的 `additional_contexts`（见 docker-compose.yml 的 build 段）:
# 把库目录**单独**作为第二个上下文挂进来, 在 Dockerfile 里按名字 COPY。
# 选它而不是"把库复制进本仓"的理由: 那是共享资产（gh-pool / ps-pool 也用同一份）,
# 复制一份进来会让三处各自漂移; 挂载则始终用当次构建看到的那一份。
# ============================================================

# ---------- 阶段 1：构建 ----------
FROM node:22-alpine AS build
WORKDIR /app

# HX-UI 放在**与容器内相对路径推导一致**的位置。
# web 在 /app/web, 而 package.json 写的是 `file:../../../HXLoLis/components/HX-UI`
# -> 解析成 `/HXLoLis/components/HX-UI`。所以挂到根下的同名路径,
# 这样**宿主与容器用同一份 package.json / lock**, 不需要为容器改依赖声明
# （改声明会让 lock 与两台机器不一致, 那是最难查的一类"只有容器里错"）。
COPY --from=hxui / /HXLoLis/components/HX-UI

# 仅复制依赖清单，利用镜像层缓存
COPY package.json tsconfig.base.json ./
COPY server/package.json server/package-lock.json server/
COPY web/package.json web/package-lock.json web/

# 逐包安装（prod 依赖供运行时用均可，构建需要 dev 依赖）
#
# ⚠️ web 用 `npm install` 而不是 `npm ci`（2026-10-05，踩过）。
#
# 为什么不能用 `npm ci`: 前端有**仓库外**的 file: 依赖（@hx/ui ->
# ../../../HXLoLis/components/HX-UI）。npm 为这种依赖在 lock 里写的 link 条目
# **不自洽** —— `node_modules/@hx/ui` 的 `resolved` 是 `../../../HXLoLis/...`
# （相对 web/ 算的），但 npm 解析它时按**相对 link 自己所在目录**
# （`node_modules/@hx/ui/`）来算，于是差了一层。表现形式极具误导性:
#
#   npm error code EUSAGE
#   npm error The `npm ci` command can only install with an existing
#   npm error package-lock.json or npm-shrinkwrap.json with lockfileVersion >= 1
#
# 而 lock 明明就在、lockfileVersion 就是 3。真实报错只在 npm 的 debug 日志里:
#   `loadVirtual TypeError: Cannot read properties of undefined (reading 'extraneous')`
# —— arborist 读那个坏 link 条目时崩了。实测 `npm install` 同样崩
# （所以不是 ci 的问题, 是 lock 的问题）, 而**删掉 lock 后 install 完全成功**
# （112 包 / 11s, @hx/ui 正确装上）。
#
# 所以这里: 先删容器内那份 lock 再 install。**不动仓库里的 lock** ——
# 宿主 `npm install` 用它没问题（宿主有真实 node_modules 可依），
# 删掉它会让宿主的构建失去确定性。这是一处"只有容器构建"才需要绕开的差异,
# 代价是容器内依赖版本由 package.json 的 semver 决定（非逐字节锁定）。
RUN npm --prefix server ci --no-audit --no-fund && \
    rm -f web/package-lock.json && \
    npm --prefix web install --no-audit --no-fund

# 复制源码并构建
COPY server server
COPY web web
COPY tsconfig.base.json .
RUN npm run build

# ---------- 阶段 2：运行 ----------
FROM node:22-alpine AS runtime
# lsof: 端口反查进程    psmisc: fuser 兜底
# util-linux + util-linux-misc: 提供真正的 nsenter / setpriv。
#   面板「启动」要在【宿主】命名空间里跑命令（见 server/src/launcher.ts），
#   容器里没有它们就只能靠 busybox 的简陋实现，缺了会明确报 unavailable 而不是静默失败。
# iproute2: 提供 ss。流量监控**只能**从 ss -tin 拿每个 socket 的 bytes_sent/bytes_received
#   （见 server/src/traffic.ts 文件头：/proc/<pid>/net/dev 是命名空间级的，
#   容器里 15 个服务会读到同一份整机数字）。缺了它流量列显示"不可用"而不是 0。
RUN apk add --no-cache lsof psmisc util-linux util-linux-misc iproute2
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    OPEN_BROWSER=false

# 只复制产物与运行所需清单
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/package.json server/package.json
COPY --from=build /app/web/dist web/dist
COPY --from=build /app/tsconfig.base.json tsconfig.base.json
COPY --from=build /app/package.json package.json

# 安装仅运行时依赖（server 的 prod 依赖）
RUN npm --prefix server install --omit=dev --no-audit --no-fund

# Commit the image was built from (scripts/redeploy.sh passes it); last, so it never busts the cache above.
ARG GIT_SHA=unknown
ENV HX_WEBX_GIT_SHA=$GIT_SHA

EXPOSE 3000
# Liveness of the panel process: busybox wget against the unauthenticated /healthz, once a minute.
# Docker only marks the container unhealthy; restart: unless-stopped does not act on it.
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1
CMD ["node", "server/dist/index.js"]