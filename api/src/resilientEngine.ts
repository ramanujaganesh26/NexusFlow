import { UnrecoverableError } from "bullmq";
import { prisma } from "./database.js";
import { buildExecutionPlan, isEdgeActiveForBranch } from "./engine/dag.js";
import { normalizeWorkflowGraph } from "./engine/graphSchema.js";
import { executeTaskNode } from "./engine/taskHandlers.js";
import { classifyError, isRetryableCategory, CancelledTaskError } from "./engine/errorClassifier.js";
import { emitExecutionEvent, publishEventToRedis } from "./services/executionEvents.js";
import { publishOutboxEventById } from "./queue/outboxService.js";
import { env } from "./config/env.js";
import { logger } from "./logging/logger.js";
import { redactSensitive } from "./utils/redact.js";
import {
    taskExecutionDurationSeconds,
    taskRetriesTotal,
    workflowExecutionDurationSeconds,
    workflowExecutionsTotal
} from "./observability/metrics.js";
import { withSpan } from "./observability/tracing.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { ExecutionMode, WorkflowEdge, WorkflowNode } from "./engine/types.js";
import type { TaskJob, WorkflowJob } from "./queueConfig.js";

const DEFAULT_WORKER_ID = `worker-${process.pid}`;

export interface EnqueueExecutionOptions {
    workflowId: number;
    ownerId: number;
    workflowVersion: number;
    rawGraph: unknown;
    executionMode: ExecutionMode;
    triggerType?: string;
    triggerPayload?: Record<string, unknown>;
    correlationId?: string;
    maxAttempts?: number;
    timeoutMs?: number;
}

export async function enqueueWorkflowExecution(options: EnqueueExecutionOptions) {
    const normalized = normalizeWorkflowGraph(options.rawGraph);
    if (normalized.nodes.length === 0) {
        throw new Error("Workflow contains no tasks");
    }

    const plan = buildExecutionPlan(normalized.nodes, normalized.edges);
    const nodeMap = new Map(normalized.nodes.map(n => [n.id, n]));
    const executionId = crypto.randomUUID();
    const maxAttempts = options.maxAttempts ?? 3;
    const triggerType = options.triggerType ?? "manual";
    const triggerPayload = options.triggerPayload ?? {};

    let sequence = 0;
    const taskRecords = plan.stages.flatMap((stage, stageIndex) =>
        stage.map(nodeId => {
            const node = nodeMap.get(nodeId)!;
            return {
                executionId,
                nodeId,
                name: node.data.label,
                nodeType: node.data.nodeType,
                stage: stageIndex + 1,
                sequence: sequence++,
                maxAttempts: node.data.retryPolicy?.maxAttempts ?? 3,
                timeoutMs: node.data.timeoutMs ?? 30000
            };
        })
    );

    const { outboxId, initialEvent } = await prisma.$transaction(async tx => {
        await tx.workflowExecution.create({
            data: {
                id: executionId,
                workflowId: options.workflowId,
                workflowVersion: options.workflowVersion,
                status: "queued",
                simulated: options.executionMode === "simulation",
                executionMode: options.executionMode,
                triggerType,
                triggerPayload: triggerPayload as Prisma.InputJsonValue,
                correlationId: options.correlationId ?? executionId,
                maxAttempts,
                timeoutMs: options.timeoutMs ?? 300000,
                graphSnapshot: normalized as unknown as Prisma.InputJsonValue,
                totalTasks: normalized.nodes.length,
                attempt: 0
            }
        });

        await tx.taskExecution.createMany({
            data: taskRecords
        });

        const ev = await emitExecutionEvent(
            {
                executionId,
                eventType: "execution.queued",
                message: `Execution queued (${options.executionMode} mode, ${normalized.nodes.length} tasks)`,
                payload: {
                    workflowId: options.workflowId,
                    totalTasks: normalized.nodes.length,
                    executionMode: options.executionMode,
                    triggerType
                }
            },
            tx
        );

        const outbox = await tx.outboxEvent.create({
            data: {
                aggregateType: "workflow_execution",
                aggregateId: executionId,
                eventType: "queue.submit",
                payload: {
                    executionId,
                    jobId: executionId,
                    workflowId: options.workflowId,
                    ownerId: options.ownerId,
                    executionMode: options.executionMode,
                    triggerType,
                    triggerPayload,
                    nodes: normalized.nodes,
                    edges: normalized.edges,
                    maxAttempts,
                    expectedAttempt: 1
                } as unknown as Prisma.InputJsonValue
            }
        });

        return { outboxId: outbox.id, initialEvent: ev };
    });

    void publishEventToRedis(initialEvent);

    // Best-effort immediate publish; outbox relay guarantees delivery if Redis blips
    const published = await publishOutboxEventById(outboxId);

    return {
        executionId,
        status: "queued" as const,
        totalTasks: normalized.nodes.length,
        publishedImmediately: published
    };
}

export async function retryFailedExecution(
    executionId: string,
    ownerId: number,
    isAdmin = false
) {
    const existing = await prisma.workflowExecution.findFirst({
        where: {
            id: executionId,
            ...(isAdmin ? {} : { workflow: { ownerId } })
        },
        include: {
            workflow: {
                select: { ownerId: true }
            }
        }
    });

    if (!existing) {
        return null;
    }

    if (existing.status === "running" || existing.status === "queued") {
        throw new Error("Execution is already active");
    }

    const normalized = normalizeWorkflowGraph(existing.graphSnapshot);
    const nextExpectedAttempt = existing.attempt + 1;
    const retryJobId = `${executionId}:manual:${nextExpectedAttempt}`;

    const { outboxId, event } = await prisma.$transaction(async tx => {
        await tx.workflowExecution.update({
            where: { id: executionId },
            data: {
                status: "queued",
                completedAt: null,
                duration: null,
                error: null,
                errorCategory: null,
                deadLettered: false,
                cancelRequested: false,
                cancelledAt: null
            }
        });

        // Preserve completed & skipped task checkpoints; reset only failed/cancelled/running/queued tasks
        await tx.taskExecution.updateMany({
            where: {
                executionId,
                status: { in: ["failed", "cancelled", "running", "retrying", "queued"] }
            },
            data: {
                status: "pending",
                startedAt: null,
                completedAt: null,
                duration: null,
                error: null,
                errorCategory: null,
                workerId: null
            }
        });

        const ev = await emitExecutionEvent(
            {
                executionId,
                eventType: "execution.retrying",
                message: `Manual retry queued (resuming from checkpoints, attempt ${nextExpectedAttempt})`,
                payload: { nextExpectedAttempt }
            },
            tx
        );

        const outbox = await tx.outboxEvent.create({
            data: {
                aggregateType: "workflow_execution",
                aggregateId: executionId,
                eventType: "queue.submit",
                payload: {
                    executionId,
                    jobId: retryJobId,
                    workflowId: existing.workflowId,
                    ownerId: existing.workflow.ownerId ?? ownerId,
                    executionMode: (existing.executionMode as ExecutionMode) || "simulation",
                    triggerType: existing.triggerType,
                    triggerPayload: (existing.triggerPayload as Record<string, unknown>) ?? {},
                    nodes: normalized.nodes,
                    edges: normalized.edges,
                    maxAttempts: existing.maxAttempts,
                    expectedAttempt: nextExpectedAttempt
                } as unknown as Prisma.InputJsonValue
            }
        });

        return { outboxId: outbox.id, event: ev };
    });

    void publishEventToRedis(event);
    await publishOutboxEventById(outboxId);

    return {
        executionId,
        status: "queued" as const,
        attempt: nextExpectedAttempt
    };
}

export async function requestExecutionCancellation(
    executionId: string,
    ownerId: number,
    isAdmin = false
) {
    const execution = await prisma.workflowExecution.findFirst({
        where: {
            id: executionId,
            ...(isAdmin ? {} : { workflow: { ownerId } })
        }
    });

    if (!execution) return null;

    if (execution.status === "completed" || execution.status === "failed" || execution.status === "cancelled") {
        return {
            executionId,
            status: execution.status,
            alreadyTerminal: true
        };
    }

    const now = new Date();
    const eventsToPublish: Array<Awaited<ReturnType<typeof emitExecutionEvent>>> = [];

    await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "WorkflowExecution" WHERE id = ${executionId} FOR UPDATE`;

        const current = await tx.workflowExecution.findUnique({
            where: { id: executionId }
        });
        if (!current) return;

        if (current.status === "queued") {
            await tx.taskExecution.updateMany({
                where: {
                    executionId,
                    status: { in: ["pending", "queued"] }
                },
                data: {
                    status: "cancelled",
                    completedAt: now
                }
            });

            await tx.workflowExecution.update({
                where: { id: executionId },
                data: {
                    status: "cancelled",
                    cancelRequested: true,
                    cancelledAt: now,
                    completedAt: now,
                    duration: now.getTime() - current.startedAt.getTime(),
                    error: "Cancelled by user",
                    errorCategory: "CANCELLED"
                }
            });

            eventsToPublish.push(
                await emitExecutionEvent(
                    {
                        executionId,
                        eventType: "execution.cancelled",
                        level: "warn",
                        message: "Workflow execution cancelled while queued"
                    },
                    tx
                )
            );
        } else if (current.status === "running") {
            await tx.workflowExecution.update({
                where: { id: executionId },
                data: {
                    cancelRequested: true,
                    cancelledAt: now
                }
            });

            await tx.taskExecution.updateMany({
                where: {
                    executionId,
                    status: "pending"
                },
                data: {
                    status: "cancelled",
                    completedAt: now
                }
            });

            eventsToPublish.push(
                await emitExecutionEvent(
                    {
                        executionId,
                        eventType: "execution.cancel_requested",
                        level: "warn",
                        message: "Cancellation requested; stopping active tasks"
                    },
                    tx
                )
            );
        }
    });

    for (const ev of eventsToPublish) {
        void publishEventToRedis(ev);
    }

    return {
        executionId,
        status: "cancelling" as const,
        alreadyTerminal: false
    };
}

/**
 * Starts or resumes an execution orchestration job on nexusflow-workflows.
 * Claims the execution row atomically with attempt fencing and dispatches
 * ready entry/unblocked tasks onto nexusflow-tasks for distributed execution.
 */
export async function startResilientWorkflow(
    executionId: string,
    job: WorkflowJob,
    bullmqAttempt: number,
    workerId: string = DEFAULT_WORKER_ID
) {
    return withSpan(
        "workflow.orchestrate",
        { executionId, workflowId: job.workflowId, workerId, bullmqAttempt },
        async () => {
            const normalized = normalizeWorkflowGraph({
                nodes: job.nodes,
                edges: job.edges
            });

            if (normalized.nodes.length === 0) {
                throw new UnrecoverableError("Workflow contains no tasks");
            }

            const plan = buildExecutionPlan(normalized.nodes, normalized.edges);
            const nodeMap = new Map(normalized.nodes.map(n => [n.id, n]));

            let sequence = 0;
            const taskRecords = plan.stages.flatMap((stage, stageIndex) =>
                stage.map(nodeId => {
                    const node = nodeMap.get(nodeId)!;
                    return {
                        executionId,
                        nodeId,
                        name: node.data.label,
                        nodeType: node.data.nodeType,
                        stage: stageIndex + 1,
                        sequence: sequence++,
                        maxAttempts: node.data.retryPolicy?.maxAttempts ?? 3,
                        timeoutMs: node.data.timeoutMs ?? 30000
                    };
                })
            );

            let effectiveAttempt = Math.max(1, bullmqAttempt);
            const eventsToPublish: Array<Awaited<ReturnType<typeof emitExecutionEvent>>> = [];

            const claimResult = await prisma.$transaction(async tx => {
                // Ensure execution row exists even if called directly by legacy producer tests
                await tx.workflowExecution.createMany({
                    data: [
                        {
                            id: executionId,
                            workflowId: job.workflowId,
                            status: "queued",
                            simulated: job.executionMode !== "real",
                            executionMode: job.executionMode ?? "simulation",
                            triggerType: job.triggerType ?? "manual",
                            triggerPayload: (job.triggerPayload ?? {}) as Prisma.InputJsonValue,
                            graphSnapshot: normalized as unknown as Prisma.InputJsonValue,
                            totalTasks: normalized.nodes.length,
                            attempt: 0
                        }
                    ],
                    skipDuplicates: true
                });

                await tx.$queryRaw`SELECT id FROM "WorkflowExecution" WHERE id = ${executionId} FOR UPDATE`;

                const current = await tx.workflowExecution.findUnique({
                    where: { id: executionId }
                });

                if (!current) {
                    throw new UnrecoverableError("Execution record not found");
                }

                if (current.status === "completed") {
                    return "already_completed" as const;
                }
                if (current.status === "cancelled" || current.cancelRequested) {
                    return "cancelled" as const;
                }

                effectiveAttempt = Math.max(current.attempt + 1, bullmqAttempt, job.expectedAttempt ?? 1);

                const owned = await tx.workflowExecution.updateMany({
                    where: {
                        id: executionId,
                        workflowId: job.workflowId,
                        status: { in: ["queued", "running"] },
                        attempt: { lt: effectiveAttempt }
                    },
                    data: {
                        status: "running",
                        attempt: effectiveAttempt,
                        workerId,
                        startedAt: current.attempt === 0 ? new Date() : current.startedAt
                    }
                });

                if (owned.count !== 1) {
                    throw new Error("Execution already claimed or stopped");
                }

                await tx.executionAttempt.upsert({
                    where: {
                        executionId_attemptNumber: {
                            executionId,
                            attemptNumber: effectiveAttempt
                        }
                    },
                    create: {
                        executionId,
                        attemptNumber: effectiveAttempt,
                        workerId,
                        status: "running"
                    },
                    update: {
                        workerId,
                        status: "running",
                        startedAt: new Date(),
                        completedAt: null,
                        error: null
                    }
                });

                await tx.taskExecution.createMany({
                    data: taskRecords,
                    skipDuplicates: true
                });

                // Reset interrupted tasks, never touch completed/skipped checkpoints
                await tx.taskExecution.updateMany({
                    where: {
                        executionId,
                        status: { in: ["running", "retrying", "queued"] }
                    },
                    data: {
                        status: "pending",
                        startedAt: null,
                        completedAt: null,
                        duration: null,
                        error: null,
                        workerId: null
                    }
                });

                eventsToPublish.push(
                    await emitExecutionEvent(
                        {
                            executionId,
                            eventType: effectiveAttempt > 1 ? "execution.resumed" : "execution.started",
                            message:
                                effectiveAttempt > 1
                                    ? `Execution resumed on attempt ${effectiveAttempt} (preserving completed checkpoints)`
                                    : `Execution started on worker ${workerId}`,
                            workerId,
                            payload: { attempt: effectiveAttempt, workerId }
                        },
                        tx
                    )
                );

                return "claimed" as const;
            });

            for (const ev of eventsToPublish) {
                void publishEventToRedis(ev);
            }

            if (claimResult === "already_completed") {
                logger.info({ executionId }, "Execution already completed (idempotent skip)");
                return { executionId, status: "completed" };
            }

            if (claimResult === "cancelled") {
                await finalizeCancelledExecution(executionId, workerId);
                return { executionId, status: "cancelled" };
            }

            await dispatchReadyTasks(executionId, effectiveAttempt, workerId);

            return {
                executionId,
                status: "dispatched",
                attempt: effectiveAttempt
            };
        }
    );
}

/**
 * Atomically evaluates DAG dependencies under an execution row lock,
 * propagates skipped branches, dispatches newly ready tasks to nexusflow-tasks,
 * or finalizes the WorkflowExecution when all tasks are terminal.
 */
export async function dispatchReadyTasks(
    executionId: string,
    executionAttempt: number,
    workerId: string = DEFAULT_WORKER_ID
) {
    const outboxIdsToPublish: string[] = [];
    const eventsToPublish: Array<Awaited<ReturnType<typeof emitExecutionEvent>>> = [];
    let terminalMetrics: { status: "completed" | "failed" | "cancelled"; mode: string; durationMs: number } | null = null;

    await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "WorkflowExecution" WHERE id = ${executionId} FOR UPDATE`;

        const execution = await tx.workflowExecution.findUnique({
            where: { id: executionId }
        });

        if (!execution) return;
        if (execution.attempt !== executionAttempt) {
            logger.warn({ executionId, executionAttempt, dbAttempt: execution.attempt }, "Stale worker attempt fenced out of dispatchReadyTasks");
            return;
        }
        if (execution.status !== "running") {
            return;
        }

        const tasks = await tx.taskExecution.findMany({
            where: { executionId },
            orderBy: { sequence: "asc" }
        });

        if (execution.cancelRequested) {
            const now = new Date();
            await tx.taskExecution.updateMany({
                where: {
                    executionId,
                    status: { in: ["pending", "queued"] }
                },
                data: { status: "cancelled", completedAt: now }
            });
            const hasActive = tasks.some(t => t.status === "running" || t.status === "retrying");
            if (!hasActive) {
                const duration = now.getTime() - execution.startedAt.getTime();
                await tx.workflowExecution.update({
                    where: { id: executionId },
                    data: {
                        status: "cancelled",
                        completedAt: now,
                        duration,
                        error: "Cancelled by user",
                        errorCategory: "CANCELLED"
                    }
                });
                await tx.executionAttempt.updateMany({
                    where: { executionId, attemptNumber: executionAttempt },
                    data: { status: "cancelled", completedAt: now, duration, error: "Cancelled by user" }
                });
                eventsToPublish.push(
                    await emitExecutionEvent(
                        {
                            executionId,
                            eventType: "execution.cancelled",
                            level: "warn",
                            message: "Workflow execution cancelled",
                            workerId
                        },
                        tx
                    )
                );
                terminalMetrics = { status: "cancelled", mode: execution.executionMode, durationMs: duration };
            }
            return;
        }

        const graph = normalizeWorkflowGraph(execution.graphSnapshot);
        const nodeMap = new Map<string, WorkflowNode>(graph.nodes.map(n => [n.id, n]));
        const incomingByNode = new Map<string, WorkflowEdge[]>();
        for (const node of graph.nodes) {
            incomingByNode.set(node.id, []);
        }
        for (const edge of graph.edges) {
            incomingByNode.get(edge.target)?.push(edge);
        }

        const taskMap = new Map(tasks.map(t => [t.nodeId, t]));

        // Propagate skipped branches deterministically across the DAG
        let skipChanged = true;
        while (skipChanged) {
            skipChanged = false;
            for (const task of tasks) {
                if (task.status !== "pending") continue;
                const incoming = incomingByNode.get(task.nodeId) ?? [];
                if (incoming.length === 0) continue;

                let hasUnresolved = false;
                let hasActiveSatisfied = false;

                for (const edge of incoming) {
                    const parent = taskMap.get(edge.source);
                    if (!parent) continue;

                    if (parent.status === "completed") {
                        const out = (parent.outputData as Record<string, unknown> | null) ?? {};
                        const branch = out.branch === "true" || out.branch === "false" ? out.branch : undefined;
                        if (isEdgeActiveForBranch(edge, branch)) {
                            hasActiveSatisfied = true;
                        }
                    } else if (
                        parent.status === "skipped" ||
                        parent.status === "failed" ||
                        parent.status === "cancelled"
                    ) {
                        // inactive edge
                    } else {
                        hasUnresolved = true;
                    }
                }

                if (!hasUnresolved && !hasActiveSatisfied) {
                    const now = new Date();
                    task.status = "skipped";
                    task.completedAt = now;
                    skipChanged = true;

                    await tx.taskExecution.update({
                        where: { executionId_nodeId: { executionId, nodeId: task.nodeId } },
                        data: { status: "skipped", completedAt: now }
                    });

                    eventsToPublish.push(
                        await emitExecutionEvent(
                            {
                                executionId,
                                nodeId: task.nodeId,
                                eventType: "task.skipped",
                                message: `Task "${task.name}" skipped (inactive branch or upstream failure)`,
                                workerId
                            },
                            tx
                        )
                    );
                }
            }
        }

        // If any task permanently failed, finalize execution as failed once active tasks wind down
        const failedTasks = tasks.filter(t => t.status === "failed");
        const activeTasks = tasks.filter(t => t.status === "running" || t.status === "retrying" || t.status === "queued");

        if (failedTasks.length > 0) {
            // Cancel/skip remaining pending tasks
            const now = new Date();
            const pendingIds = tasks.filter(t => t.status === "pending").map(t => t.nodeId);
            if (pendingIds.length > 0) {
                await tx.taskExecution.updateMany({
                    where: { executionId, nodeId: { in: pendingIds } },
                    data: { status: "skipped", completedAt: now }
                });
                for (const t of tasks) {
                    if (t.status === "pending") t.status = "skipped";
                }
            }

            if (activeTasks.length === 0) {
                const firstFailure = failedTasks[0];
                const duration = now.getTime() - execution.startedAt.getTime();
                const errorMsg = firstFailure?.error ?? "Task execution failed";

                await tx.workflowExecution.update({
                    where: { id: executionId },
                    data: {
                        status: "failed",
                        completedAt: now,
                        duration,
                        error: errorMsg,
                        errorCategory: firstFailure?.errorCategory ?? "PERMANENT",
                        deadLettered: true
                    }
                });
                await tx.executionAttempt.updateMany({
                    where: { executionId, attemptNumber: executionAttempt },
                    data: {
                        status: "failed",
                        completedAt: now,
                        duration,
                        error: errorMsg,
                        errorCategory: firstFailure?.errorCategory ?? "PERMANENT"
                    }
                });
                eventsToPublish.push(
                    await emitExecutionEvent(
                        {
                            executionId,
                            eventType: "execution.failed",
                            level: "error",
                            message: `Workflow execution failed: ${errorMsg}`,
                            workerId,
                            payload: { failedNodeId: firstFailure?.nodeId }
                        },
                        tx
                    )
                );
                terminalMetrics = { status: "failed", mode: execution.executionMode, durationMs: duration };
            }
            return;
        }

        // Find all ready pending tasks whose incoming dependencies are satisfied
        const workflowRow = await tx.workflow.findUnique({
            where: { id: execution.workflowId },
            select: { ownerId: true, settings: true }
        });
        const wfSettings = (workflowRow?.settings as Record<string, unknown> | null) ?? {};
        const maxConcurrency = Math.max(1, Math.min(Number(wfSettings.maxConcurrency ?? 10) || 10, 32));
        let availableSlots = Math.max(0, maxConcurrency - activeTasks.length);

        for (const task of tasks) {
            if (availableSlots <= 0) break;
            if (task.status !== "pending") continue;

            const incoming = incomingByNode.get(task.nodeId) ?? [];
            let ready = true;
            if (incoming.length > 0) {
                let hasActive = false;
                for (const edge of incoming) {
                    const parent = taskMap.get(edge.source);
                    if (!parent) {
                        ready = false;
                        break;
                    }
                    if (parent.status === "completed") {
                        const out = (parent.outputData as Record<string, unknown> | null) ?? {};
                        const branch = out.branch === "true" || out.branch === "false" ? out.branch : undefined;
                        if (isEdgeActiveForBranch(edge, branch)) {
                            hasActive = true;
                        }
                    } else if (parent.status !== "skipped") {
                        ready = false;
                        break;
                    }
                }
                ready = ready && hasActive;
            }

            if (!ready) continue;

            availableSlots--;
            const now = new Date();
            task.status = "queued";
            await tx.taskExecution.update({
                where: { executionId_nodeId: { executionId, nodeId: task.nodeId } },
                data: { status: "queued", queuedAt: now }
            });

            const node = nodeMap.get(task.nodeId);
            const taskJobId = `${executionId}__${task.nodeId}__a${executionAttempt}`;
            const outbox = await tx.outboxEvent.create({
                data: {
                    aggregateType: "task_execution",
                    aggregateId: taskJobId,
                    eventType: "task.submit",
                    payload: {
                        jobId: taskJobId,
                        executionId,
                        workflowId: execution.workflowId,
                        ownerId: workflowRow?.ownerId ?? 0,
                        nodeId: task.nodeId,
                        executionAttempt,
                        maxAttempts: node?.data.retryPolicy?.maxAttempts ?? task.maxAttempts,
                        backoffType: node?.data.retryPolicy?.backoffType ?? "exponential",
                        delayMs: node?.data.retryPolicy?.delayMs ?? 1500
                    } as unknown as Prisma.InputJsonValue
                }
            });
            outboxIdsToPublish.push(outbox.id);

            eventsToPublish.push(
                await emitExecutionEvent(
                    {
                        executionId,
                        nodeId: task.nodeId,
                        eventType: "task.queued",
                        message: `Task "${task.name}" queued for worker execution`,
                        workerId
                    },
                    tx
                )
            );
        }

        // Check if all tasks are now terminal
        const allTerminal = tasks.every(
            t =>
                t.status === "completed" ||
                t.status === "skipped" ||
                t.status === "failed" ||
                t.status === "cancelled"
        );

        if (allTerminal) {
            const now = new Date();
            const duration = now.getTime() - execution.startedAt.getTime();
            await tx.workflowExecution.update({
                where: { id: executionId },
                data: {
                    status: "completed",
                    completedAt: now,
                    duration,
                    error: null,
                    errorCategory: null,
                    deadLettered: false
                }
            });
            await tx.executionAttempt.updateMany({
                where: { executionId, attemptNumber: executionAttempt },
                data: {
                    status: "completed",
                    completedAt: now,
                    duration,
                    error: null
                }
            });
            eventsToPublish.push(
                await emitExecutionEvent(
                    {
                        executionId,
                        eventType: "execution.completed",
                        message: `Workflow execution completed in ${duration}ms`,
                        workerId,
                        payload: { duration }
                    },
                    tx
                )
            );
            terminalMetrics = { status: "completed", mode: execution.executionMode, durationMs: duration };
        }
    });

    for (const ev of eventsToPublish) {
        void publishEventToRedis(ev);
    }

    for (const outboxId of outboxIdsToPublish) {
        await publishOutboxEventById(outboxId);
    }

    if (terminalMetrics) {
        const tm: { status: "completed" | "failed" | "cancelled"; mode: string; durationMs: number } = terminalMetrics;
        workflowExecutionsTotal.inc({ status: tm.status, mode: tm.mode });
        workflowExecutionDurationSeconds.observe(
            { status: tm.status, mode: tm.mode },
            tm.durationMs / 1000
        );
    }
}

/**
 * Executes a single task job from nexusflow-tasks with atomic claiming,
 * fencing, checkpoint persistence, and retry/failure classification.
 */
export async function executeDistributedTaskJob(
    job: TaskJob,
    taskBullmqAttempt: number,
    workerId: string = DEFAULT_WORKER_ID
) {
    const { executionId, nodeId, executionAttempt } = job;

    return withSpan(
        "task.execute",
        { executionId, nodeId, executionAttempt, workerId, taskBullmqAttempt },
        async () => {
            const claim = await prisma.$transaction(async tx => {
                const execution = await tx.workflowExecution.findUnique({
                    where: { id: executionId }
                });

                if (!execution) {
                    throw new UnrecoverableError("Execution not found");
                }
                if (execution.attempt !== executionAttempt) {
                    return { kind: "fenced" as const };
                }
                if (execution.cancelRequested || execution.status === "cancelled") {
                    return { kind: "cancelled" as const };
                }
                if (execution.status !== "running") {
                    return { kind: "stopped" as const };
                }

                const task = await tx.taskExecution.findUnique({
                    where: { executionId_nodeId: { executionId, nodeId } }
                });

                if (!task) {
                    throw new UnrecoverableError("Task record not found");
                }
                if (task.status === "completed" || task.status === "skipped") {
                    return { kind: "already_done" as const };
                }

                const claimed = await tx.taskExecution.updateMany({
                    where: {
                        executionId,
                        nodeId,
                        status: { in: ["queued", "pending", "retrying", "running"] }
                    },
                    data: {
                        status: "running",
                        workerId,
                        startedAt: new Date(),
                        attempt: taskBullmqAttempt
                    }
                });

                if (claimed.count !== 1) {
                    return { kind: "already_done" as const };
                }

                await tx.taskAttempt.upsert({
                    where: {
                        executionId_nodeId_attemptNumber: {
                            executionId,
                            nodeId,
                            attemptNumber: taskBullmqAttempt
                        }
                    },
                    create: {
                        executionId,
                        nodeId,
                        attemptNumber: taskBullmqAttempt,
                        workerId,
                        status: "running"
                    },
                    update: {
                        workerId,
                        status: "running",
                        startedAt: new Date(),
                        completedAt: null,
                        error: null
                    }
                });

                const completedTasks = await tx.taskExecution.findMany({
                    where: { executionId, status: "completed" },
                    select: { nodeId: true, nodeType: true, outputData: true }
                });

                const ev = await emitExecutionEvent(
                    {
                        executionId,
                        nodeId,
                        eventType: "task.started",
                        message: `Task "${task.name}" started on ${workerId} (attempt ${taskBullmqAttempt})`,
                        workerId,
                        payload: { attempt: taskBullmqAttempt, workerId, nodeType: task.nodeType }
                    },
                    tx
                );

                return {
                    kind: "claimed" as const,
                    execution,
                    task,
                    completedTasks,
                    event: ev
                };
            });

            if (claim.kind === "fenced" || claim.kind === "stopped" || claim.kind === "already_done") {
                return { status: claim.kind };
            }

            if (claim.kind === "cancelled") {
                await prisma.taskExecution.updateMany({
                    where: { executionId, nodeId, status: { in: ["pending", "queued", "running", "retrying"] } },
                    data: { status: "cancelled", completedAt: new Date() }
                });
                await dispatchReadyTasks(executionId, executionAttempt, workerId);
                return { status: "cancelled" };
            }

            void publishEventToRedis(claim.event);

            const graph = normalizeWorkflowGraph(claim.execution.graphSnapshot);
            const node = graph.nodes.find(n => n.id === nodeId);
            if (!node) {
                throw new UnrecoverableError(`Node ${nodeId} missing from graphSnapshot`);
            }

            const nodeOutputs: Record<string, Record<string, unknown>> = {};
            const variables: Record<string, unknown> = {};
            for (const ct of claim.completedTasks) {
                const out = (ct.outputData as Record<string, unknown> | null) ?? {};
                nodeOutputs[ct.nodeId] = out;
                if (ct.nodeType === "variable_assignment" && out.variables && typeof out.variables === "object") {
                    Object.assign(variables, out.variables);
                }
            }

            const abortController = new AbortController();
            const cancelPoller = setInterval(async () => {
                try {
                    const row = await prisma.workflowExecution.findUnique({
                        where: { id: executionId },
                        select: { cancelRequested: true, attempt: true, status: true }
                    });
                    if (!row || row.cancelRequested || row.attempt !== executionAttempt || row.status !== "running") {
                        abortController.abort(new CancelledTaskError());
                    }
                } catch {
                    // ignore transient poll errors
                }
            }, 750);

            const startedMs = Date.now();
            const maxTaskAttempts = node.data.retryPolicy?.maxAttempts ?? claim.task.maxAttempts ?? 3;

            try {
                // Global fault injection is disabled by default; requires ALLOW_FAULT_INJECTION=true outside production
                if (
                    env.allowFaultInjection &&
                    env.NODE_ENV !== "production" &&
                    process.env.NEXUSFLOW_DEMO_RETRY_ONCE === "1" &&
                    taskBullmqAttempt === 1 &&
                    claim.task.stage > 1
                ) {
                    throw new Error("Simulated temporary worker failure");
                }

                const output = await executeTaskNode(node, {
                    executionId,
                    workflowId: job.workflowId,
                    ownerId: job.ownerId,
                    executionMode: (claim.execution.executionMode as ExecutionMode) || "simulation",
                    triggerType: claim.execution.triggerType,
                    triggerPayload: (claim.execution.triggerPayload as Record<string, unknown>) ?? {},
                    nodeOutputs,
                    variables,
                    attempt: taskBullmqAttempt,
                    workerId,
                    signal: abortController.signal
                });

                const completedAt = new Date();
                const duration = Date.now() - startedMs;
                const sanitizedOutput = redactSensitive({
                    ...output.data,
                    ...(output.branch ? { branch: output.branch } : {}),
                    ...(output.variablesDelta ? { variables: output.variablesDelta } : {}),
                    simulated: output.simulated
                }) as Prisma.InputJsonValue;

                const eventsToPublish: Array<Awaited<ReturnType<typeof emitExecutionEvent>>> = [];

                await prisma.$transaction(async tx => {
                    const guard = await tx.workflowExecution.updateMany({
                        where: {
                            id: executionId,
                            attempt: executionAttempt,
                            status: "running",
                            cancelRequested: false
                        },
                        data: { attempt: executionAttempt }
                    });

                    if (guard.count !== 1) {
                        throw new Error("Worker lost execution ownership");
                    }

                    await tx.taskExecution.update({
                        where: { executionId_nodeId: { executionId, nodeId } },
                        data: {
                            status: "completed",
                            completedAt,
                            duration,
                            outputData: sanitizedOutput,
                            checkpointData: { completedAttempt: taskBullmqAttempt, workerId } as Prisma.InputJsonValue,
                            error: null,
                            errorCategory: null
                        }
                    });

                    await tx.taskAttempt.update({
                        where: {
                            executionId_nodeId_attemptNumber: {
                                executionId,
                                nodeId,
                                attemptNumber: taskBullmqAttempt
                            }
                        },
                        data: {
                            status: "completed",
                            completedAt,
                            duration,
                            outputData: sanitizedOutput
                        }
                    });

                    if (output.logs?.length) {
                        for (const logMsg of output.logs) {
                            eventsToPublish.push(
                                await emitExecutionEvent(
                                    {
                                        executionId,
                                        nodeId,
                                        eventType: "log",
                                        message: logMsg,
                                        workerId
                                    },
                                    tx
                                )
                            );
                        }
                    }

                    eventsToPublish.push(
                        await emitExecutionEvent(
                            {
                                executionId,
                                nodeId,
                                eventType: "task.completed",
                                message: `Task "${node.data.label}" completed in ${duration}ms`,
                                workerId,
                                payload: { duration, attempt: taskBullmqAttempt, branch: output.branch }
                            },
                            tx
                        )
                    );
                });

                for (const ev of eventsToPublish) {
                    void publishEventToRedis(ev);
                }

                taskExecutionDurationSeconds.observe(
                    { node_type: node.data.nodeType, status: "completed" },
                    duration / 1000
                );

                await dispatchReadyTasks(executionId, executionAttempt, workerId);
                return { status: "completed", duration };
            } catch (error) {
                const completedAt = new Date();
                const duration = Date.now() - startedMs;
                const category = classifyError(error);
                const message = error instanceof Error ? error.message : String(error);

                if (category === "CANCELLED") {
                    await prisma.$transaction(async tx => {
                        await tx.taskExecution.update({
                            where: { executionId_nodeId: { executionId, nodeId } },
                            data: {
                                status: "cancelled",
                                completedAt,
                                duration,
                                error: message,
                                errorCategory: "CANCELLED"
                            }
                        });
                        await tx.taskAttempt.update({
                            where: {
                                executionId_nodeId_attemptNumber: {
                                    executionId,
                                    nodeId,
                                    attemptNumber: taskBullmqAttempt
                                }
                            },
                            data: {
                                status: "cancelled",
                                completedAt,
                                duration,
                                error: message,
                                errorCategory: "CANCELLED"
                            }
                        });
                    });
                    await dispatchReadyTasks(executionId, executionAttempt, workerId);
                    return { status: "cancelled" };
                }

                if (category === "SYSTEM") {
                    throw new UnrecoverableError(message);
                }

                const canRetry = isRetryableCategory(category) && taskBullmqAttempt < maxTaskAttempts;

                if (canRetry) {
                    taskRetriesTotal.inc({ node_type: node.data.nodeType, error_category: category });
                    const ev = await prisma.$transaction(async tx => {
                        await tx.taskExecution.update({
                            where: { executionId_nodeId: { executionId, nodeId } },
                            data: {
                                status: "retrying",
                                error: message,
                                errorCategory: category
                            }
                        });
                        await tx.taskAttempt.update({
                            where: {
                                executionId_nodeId_attemptNumber: {
                                    executionId,
                                    nodeId,
                                    attemptNumber: taskBullmqAttempt
                                }
                            },
                            data: {
                                status: "failed",
                                completedAt,
                                duration,
                                error: message,
                                errorCategory: category
                            }
                        });
                        return emitExecutionEvent(
                            {
                                executionId,
                                nodeId,
                                eventType: "task.retrying",
                                level: "warn",
                                message: `Task "${node.data.label}" failed (${category}), scheduling retry ${taskBullmqAttempt + 1}/${maxTaskAttempts}: ${message}`,
                                workerId,
                                payload: { attempt: taskBullmqAttempt, maxAttempts: maxTaskAttempts, category }
                            },
                            tx
                        );
                    });
                    void publishEventToRedis(ev);
                    throw error; // Let BullMQ schedule exponential backoff retry
                }

                // Permanent failure or retries exhausted
                taskExecutionDurationSeconds.observe(
                    { node_type: node.data.nodeType, status: "failed" },
                    duration / 1000
                );

                const ev = await prisma.$transaction(async tx => {
                    await tx.taskExecution.update({
                        where: { executionId_nodeId: { executionId, nodeId } },
                        data: {
                            status: "failed",
                            completedAt,
                            duration,
                            error: message,
                            errorCategory: category
                        }
                    });
                    await tx.taskAttempt.update({
                        where: {
                            executionId_nodeId_attemptNumber: {
                                executionId,
                                nodeId,
                                attemptNumber: taskBullmqAttempt
                            }
                        },
                        data: {
                            status: "failed",
                            completedAt,
                            duration,
                            error: message,
                            errorCategory: category
                        }
                    });
                    return emitExecutionEvent(
                        {
                            executionId,
                            nodeId,
                            eventType: "task.failed",
                            level: "error",
                            message: `Task "${node.data.label}" permanently failed (${category}): ${message}`,
                            workerId,
                            payload: { attempt: taskBullmqAttempt, category }
                        },
                        tx
                    );
                });
                void publishEventToRedis(ev);

                await dispatchReadyTasks(executionId, executionAttempt, workerId);
                throw new UnrecoverableError(message);
            } finally {
                clearInterval(cancelPoller);
            }
        }
    );
}

async function finalizeCancelledExecution(executionId: string, workerId: string) {
    const now = new Date();
    const ev = await prisma.$transaction(async tx => {
        const ex = await tx.workflowExecution.findUnique({ where: { id: executionId } });
        if (!ex || ex.status === "cancelled") return null;
        const duration = now.getTime() - ex.startedAt.getTime();
        await tx.taskExecution.updateMany({
            where: { executionId, status: { in: ["pending", "queued", "running", "retrying"] } },
            data: { status: "cancelled", completedAt: now }
        });
        await tx.workflowExecution.update({
            where: { id: executionId },
            data: {
                status: "cancelled",
                completedAt: now,
                duration,
                error: "Cancelled by user",
                errorCategory: "CANCELLED"
            }
        });
        return emitExecutionEvent(
            {
                executionId,
                eventType: "execution.cancelled",
                level: "warn",
                message: "Workflow execution cancelled",
                workerId
            },
            tx
        );
    });
    if (ev) void publishEventToRedis(ev);
}

// Keep legacy export name working for worker/tests
export const executeResilientWorkflow = startResilientWorkflow;

export async function markExecutionFailed(executionId: string, reason = "Workflow exhausted its recovery attempts") {
    const ev = await prisma.$transaction(async tx => {
        const completedAt = new Date();
        const updated = await tx.workflowExecution.updateMany({
            where: {
                id: executionId,
                status: { in: ["queued", "running"] }
            },
            data: {
                status: "failed",
                completedAt,
                error: reason,
                errorCategory: "PERMANENT",
                deadLettered: true
            }
        });

        if (updated.count !== 1) return null;

        await tx.taskExecution.updateMany({
            where: {
                executionId,
                status: { in: ["running", "retrying", "queued"] }
            },
            data: {
                status: "failed",
                completedAt,
                error: "Task interrupted",
                errorCategory: "SYSTEM"
            }
        });

        await tx.taskExecution.updateMany({
            where: {
                executionId,
                status: "pending"
            },
            data: {
                status: "skipped",
                completedAt
            }
        });

        const execution = await tx.workflowExecution.findUniqueOrThrow({
            where: { id: executionId }
        });

        await tx.workflowExecution.update({
            where: { id: executionId },
            data: {
                duration: completedAt.getTime() - execution.startedAt.getTime()
            }
        });

        return emitExecutionEvent(
            {
                executionId,
                eventType: "execution.failed",
                level: "error",
                message: reason
            },
            tx
        );
    });

    if (ev) void publishEventToRedis(ev);
}
