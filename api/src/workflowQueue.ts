import { Router } from "express";
import { z } from "zod";
import { prisma } from "./database.js";
import { buildExecutionPlan } from "./engine/dag.js";
import { normalizeWorkflowGraph, runnableGraphSchema } from "./engine/graphSchema.js";
import { getWorkflowQueue } from "./queueConfig.js";
import { enqueueWorkflowExecution, markExecutionFailed } from "./resilientEngine.js";
import { env } from "./config/env.js";
import { recordAuditLog } from "./services/auditService.js";
import type { ExecutionMode } from "./engine/types.js";

export const queueRouter = Router();

const queueRequestSchema = z.object({
    executionMode: z.enum(["simulation", "real"]).optional(),
    triggerPayload: z.record(z.string(), z.unknown()).optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    timeoutMs: z.number().int().min(1000).max(3600000).optional()
});

function validId(id: number) {
    return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

// SUBMIT WORKFLOW VIA TRANSACTIONAL OUTBOX + BULLMQ
queueRouter.post("/:id/queue", async (req, res) => {
    const workflowId = Number(req.params.id);
    const ownerId = Number(res.locals.userId);

    if (!validId(workflowId)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const bodyParsed = queueRequestSchema.safeParse(req.body ?? {});
    if (!bodyParsed.success) {
        return res.status(400).json({ error: "Invalid execution parameters" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id: workflowId, ownerId }
    });

    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const parsed = runnableGraphSchema.safeParse(workflow.graph);
    if (!parsed.success) {
        return res.status(422).json({ error: "Create and save a valid workflow first" });
    }

    let normalized;
    try {
        normalized = normalizeWorkflowGraph(parsed.data);
        buildExecutionPlan(normalized.nodes, normalized.edges);
    } catch (error) {
        return res.status(422).json({
            error: error instanceof Error ? error.message : "Invalid workflow"
        });
    }

    const wfSettings = (workflow.settings as Record<string, unknown> | null) ?? {};
    const executionMode: ExecutionMode =
        bodyParsed.data.executionMode ??
        (wfSettings.executionMode === "real" ? "real" : undefined) ??
        (env.WORKFLOW_EXECUTION_MODE as ExecutionMode);

    try {
        const result = await enqueueWorkflowExecution({
            workflowId,
            ownerId,
            workflowVersion: workflow.currentVersion,
            rawGraph: normalized,
            executionMode,
            triggerType: "manual",
            triggerPayload: bodyParsed.data.triggerPayload ?? {},
            correlationId: res.locals.correlationId,
            maxAttempts: bodyParsed.data.maxAttempts ?? (Number(wfSettings.maxAttempts) || 3),
            timeoutMs: bodyParsed.data.timeoutMs ?? (Number(wfSettings.timeoutMs) || 300000)
        });

        await recordAuditLog({
            userId: ownerId,
            action: "EXECUTION_QUEUED",
            resourceType: "workflow_execution",
            resourceId: result.executionId,
            details: { workflowId, executionMode },
            ipAddress: req.ip,
            correlationId: res.locals.correlationId
        });

        return res.status(202).json({
            jobId: result.executionId,
            executionId: result.executionId,
            status: result.status,
            executionMode,
            totalTasks: result.totalTasks
        });
    } catch (error) {
        return res.status(503).json({
            error: error instanceof Error
                ? error.message
                : "Queue submission could not be confirmed."
        });
    }
});

// GET EXECUTION PROGRESS (PostgreSQL authoritative + BullMQ fallback)
queueRouter.get("/:id/queue/:jobId", async (req, res) => {
    const workflowId = Number(req.params.id);
    const jobId = String(req.params.jobId);
    const ownerId = Number(res.locals.userId);

    if (!validId(workflowId)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id: workflowId, ownerId }
    });

    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const execution = await prisma.workflowExecution.findFirst({
        where: { id: jobId, workflowId },
        include: {
            tasks: { orderBy: { sequence: "asc" } },
            attempts: { orderBy: { attemptNumber: "asc" } }
        }
    });

    if (execution) {
        const completedTasks = execution.tasks.filter(t => t.status === "completed").length;
        const skippedTasks = execution.tasks.filter(t => t.status === "skipped").length;
        const finishedCount = completedTasks + skippedTasks;
        const progressPct = execution.totalTasks > 0
            ? Math.round((finishedCount / execution.totalTasks) * 100)
            : 0;

        if (execution.status === "completed") {
            return res.json({
                jobId,
                executionId: execution.id,
                status: "completed",
                progressPct: 100,
                completedTasks,
                totalTasks: execution.totalTasks,
                result: {
                    ...execution,
                    executionId: execution.id,
                    completedTasks
                }
            });
        }

        if (execution.status === "failed" || execution.status === "cancelled") {
            return res.json({
                jobId,
                executionId: execution.id,
                status: execution.status,
                progressPct,
                completedTasks,
                totalTasks: execution.totalTasks,
                error: execution.error ?? "Execution stopped",
                result: {
                    ...execution,
                    executionId: execution.id,
                    completedTasks
                }
            });
        }

        return res.json({
            jobId,
            executionId: execution.id,
            status: execution.status,
            progressPct,
            completedTasks,
            totalTasks: execution.totalTasks,
            tasks: execution.tasks,
            attempt: execution.attempt,
            workerId: execution.workerId
        });
    }

    const queue = getWorkflowQueue();
    const job = await queue.getJob(jobId);

    if (!job || job.data.workflowId !== workflowId || job.data.ownerId !== ownerId) {
        return res.status(404).json({ error: "Execution not found" });
    }

    const state = await job.getState();
    if (state === "failed") {
        await markExecutionFailed(jobId);
        return res.json({
            jobId,
            status: "failed",
            error: "Workflow worker failed"
        });
    }

    return res.json({
        jobId,
        status: state === "active" || state === "completed" ? "running" : "queued",
        totalTasks: job.data.nodes.length,
        completedTasks: 0,
        progressPct: 0
    });
});
