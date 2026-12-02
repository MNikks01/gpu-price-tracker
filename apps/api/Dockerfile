# Build from the repo root: docker build -f apps/api/Dockerfile .
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api ./apps/api
RUN pnpm install --frozen-lockfile --filter @gpu-price-tracker/api \
 && pnpm --filter @gpu-price-tracker/api build \
 && pnpm --filter @gpu-price-tracker/api deploy --prod --legacy /out \
 && rm -rf /out/src /out/test /out/load

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
# npm and corepack are never run here; removing them drops their bundled CVEs from the image.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out .
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
STOPSIGNAL SIGTERM
CMD ["node", "dist/server.js"]
