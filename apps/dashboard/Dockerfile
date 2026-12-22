FROM node:22-bookworm-slim AS build
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @hookrelay/dashboard build

FROM nginx:1.27-alpine
COPY infra/docker/nginx-dashboard.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/dashboard/dist /usr/share/nginx/html
USER nginx
