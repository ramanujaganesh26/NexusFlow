# Deployment Guide

## 1. Local Development (Windows / PowerShell)

1. Ensure PostgreSQL (`localhost:5432`, database `nexusflow`) and Redis (`nexusflow-redis` on `localhost:6379`) are running.
2. Configure `api/.env` (see `api/.env.example`) and `web/.env` (see `web/.env.example`).
3. Start the API server, Worker(s), and Vite frontend in separate terminals:

```powershell
# Terminal 1 — API Server (from repository root)
cd api
npx prisma generate --config prisma7.config.ts
npm run dev

# Terminal 2 — Distributed Worker (start multiple terminals to scale locally)
cd api
npm run worker

# Terminal 3 — Frontend UI
cd web
npm run dev
```

## 2. Reproducible Docker Compose Deployment

`docker-compose.yml` uses isolated container ports (`WEB_HOST_PORT=8080`, `API_HOST_PORT=5001`, `POSTGRES_HOST_PORT=5433`, `REDIS_HOST_PORT=6380`, Prometheus `9090`, Grafana `3001`, Mailpit `8025`) so it will not conflict with your local Windows PostgreSQL or `nexusflow-redis` container.

```powershell
docker compose up -d --build --scale worker=3
```

Access:
- Web UI: `http://localhost:8080`
- API & Swagger Docs: `http://localhost:5001/api/docs`
- Prometheus: `http://localhost:9090`
- Grafana: `http://localhost:3001` (default `admin`/`admin`)
- Mailpit (Email Test UI): `http://localhost:8025`

## 3. Kubernetes Deployment

Manifests are provided in `k8s/`:
1. Create secrets from `k8s/secrets.example.yaml` (never commit real secrets).
2. Apply manifests:
```powershell
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/api-deployment.yaml
kubectl apply -f k8s/worker-deployment.yaml
kubectl apply -f k8s/web-deployment.yaml
kubectl apply -f k8s/ingress.yaml
# Optional KEDA queue-depth autoscaler:
kubectl apply -f k8s/keda-scaledobject.yaml
```
Production deployments should point `DATABASE_URL` and `REDIS_HOST` to managed PostgreSQL (with TLS) and Redis instances.
