export type NodeCategory = "trigger" | "processing" | "action";

export type WorkflowNodeType =
    | "manual_trigger"
    | "scheduled_trigger"
    | "webhook_trigger"
    | "data_transform"
    | "json_parser"
    | "input_validation"
    | "conditional_branch"
    | "variable_assignment"
    | "merge_data"
    | "http_request"
    | "delay_timer"
    | "postgres_query"
    | "email_notification"
    | "logging"
    | "workflow_completion";

export type ExecutionMode = "simulation" | "real";

export type ErrorCategory =
    | "TRANSIENT"
    | "PERMANENT"
    | "TIMEOUT"
    | "CANCELLED"
    | "SYSTEM";

export interface RetryPolicy {
    maxAttempts: number;
    backoffType: "exponential" | "fixed";
    delayMs: number;
}

export interface NodeData {
    label: string;
    nodeType: WorkflowNodeType;
    description?: string;
    config: Record<string, unknown>;
    retryPolicy?: Partial<RetryPolicy>;
    timeoutMs?: number;
}

export interface WorkflowNode {
    id: string;
    type?: string;
    position: {
        x: number;
        y: number;
    };
    data: NodeData;
}

export interface WorkflowEdge {
    id: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    condition?: "true" | "false" | "always";
    label?: string;
}

export interface WorkflowGraph {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
}

export interface TaskOutput {
    simulated: boolean;
    nodeType: WorkflowNodeType;
    status: "completed" | "skipped";
    data: Record<string, unknown>;
    branch?: "true" | "false";
    variablesDelta?: Record<string, unknown>;
    logs?: string[];
}

export interface TaskRuntimeContext {
    executionId: string;
    workflowId: number;
    ownerId: number;
    executionMode: ExecutionMode;
    triggerType: string;
    triggerPayload: Record<string, unknown>;
    nodeOutputs: Record<string, Record<string, unknown>>;
    variables: Record<string, unknown>;
    attempt: number;
    workerId: string;
    signal: AbortSignal;
}

export interface NodeTypeDefinition {
    type: WorkflowNodeType;
    label: string;
    category: NodeCategory;
    description: string;
    defaultConfig: Record<string, unknown>;
}
