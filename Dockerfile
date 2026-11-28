# syntax=docker/dockerfile:1.7
ARG BUN_VERSION=1.3.8

# Dependências completas (testes, typecheck e geração de mocks).
FROM oven/bun:${BUN_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Imagem usada pelo test-runner do Compose e pela pipeline.
FROM deps AS test
COPY . .
CMD ["bun", "run", "test:coverage"]

# Somente dependências de produção.
FROM oven/bun:${BUN_VERSION}-alpine AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Runtime enxuto, sem testes nem ferramentas de desenvolvimento, executando como usuário não root.
FROM oven/bun:${BUN_VERSION}-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
COPY --from=prod-deps --chown=bun:bun /app/node_modules ./node_modules
COPY --chown=bun:bun package.json bun.lock tsconfig.json ./
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun migrations ./migrations
COPY --chown=bun:bun docs/ddd/event-storming ./docs/ddd/event-storming
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT ?? 3000) + '/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
# Migração e seed rodam em etapa própria (serviço migrate no Compose, Job no Kubernetes).
CMD ["bun", "run", "start"]
