# syntax=docker/dockerfile:1

# ---------- 构建阶段：安装依赖并产出静态发布版 ----------
FROM node:22-alpine AS build

ARG NPM_REGISTRY=https://registry.npmmirror.com
WORKDIR /app

# 验收脚本依赖的 Playwright 仅用于本地两轮自测；镜像构建不需要下载浏览器。
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    npm_config_audit=false \
    npm_config_fund=false

RUN npm config set registry "${NPM_REGISTRY}"

# 先拷贝依赖清单以利用层缓存（package-lock.json 保证可复现安装）。
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 拷贝源码与织样数据，执行类型检查 + 生产构建（产物在 /app/dist）。
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
RUN npm run build

# ---------- 运行阶段：nginx 静态托管 ----------
FROM nginx:1.27-alpine AS runtime

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
