# syntax=docker/dockerfile:1
# ============================================================
# HX-Webx 多阶段构建
# 注意：容器须以 host 网络运行（见 docker-compose.yml），
#      以便发现/代理/终止宿主上 AI 启动的本地服务。
# ============================================================

# ---------- 阶段 1：构建 ----------
FROM node:22-alpine AS build
WORKDIR /app

# 仅复制依赖清单，利用镜像层缓存
COPY package.json tsconfig.base.json ./
COPY server/package.json server/package-lock.json server/
COPY web/package.json web/package-lock.json web/

# 逐包安装（prod 依赖供运行时用均可，构建需要 dev 依赖）
RUN npm --prefix server ci --no-audit --no-fund && \
    npm --prefix web ci --no-audit --no-fund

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
RUN apk add --no-cache lsof psmisc util-linux util-linux-misc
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

EXPOSE 3000
CMD ["node", "server/dist/index.js"]