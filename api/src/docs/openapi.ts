import type { Express } from "express";
import swaggerUi from "swagger-ui-express";

export const openApiSpec = {
    openapi: "3.0.3",
    info: {
        title: "NexusFlow Distributed Workflow Orchestration API",
        version: "2.0.0",
        description:
            "REST API for NexusFlow — distributed DAG workflow design, transactional outbox queueing, checkpointed execution, real-time SSE monitoring, worker management, and RBAC administration."
    },
    servers: [{ url: "/", description: "Current server" }],
    components: {
        securitySchemes: {
            bearerAuth: {
                type: "http",
                scheme: "bearer",
                bearerFormat: "JWT"
            }
        }
    },
    security: [{ bearerAuth: [] }],
    paths: {
        "/api/health": {
            get: { summary: "Health check (PostgreSQL + Redis)", security: [], responses: { "200": { description: "Healthy" }, "503": { description: "Degraded" } } }
        },
        "/api/health/live": {
            get: { summary: "Liveness probe", security: [], responses: { "200": { description: "Alive" } } }
        },
        "/api/health/ready": {
            get: { summary: "Readiness probe", security: [], responses: { "200": { description: "Ready" }, "503": { description: "Not ready" } } }
        },
        "/api/auth/register": {
            post: { summary: "Register a new user account", security: [], responses: { "201": { description: "Registered" } } }
        },
        "/api/auth/login": {
            post: { summary: "Authenticate with email and password", security: [], responses: { "200": { description: "Authenticated" } } }
        },
        "/api/auth/refresh": {
            post: { summary: "Rotate refresh token cookie and issue new access JWT", security: [], responses: { "200": { description: "Refreshed" } } }
        },
        "/api/auth/me": {
            get: { summary: "Get authenticated user profile and preferences", responses: { "200": { description: "Profile" } } }
        },
        "/api/workflows": {
            get: { summary: "List owned workflows with search/filter/sort", responses: { "200": { description: "Workflow list" } } },
            post: { summary: "Create workflow", responses: { "201": { description: "Created" } } }
        },
        "/api/workflows/node-types": {
            get: { summary: "List supported workflow node types and default schemas", responses: { "200": { description: "Node types" } } }
        },
        "/api/workflows/{id}": {
            put: { summary: "Update workflow metadata/status", responses: { "200": { description: "Updated" } } },
            delete: { summary: "Delete workflow", responses: { "200": { description: "Deleted" } } }
        },
        "/api/workflows/{id}/graph": {
            get: { summary: "Load normalized workflow DAG graph", responses: { "200": { description: "Graph" } } },
            put: { summary: "Validate DAG, save graph, and create WorkflowVersion", responses: { "200": { description: "Saved" } } }
        },
        "/api/workflows/{id}/queue": {
            post: { summary: "Enqueue workflow execution via transactional outbox + BullMQ", responses: { "202": { description: "Queued" } } }
        },
        "/api/workflows/{id}/run": {
            post: { summary: "Execute workflow synchronously", responses: { "200": { description: "Executed" } } }
        },
        "/api/workflows/{id}/webhook": {
            post: { summary: "Trigger workflow via webhook payload", responses: { "202": { description: "Queued" } } }
        },
        "/api/executions": {
            get: { summary: "Paginated execution history with status, date, and search filters", responses: { "200": { description: "Executions" } } }
        },
        "/api/executions/stats": {
            get: { summary: "Dashboard execution and queue metrics", responses: { "200": { description: "Stats" } } }
        },
        "/api/executions/{executionId}": {
            get: { summary: "Detailed execution state, tasks, attempts, and events", responses: { "200": { description: "Detail" } } }
        },
        "/api/executions/{executionId}/retry": {
            post: { summary: "Manually retry a failed/cancelled execution from checkpoints", responses: { "202": { description: "Re-queued" } } }
        },
        "/api/executions/{executionId}/cancel": {
            post: { summary: "Cancel a queued or running execution", responses: { "200": { description: "Cancelled" } } }
        },
        "/api/executions/{executionId}/stream": {
            get: { summary: "Real-time Server-Sent Events stream for an execution", responses: { "200": { description: "SSE stream" } } }
        },
        "/api/templates": {
            get: { summary: "List built-in demonstration workflow templates", responses: { "200": { description: "Templates" } } }
        },
        "/api/workers": {
            get: { summary: "List worker heartbeats and queue depth summary", responses: { "200": { description: "Workers" } } }
        },
        "/api/admin/stats": {
            get: { summary: "Admin platform statistics", responses: { "200": { description: "Stats" } } }
        },
        "/api/admin/queues": {
            get: { summary: "Admin BullMQ queue inspection & dead-lettered executions", responses: { "200": { description: "Queues" } } }
        },
        "/api/admin/audit-logs": {
            get: { summary: "Admin paginated audit log", responses: { "200": { description: "Audit logs" } } }
        }
    }
};

export function mountOpenApiDocs(app: Express) {
    app.get("/api/openapi.json", (_req, res) => {
        res.json(openApiSpec);
    });
    app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));
}
