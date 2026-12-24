# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S bankguard && adduser -S bankguard -G bankguard
COPY --from=build --chown=bankguard:bankguard /app/node_modules ./node_modules
COPY --from=build --chown=bankguard:bankguard /app/dist ./dist
COPY --chown=bankguard:bankguard package.json ./
USER bankguard
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "dist/index.js"]
