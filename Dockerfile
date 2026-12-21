# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS deps-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps

FROM deps-build AS builder
WORKDIR /app
COPY index.html tsconfig.json vite.config.ts firebase-applet-config.json server.ts worker.ts ./
COPY shared ./shared
COPY src ./src
COPY server ./server
COPY scripts ./scripts
COPY drizzle ./drizzle
RUN npm run build

FROM node:22-alpine AS deps-prod
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --legacy-peer-deps && npm cache clean --force

FROM node:22-alpine AS runtime-base
WORKDIR /app
ENV NODE_ENV=production
RUN apk upgrade --no-cache \
  && apk add --no-cache tini \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/lib/node_modules/corepack /usr/local/bin/corepack \
  && addgroup -g 10001 -S skillforge \
  && adduser -u 10001 -S skillforge -G skillforge

COPY --chown=10001:10001 package.json ./
COPY --from=deps-prod --chown=10001:10001 /app/node_modules ./node_modules
COPY --from=builder --chown=10001:10001 /app/dist-server ./dist-server
COPY --from=builder --chown=10001:10001 /app/drizzle ./drizzle

USER 10001:10001
ENTRYPOINT ["/sbin/tini", "--"]

FROM runtime-base AS api
COPY --from=builder --chown=10001:10001 /app/dist ./dist
ENV PORT=3000
ENV EXTERNAL_ENRICHMENT_WORKER=true
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist-server/server.mjs"]

FROM runtime-base AS worker
ENV WORKER_HEALTH_PORT=3001
ENV WORKER_HEALTH_HOST=0.0.0.0
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.WORKER_HEALTH_PORT || 3001) + '/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist-server/worker.mjs"]

FROM runtime-base AS migrator
CMD ["node", "dist-server/scripts/run-migrations.mjs"]
