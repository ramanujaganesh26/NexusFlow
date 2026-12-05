import { API_ORIGIN, api, getAccessToken, type ExecutionMode } from "./workflowApi";

export type ExecutionStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type TaskStatus =
    | "pending"
    | "queued"
    | "running"
    | "retrying"
    | "completed"
    | "failed"
    | "skipped"
    | "cancelled";

export interface TaskResult {
    nodeId: string;
    name: string;
    nodeType: string;
    stage: number;
    sequence: number;
    status: TaskStatus;
    attempt: number;
    maxAttempts: number;
    workerId?: string | null;
    duration: number | null;
    error?: string | null;
    errorCategory?: string | null;
    outputData?: Record<string, unknown> | null;
    startedAt?: string | null;
    completedAt?: string | null;
}

export interface ExecutionAttemptRecord {
    id: number;
    attemptNumber: number;
    workerId: string;
    status: ExecutionStatus;
    startedAt: string;
    completedAt: string | null;
    duration: number | null;
    error: string | null;
    errorCategory: string | null;
}

export interface TaskAttemptRecord {
    id: number;
    nodeId: string;
    attemptNumber: number;
    workerId: string;
    status: TaskStatus;
    startedAt: string;
    completedAt: string | null;
    duration: number | null;
    error: string | null;
    errorCategory: string | null;
}

export interface ExecutionEventRecord {
    id: number;
    executionId: string;
    nodeId: string | null;
    eventType: string;
    level: string;
    message: string;
    payload?: Record<string, unknown> | null;
    workerId: string | null;
    createdAt: string;
}

export interface ExecutionRecord {
    id: string;
    workflowId: number;
    workflowVersion?: number;
    status: ExecutionStatus;
    simulated: boolean;
    executionMode: ExecutionMode;
    triggerType: string;
    attempt: number;
    totalTasks: number;
    completedTasks?: number;
    failedTasks?: number;
    skippedTasks?: number;
    workerId?: string | null;
    deadLettered?: boolean;
    startedAt: string;
    completedAt: string | null;
    duration: number | null;
    error?: string | null;
    errorCategory?: string | null;
    workflow?: { id: number; name: string };
}

export interface ExecutionDetails extends ExecutionRecord {
    graphSnapshot?: {
        nodes: Array<Record<string, unknown>>;
        edges: Array<Record<string, unknown>>;
    };
    tasks: TaskResult[];
    attempts?: ExecutionAttemptRecord[];
    taskAttempts?: TaskAttemptRecord[];
    events?: ExecutionEventRecord[];
    progressPct?: number;
}

export interface DashboardStats {
    totalWorkflows: number;
    activeWorkflows: number;
    totalExecutions: number;
    successfulExecutions: number;
    failedExecutions: number;
    runningExecutions: number;
    queuedExecutions: number;
    cancelledExecutions: number;
    successRate: number;
    avgDurationMs: number;
    activeWorkers: number;
    queueDepth: number;
    recentExecutions: Array<{
        id: string;
        workflowId: number;
        status: ExecutionStatus;
        executionMode: string;
        triggerType: string;
        totalTasks: number;
        duration: number | null;
        startedAt: string;
        completedAt: string | null;
        workflow: { name: string };
    }>;
    dailySeries: Array<{
        date: string;
        completed: number;
        failed: number;
        other: number;
    }>;
}

export interface WorkerHeartbeatRecord {
    workerId: string;
    hostname: string;
    pid: number;
    status: "online" | "draining" | "offline";
    concurrency: number;
    activeJobs: number;
    completedJobs: number;
    failedJobs: number;
    startedAt: string;
    lastHeartbeatAt: string;
    uptimeMs: number;
}

export interface WorkersSnapshot {
    workers: WorkerHeartbeatRecord[];
    queues: {
        workflows: Record<string, number>;
        tasks: Record<string, number>;
    };
}

export const queueApi = {
    queueWorkflow: async (
        workflowId: number,
        options?: {
            executionMode?: ExecutionMode;
            triggerPayload?: Record<string, unknown>;
            maxAttempts?: number;
        }
    ): Promise<{
        jobId: string;
        executionId: string;
        status: string;
        executionMode: ExecutionMode;
        totalTasks: number;
    }> => {
        const res = await api.post(`/workflows/${workflowId}/queue`, options ?? {});
        return res.data;
    },

    runWorkflowSync: async (
        workflowId: number,
        options?: { executionMode?: ExecutionMode; triggerPayload?: Record<string, unknown> }
    ) => {
        const res = await api.post(`/workflows/${workflowId}/run`, options ?? {}, {
            timeout: 120000
        });
        return res.data;
    },

    getQueueStatus: async (workflowId: number, jobId: string) => {
        const res = await api.get(`/workflows/${workflowId}/queue/${jobId}`);
        return res.data;
    },

    getDashboardStats: async (): Promise<DashboardStats> => {
        const res = await api.get("/executions/stats");
        return res.data;
    },

    listExecutions: async (params?: {
        page?: number;
        pageSize?: number;
        status?: string;
        workflowId?: number;
        q?: string;
        from?: string;
        to?: string;
    }): Promise<{
        items: ExecutionRecord[];
        total: number;
        page: number;
        pageSize: number;
        totalPages: number;
    }> => {
        const res = await api.get("/executions", { params });
        return res.data;
    },

    getExecution: async (executionId: string): Promise<ExecutionDetails> => {
        const res = await api.get(`/executions/${executionId}`);
        return res.data;
    },

    retryExecution: async (executionId: string) => {
        const res = await api.post(`/executions/${executionId}/retry`);
        return res.data;
    },

    cancelExecution: async (executionId: string) => {
        const res = await api.post(`/executions/${executionId}/cancel`);
        return res.data;
    },

    getWorkers: async (): Promise<WorkersSnapshot> => {
        const res = await api.get("/workers");
        return res.data;
    },

    // Admin endpoints
    getAdminStats: async () => {
        const res = await api.get("/admin/stats");
        return res.data;
    },

    getAdminUsers: async (page = 1) => {
        const res = await api.get("/admin/users", { params: { page } });
        return res.data;
    },

    updateUserRole: async (userId: number, role: "MEMBER" | "ADMIN") => {
        const res = await api.patch(`/admin/users/${userId}/role`, { role });
        return res.data;
    },

    getAuditLogs: async (page = 1) => {
        const res = await api.get("/admin/audit-logs", { params: { page } });
        return res.data;
    },

    getAdminQueues: async () => {
        const res = await api.get("/admin/queues");
        return res.data;
    },

    retryQueueJob: async (queueName: "workflows" | "tasks", jobId: string) => {
        const res = await api.post(`/admin/queues/${queueName}/jobs/${encodeURIComponent(jobId)}/retry`);
        return res.data;
    },

    removeQueueJob: async (queueName: "workflows" | "tasks", jobId: string) => {
        const res = await api.delete(`/admin/queues/${queueName}/jobs/${encodeURIComponent(jobId)}`);
        return res.data;
    },

    reconcileQueues: async () => {
        const res = await api.post("/admin/queues/reconcile");
        return res.data;
    }
};

/**
 * Connects to authenticated SSE execution stream via short-lived scoped ticket,
 * with automatic reconnect & Last-Event-ID catchup. Returns a cleanup function.
 */
export function subscribeExecutionStream(
    executionId: string,
    handlers: {
        onSnapshot: (snapshot: ExecutionDetails) => void;
        onEvent: (event: ExecutionEventRecord) => void;
        onError?: (err: unknown) => void;
    }
): () => void {
    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEventId = 0;

    async function connect() {
        if (closed) return;

        try {
            const ticketRes = await api.post<{ ticket: string }>(
                `/executions/${executionId}/stream-token`
            );
            if (closed) return;

            const params = new URLSearchParams({ ticket: ticketRes.data.ticket });
            if (lastEventId > 0) {
                params.set("lastEventId", String(lastEventId));
            }

            const url = `${API_ORIGIN}/api/executions/${executionId}/stream?${params.toString()}`;
            source = new EventSource(url);

            source.addEventListener("snapshot", e => {
                try {
                    const data = JSON.parse((e as MessageEvent).data) as ExecutionDetails;
                    handlers.onSnapshot(data);
                } catch {
                    // ignore malformed JSON
                }
            });

            source.addEventListener("execution_event", e => {
                try {
                    const msg = e as MessageEvent;
                    if (msg.lastEventId) {
                        lastEventId = Math.max(lastEventId, Number(msg.lastEventId) || 0);
                    }
                    const ev = JSON.parse(msg.data) as ExecutionEventRecord;
                    if (ev.id) lastEventId = Math.max(lastEventId, ev.id);
                    handlers.onEvent(ev);
                } catch {
                    // ignore
                }
            });

            source.onerror = err => {
                if (closed) return;
                handlers.onError?.(err);
                source?.close();
                source = null;
                if (!reconnectTimer && getAccessToken()) {
                    reconnectTimer = setTimeout(() => {
                        reconnectTimer = null;
                        void connect();
                    }, 2000);
                }
            };
        } catch (err) {
            handlers.onError?.(err);
            if (!closed && !reconnectTimer && getAccessToken()) {
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    void connect();
                }, 3000);
            }
        }
    }

    void connect();

    return () => {
        closed = true;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        source?.close();
        source = null;
    };
}
