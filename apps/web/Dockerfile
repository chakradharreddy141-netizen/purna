# Multi-stage production container for Purna Next.js workbench (runs cleanly behind HTTPS/Caddy)
FROM node:22.14-alpine AS builder

WORKDIR /app
ARG NEXT_PUBLIC_API_URL=http://localhost:8000
ARG NEXT_PUBLIC_SUPABASE_URL=
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY=

ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_SUPABASE_URL=${NEXT_PUBLIC_SUPABASE_URL} \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=${NEXT_PUBLIC_SUPABASE_ANON_KEY} \
    NEXT_STANDALONE=1

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/core ./packages/core
COPY apps/web ./apps/web

RUN npm run build --workspace=@purna/core && npm run build --workspace=@purna/web

FROM node:22.14-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S purna && adduser -S purna -G purna

COPY --from=builder --chown=purna:purna /app/apps/web/.next/standalone /app
COPY --from=builder --chown=purna:purna /app/apps/web/.next/static /app/apps/web/.next/static
COPY --from=builder --chown=purna:purna /app/apps/web/public /app/apps/web/public

USER purna
EXPOSE 3000

CMD ["node", "apps/web/server.js"]
