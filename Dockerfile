# Copyright (c) 2026 iinukami and contributors.
# SPDX-License-Identifier: AGPL-3.0-only
# Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.

# 最小运行镜像：Node 24 直接运行 core/index.ts，无编译步骤。
# /opt/whalelife 是镜像里的程序，/app 是数据卷兼运行根目录，入口脚本启动时把程序同步进去。
# 两者必须同属一个文件系统（插件硬链接、记忆目录改名），细节见 docker/README.md。
FROM node:24-alpine

ENV NODE_ENV=production \
    LANG=C.UTF-8

WORKDIR /opt/whalelife

# 只装生产依赖；su-exec 供入口脚本降权。运行期不需要 npm，同层清掉缓存与 npm 省约 20 MB。
COPY package.json package-lock.json ./
RUN apk add --no-cache su-exec \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# 运行期程序文件与许可文件。
COPY core ./core
COPY market ./market
COPY config.example.json LICENSE LICENSE-ADDITIONAL NOTICE.md THIRD_PARTY_NOTICES.md ./
COPY docker ./docker

# 程序指纹：入口脚本据此判断数据卷里的程序要不要随镜像刷新。
RUN node docker/program-stamp.mjs . > .program-stamp \
 && chmod +x docker/entrypoint.sh

RUN mkdir -p /app \
 && chown node:node /app

# 以 root 起步，入口脚本对齐属主后降到 uid 1000 重新执行；WHALELIFE_RUN_AS=root 可跳过降权。
ENV WHALELIFE_ROOT=/app

EXPOSE 9270

ENTRYPOINT ["sh","/opt/whalelife/docker/entrypoint.sh"]
CMD ["node","core/index.ts"]
