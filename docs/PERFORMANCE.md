# Performance & Load Testing

Repeatable load test scripts are located in `perf/load-test.mjs` (Node.js) and `perf/k6-workflow-load.js` (k6).

## Measured Local Benchmark Results

**Environment**: Windows 11, local PostgreSQL 16 (`localhost:5432`), Redis 7 Alpine (`nexusflow-redis` on `localhost:6379`), 1 API process (`node dist/server.js`), and **2 independent distributed worker processes** (`RAM-14088-bb7e6c` and `RAM-20112-f2738b`, each with `WORKER_CONCURRENCY=4`, `TASK_WORKER_CONCURRENCY=6`).

**Workload**:
1. `100` concurrent authenticated `GET /api/workflows` requests.
2. `24` concurrent submissions (`POST /api/workflows/:id/queue`) of a 4-task fan-out/fan-in DAG (`manual_trigger` → 2 parallel `delay_timer` tasks at 60 ms each → `merge_data`), totaling **96 distributed tasks** in `real` execution mode.

### Observed Metrics (`perf/load-test.mjs`)

| Metric | Measured Result |
|---|---|
| API Concurrent Requests | 100 / 100 succeeded (0 errors) |
| API Total Wall Time | 98 ms |
| API Throughput | **1,021.2 req/s** |
| API Latency (p50 / p95 / p99) | 68.79 ms / 81.16 ms / 96.41 ms |
| Workflows Submitted & Completed | 24 / 24 completed (0 failed) |
| Total Distributed Tasks Executed | 96 |
| End-to-End Queue + Execution Wall Time | 907 ms |
| Workflow Throughput | **26.46 workflows/sec** |
| Task Throughput | **105.85 tasks/sec** |
| Queue Submission Latency (p50 / p95) | 138.65 ms / 144.86 ms |
| Workflow Execution Duration (p50 / p95) | 511 ms / 607 ms |
| Multi-Worker Task Distribution | `RAM-14088-bb7e6c`: **45 tasks**, `RAM-20112-f2738b`: **51 tasks** |

## Running the Benchmarks

```powershell
# Start API and 2+ workers first, then run from repository root:
cd api
npx tsx ..\perf\load-test.mjs

# Or with k6 installed:
k6 run perf/k6-workflow-load.js
```
