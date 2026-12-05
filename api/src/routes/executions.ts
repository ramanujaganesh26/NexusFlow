import { Router } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../database.js";
import { env } from "../config/env.js";
import { authenticate, createSseTicket, verifySseTicket } from "../auth.js";
import { createRedisClient, EXECUTION_CHANNEL_PREFIX, getWorkflowQueue, getTaskQueue } from "../queueConfig.js";
import { requestExecutionCancellation, retryFailedExecution } from "../resilientEngine.js";
import { recordAuditLog } from "../services/auditService.js";
import type { ExecutionStatus, Prisma } from "../generated/prisma/client.js";

export const executionsRouter = Router();

const VALID_STATUSES = new Set<ExecutionStatus>([
    "queued",
    "running",
    "completed",
    "failed",
    "cancelled"
]);

async function loadAuthorizedExecution(executionId: string, userId: number) {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { role: true }
    });
    const isAdmin = user?.role === "ADMIN";

    const execution = await prisma.workflowExecution.findFirst({
        where: {
            id: executionId,
            ...(isAdmin ? {} : { workflow: { ownerId: userId } })
        },
        include: {
            workflow: { select: { id: true, name: true, ownerId: true } },
            tasks: { orderBy: { sequence: "asc" } },
            attempts: { orderBy: { attemptNumber: "asc" } },
            taskAttempts: { orderBy: [{ nodeId: "asc" }, { attemptNumber: "asc" }] },
            events: { orderBy: { id: "asc" }, take: 300 }
        }
    });

    return { execution, isAdmin };
}

// DASHBOARD STATS (Owner-scoped)
executionsRouter.get("/stats", authenticate, async (_req, res) => {
    const userId = res.locals.userId as number;

    const [
        totalWorkflows,
        activeWorkflows,
        statusCounts,
        durationAgg,
        onlineWorkers,
        recentExecutions,
        wfCounts,
        taskCounts
    ] = await Promise.all([
        prisma.workflow.count({ where: { ownerId: userId } }),
        prisma.workflow.count({ where: { ownerId: userId, status: "active" } }),
        prisma.workflowExecution.groupBy({
            by: ["status"],
            where: { workflow: { ownerId: userId } },
            _count: { _all: true }
        }),
        prisma.workflowExecution.aggregate({
            where: {
                workflow: { ownerId: userId },
                duration: { not: null }
            },
            _avg: { duration: true }
        }),
        prisma.workerHeartbeat.count({
            where: { status: "online" }
        }),
        prisma.workflowExecution.findMany({
            where: { workflow: { ownerId: userId } },
            orderBy: { startedAt: "desc" },
            take: 10,
            select: {
                id: true,
                workflowId: true,
                status: true,
                executionMode: true,
                triggerType: true,
                totalTasks: true,
                duration: true,
                startedAt: true,
                completedAt: true,
                workflow: { select: { name: true } }
            }
        }),
        getWorkflowQueue().getJobCounts("waiting", "active", "delayed").catch(() => ({
            waiting: 0,
            active: 0,
            delayed: 0
        })),
        getTaskQueue().getJobCounts("waiting", "active", "delayed").catch(() => ({
            waiting: 0,
            active: 0,
            delayed: 0
        }))
    ]);

    const byStatus: Record<string, number> = {
        queued: 0,
        running: 0,
        completed: 0,
        failed: 0,
        cancelled: 0
    };
    for (const row of statusCounts) {
        byStatus[row.status] = row._count._all;
    }

    const totalExecutions = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const finishedExecutions = byStatus.completed + byStatus.failed;
    const successRate = finishedExecutions > 0
        ? Math.round((byStatus.completed / finishedExecutions) * 1000) / 10
        : 0;

    // Last 7 days daily breakdown
    const sevenDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
    sevenDaysAgo.setUTCHours(0, 0, 0, 0);
    const recentForSeries = await prisma.workflowExecution.findMany({
        where: {
            workflow: { ownerId: userId },
            startedAt: { gte: sevenDaysAgo }
        },
        select: { startedAt: true, status: true }
    });

    const dailyMap = new Map<string, { date: string; completed: number; failed: number; other: number }>();
    for (let i = 0; i < 7; i++) {
        const d = new Date(sevenDaysAgo.getTime() + i * 86400000);
        const key = d.toISOString().slice(0, 10);
        dailyMap.set(key, { date: key, completed: 0, failed: 0, other: 0 });
    }
    for (const item of recentForSeries) {
        const key = item.startedAt.toISOString().slice(0, 10);
        const bucket = dailyMap.get(key);
        if (!bucket) continue;
        if (item.status === "completed") bucket.completed++;
        else if (item.status === "failed") bucket.failed++;
        else bucket.other++;
    }

    res.json({
        totalWorkflows,
        activeWorkflows,
        totalExecutions,
        successfulExecutions: byStatus.completed,
        failedExecutions: byStatus.failed,
        runningExecutions: byStatus.running,
        queuedExecutions: byStatus.queued,
        cancelledExecutions: byStatus.cancelled,
        successRate,
        avgDurationMs: Math.round(durationAgg._avg.duration ?? 0),
        activeWorkers: onlineWorkers,
        queueDepth: (wfCounts.waiting ?? 0) + (wfCounts.active ?? 0) + (taskCounts.waiting ?? 0) + (taskCounts.active ?? 0),
        recentExecutions,
        dailySeries: Array.from(dailyMap.values())
    });
});

// PAGINATED GLOBAL EXECUTION LIST (Owner-scoped)
executionsRouter.get("/", authenticate, async (req, res) => {
    const userId = res.locals.userId as number;
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.max(1, Math.min(Number(req.query.pageSize ?? 20) || 20, 100));
    const statusParam = typeof req.query.status === "string" ? req.query.status : undefined;
    const workflowIdParam = req.query.workflowId ? Number(req.query.workflowId) : undefined;
    const search = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const fromParam = typeof req.query.from === "string" ? new Date(req.query.from) : undefined;
    const toParam = typeof req.query.to === "string" ? new Date(req.query.to) : undefined;

    const where: Prisma.WorkflowExecutionWhereInput = {
        workflow: { ownerId: userId }
    };

    if (statusParam && VALID_STATUSES.has(statusParam as ExecutionStatus)) {
        where.status = statusParam as ExecutionStatus;
    }

    if (workflowIdParam && Number.isInteger(workflowIdParam) && workflowIdParam > 0) {
        where.workflowId = workflowIdParam;
    }

    if (fromParam && !Number.isNaN(fromParam.getTime())) {
        where.startedAt = { ...(where.startedAt as object), gte: fromParam };
    }
    if (toParam && !Number.isNaN(toParam.getTime())) {
        where.startedAt = { ...(where.startedAt as object), lte: toParam };
    }

    if (search) {
        where.OR = [
            { id: { contains: search, mode: "insensitive" } },
            { error: { contains: search, mode: "insensitive" } },
            { workflow: { name: { contains: search, mode: "insensitive" } } }
        ];
    }

    const [total, items] = await Promise.all([
        prisma.workflowExecution.count({ where }),
        prisma.workflowExecution.findMany({
            where,
            orderBy: { startedAt: "desc" },
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: {
                id: true,
                workflowId: true,
                workflowVersion: true,
                status: true,
                simulated: true,
                executionMode: true,
                triggerType: true,
                attempt: true,
                totalTasks: true,
                startedAt: true,
                completedAt: true,
                duration: true,
                error: true,
                errorCategory: true,
                deadLettered: true,
                workerId: true,
                workflow: { select: { id: true, name: true } },
                tasks: { select: { status: true } }
            }
        })
    ]);

    res.json({
        items: items.map(item => ({
            ...item,
            completedTasks: item.tasks.filter(t => t.status === "completed").length,
            failedTasks: item.tasks.filter(t => t.status === "failed").length,
            skippedTasks: item.tasks.filter(t => t.status === "skipped").length
        })),
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize))
    });
});

// EXECUTION DETAIL
executionsRouter.get("/:executionId", authenticate, async (req, res) => {
    const { execution } = await loadAuthorizedExecution(
        String(req.params.executionId),
        res.locals.userId
    );
    if (!execution) {
        return res.status(404).json({ error: "Execution not found" });
    }
    res.json(execution);
});

// MANUAL RETRY
executionsRouter.post("/:executionId/retry", authenticate, async (req, res) => {
    const user = await prisma.user.findUnique({
        where: { id: res.locals.userId },
        select: { role: true }
    });
    const isAdmin = user?.role === "ADMIN";

    try {
        const result = await retryFailedExecution(
            String(req.params.executionId),
            res.locals.userId,
            isAdmin
        );
        if (!result) {
            return res.status(404).json({ error: "Execution not found" });
        }

        await recordAuditLog({
            userId: res.locals.userId,
            action: "EXECUTION_RETRIED",
            resourceType: "workflow_execution",
            resourceId: String(req.params.executionId),
            ipAddress: req.ip,
            correlationId: res.locals.correlationId
        });

        res.status(202).json(result);
    } catch (error) {
        res.status(409).json({
            error: error instanceof Error ? error.message : "Cannot retry execution"
        });
    }
});

// CANCEL EXECUTION
executionsRouter.post("/:executionId/cancel", authenticate, async (req, res) => {
    const user = await prisma.user.findUnique({
        where: { id: res.locals.userId },
        select: { role: true }
    });
    const isAdmin = user?.role === "ADMIN";

    const result = await requestExecutionCancellation(
        String(req.params.executionId),
        res.locals.userId,
        isAdmin
    );

    if (!result) {
        return res.status(404).json({ error: "Execution not found" });
    }

    await recordAuditLog({
        userId: res.locals.userId,
        action: "EXECUTION_CANCELLED",
        resourceType: "workflow_execution",
        resourceId: String(req.params.executionId),
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json(result);
});

// ISSUE SHORT-LIVED SCOPED SSE TICKET
executionsRouter.post("/:executionId/stream-token", authenticate, async (req, res) => {
    const executionId = String(req.params.executionId);
    const { execution } = await loadAuthorizedExecution(executionId, res.locals.userId);
    if (!execution) {
        return res.status(404).json({ error: "Execution not found" });
    }
    const ticket = createSseTicket(res.locals.userId, executionId);
    res.json({ ticket, expiresInSeconds: 60 });
});

// REAL-TIME SSE STREAM (Authenticated via Bearer header OR short-lived ?ticket=)
executionsRouter.get("/:executionId/stream", async (req, res) => {
    const executionId = String(req.params.executionId);
    let userId: number | null = null;

    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith("Bearer ")) {
        try {
            const payload = jwt.verify(authHeader.slice(7), env.JWT_SECRET, {
                algorithms: ["HS256"]
            });
            if (typeof payload !== "string" && payload.purpose !== "sse") {
                const parsedId = Number(payload.sub);
                if (Number.isInteger(parsedId) && parsedId > 0) userId = parsedId;
            }
        } catch {
            userId = null;
        }
    } else if (typeof req.query.ticket === "string") {
        userId = verifySseTicket(req.query.ticket, executionId);
    }

    if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
    }

    const { execution } = await loadAuthorizedExecution(executionId, userId);
    if (!execution) {
        return res.status(404).json({ error: "Execution not found" });
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const lastEventIdHeader = req.get("last-event-id") ?? req.query.lastEventId;
    let lastEventId = Number(lastEventIdHeader ?? 0) || 0;

    const writeSse = (event: string, data: unknown, id?: number) => {
        if (res.writableEnded) return;
        if (id !== undefined) res.write(`id: ${id}\n`);
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const sendSnapshot = async () => {
        const latest = await prisma.workflowExecution.findUnique({
            where: { id: executionId },
            include: {
                tasks: { orderBy: { sequence: "asc" } },
                attempts: { orderBy: { attemptNumber: "asc" } }
            }
        });
        if (!latest) return null;

        const completedTasks = latest.tasks.filter(t => t.status === "completed").length;
        const skippedTasks = latest.tasks.filter(t => t.status === "skipped").length;
        const progressPct = latest.totalTasks > 0
            ? Math.round(((completedTasks + skippedTasks) / latest.totalTasks) * 100)
            : 0;

        writeSse("snapshot", {
            ...latest,
            completedTasks,
            progressPct
        });
        return latest.status;
    };

    // Send missed events if reconnecting
    const missedEvents = await prisma.executionEvent.findMany({
        where: { executionId, id: { gt: lastEventId } },
        orderBy: { id: "asc" },
        take: 200
    });
    for (const ev of missedEvents) {
        lastEventId = Math.max(lastEventId, ev.id);
        writeSse("execution_event", ev, ev.id);
    }

    const initialStatus = await sendSnapshot();

    const sub = createRedisClient({ maxRetriesPerRequest: 1 });
    const channel = `${EXECUTION_CHANNEL_PREFIX}${executionId}`;

    sub.on("message", (_chan, rawMessage) => {
        try {
            const parsed = JSON.parse(rawMessage) as { id?: number };
            if (parsed.id && parsed.id <= lastEventId) return;
            if (parsed.id) lastEventId = parsed.id;
            writeSse("execution_event", parsed, parsed.id);
            void sendSnapshot();
        } catch {
            // ignore malformed pubsub message
        }
    });

    await sub.subscribe(channel).catch(() => undefined);

    // Fallback DB sync + keepalive ping every 3s while execution is active
    const interval = setInterval(async () => {
        if (res.writableEnded) return;
        const missed = await prisma.executionEvent.findMany({
            where: { executionId, id: { gt: lastEventId } },
            orderBy: { id: "asc" },
            take: 50
        });
        for (const ev of missed) {
            lastEventId = Math.max(lastEventId, ev.id);
            writeSse("execution_event", ev, ev.id);
        }
        const status = await sendSnapshot();
        res.write(": keepalive\n\n");

        if (status === "completed" || status === "failed" || status === "cancelled") {
            // Keep open briefly or let client close; client receives terminal snapshot
        }
    }, 3000);

    if (initialStatus === "completed" || initialStatus === "failed" || initialStatus === "cancelled") {
        // Still send initial terminal snapshot + allow clean close if desired
    }

    req.on("close", () => {
        clearInterval(interval);
        void sub.unsubscribe(channel).catch(() => undefined);
        void sub.quit().catch(() => undefined);
    });
});
