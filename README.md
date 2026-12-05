# NexusFlow — Distributed Workflow Orchestration Platform

[![NexusFlow CI/CD](https://github.com/ramanujaganesh26/NexusFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/ramanujaganesh26/NexusFlow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-indigo.svg)](LICENSE)

**NexusFlow** is a full-stack distributed DAG workflow orchestration platform inspired by Temporal, Apache Airflow, and n8n. It combines a visual React Flow DAG designer, a PostgreSQL-backed transactional outbox, a two-tier Redis/BullMQ distributed worker cluster, checkpointed crash recovery, real-time Server-Sent Events (SSE) telemetry, and production deployment tooling.

## Key Features

### Implemented & Verified
- **Visual DAG Designer**: Custom React Flow nodes across 15 typed trigger/processing/action nodes, drag-and-drop Task Library, node configuration & live I/O inspector, undo/redo (`Ctrl+Z`/`Ctrl+Y`), auto-layout, `Simulation` vs `Real Execution` mode, version history & rollback, and JSON import/export.
- **Distributed Ready-Queue DAG Scheduler**: Validates cycles, self-loops, and duplicate IDs via Kahn's topological analysis; executes independent tasks across distributed worker processes (`nexusflow-tasks`) immediately as prerequisites complete, with conditional branching and skipped-branch propagation.
- **Fault Tolerance & Crash Recovery**: Transactional Outbox (`OutboxEvent`) eliminates PostgreSQL/Redis dual-write loss; attempt fencing prevents stale worker overwrites; completed tasks persist checkpoints (`outputData`) so transient retries and manual retries resume without duplicating completed work; dead-letter tracking (`deadLettered`) and worker heartbeats (`WorkerHeartbeat`).
- **Real-Time Monitoring**: Authenticated SSE stream (`GET /api/executions/:id/stream`) via Redis Pub/Sub + `Last-Event-ID` catch-up updates node states (`pending`, `queued`, `running`, `retrying`, `completed`, `failed`, `skipped`) and streams live execution logs.
- **Security & RBAC**: `scrypt` password hashing, short-lived JWTs + rotating HttpOnly refresh sessions, Google OAuth2 (PKCE + nonce), `MEMBER`/`ADMIN` backend RBAC, SSRF-guarded HTTP node, restricted parameterized PostgreSQL node, safe `{{nodes.id.output}}` interpolation (no `eval`), `helmet`, rate limiting, and Pino secret redaction.
- **Multi-Surface API & Observability**: REST API with OpenAPI/Swagger (`/api/docs`), GraphQL (`/graphql`), Prometheus metrics (`/metrics`), Kubernetes health probes (`/api/health/live`, `/api/health/ready`), Grafana dashboard, and alert rules.
- **5 Built-In Demonstration Workflows**: Employee Onboarding Automation, API Data Processing Pipeline, Conditional Order Processing, Failure Recovery Demonstration, and Distributed Processing Demonstration (also exported in `examples/workflows/`).

### Deployment Definitions Prepared (Not Yet Provisioned in Cloud)
- **Docker Compose**: Multi-stage Dockerfiles + `docker-compose.yml` with scalable workers (`--scale worker=3`), PostgreSQL, Redis, Mailpit, Prometheus, and Grafana (syntax validated via `docker compose config -q`).
- **Kubernetes & KEDA**: Deployment, Service, Ingress, HPA, ConfigMap, Secrets template, and Redis queue-depth `ScaledObject` in `k8s/`.
- **CI/CD**: `.github/workflows/ci.yml` and `Jenkinsfile`.
- **AWS Terraform**: ECS Fargate + ALB + RDS PostgreSQL + ElastiCache Redis + S3/CloudFront + Secrets Manager definitions in `infra/terraform/` (unapplied — no billable cloud resources created).

## Architecture

```mermaid
flowchart LR
    UI["React + Vite + React Flow"] -->|REST / GraphQL / SSE| API["Express 5 API"]
    API -->|Prisma ORM 7| PG[("PostgreSQL 16")]
    API -->|Outbox + BullMQ| Redis[("Redis 7")]
    API <-->|Pub/Sub Events| Redis
    Redis -->|nexusflow-workflows & nexusflow-tasks| Workers["Distributed Worker Pool"]
    Workers -->|Checkpoints & Heartbeats| PG
    API -->|/metrics| Prom["Prometheus & Grafana"]
```

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, `@xyflow/react` v12, Axios, Lucide icons, Playwright
- **Backend**: Node.js, Express 5, TypeScript, Apollo Server 5 + GraphQL, Prisma ORM 7, PostgreSQL, Redis 7, BullMQ 5, Zod, Pino, `prom-client`, Helmet, Nodemailer, Swagger UI
- **Infrastructure**: Docker, Docker Compose, Kubernetes + KEDA, GitHub Actions, Jenkins, Terraform (AWS ECS Fargate)

## Quick Start (Local Development)

1. **Configure Environment**:
   - Copy `api/.env.example` to `api/.env` and `web/.env.example` to `web/.env`.
   - Ensure PostgreSQL (port `5432`, database `nexusflow`) and Redis (`nexusflow-redis`, port `6379`) are running.
2. **Database & Build**:
   ```powershell
   cd api
   npm install
   npx prisma migrate deploy --config prisma7.config.ts
   npx prisma generate --config prisma7.config.ts
   npm run build
   ```
3. **Run API, Workers, and Frontend**:
   ```powershell
   # Terminal 1: API
   cd api; npm run dev

   # Terminal 2: Worker (run additional instances for multi-worker scaling)
   cd api; npm run worker

   # Terminal 3: Web UI
   cd web; npm install; npm run dev
   ```
   Open `http://localhost:5173` (UI) and `http://localhost:5000/api/docs` (Swagger API docs).

## Docker Compose Deployment

```powershell
docker compose up -d --build --scale worker=3
```

## Verified Test & Benchmark Results

- **Backend Unit & Integration Tests (`npm test`)**: **23/23 passed** (DAG validation, all 15 node types, template/SSRF/cron/handlers, Auth, RBAC, GraphQL, automatic retry with checkpoint recovery, conditional skip propagation, cancellation).
- **Frontend Build, Lint & Playwright E2E**: `npm run build` + `npm run lint` passed (0 errors); Playwright E2E (`npx playwright test`) **1/1 passed**.
- **Local Load Benchmark (`perf/load-test.mjs` with 2 live workers)**:
  - `100` concurrent API requests: **1,021.2 req/s** (`p50 = 68.79 ms`, `p95 = 81.16 ms`)
  - `24` concurrent 4-task DAG submissions (`96` tasks): **24/24 completed** in `907 ms` (**26.46 workflows/s**, **105.85 tasks/s**), distributed across `RAM-14088-bb7e6c` (45 tasks) and `RAM-20112-f2738b` (51 tasks).

## Product Demo

![NexusFlow Walkthrough](docs/demo/nexusflow-walkthrough.gif)

- [Watch / Download Full-Resolution Walkthrough (1280×720 WebM)](https://github.com/ramanujaganesh26/NexusFlow/raw/main/docs/demo/nexusflow-walkthrough.webm)
- [3–5 Minute Narrated Presenter Script](docs/DEMO_SCRIPT.md)

## Screenshots

| Overview Dashboard | Visual DAG Designer (Live Execution) |
|---|---|
| ![Overview Dashboard](docs/screenshots/02-overview-dashboard.png) | ![Workflow Designer](docs/screenshots/04-workflow-designer.png) |

| Execution History & Logs | Distributed Workers Fleet |
|---|---|
| ![Execution History](docs/screenshots/05-execution-history.png) | ![Workers Fleet](docs/screenshots/06-workers-fleet.png) |

## Documentation Index

- [Architecture](docs/ARCHITECTURE.md)
- [API Reference](docs/API.md)
- [Database Schema](docs/DATABASE.md)
- [Workflow Engine & Fault Tolerance](docs/WORKFLOW_ENGINE.md)
- [Security](docs/SECURITY.md)
- [Testing](docs/TESTING.md)
- [Performance Benchmarks](docs/PERFORMANCE.md)
- [Deployment (Local, Docker, Kubernetes)](docs/DEPLOYMENT.md)
- [AWS Architecture & Terraform](docs/AWS_ARCHITECTURE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Roadmap](docs/ROADMAP.md)
