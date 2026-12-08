FROM node:22-alpine

WORKDIR /app

RUN apk add --no-cache git

# Install production dependencies for shared engines and API/worker modules
COPY engine/project-config/package*.json ./engine/project-config/
RUN npm ci --omit=dev --prefix engine/project-config

COPY services/api/package*.json ./services/api/
RUN npm ci --omit=dev --prefix services/api

COPY services/worker/package*.json ./services/worker/
RUN npm ci --omit=dev --prefix services/worker

# Copy application source & validation configs
COPY configs ./configs
COPY database ./database
COPY engine ./engine
COPY services/api ./services/api
COPY services/worker ./services/worker
COPY apps/fastapi-demo ./apps/fastapi-demo
COPY apps/backend-node/package*.json apps/backend-node/Dockerfile apps/backend-node/docker-compose.yml ./apps/backend-node/

RUN mkdir -p /app/apps/imported && chown -R node:node /app
USER node

WORKDIR /app/services/api
ENV NODE_ENV=production
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health >/dev/null 2>&1 || exit 1

CMD ["node", "src/server.js"]
