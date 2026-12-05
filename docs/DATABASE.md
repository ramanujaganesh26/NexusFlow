# NexusFlow Database Schema

NexusFlow uses **PostgreSQL** with **Prisma ORM 7** (`api/prisma/schema.prisma`).

## Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ Session : has
    User ||--o{ Workflow : owns
    User ||--o{ AuditLog : generates
    Workflow ||--o{ WorkflowVersion : versions
    Workflow ||--o{ WorkflowSchedule : schedules
    Workflow ||--o{ WorkflowExecution : runs
    WorkflowExecution ||--o{ TaskExecution : contains
    WorkflowExecution ||--o{ ExecutionAttempt : tracks
    WorkflowExecution ||--o{ TaskAttempt : tracks
    WorkflowExecution ||--o{ ExecutionEvent : emits

    User {
        int id PK
        string email UK
        string role
    }
    Workflow {
        int id PK
        string name
        string status
        int currentVersion
        json graph
    }
    WorkflowExecution {
        string id PK
        int workflowId FK
        string status
        int attempt
        string executionMode
        boolean deadLettered
    }
    TaskExecution {
        string executionId PK
        string nodeId PK
        string nodeType
        string status
        int attempt
        json outputData
    }
    OutboxEvent {
        string id PK
        string aggregateId
        string eventType
        string status
        int attempts
    }
    WorkerHeartbeat {
        string workerId PK
        string status
        int activeJobs
        datetime lastHeartbeatAt
    }
```

## Key Design Decisions

- **Composite PK `(executionId, nodeId)` on `TaskExecution`**: Guarantees duplicate job deliveries cannot insert duplicate task records.
- **`OutboxEvent` Table**: Persisted inside the same transaction as `WorkflowExecution` and `TaskExecution` creation, ensuring zero lost executions if Redis is unavailable at commit time.
- **Attempt Fencing (`WorkflowExecution.attempt`)**: Optimistic concurrency check (`attempt < expected` / `attempt == executionAttempt`) prevents stale or zombie workers from overwriting newer states.
- **Immutable `WorkflowVersion` Snapshots**: Every graph save creates a version record enabling safe rollback and historical graph inspection.
- **Non-Destructive Migrations**: All schema extensions use additive migrations (`20261205075958_add_orchestration_and_fault_tolerance`) preserving existing user and workflow records.
