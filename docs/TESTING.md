# Testing Strategy & Measured Results

## Test Layers

1. **Backend Unit Tests (`api/src/dag.test.ts`, `api/src/engine/engine.test.ts`)**:
   - DAG cycle detection, self-loop detection, duplicate node/edge IDs, diamond fan-out/fan-in stages, multi-entry/multi-terminal topologies, conditional edge matching.
   - Safe `{{nodes.*.output.*}}` template interpolation and prototype-pollution blocking.
   - SSRF IP/hostname/protocol blocking.
   - Legacy label-only graph normalization.
   - Error classification (`TRANSIENT` vs `PERMANENT`), task handlers, and 5-field cron matching.
2. **Backend Integration Tests (`api/src/integration.test.ts`)**:
   - Ephemeral test users created and cleaned up in `t.after()` without modifying existing database records.
   - Health & OpenAPI checks, registration/login, RBAC 403 enforcement, workflow CRUD, cycle rejection (`422`), cross-user ownership isolation (`404`), and GraphQL queries.
   - Full BullMQ + PostgreSQL distributed worker tests: automatic transient retry with checkpoint preservation, conditional branch skip propagation, permanent failure + manual checkpointed retry, and execution cancellation.
3. **Frontend E2E Tests (`web/e2e/nexusflow.spec.ts`)**:
   - Playwright browser automation testing registration, workflow creation, visual designer node addition & saving, distributed execution with live SSE completion, execution history inspection, and navigation across Overview, Executions, Workers, and Settings.

## Observed Test Run Results

| Suite | Command | Result |
|---|---|---|
| Backend Typecheck & Build | `cd api; npm run typecheck; npm run build` | Passed (0 errors) |
| Backend Unit + Integration | `cd api; npm test` | **23/23 passed** (0 failed, 0 skipped, includes all 15 node types) |
| Backend Coverage (`node --test --experimental-test-coverage`) | `cd api; npm run test:coverage` | **59.46% lines**, `dag.js` 97.62%, `graphSchema.js` 91.67%, `redact.js` 95.65%, `resilientEngine.js` 79.63% |
| Frontend Build & ESLint | `cd web; npm run build; npm run lint` | Passed (0 errors, 0 warnings) |
| Frontend Playwright E2E | `cd web; npx playwright test --reporter=list` | **1/1 passed** (2.0s) |
| Docker Compose (`--scale worker=3`) | `docker compose up -d --build --scale worker=3` | All 10 containers healthy; 15/15 node types + Mailpit email + `docker kill` crash recovery verified |
| Docker Compose Config | `docker compose config -q` | Validated (exit code 0) |
