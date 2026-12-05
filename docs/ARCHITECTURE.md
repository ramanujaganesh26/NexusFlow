# NexusFlow Architecture

NexusFlow is a distributed DAG workflow orchestration platform inspired by Temporal, Apache Airflow, and n8n.

## High-Level System Architecture

```mermaid
flowchart LR
    User[Browser / React + React Flow] -->|HTTPS / REST / GraphQL / SSE| API[Express 5 API Server]
    API -->|Prisma ORM 7| PG[(PostgreSQL 16)]
    API -->|Transactional Outbox Relay| Redis[(Redis 7 / BullMQ)]
    API <-->|Pub/Sub Execution Events| Redis
    Redis -->|nexusflow-workflows| W1[Worker Node 1]
    Redis -->|nexusflow-tasks| W1
    Redis -->|nexusflow-workflows| W2[Worker Node 2..N]
    Redis -->|nexusflow-tasks| W2
    W1 -->|Atomic Checkpoints & Heartbeats| PG
    W2 -->|Atomic Checkpoints & Heartbeats| PG
    API -->|/metrics| Prom[Prometheus]
    Prom --> Graf[Grafana]
```

## Core Subsystems

1. **Control Plane (`api/src/app.ts`, `api/src/server.ts`)**:
   - Serves REST (`/api/*`), GraphQL (`/graphql`), OpenAPI docs (`/api/docs`), Prometheus metrics (`/metrics`), health probes (`/api/health/live`, `/api/health/ready`), and authenticated Server-Sent Events (`/api/executions/:id/stream`).
   - Enforces JWT + HttpOnly refresh-token rotation, Google OAuth2 (PKCE + nonce), RBAC (`MEMBER`, `ADMIN`), Helmet security headers, CORS allowlisting, and rate limiting.
2. **Transactional Outbox & Reconciliation (`api/src/queue/outboxService.ts`, `outboxRelay.ts`)**:
   - Eliminates the PostgreSQL/Redis dual-write gap by persisting `WorkflowExecution`, `TaskExecution[]`, `ExecutionEvent`, and `OutboxEvent` inside one atomic ACID transaction before dispatching to BullMQ.
   - A background relay guarantees eventual delivery if Redis blips or the API restarts mid-submission, while sweeping stale workers and firing cron schedules.
3. **Distributed Execution Plane (`api/src/resilientEngine.ts`, `api/src/workflowWorker.ts`)**:
   - **Two-Tier Queues**: `nexusflow-workflows` handles execution claiming/fencing and initial readiness evaluation; `nexusflow-tasks` distributes individual ready tasks across any available worker process.
   - **Ready-Queue DAG Scheduler**: Under a PostgreSQL row lock (`FOR UPDATE`), downstream tasks become executable immediately as soon as their own prerequisites complete, rather than blocking on a global stage barrier.
   - **Conditional Branching**: `conditional_branch` outputs `branch: "true" | "false"`, activating matching edges and propagating `skipped` status along inactive branches.
4. **Real-Time Monitoring**:
   - Workers persist `ExecutionEvent` rows to PostgreSQL and publish to Redis Pub/Sub channel `nexusflow:execution:<executionId>`.
   - The SSE endpoint authenticates ownership, replays missed events via `Last-Event-ID`, streams live Redis updates, and falls back to periodic DB snapshots.
