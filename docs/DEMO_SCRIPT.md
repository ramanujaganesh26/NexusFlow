# NexusFlow — 3–5 Minute Product Demonstration Script

Use this presenter runbook when recording a live 3–5 minute video walkthrough (e.g., via OBS Studio or Windows Game Bar) against the running Docker Compose stack (`http://localhost:8080`).

## Pre-Recording Setup

```powershell
# From the repository root:
docker compose up -d --build --scale worker=3
docker compose ps
```

Ensure all services (`web`, `api`, `worker` x3, `postgres`, `redis`, `mailpit`, `prometheus`, `grafana`) report `Up` / `healthy`.

---

## Segment 1 — Platform Overview & SaaS Dashboard (0:00 – 0:45)
- **Visual**: Open `http://localhost:8080`, sign in, and show the **Overview** page.
- **Talking Points**:
  - NexusFlow is a distributed DAG workflow orchestration platform inspired by Temporal, Apache Airflow, and n8n.
  - Point out real PostgreSQL-driven KPIs (Total Workflows, Active Workflows, Success Rate, Avg Duration, Active Workers, Queue Depth) and the 7-day execution chart.

## Segment 2 — Visual DAG Designer & Typed Node Library (0:45 – 1:45)
- **Visual**: Click **Workflows → Templates → Use Template ("Conditional Order Processing" or "Employee Onboarding Automation")**.
- **Talking Points**:
  - Show the categorized Task Library (15 typed Trigger, Processing, and Action nodes).
  - Click a node to open the **Node Configuration Inspector** — highlight safe `{{nodes.trigger.output.payload}}` variable interpolation (no arbitrary JS `eval`), retry policies, and SSRF/SQL guardrails.
  - Demonstrate **Auto-Layout** and **Undo/Redo**.

## Segment 3 — Distributed Execution & Real-Time SSE Monitoring (1:45 – 2:45)
- **Visual**: Switch to **Real Execution Mode**, click **Execute**, and watch the live **Execution Monitor** panel and node status borders transition (`queued` → `running` → `completed` / `skipped`).
- **Talking Points**:
  - Explain the **Transactional Outbox** (`OutboxEvent`) preventing PostgreSQL/Redis dual-write loss.
  - Point out individual task worker IDs showing tasks distributed across the 3 Docker worker containers, plus Mailpit (`http://localhost:8025`) receiving the real test email.

## Segment 4 — Fault Tolerance, Crash Recovery & Checkpoints (2:45 – 3:45)
- **Visual**: Instantiate **Failure Recovery Demonstration**, execute it, and show the live retry logs (`task.retrying` → exponential backoff → checkpoint preserved → `completed`), then open **Workers** and **Queues & DLQ**.
- **Talking Points**:
  - Show how completed upstream tasks are never re-executed on retry, stale workers are fenced out via `WorkflowExecution.attempt`, and permanently failed runs can be manually retried from checkpoints.

## Segment 5 — Observability & DevOps Readiness (3:45 – 4:30)
- **Visual**: Briefly show Swagger UI (`http://localhost:5001/api/docs`), Prometheus (`http://localhost:9090`), and Grafana (`http://localhost:3001`).
- **Talking Points**:
  - Summarize multi-stage Dockerfiles, Kubernetes + KEDA manifests, GitHub Actions/Jenkins CI/CD, and AWS ECS Fargate Terraform architecture.
