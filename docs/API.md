# NexusFlow API Reference

Interactive OpenAPI/Swagger documentation is served live at `GET /api/docs` (spec JSON at `GET /api/openapi.json`).

## Authentication & Sessions

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/auth/register` | Origin check | Register user (`12-128` char password), sets HttpOnly `refreshToken` cookie, returns access JWT |
| `POST` | `/api/auth/login` | Origin check | Authenticate email/password, rotates session |
| `POST` | `/api/auth/refresh` | Cookie | Rotates refresh token and issues new 15m JWT |
| `POST` | `/api/auth/logout` | Cookie | Revokes session and clears cookie |
| `GET` | `/api/auth/google` | Public | Starts Google OAuth2 PKCE + nonce flow |
| `GET` | `/api/auth/me` | Bearer | Returns profile, preferences, and role |
| `PUT` | `/api/auth/profile` | Bearer | Updates display name, notification & execution defaults |
| `PUT` | `/api/auth/password` | Bearer | Updates password |
| `GET` | `/api/auth/sessions` | Bearer | Lists active refresh sessions |
| `DELETE` | `/api/auth/sessions/:sessionId` | Bearer | Revokes a session |

## Workflows & Graphs

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/workflows` | Bearer | List owned workflows (`search`, `status`, `sortBy`, `sortDir`, `paginated`) |
| `POST` | `/api/workflows` | Bearer | Create workflow |
| `PUT` | `/api/workflows/:id` | Bearer | Update name, status, description, settings |
| `DELETE` | `/api/workflows/:id` | Bearer | Delete owned workflow |
| `GET` | `/api/workflows/node-types` | Bearer | Node library catalog (15 typed node definitions) |
| `GET` | `/api/workflows/:id/graph` | Bearer | Load normalized DAG graph |
| `PUT` | `/api/workflows/:id/graph` | Bearer | Validate DAG (cycle/self-loop/edge checks), save graph, create `WorkflowVersion` |
| `GET` | `/api/workflows/:id/versions` | Bearer | List workflow graph versions |
| `POST` | `/api/workflows/:id/versions/:version/restore` | Bearer | Restore historical version |
| `POST` | `/api/workflows/:id/duplicate` | Bearer | Clone workflow |
| `GET` | `/api/workflows/:id/export` | Bearer | Export portable JSON bundle |
| `POST` | `/api/workflows/import` | Bearer | Import JSON workflow bundle |
| `GET` | `/api/workflows/:id/schedules` | Bearer | List cron schedules |
| `POST` | `/api/workflows/:id/schedules` | Bearer | Create 5-field UTC cron schedule |
| `DELETE` | `/api/workflows/:id/schedules/:scheduleId` | Bearer | Delete cron schedule |
| `POST` | `/api/workflows/:id/webhook` | Bearer | Trigger workflow via webhook payload |

## Distributed Executions & Real-Time Streaming

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/workflows/:id/queue` | Bearer | Enqueue execution via Transactional Outbox + BullMQ (`202 Accepted`) |
| `POST` | `/api/workflows/:id/run` | Bearer | Synchronous direct execution |
| `GET` | `/api/workflows/:id/queue/:jobId` | Bearer | Poll execution/queue state |
| `GET` | `/api/executions` | Bearer | Paginated execution history (`status`, `workflowId`, `from`, `to`, `q`) |
| `GET` | `/api/executions/stats` | Bearer | Dashboard KPIs and 7-day time series |
| `GET` | `/api/executions/:executionId` | Bearer | Full execution details, tasks, attempts, and events |
| `POST` | `/api/executions/:executionId/retry` | Bearer | Manual retry resuming from completed checkpoints |
| `POST` | `/api/executions/:executionId/cancel` | Bearer | Request graceful execution cancellation |
| `POST` | `/api/executions/:executionId/stream-token` | Bearer | Issue 60s single-execution SSE ticket |
| `GET` | `/api/executions/:executionId/stream` | Bearer or `?ticket=` | Live SSE stream (`snapshot` + `execution_event`) |

## Templates, Workers, Admin & Observability

- `GET /api/templates` & `POST /api/templates/:slug/instantiate`
- `GET /api/workers` — Worker heartbeats and queue counts
- `GET /api/admin/users`, `PATCH /api/admin/users/:id/role`, `GET /api/admin/stats`, `GET /api/admin/audit-logs`, `GET /api/admin/queues`, `POST /api/admin/queues/:queueName/jobs/:jobId/retry`, `DELETE /api/admin/queues/:queueName/jobs/:jobId`, `POST /api/admin/queues/reconcile` (`ADMIN` role enforced on backend)
- `POST /graphql` — Authenticated GraphQL API with identical ownership enforcement
- `GET /api/health`, `GET /api/health/live`, `GET /api/health/ready`, `GET /metrics`
