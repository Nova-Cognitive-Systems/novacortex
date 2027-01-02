# Debian (glibc): the native runtime of the local reranker, onnxruntime-node,
# has no build for musl.
FROM node:20.20.2-bookworm-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0

WORKDIR /app

# The embedded SurrealDB engine builds an HTTP client when it opens the
# database and needs the system CA bundle. The Alpine base shipped it in
# ca-certificates-bundle; bookworm-slim does not, and without it startup
# fails with "Could not create http client".
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 --system novacortex \
    && useradd --uid 10001 --gid novacortex --system --create-home --shell /usr/sbin/nologin novacortex \
    && mkdir -p /data \
    && chown novacortex:novacortex /data

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages

ENV NEXT_TELEMETRY_DISABLED=1

# One chain: a failed step, the web build included, fails the image build.
# The shell user owns packages/web/.next, where the web UI keeps its lock and cache.
# Without install scripts onnxruntime-node downloads no GPU libraries; its CPU
# libraries are part of the package. Only the ones of this platform stay in the image.
RUN npm ci --ignore-scripts \
    && find node_modules/onnxruntime-node/bin/napi-v3 -mindepth 2 -maxdepth 2 -type d \
        ! -path "*/linux/$(node -p process.arch)" -exec rm -rf {} + \
    && npm run build --workspace=packages/core \
    && npm run build --workspace=packages/shell \
    && npm run build --workspace=packages/web \
    && chown -R novacortex:novacortex packages/web/.next \
    && node --input-type=module -e "import { downloadPinnedModel } from './packages/core/dist/services/embedding-local.js'; await downloadPinnedModel('/opt/models');" \
    && chown -R root:root /opt/models \
    && chmod -R a+rX,a-w /opt/models

USER 10001

ENV NODE_ENV=production \
    NOVACORTEX_DATA_DIR=/data \
    NOVACORTEX_PORT=3001 \
    NOVACORTEX_SERVE_WEB=1

EXPOSE 3001

VOLUME ["/data"]

CMD ["node", "packages/shell/dist/main.js", "serve"]
