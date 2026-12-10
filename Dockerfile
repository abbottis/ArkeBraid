# syntax=docker/dockerfile:1
ARG NODE_VERSION=26.13.1
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@10.34.9 --ignore-scripts
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY tsconfig.base.json tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
COPY adapters ./adapters
COPY scripts ./scripts
RUN pnpm install --frozen-lockfile
RUN pnpm build && pnpm check:argon2
RUN pnpm --filter @arkebraid/server deploy --prod /out/server \
    && pnpm --filter @arkebraid/worker deploy --prod /out/worker

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 LOG_LEVEL=info
WORKDIR /app
COPY --from=build --chown=node:node /out/server ./apps/server
COPY --from=build --chown=node:node /out/worker ./apps/worker
COPY --chown=node:node LICENSE THIRD_PARTY_NOTICES.md ./
USER node
EXPOSE 3000
CMD ["node", "apps/server/dist/index.js"]
