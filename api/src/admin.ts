import { Router } from "express";
import { z } from "zod";
import { prisma } from "./database.js";
import { authenticate } from "./auth.js";
import { requireRole } from "./rbac.js";
import { getTaskQueue, getWorkflowQueue } from "./queueConfig.js";
import { processPendingOutboxEvents } from "./queue/outboxService.js";
import { sweepStaleWorkers } from "./queue/workerHeartbeat.js";
import { recordAuditLog } from "./services/auditService.js";

export const adminRouter = Router();

adminRouter.use(authenticate);
adminRouter.use(requireRole("ADMIN"));

adminRouter.get("/users", async (req, res) => {
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.max(1, Math.min(Number(req.query.pageSize ?? 25) || 25, 100));

    const [total, users] = await Promise.all([
        prisma.user.count(),
        prisma.user.findMany({
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                createdAt: true,
                _count: { select: { workflows: true, sessions: true } }
            },
            orderBy: { createdAt: "desc" },
            skip: (page - 1) * pageSize,
            take: pageSize
        })
    ]);

    res.json({ items: users, total, page, pageSize });
});

const roleSchema = z.object({
    role: z.enum(["MEMBER", "ADMIN"])
});

adminRouter.patch("/users/:id/role", async (req, res) => {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
        return res.status(400).json({ error: "Invalid user ID" });
    }

    const parsed = roleSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: "Invalid role" });
    }

    if (targetId === res.locals.userId && parsed.data.role !== "ADMIN") {
        const adminCount = await prisma.user.count({ where: { role: "ADMIN" } });
        if (adminCount <= 1) {
            return res.status(409).json({ error: "Cannot demote the last administrator" });
        }
    }

    const updated = await prisma.user.update({
        where: { id: targetId },
        data: { role: parsed.data.role },
        select: { id: true, email: true, name: true, role: true }
    });

    await recordAuditLog({
        userId: res.locals.userId,
        action: "ADMIN_ROLE_UPDATED",
        resourceType: "user",
        resourceId: targetId,
        details: { newRole: parsed.data.role },
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json(updated);
});

adminRouter.get("/stats", async (_req, res) => {
    const [
        users,
        workflows,
        executions,
        failedExecutions,
        deadLetteredExecutions,
        sessions,
        onlineWorkers,
        pendingOutbox
    ] = await Promise.all([
        prisma.user.count(),
        prisma.workflow.count(),
        prisma.workflowExecution.count(),
        prisma.workflowExecution.count({ where: { status: "failed" } }),
        prisma.workflowExecution.count({ where: { deadLettered: true } }),
        prisma.session.count({ where: { expiresAt: { gt: new Date() } } }),
        prisma.workerHeartbeat.count({ where: { status: "online" } }),
        prisma.outboxEvent.count({ where: { status: "pending" } })
    ]);

    res.json({
        totalUsers: users,
        totalWorkflows: workflows,
        totalExecutions: executions,
        failedExecutions,
        deadLetteredExecutions,
        activeSessions: sessions,
        onlineWorkers,
        pendingOutbox
    });
});

adminRouter.get("/audit-logs", async (req, res) => {
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.max(1, Math.min(Number(req.query.pageSize ?? 30) || 30, 100));

    const [total, items] = await Promise.all([
        prisma.auditLog.count(),
        prisma.auditLog.findMany({
            orderBy: { createdAt: "desc" },
            skip: (page - 1) * pageSize,
            take: pageSize,
            include: {
                user: { select: { id: true, email: true } }
            }
        })
    ]);

    res.json({ items, total, page, pageSize });
});

adminRouter.get("/queues", async (_req, res) => {
    const wfQueue = getWorkflowQueue();
    const taskQueue = getTaskQueue();

    const [
        wfCounts,
        taskCounts,
        wfFailedJobs,
        taskFailedJobs,
        wfWaitingJobs,
        taskWaitingJobs,
        deadLetteredExecutions,
        outboxEvents
    ] = await Promise.all([
        wfQueue.getJobCounts("waiting", "active", "delayed", "completed", "failed"),
        taskQueue.getJobCounts("waiting", "active", "delayed", "completed", "failed"),
        wfQueue.getFailed(0, 20),
        taskQueue.getFailed(0, 20),
        wfQueue.getJobs(["waiting", "active", "delayed"], 0, 20),
        taskQueue.getJobs(["waiting", "active", "delayed"], 0, 20),
        prisma.workflowExecution.findMany({
            where: { deadLettered: true },
            orderBy: { startedAt: "desc" },
            take: 25,
            include: { workflow: { select: { name: true, ownerId: true } } }
        }),
        prisma.outboxEvent.findMany({
            where: { status: { in: ["pending", "failed"] } },
            orderBy: { createdAt: "desc" },
            take: 25
        })
    ]);

    res.json({
        workflows: {
            counts: wfCounts,
            activeOrWaiting: wfWaitingJobs.map(j => ({
                id: j.id,
                name: j.name,
                attemptsMade: j.attemptsMade,
                timestamp: j.timestamp
            })),
            failed: wfFailedJobs.map(j => ({
                id: j.id,
                name: j.name,
                failedReason: j.failedReason,
                attemptsMade: j.attemptsMade,
                timestamp: j.timestamp
            }))
        },
        tasks: {
            counts: taskCounts,
            activeOrWaiting: taskWaitingJobs.map(j => ({
                id: j.id,
                name: j.name,
                nodeId: j.data?.nodeId,
                attemptsMade: j.attemptsMade,
                timestamp: j.timestamp
            })),
            failed: taskFailedJobs.map(j => ({
                id: j.id,
                name: j.name,
                nodeId: j.data?.nodeId,
                failedReason: j.failedReason,
                attemptsMade: j.attemptsMade,
                timestamp: j.timestamp
            }))
        },
        deadLetteredExecutions,
        outboxEvents
    });
});

adminRouter.post("/queues/:queueName/jobs/:jobId/retry", async (req, res) => {
    const queueName = String(req.params.queueName);
    const jobId = String(req.params.jobId);
    const queue = queueName === "tasks" ? getTaskQueue() : getWorkflowQueue();

    const job = await queue.getJob(jobId);
    if (!job) {
        return res.status(404).json({ error: "Queue job not found" });
    }

    await job.retry();

    await recordAuditLog({
        userId: res.locals.userId,
        action: "ADMIN_JOB_RETRIED",
        resourceType: "queue_job",
        resourceId: jobId,
        details: { queueName },
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json({ message: "Job re-queued", jobId });
});

adminRouter.delete("/queues/:queueName/jobs/:jobId", async (req, res) => {
    const queueName = String(req.params.queueName);
    const jobId = String(req.params.jobId);
    const queue = queueName === "tasks" ? getTaskQueue() : getWorkflowQueue();

    const job = await queue.getJob(jobId);
    if (!job) {
        return res.status(404).json({ error: "Queue job not found" });
    }

    await job.remove();

    await recordAuditLog({
        userId: res.locals.userId,
        action: "ADMIN_JOB_REMOVED",
        resourceType: "queue_job",
        resourceId: jobId,
        details: { queueName },
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json({ message: "Job removed", jobId });
});

adminRouter.post("/queues/reconcile", async (req, res) => {
    const [publishedOutbox, sweptWorkers] = await Promise.all([
        processPendingOutboxEvents(50),
        sweepStaleWorkers()
    ]);

    await recordAuditLog({
        userId: res.locals.userId,
        action: "ADMIN_MANUAL_RECONCILE",
        resourceType: "system",
        details: { publishedOutbox, sweptWorkers },
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json({ publishedOutbox, sweptWorkers });
});
