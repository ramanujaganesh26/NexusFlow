# Workflow Execution Engine & Fault Tolerance

## Execution Sequence Diagram

```mermaid
sequenceDiagram
    participant UI as Web UI
    participant API as Express API
    participant PG as PostgreSQL
    participant Redis as Redis / BullMQ
    participant W as Worker Pool

    UI->>API: POST /api/workflows/:id/queue
    API->>PG: TX: Insert WorkflowExecution + TaskExecution[] + OutboxEvent
    PG-->>API: Commit OK
    API->>Redis: Queue workflow job (jobId = executionId)
    API->>PG: Mark OutboxEvent published
    API-->>UI: 202 Accepted { executionId }
    UI->>API: GET /api/executions/:id/stream (SSE)
    Redis->>W: Deliver workflow job
    W->>PG: Claim WorkflowExecution (attempt fencing) + dispatch ready tasks
    W->>Redis: Enqueue ready tasks to nexusflow-tasks
    W->>Redis: Execute task -> Checkpoint outputData -> Publish ExecutionEvent
    Redis-->>API: Pub/Sub event
    API-->>UI: SSE snapshot + live log event
```

## Fault Tolerance Guarantees & Semantics

- **Delivery Guarantee**: BullMQ provides **at-least-once** job delivery. Combined with PostgreSQL idempotent claiming and completed-task checkpoint skipping, internal task state transitions converge cleanly on retries. External side effects (`http_request`, `email_notification`) remain at-least-once unless the downstream endpoint provides its own idempotency key.
- **Error Classification**:
  - `TRANSIENT` (network errors, HTTP 429/5xx, temporary failures) and `TIMEOUT`: Automatically retried with exponential backoff up to `retryPolicy.maxAttempts`.
  - `PERMANENT` (validation errors, SSRF blocks, HTTP 4xx, invalid JSON): Immediately fails via `UnrecoverableError` without wasting retries.
  - `CANCELLED`: Aborts active task via `AbortController` and marks pending tasks `cancelled`.
- **Crash Recovery**:
  - If a worker crashes mid-workflow, BullMQ `stalledInterval` re-delivers the job.
  - The resuming worker preserves all `completed` and `skipped` `TaskExecution` checkpoints (and their `outputData`), resets interrupted `running`/`retrying` tasks, and continues from the exact point of failure.
- **Dead-Letter Management**: Permanently failed executions are flagged `deadLettered = true` and can be manually retried from their last completed checkpoints via `POST /api/executions/:id/retry` or the Admin Queue dashboard.

## Supported Node Types (15)

- **Triggers**: `manual_trigger`, `scheduled_trigger`, `webhook_trigger`
- **Processing**: `input_validation`, `json_parser`, `data_transform`, `conditional_branch`, `variable_assignment`, `merge_data`
- **Actions**: `http_request`, `delay_timer`, `postgres_query`, `email_notification`, `logging`, `workflow_completion`

## Safe Variable Interpolation

Nodes reference upstream outputs using `{{nodes.<nodeId>.output.<field>}}`, `{{trigger.payload.<field>}}`, and `{{vars.<key>}}`. Prototype properties (`__proto__`, `constructor`, `prototype`) are blocked, and no arbitrary JavaScript `eval` is ever executed.
