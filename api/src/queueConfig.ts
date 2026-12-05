import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "./config/env.js";
import { logger } from "./logging/logger.js";
import type { ExecutionMode, WorkflowEdge, WorkflowNode } from "./engine/types.js";

export const QUEUE_NAME = "nexusflow-workflows";
export const TASK_QUEUE_NAME = "nexusflow-tasks";
export const EXECUTION_CHANNEL_PREFIX = "nexusflow:execution:";

export const redisConnection = {
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    ...(env.REDIS_PASSWORD ? { password: env.REDIS_PASSWORD } : {})
};

export interface WorkflowJob {
    executionId: string;
    workflowId: number;
    ownerId: number;
    executionMode: ExecutionMode;
    triggerType: string;
    triggerPayload: Record<string, unknown>;
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    expectedAttempt?: number;
}

export interface TaskJob {
    executionId: string;
    workflowId: number;
    ownerId: number;
    nodeId: string;
    executionAttempt: number;
}

export function createRedisClient(options?: { maxRetriesPerRequest?: number | null }) {
    return new Redis({
        ...redisConnection,
        maxRetriesPerRequest: options?.maxRetriesPerRequest ?? 3,
        lazyConnect: false
    });
}

let workflowQueueInstance: Queue<WorkflowJob> | null = null;
let taskQueueInstance: Queue<TaskJob> | null = null;

export function getWorkflowQueue(): Queue<WorkflowJob> {
    if (!workflowQueueInstance) {
        workflowQueueInstance = new Queue<WorkflowJob>(QUEUE_NAME, {
            connection: {
                ...redisConnection,
                maxRetriesPerRequest: 1,
                enableOfflineQueue: false
            }
        });
        workflowQueueInstance.on("error", err => {
            logger.error({ err: err.message }, "Workflow queue error");
        });
    }
    return workflowQueueInstance;
}

export function getTaskQueue(): Queue<TaskJob> {
    if (!taskQueueInstance) {
        taskQueueInstance = new Queue<TaskJob>(TASK_QUEUE_NAME, {
            connection: {
                ...redisConnection,
                maxRetriesPerRequest: 1,
                enableOfflineQueue: false
            }
        });
        taskQueueInstance.on("error", err => {
            logger.error({ err: err.message }, "Task queue error");
        });
    }
    return taskQueueInstance;
}

export async function closeQueues() {
    await Promise.all([
        workflowQueueInstance?.close().catch(() => undefined),
        taskQueueInstance?.close().catch(() => undefined)
    ]);
    workflowQueueInstance = null;
    taskQueueInstance = null;
}
