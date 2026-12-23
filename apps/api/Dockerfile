FROM node:22-bookworm-slim AS build
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @hookrelay/database generate
RUN mkdir -p /prisma-generated \
  && cp -R "$(find /workspace/node_modules/.pnpm -path '*/node_modules/.prisma/client' -type d | head -n 1)" /prisma-generated/client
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
COPY --from=build /prisma-generated/client /tmp/prisma-client
RUN prisma_client_dir="$(find /app/node_modules/.pnpm -path '*/node_modules/@prisma/client' -type d | head -n 1)" \
  && generated_dir="$(dirname "$(dirname "$prisma_client_dir")")/.prisma/client" \
  && mkdir -p "$generated_dir" \
  && cp -R /tmp/prisma-client/. "$generated_dir/" \
  && rm -rf /tmp/prisma-client
USER node
CMD ["node", "dist/server.js"]
