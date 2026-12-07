FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/
COPY apps/express-api/package.json ./apps/express-api/

RUN npm ci --workspace=apps/express-api --workspace=packages/core --include=dev

COPY packages/core ./packages/core
COPY apps/express-api ./apps/express-api

RUN npm run build --workspace=packages/core

EXPOSE 3000
CMD ["node", "apps/express-api/src/server.js"]
