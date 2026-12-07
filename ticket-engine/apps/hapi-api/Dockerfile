FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/hapi-api/package.json ./apps/hapi-api/

RUN npm ci --workspace=apps/hapi-api --workspace=packages/core --include=dev

COPY packages/core ./packages/core
COPY apps/hapi-api ./apps/hapi-api

RUN npm run build --workspace=packages/core

EXPOSE 3001
CMD ["node", "apps/hapi-api/src/server.js"]
