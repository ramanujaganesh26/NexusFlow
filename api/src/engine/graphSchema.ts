import { z } from "zod";
import type {
    NodeTypeDefinition,
    WorkflowEdge,
    WorkflowGraph,
    WorkflowNode,
    WorkflowNodeType
} from "./types.js";

export const NODE_TYPE_DEFINITIONS: NodeTypeDefinition[] = [
    {
        type: "manual_trigger",
        label: "Manual Trigger",
        category: "trigger",
        description: "Starts a workflow on demand with optional input payload.",
        defaultConfig: { payload: {} }
    },
    {
        type: "scheduled_trigger",
        label: "Scheduled Trigger",
        category: "trigger",
        description: "Triggers workflow execution on a cron schedule.",
        defaultConfig: { cron: "0 * * * *", timezone: "UTC" }
    },
    {
        type: "webhook_trigger",
        label: "Webhook Trigger",
        category: "trigger",
        description: "Accepts authenticated webhook payloads to start a workflow.",
        defaultConfig: { eventName: "webhook.received", secretHeader: "x-nexusflow-signature" }
    },
    {
        type: "input_validation",
        label: "Input Validation",
        category: "processing",
        description: "Validates required fields and primitive types against declarative rules.",
        defaultConfig: {
            source: "{{trigger.payload}}",
            requiredFields: [],
            fieldTypes: {}
        }
    },
    {
        type: "json_parser",
        label: "JSON Parser",
        category: "processing",
        description: "Parses a JSON string or template reference into structured JSON.",
        defaultConfig: { input: "{{trigger.payload.rawJson}}" }
    },
    {
        type: "data_transform",
        label: "Data Transformation",
        category: "processing",
        description: "Transforms objects declaratively (pick, omit, rename, template).",
        defaultConfig: {
            source: "{{trigger.payload}}",
            operation: "pick",
            fields: [],
            renameMap: {},
            template: {}
        }
    },
    {
        type: "conditional_branch",
        label: "Conditional Branch",
        category: "processing",
        description: "Routes execution along true/false edges using declarative rules.",
        defaultConfig: {
            left: "{{trigger.payload.approved}}",
            operator: "equals",
            right: true
        }
    },
    {
        type: "variable_assignment",
        label: "Variable Assignment",
        category: "processing",
        description: "Sets execution-scoped variables for downstream tasks.",
        defaultConfig: {
            variables: { processedAt: "{{trigger.timestamp}}" }
        }
    },
    {
        type: "merge_data",
        label: "Merge Data",
        category: "processing",
        description: "Combines outputs from parallel or conditional upstream branches.",
        defaultConfig: { strategy: "shallow_merge" }
    },
    {
        type: "http_request",
        label: "HTTP API Request",
        category: "action",
        description: "Calls an external HTTP/HTTPS endpoint with SSRF protection.",
        defaultConfig: {
            method: "GET",
            url: "https://httpbin.org/get",
            headers: {},
            body: null
        }
    },
    {
        type: "delay_timer",
        label: "Delay / Timer",
        category: "action",
        description: "Pauses task execution for a bounded duration.",
        defaultConfig: { delayMs: 500 }
    },
    {
        type: "postgres_query",
        label: "PostgreSQL Operation",
        category: "action",
        description: "Executes restricted, parameterized platform database operations.",
        defaultConfig: {
            operation: "count_workflows",
            limit: 10
        }
    },
    {
        type: "email_notification",
        label: "Email Notification",
        category: "action",
        description: "Sends an email via configured SMTP or local test transport.",
        defaultConfig: {
            to: "ops@nexusflow.local",
            subject: "Workflow Notification",
            body: "Workflow {{trigger.workflowName}} reached notification step."
        }
    },
    {
        type: "logging",
        label: "Logging",
        category: "action",
        description: "Writes a structured, redacted message to the execution log stream.",
        defaultConfig: {
            level: "info",
            message: "Checkpoint reached"
        }
    },
    {
        type: "workflow_completion",
        label: "Workflow Completion",
        category: "action",
        description: "Aggregates final execution summary and marks completion.",
        defaultConfig: { summaryMessage: "Workflow completed successfully" }
    }
];

export const VALID_NODE_TYPES = new Set<WorkflowNodeType>(
    NODE_TYPE_DEFINITIONS.map(def => def.type)
);

const nodeTypeSchema = z.enum([
    "manual_trigger",
    "scheduled_trigger",
    "webhook_trigger",
    "data_transform",
    "json_parser",
    "input_validation",
    "conditional_branch",
    "variable_assignment",
    "merge_data",
    "http_request",
    "delay_timer",
    "postgres_query",
    "email_notification",
    "logging",
    "workflow_completion"
]);

const retryPolicySchema = z.object({
    maxAttempts: z.number().int().min(1).max(10).optional(),
    backoffType: z.enum(["exponential", "fixed"]).optional(),
    delayMs: z.number().int().min(100).max(60000).optional()
});

export const rawNodeSchema = z.object({
    id: z.string().min(1).max(100),
    type: z.string().optional(),
    position: z.object({
        x: z.number().finite(),
        y: z.number().finite()
    }),
    data: z.object({
        label: z.string().min(1).max(120),
        nodeType: nodeTypeSchema.optional(),
        description: z.string().max(500).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        retryPolicy: retryPolicySchema.optional(),
        timeoutMs: z.number().int().min(100).max(300000).optional()
    })
});

export const rawEdgeSchema = z.object({
    id: z.string().min(1).max(250),
    source: z.string().min(1).max(100),
    target: z.string().min(1).max(100),
    sourceHandle: z.string().max(100).nullable().optional(),
    targetHandle: z.string().max(100).nullable().optional(),
    condition: z.enum(["true", "false", "always"]).optional(),
    label: z.string().max(100).optional()
});

export const workflowGraphSchema = z.object({
    nodes: z.array(rawNodeSchema).max(150),
    edges: z.array(rawEdgeSchema).max(500)
});

export const runnableGraphSchema = z.object({
    nodes: z.array(rawNodeSchema).min(1).max(150),
    edges: z.array(rawEdgeSchema).max(500)
});

export function inferNodeTypeFromLabel(label: string): WorkflowNodeType {
    const normalized = label.trim().toLowerCase();

    if (normalized.includes("schedule") || normalized.includes("cron")) {
        return "scheduled_trigger";
    }
    if (normalized.includes("webhook")) {
        return "webhook_trigger";
    }
    if (normalized === "start" || normalized.includes("manual") || normalized.includes("trigger")) {
        return "manual_trigger";
    }
    if (normalized.includes("validat")) {
        return "input_validation";
    }
    if (normalized.includes("json") || normalized.includes("parse")) {
        return "json_parser";
    }
    if (normalized.includes("branch") || normalized.includes("condition") || /\bif\b/.test(normalized)) {
        return "conditional_branch";
    }
    if (normalized.includes("variable") || normalized.includes("assign")) {
        return "variable_assignment";
    }
    if (normalized.includes("merge")) {
        return "merge_data";
    }
    if (normalized.includes("transform") || normalized.includes("process")) {
        return "data_transform";
    }
    if (normalized.includes("http") || normalized.includes("api")) {
        return "http_request";
    }
    if (normalized.includes("delay") || normalized.includes("timer") || normalized.includes("wait")) {
        return "delay_timer";
    }
    if (normalized.includes("database") || normalized.includes("postgres") || normalized.includes("sql")) {
        return "postgres_query";
    }
    if (normalized.includes("email") || normalized.includes("notification") || normalized.includes("notify")) {
        return "email_notification";
    }
    if (normalized.includes("log")) {
        return "logging";
    }
    if (normalized.includes("complete") || normalized.includes("finish") || normalized.includes("end")) {
        return "workflow_completion";
    }

    return "data_transform";
}

export function normalizeWorkflowGraph(raw: unknown): WorkflowGraph {
    const parsed = workflowGraphSchema.parse(raw);

    const nodes: WorkflowNode[] = parsed.nodes.map(node => {
        const nodeType = node.data.nodeType ?? inferNodeTypeFromLabel(node.data.label);
        return {
            id: node.id,
            type: node.type ?? "nexusNode",
            position: node.position,
            data: {
                label: node.data.label.trim(),
                nodeType,
                description: node.data.description,
                config: node.data.config ?? {},
                retryPolicy: node.data.retryPolicy,
                timeoutMs: node.data.timeoutMs
            }
        };
    });

    const edges: WorkflowEdge[] = parsed.edges.map(edge => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle ?? null,
        targetHandle: edge.targetHandle ?? null,
        condition:
            edge.condition ??
            (edge.sourceHandle === "true" || edge.sourceHandle === "false"
                ? edge.sourceHandle
                : undefined),
        label: edge.label
    }));

    return { nodes, edges };
}
