FROM node:20.20.2-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293

WORKDIR /app

RUN addgroup -g 10001 -S novacortex \
    && adduser -u 10001 -S -G novacortex novacortex \
    && mkdir -p /data \
    && chown novacortex:novacortex /data

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages

RUN npm ci --ignore-scripts \
    && npm run build --workspace=packages/core \
    && npm run build --workspace=packages/shell \
    && (cp -al /app/node_modules /app/packages/web/node_modules 2>/dev/null \
        || cp -r /app/node_modules /app/packages/web/node_modules) \
    && npm run build --workspace=packages/web \
    && node --input-type=module -e "import { downloadPinnedModel } from './packages/core/dist/services/embedding-local.js'; await downloadPinnedModel('/opt/models');" \
    && chown -R root:root /opt/models \
    && chmod -R a+rX,a-w /opt/models \
    && chown -R novacortex:novacortex /app/packages/web/.next

USER 10001

ENV NODE_ENV=production \
    NOVACORTEX_DATA_DIR=/data \
    NOVACORTEX_PORT=3001 \
    NOVACORTEX_SERVE_WEB=1 \
    NOVACORTEX_WEB_DIR=/app/packages/web \
    NEXT_TELEMETRY_DISABLED=1

EXPOSE 3001

VOLUME ["/data"]

CMD ["node", "packages/shell/dist/main.js", "serve"]
