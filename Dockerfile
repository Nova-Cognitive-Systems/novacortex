FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY tsconfig.base.json tsconfig.json ./
COPY packages/shell/package.json ./packages/shell/

RUN npm ci

COPY packages/shell ./packages/shell

RUN rm -f packages/shell/tsconfig.tsbuildinfo && npm run build --workspace=packages/shell

FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NOVACORTEX_DATA_DIR=/data
ENV NOVACORTEX_PORT=3000

RUN addgroup -S novacortex && adduser -S novacortex -G novacortex \
  && mkdir -p /data \
  && chown novacortex:novacortex /data

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shell/package.json ./packages/shell/
COPY --from=builder /app/packages/shell/dist ./packages/shell/dist

USER novacortex

EXPOSE 3000

CMD ["node", "packages/shell/dist/main.js", "serve"]