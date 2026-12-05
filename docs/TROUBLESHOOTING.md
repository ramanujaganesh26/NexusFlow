# Troubleshooting Guide

## 1. Prisma Client or Migration Errors
- Ensure `api/.env` has a valid `DATABASE_URL` pointing to PostgreSQL `nexusflow`.
- Run `npx prisma generate --config prisma7.config.ts` from `api/` after schema updates.
- Verify `api/prisma/schema.prisma` is saved as UTF-8 **without** BOM.

## 2. Redis Connection Refused
- Check container status: `docker ps` and `docker exec nexusflow-redis redis-cli ping` (expected: `PONG`).
- Verify `REDIS_HOST` and `REDIS_PORT` in `api/.env` (default `127.0.0.1:6379`).

## 3. Queued Executions Stay `queued`
- Ensure at least one worker process is running (`cd api; npm run worker`).
- Check the **Workers** page in the UI or `GET /api/workers` for online heartbeats.
- Admins can trigger `POST /api/admin/queues/reconcile` (or click **Reconcile Outbox** in **Queues & DLQ**) to flush pending `OutboxEvent` records.

## 4. SSE Live Monitoring Falls Back or Disconnects
- Ensure reverse proxies (Nginx / ALB / Kubernetes Ingress) set `proxy_buffering off` and `proxy_read_timeout 3600s`.
- Reconnects automatically replay missed `ExecutionEvent` records via `Last-Event-ID`.

## 5. HTTP Node Blocked by SSRF Guard
- By design, `http_request` blocks `localhost`, private RFC1918 CIDRs, and `169.254.169.254`.
- For controlled local integration endpoints, set `HTTP_ALLOWLIST_HOSTS` in `api/.env` (never use in untrusted multi-tenant production).
