FROM node:20-alpine

WORKDIR /app

RUN addgroup -S novacortex \
    && adduser -S -G novacortex novacortex \
    && mkdir -p /data \
    && chown novacortex:novacortex /data

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages

RUN npm ci --ignore-scripts \
    && npm run build --workspace=packages/shell \
    && chown -R novacortex:novacortex /app /data

USER novacortex

ENV NODE_ENV=production \
    NOVACORTEX_DATA_DIR=/data \
    NOVACORTEX_PORT=3001

EXPOSE 3001

VOLUME ["/data"]

CMD ["node", "packages/shell/dist/main.js", "serve"]
