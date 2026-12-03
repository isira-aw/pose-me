# One image for both HQ (central) and branch servers. SERVER_MODE decides.
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @pos/shared --filter @pos/server --filter @pos/web
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN pnpm --filter @pos/shared build && pnpm --filter @pos/web build && pnpm --filter @pos/server build \
 && pnpm --filter @pos/server deploy --prod --legacy /out/server \
 && cp -r apps/server/dist apps/server/drizzle /out/server/ && cp -r apps/web/dist /out/web

FROM node:22-bookworm-slim
ENV NODE_ENV=production WEB_DIST=/app/web SHOP_CONFIG=/app/config/shop.config.json PORT=4000
WORKDIR /app/server
COPY --from=build /out/server ./
COPY --from=build /out/web /app/web
COPY config /app/config
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
