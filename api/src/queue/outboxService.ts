import { prisma } from "../database.js";
import { getTaskQueue, getWorkflowQueue, type TaskJob, type WorkflowJob } from "../queueConfig.js";
import { logger } from "../logging/logger.js";
import { outboxPendingGauge } from "../observability/metrics.js";

export async function publishOutboxEventById(outboxId: string): Promise<boolean> {
    const event = await prisma.outboxEvent.findUnique({
        where: { id: outboxId }
    });

    if (!event || event.status === "published") {
        return true;
    }

    try {
        if (event.eventType === "queue.submit") {
            const payload = event.payload as unknown as WorkflowJob & {
                jobId?: string;
                maxAttempts?: number;
            };
            const queue = getWorkflowQueue();
            const jobId = payload.jobId ?? payload.executionId;

            await queue.add(
                "execute-workflow",
                {
                    executionId: payload.executionId,
                    workflowId: payload.workflowId,
                    ownerId: payload.ownerId,
                    executionMode: payload.executionMode,
                    triggerType: payload.triggerType,
                    triggerPayload: payload.triggerPayload ?? {},
                    nodes: payload.nodes,
                    edges: payload.edges,
                    expectedAttempt: payload.expectedAttempt
                },
                {
                    jobId,
                    attempts: payload.maxAttempts ?? 3,
                    backoff: { type: "exponential", delay: 2000 },
                    removeOnComplete: { age: 86400, count: 1000 },
                    removeOnFail: { age: 604800, count: 1000 }
                }
            );
        } else if (event.eventType === "task.submit") {
            const payload = event.payload as unknown as TaskJob & {
                jobId: string;
                maxAttempts?: number;
                backoffType?: "exponential" | "fixed";
                delayMs?: number;
            };
            const taskQueue = getTaskQueue();

            await taskQueue.add(
                "execute-task",
                {
                    executionId: payload.executionId,
                    workflowId: payload.workflowId,
                    ownerId: payload.ownerId,
                    nodeId: payload.nodeId,
                    executionAttempt: payload.executionAttempt
                },
                {
                    jobId: payload.jobId,
                    attempts: payload.maxAttempts ?? 3,
                    backoff: {
                        type: payload.backoffType ?? "exponential",
                        delay: payload.delayMs ?? 1500
                    },
                    removeOnComplete: { age: 86400, count: 5000 },
                    removeOnFail: { age: 604800, count: 2000 }
                }
            );
        } else {
            throw new Error(`Unsupported outbox eventType: ${event.eventType}`);
        }

        await prisma.outboxEvent.update({
            where: { id: outboxId },
            data: {
                status: "published",
                publishedAt: new Date(),
                lastError: null
            }
        });

        return true;
    } catch (error) {
        const attempts = event.attempts + 1;
        const backoffMs = Math.min(60000, 1000 * Math.pow(2, Math.min(attempts, 6)));
        const message = error instanceof Error ? error.message : String(error);

        await prisma.outboxEvent.update({
            where: { id: outboxId },
            data: {
                attempts,
                lastError: message.slice(0, 1000),
                status: attempts >= 12 ? "failed" : "pending",
                nextAttemptAt: new Date(Date.now() + backoffMs)
            }
        });

        logger.warn(
            { outboxId, eventType: event.eventType, attempts, err: message },
            "Outbox event publish deferred for retry"
        );
        return false;
    }
}

export async function processPendingOutboxEvents(batchSize = 25): Promise<number> {
    const pending = await prisma.outboxEvent.findMany({
        where: {
            status: "pending",
            nextAttemptAt: { lte: new Date() }
        },
        orderBy: { createdAt: "asc" },
        take: batchSize,
        select: { id: true }
    });

    outboxPendingGauge.set(pending.length);

    let publishedCount = 0;
    for (const item of pending) {
        const ok = await publishOutboxEventById(item.id);
        if (ok) publishedCount++;
    }
    return publishedCount;
}
