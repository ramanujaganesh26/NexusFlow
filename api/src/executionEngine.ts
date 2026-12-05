import { prisma } from "./database.js";
import { buildExecutionPlan, isEdgeActiveForBranch } from "./engine/dag.js";
import { normalizeWorkflowGraph } from "./engine/graphSchema.js";
import { executeTaskNode } from "./engine/taskHandlers.js";
import { classifyError } from "./engine/errorClassifier.js";
import { emitExecutionEvent, publishEventToRedis } from "./services/executionEvents.js";
import { redactSensitive } from "./utils/redact.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { ExecutionMode, WorkflowEdge, WorkflowNode } from "./engine/types.js";

export async function executeWorkflow(
    workflowId: number,
    rawNodes: unknown[],
    rawEdges: unknown[],
    executionId: string = crypto.randomUUID(),
    options?: {
        ownerId?: number;
        executionMode?: ExecutionMode;
        triggerType?: string;
        triggerPayload?: Record<string, unknown>;
    }
) {
    const normalized = normalizeWorkflowGraph({ nodes: rawNodes, edges: rawEdges });
    if (normalized.nodes.length === 0) {
        throw new Error("Workflow contains no tasks");
    }

    const plan = buildExecutionPlan(normalized.nodes, normalized.edges);
    const nodeMap = new Map<string, WorkflowNode>(normalized.nodes.map(n => [n.id, n]));
    const executionMode: ExecutionMode = options?.executionMode ?? "simulation";
    const ownerId = options?.ownerId ?? 0;

    let sequence = 0;
    const execution = await prisma.workflowExecution.create({
        data: {
            id: executionId,
            workflowId,
            status: "running",
            attempt: 1,
            simulated: executionMode === "simulation",
            executionMode,
            triggerType: options?.triggerType ?? "manual",
            triggerPayload: (options?.triggerPayload ?? {}) as Prisma.InputJsonValue,
            graphSnapshot: normalized as unknown as Prisma.InputJsonValue,
            totalTasks: normalized.nodes.length,
            workerId: `api-sync-${process.pid}`,
            tasks: {
                create: plan.stages.flatMap((stage, index) =>
                    stage.map(nodeId => {
                        const node = nodeMap.get(nodeId)!;
                        return {
                            nodeId,
                            name: node.data.label,
                            nodeType: node.data.nodeType,
                            stage: index + 1,
                            sequence: sequence++
                        };
                    })
                )
            }
        }
    });

    const startEv = await emitExecutionEvent({
        executionId,
        eventType: "execution.started",
        message: `Direct execution started (${executionMode} mode)`,
        workerId: `api-sync-${process.pid}`
    });
    void publishEventToRedis(startEv);

    const incomingByNode = new Map<string, WorkflowEdge[]>();
    for (const node of normalized.nodes) incomingByNode.set(node.id, []);
    for (const edge of normalized.edges) incomingByNode.get(edge.target)?.push(edge);

    const statusByNode = new Map<string, "pending" | "completed" | "skipped" | "failed">();
    const outputsByNode: Record<string, Record<string, unknown>> = {};
    const branchesByNode = new Map<string, "true" | "false" | undefined>();
    const variables: Record<string, unknown> = {};

    for (const n of normalized.nodes) {
        statusByNode.set(n.id, "pending");
    }

    try {
        for (const stage of plan.stages) {
            const toRun: string[] = [];

            for (const nodeId of stage) {
                const incoming = incomingByNode.get(nodeId) ?? [];
                if (incoming.length === 0) {
                    toRun.push(nodeId);
                    continue;
                }

                let hasActive = false;
                for (const edge of incoming) {
                    const pStatus = statusByNode.get(edge.source);
                    if (pStatus === "completed" && isEdgeActiveForBranch(edge, branchesByNode.get(edge.source))) {
                        hasActive = true;
                    }
                }

                if (hasActive) {
                    toRun.push(nodeId);
                } else {
                    statusByNode.set(nodeId, "skipped");
                    await prisma.taskExecution.update({
                        where: { executionId_nodeId: { executionId, nodeId } },
                        data: { status: "skipped", completedAt: new Date() }
                    });
                }
            }

            const results = await Promise.allSettled(
                toRun.map(async nodeId => {
                    const node = nodeMap.get(nodeId)!;
                    const startedAt = new Date();
                    const where = { executionId_nodeId: { executionId, nodeId } };

                    await prisma.taskExecution.update({
                        where,
                        data: { status: "running", startedAt, attempt: 1, workerId: `api-sync-${process.pid}` }
                    });

                    const output = await executeTaskNode(node, {
                        executionId,
                        workflowId,
                        ownerId,
                        executionMode,
                        triggerType: options?.triggerType ?? "manual",
                        triggerPayload: options?.triggerPayload ?? {},
                        nodeOutputs: outputsByNode,
                        variables,
                        attempt: 1,
                        workerId: `api-sync-${process.pid}`,
                        signal: AbortSignal.timeout(node.data.timeoutMs ?? 30000)
                    });

                    const completedAt = new Date();
                    const duration = completedAt.getTime() - startedAt.getTime();
                    const sanitized = redactSensitive({
                        ...output.data,
                        ...(output.branch ? { branch: output.branch } : {}),
                        ...(output.variablesDelta ? { variables: output.variablesDelta } : {}),
                        simulated: output.simulated
                    }) as Record<string, unknown>;

                    outputsByNode[nodeId] = sanitized;
                    branchesByNode.set(nodeId, output.branch);
                    if (output.variablesDelta) Object.assign(variables, output.variablesDelta);
                    statusByNode.set(nodeId, "completed");

                    await prisma.taskExecution.update({
                        where,
                        data: {
                            status: "completed",
                            completedAt,
                            duration,
                            outputData: sanitized as Prisma.InputJsonValue
                        }
                    });
                })
            );

            const failure = results.find(r => r.status === "rejected");
            if (failure?.status === "rejected") {
                throw failure.reason;
            }
        }

        const completedAt = new Date();
        const finished = await prisma.workflowExecution.update({
            where: { id: executionId },
            data: {
                status: "completed",
                completedAt,
                duration: completedAt.getTime() - execution.startedAt.getTime()
            },
            include: { tasks: { orderBy: { sequence: "asc" } } }
        });

        const doneEv = await emitExecutionEvent({
            executionId,
            eventType: "execution.completed",
            message: `Direct execution completed in ${finished.duration}ms`
        });
        void publishEventToRedis(doneEv);

        return {
            executionId,
            status: finished.status,
            simulated: finished.simulated,
            startedAt: finished.startedAt,
            completedAt: finished.completedAt,
            duration: finished.duration,
            totalTasks: finished.totalTasks,
            completedTasks: finished.tasks.filter(t => t.status === "completed").length,
            executionOrder: plan.executionOrder,
            stages: plan.stages,
            tasks: finished.tasks
        };
    } catch (error) {
        const completedAt = new Date();
        const message = error instanceof Error ? error.message : "Workflow execution failed";
        const category = classifyError(error);

        await prisma.$transaction([
            prisma.taskExecution.updateMany({
                where: { executionId, status: "running" },
                data: { status: "failed", completedAt, error: message, errorCategory: category }
            }),
            prisma.taskExecution.updateMany({
                where: { executionId, status: "pending" },
                data: { status: "skipped", completedAt }
            }),
            prisma.workflowExecution.update({
                where: { id: executionId },
                data: {
                    status: "failed",
                    completedAt,
                    duration: completedAt.getTime() - execution.startedAt.getTime(),
                    error: message,
                    errorCategory: category
                }
            })
        ]);

        const failEv = await emitExecutionEvent({
            executionId,
            eventType: "execution.failed",
            level: "error",
            message
        });
        void publishEventToRedis(failEv);

        throw new Error(message);
    }
}
