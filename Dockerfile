FROM node:24-bookworm-slim AS base

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

FROM base AS dependencies

COPY package.json package-lock.json ./

RUN npm ci

FROM dependencies AS builder

COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV LF_DOCKER_BUILD=1
ENV DATABASE_URL=postgresql://postgres:postgres@postgres:5432/lanche_falcao
ENV DIRECT_URL=postgresql://postgres:postgres@postgres:5432/lanche_falcao
ENV MERCADO_PAGO_AMBIENTE=test

RUN npm run build

FROM builder AS migration

CMD ["npm", "run", "db:migrate"]

FROM base AS runner

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/docs/openapi.yaml ./docs/openapi.yaml

USER node

EXPOSE 3000

CMD ["node", "server.js"]
