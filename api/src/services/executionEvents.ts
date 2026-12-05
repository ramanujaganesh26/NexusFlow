import { prisma } from "../database.js";
import { createRedisClient, EXECUTION_CHANNEL_PREFIX } from "../queueConfig.js";
import { redactSensitive } from "../utils/redact.js";
import { logger } from "../logging/logger.js";
import type { Prisma } from "../generated/prisma/client.js";

let pubClient: ReturnType<typeof createRedisClient> | null = null;

function getPublisher() {
    if (!pubClient) {
        pubClient = createRedisClient({ maxRetriesPerRequest: 1 });
        pubClient.on("error", err => {
            logger.warn({ err: err.message }, "Redis event publisher error");
        });
    }
    return pubClient;
}

export async function closeEventPublisher() {
    if (pubClient) {
        await pubClient.quit().catch(() => undefined);
        pubClient = null;
    }
}

export interface EmitEventInput {
    executionId: string;
    nodeId?: string | null;
    eventType: string;
    level?: "info" | "warn" | "error";
    message: string;
    payload?: Record<string, unknown>;
    workerId?: string | null;
}

export async function emitExecutionEvent(
    input: EmitEventInput,
    tx?: Prisma.TransactionClient
) {
    const db = tx ?? prisma;
    const sanitizedPayload = input.payload
        ? (redactSensitive(input.payload) as Prisma.InputJsonValue)
        : undefined;

    const record = await db.executionEvent.create({
        data: {
            executionId: input.executionId,
            nodeId: input.nodeId ?? null,
            eventType: input.eventType,
            level: input.level ?? "info",
            message: input.message,
            payload: sanitizedPayload,
            workerId: input.workerId ?? null
        }
    });

    // Only publish after commit when not inside an external tx, or publish asynchronously
    if (!tx) {
        void publishEventToRedis(record);
    }

    return record;
}

export async function publishEventToRedis(event: {
    id: number;
    executionId: string;
    nodeId: string | null;
    eventType: string;
    level: string;
    message: string;
    payload: unknown;
    workerId: string | null;
    createdAt: Date;
}) {
    try {
        const channel = `${EXECUTION_CHANNEL_PREFIX}${event.executionId}`;
        await getPublisher().publish(channel, JSON.stringify(event));
    } catch (err) {
        logger.debug(
            { executionId: event.executionId, err: err instanceof Error ? err.message : String(err) },
            "Non-fatal Redis pub/sub publish error"
        );
    }
}
