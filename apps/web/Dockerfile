# syntax=docker/dockerfile:1
# Web (Next.js standalone) — сборка монорепо внутри контейнера,
# рантайм — только server.js со статикой (~150 МБ).

FROM getsentry/sentry-cli:2.58.5 AS sentry-cli

FROM node:22-alpine AS build
RUN apk add --no-cache libc6-compat
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm fetch

COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --offline

# NEXT_PUBLIC_* вшивается в бандл на этапе сборки
ARG NEXT_PUBLIC_API_URL=/api
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
# Включает output: 'standalone' в next.config.ts
ENV DOCKER_BUILD=1

COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @dkp/shared build && pnpm --filter @dkp/web build
COPY --from=sentry-cli /bin/sentry-cli /usr/local/bin/sentry-cli
RUN sentry-cli sourcemaps inject apps/web/.next/static/chunks
RUN cd apps/web/.next/static \
 && find chunks -type f -name '*.js.map' -exec sh -c 'for map do dir="/source-maps/${map%/*}"; mkdir -p "$dir"; mv "$map" "$dir/"; done' sh {} +
RUN cd apps/web/.next \
 && mkdir -p /server-source-maps \
 && find server -type f -name '*.js.map' -exec sh -c 'for map do dir="/server-source-maps/${map%/*}"; mkdir -p "$dir"; cp "$map" "$dir/"; done' sh {} +

FROM node:22-alpine
RUN apk add --no-cache libc6-compat
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
# Standalone-выход повторяет структуру монорепо: server.js в apps/web
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /source-maps ./error-source-maps
COPY --from=build /server-source-maps ./apps/web/.next
COPY --from=build /repo/apps/web/public ./apps/web/public
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=12 \
  CMD wget -qO- http://127.0.0.1:3000/ || exit 1
CMD ["node", "apps/web/server.js"]
