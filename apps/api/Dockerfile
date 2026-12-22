FROM node:22-bookworm-slim AS build
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @hookrelay/database generate
RUN pnpm --filter @hookrelay/api build
RUN pnpm deploy --filter @hookrelay/api --prod /production

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /production/node_modules ./node_modules
COPY --from=build /workspace/apps/api/dist ./dist
COPY --from=build /production/package.json ./package.json
USER node
CMD ["node", "dist/server.js"]
