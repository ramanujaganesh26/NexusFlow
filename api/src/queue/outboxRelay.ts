import { prisma } from "../database.js";
import { env } from "../config/env.js";
import { logger } from "../logging/logger.js";
import { processPendingOutboxEvents } from "./outboxService.js";
import { sweepStaleWorkers } from "./workerHeartbeat.js";
import { getTaskQueue, getWorkflowQueue } from "../queueConfig.js";
import { enqueueWorkflowExecution, markExecutionFailed } from "../resilientEngine.js";
import { queueDepthGauge } from "../observability/metrics.js";
import type { ExecutionMode } from "../engine/types.js";

function matchesCronField(field: string, value: number): boolean {
    if (field === "*") return true;
    for (const part of field.split(",")) {
        if (part.startsWith("*/")) {
            const step = Number(part.slice(2));
            if (Number.isInteger(step) && step > 0 && value % step === 0) return true;
        } else if (part.includes("-")) {
            const [startStr, endStr] = part.split("-");
            const start = Number(startStr);
            const end = Number(endStr);
            if (Number.isInteger(start) && Number.isInteger(end) && value >= start && value <= end) return true;
        } else {
            const exact = Number(part);
            if (Number.isInteger(exact) && value === exact) return true;
        }
    }
    return false;
}

export function shouldCronFireAt(cronExpression: string, date: Date): boolean {
    const parts = cronExpression.trim().split(/\s+/);
    if (parts.length !== 5) return false;
    const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
    return (
        matchesCronField(min, date.getUTCMinutes()) &&
        matchesCronField(hour, date.getUTCHours()) &&
        matchesCronField(dom, date.getUTCDate()) &&
        matchesCronField(month, date.getUTCMonth() + 1) &&
        matchesCronField(dow, date.getUTCDay())
    );
}

async function processTimedOutExecutions() {
    const running = await prisma.workflowExecution.findMany({
        where: {
            status: "running",
            timeoutMs: { not: null }
        },
        select: {
            id: true,
            startedAt: true,
            timeoutMs: true
        },
        take: 25
    });

    const now = Date.now();
    for (const ex of running) {
        if (ex.timeoutMs && now - ex.startedAt.getTime() > ex.timeoutMs) {
            await markExecutionFailed(ex.id, `Execution timed out after ${ex.timeoutMs}ms`);
        }
    }
}

async function processDueSchedules() {
    const now = new Date();
    const minuteFloor = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        now.getUTCHours(),
        now.getUTCMinutes(),
        0,
        0
    ));

    const schedules = await prisma.workflowSchedule.findMany({
        where: {
            enabled: true,
            OR: [{ lastRunAt: null }, { lastRunAt: { lt: minuteFloor } }]
        },
        include: {
            workflow: true
        },
        take: 20
    });

    for (const schedule of schedules) {
        if (schedule.workflow.status !== "active" || !schedule.workflow.graph) continue;
        if (!shouldCronFireAt(schedule.cronExpression, now)) continue;

        const updated = await prisma.workflowSchedule.updateMany({
            where: {
                id: schedule.id,
                OR: [{ lastRunAt: null }, { lastRunAt: { lt: minuteFloor } }]
            },
            data: { lastRunAt: now }
        });

        if (updated.count !== 1) continue;

        try {
            await enqueueWorkflowExecution({
                workflowId: schedule.workflowId,
                ownerId: schedule.workflow.ownerId ?? 0,
                workflowVersion: schedule.workflow.currentVersion,
                rawGraph: schedule.workflow.graph,
                executionMode: (env.WORKFLOW_EXECUTION_MODE as ExecutionMode) || "simulation",
                triggerType: "scheduled",
                triggerPayload: {
                    scheduleId: schedule.id,
                    cronExpression: schedule.cronExpression,
                    firedAt: now.toISOString()
                }
            });
        } catch (err) {
            logger.warn(
                { scheduleId: schedule.id, err: err instanceof Error ? err.message : String(err) },
                "Scheduled workflow enqueue failed"
            );
        }
    }
}

async function updateQueueMetrics() {
    try {
        const wfQueue = getWorkflowQueue();
        const taskQueue = getTaskQueue();
        const [wfCounts, taskCounts] = await Promise.all([
            wfQueue.getJobCounts("waiting", "active", "delayed", "completed", "failed"),
            taskQueue.getJobCounts("waiting", "active", "delayed", "completed", "failed")
        ]);
        for (const [state, count] of Object.entries(wfCounts)) {
            queueDepthGauge.set({ queue: "workflows", state }, count);
        }
        for (const [state, count] of Object.entries(taskCounts)) {
            queueDepthGauge.set({ queue: "tasks", state }, count);
        }
    } catch {
        // ignore metric polling errors when Redis is temporarily offline
    }
}

export function startOutboxAndReconciliationLoop(options?: { runSchedules?: boolean }) {
    let runningTick = false;

    const tick = async () => {
        if (runningTick) return;
        runningTick = true;
        try {
            await processPendingOutboxEvents();
            await sweepStaleWorkers();
            await processTimedOutExecutions();
            await updateQueueMetrics();
            if (options?.runSchedules) {
                await processDueSchedules();
            }
        } catch (err) {
            logger.warn(
                { err: err instanceof Error ? err.message : String(err) },
                "Outbox/reconciliation tick error"
            );
        } finally {
            runningTick = false;
        }
    };

    const timer = setInterval(() => {
        void tick();
    }, env.OUTBOX_POLL_INTERVAL_MS);
    timer.unref();

    void tick();

    return () => clearInterval(timer);
}
