import client from "prom-client";

export const metricsRegistry = new client.Registry();

metricsRegistry.setDefaultLabels({
    app: "nexusflow"
});

client.collectDefaultMetrics({
    register: metricsRegistry,
    prefix: "nexusflow_"
});

export const httpRequestsTotal = new client.Counter({
    name: "nexusflow_http_requests_total",
    help: "Total HTTP requests processed",
    labelNames: ["method", "route", "status_code"] as const,
    registers: [metricsRegistry]
});

export const httpRequestDurationSeconds = new client.Histogram({
    name: "nexusflow_http_request_duration_seconds",
    help: "HTTP request latency in seconds",
    labelNames: ["method", "route", "status_code"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [metricsRegistry]
});

export const workflowExecutionsTotal = new client.Counter({
    name: "nexusflow_workflow_executions_total",
    help: "Total workflow executions by terminal status and mode",
    labelNames: ["status", "mode"] as const,
    registers: [metricsRegistry]
});

export const workflowExecutionDurationSeconds = new client.Histogram({
    name: "nexusflow_workflow_execution_duration_seconds",
    help: "Workflow execution duration in seconds",
    labelNames: ["status", "mode"] as const,
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
    registers: [metricsRegistry]
});

export const taskExecutionDurationSeconds = new client.Histogram({
    name: "nexusflow_task_execution_duration_seconds",
    help: "Individual task execution duration in seconds",
    labelNames: ["node_type", "status"] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 15, 30],
    registers: [metricsRegistry]
});

export const taskRetriesTotal = new client.Counter({
    name: "nexusflow_task_retries_total",
    help: "Total task retry attempts",
    labelNames: ["node_type", "error_category"] as const,
    registers: [metricsRegistry]
});

export const stalledJobsTotal = new client.Counter({
    name: "nexusflow_stalled_jobs_total",
    help: "Total stalled queue jobs detected",
    labelNames: ["queue"] as const,
    registers: [metricsRegistry]
});

export const queueDepthGauge = new client.Gauge({
    name: "nexusflow_queue_depth",
    help: "Current BullMQ queue counts by state",
    labelNames: ["queue", "state"] as const,
    registers: [metricsRegistry]
});

export const activeWorkersGauge = new client.Gauge({
    name: "nexusflow_active_workers",
    help: "Number of active workers by status",
    labelNames: ["status"] as const,
    registers: [metricsRegistry]
});

export const outboxPendingGauge = new client.Gauge({
    name: "nexusflow_outbox_pending",
    help: "Pending outbox events awaiting Redis publication",
    registers: [metricsRegistry]
});
