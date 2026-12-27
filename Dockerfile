FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3180
ENV PW_DATA_DIR=/app/server/data

COPY --from=builder /app/dist ./dist
COPY server ./server

VOLUME ["/app/server/data"]
EXPOSE 3180

CMD ["node", "server/index.mjs"]
