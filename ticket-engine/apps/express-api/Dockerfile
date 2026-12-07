FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/express-api/package.json ./apps/express-api/

RUN npm ci --workspace=apps/express-api --workspace=packages/core --include-workspace-root --include=dev

COPY packages/core ./packages/core
COPY apps/express-api ./apps/express-api
# RAG policy documents (ingested into pgvector on first start)
COPY docs/policies ./docs/policies

RUN npm run build --workspace=packages/core && chmod +x apps/express-api/start.sh

ENV NODE_ENV=production
EXPOSE 3000
# Migrate → seed demo data / RAG knowledge base → start the API (web UI at "/")
CMD ["sh", "apps/express-api/start.sh"]
