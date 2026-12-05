# Multi-stage Dockerfile for NexusFlow API & Distributed Workers
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json prisma7.config.ts ./
COPY prisma ./prisma
COPY src ./src

# Generate Prisma Client and compile TypeScript
RUN npx prisma generate --config prisma7.config.ts || npx prisma generate
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -S nexusflow && adduser -S nexusflow -G nexusflow

COPY --from=builder /app/package.json /app/package-lock.json ./
RUN npm ci --omit=dev && npm install --no-save prisma@7.10.1 && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma7.config.ts ./prisma7.config.ts

RUN chown -R nexusflow:nexusflow /app
USER nexusflow

EXPOSE 5000
CMD ["node", "dist/server.js"]
