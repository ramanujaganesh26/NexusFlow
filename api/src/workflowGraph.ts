import { Router } from "express";
import { z } from "zod";
import { prisma } from "./database.js";
import { buildExecutionPlan } from "./engine/dag.js";
import {
    NODE_TYPE_DEFINITIONS,
    normalizeWorkflowGraph,
    runnableGraphSchema,
    workflowGraphSchema
} from "./engine/graphSchema.js";
import { executeWorkflow } from "./executionEngine.js";
import { enqueueWorkflowExecution } from "./resilientEngine.js";
import { queueRouter } from "./workflowQueue.js";
import { env } from "./config/env.js";
import { recordAuditLog } from "./services/auditService.js";
import type { Prisma } from "./generated/prisma/client.js";
import type { ExecutionMode } from "./engine/types.js";

export const graphRouter = Router();

function validId(id: number) {
    return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : "Invalid workflow";
}

// NODE LIBRARY METADATA
graphRouter.get("/node-types", (_req, res) => {
    res.json(NODE_TYPE_DEFINITIONS);
});

// IMPORT WORKFLOW FROM JSON
const importWorkflowSchema = z.object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(1000).nullable().optional(),
    graph: workflowGraphSchema
});

graphRouter.post("/import", async (req, res) => {
    const parsed = importWorkflowSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: "Invalid workflow export bundle" });
    }

    let normalized;
    try {
        normalized = normalizeWorkflowGraph(parsed.data.graph);
        if (normalized.nodes.length > 0) {
            buildExecutionPlan(normalized.nodes, normalized.edges);
        }
    } catch (error) {
        return res.status(422).json({ error: errorMessage(error) });
    }

    const workflow = await prisma.$transaction(async tx => {
        const created = await tx.workflow.create({
            data: {
                name: parsed.data.name,
                description: parsed.data.description ?? null,
                ownerId: res.locals.userId,
                graph: normalized as unknown as Prisma.InputJsonValue,
                currentVersion: 1
            }
        });

        await tx.workflowVersion.create({
            data: {
                workflowId: created.id,
                version: 1,
                graph: normalized as unknown as Prisma.InputJsonValue,
                changelog: "Imported workflow",
                createdById: res.locals.userId
            }
        });

        return created;
    });

    await recordAuditLog({
        userId: res.locals.userId,
        action: "WORKFLOW_IMPORTED",
        resourceType: "workflow",
        resourceId: workflow.id,
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.status(201).json(workflow);
});

// DUPLICATE WORKFLOW
graphRouter.post("/:id/duplicate", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const source = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!source) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const copy = await prisma.$transaction(async tx => {
        const created = await tx.workflow.create({
            data: {
                name: `${source.name} (Copy)`,
                description: source.description,
                status: "inactive",
                ownerId: res.locals.userId,
                graph: source.graph as Prisma.InputJsonValue,
                settings: source.settings as Prisma.InputJsonValue,
                currentVersion: 1
            }
        });

        if (source.graph) {
            await tx.workflowVersion.create({
                data: {
                    workflowId: created.id,
                    version: 1,
                    graph: source.graph as Prisma.InputJsonValue,
                    changelog: `Duplicated from workflow #${source.id}`,
                    createdById: res.locals.userId
                }
            });
        }
        return created;
    });

    res.status(201).json(copy);
});

// EXPORT WORKFLOW
graphRouter.get("/:id/export", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    res.json({
        schemaVersion: "2.0",
        exportedAt: new Date().toISOString(),
        name: workflow.name,
        description: workflow.description,
        version: workflow.currentVersion,
        graph: workflow.graph ?? { nodes: [], edges: [] }
    });
});

// LOAD WORKFLOW GRAPH
graphRouter.get("/:id/graph", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });

    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    if (!workflow.graph) {
        return res.json({ nodes: [], edges: [], currentVersion: workflow.currentVersion });
    }

    try {
        const normalized = normalizeWorkflowGraph(workflow.graph);
        res.json({ ...normalized, currentVersion: workflow.currentVersion });
    } catch {
        res.json(workflow.graph);
    }
});

// SAVE WORKFLOW GRAPH + VERSION SNAPSHOT
graphRouter.put("/:id/graph", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const parsed = workflowGraphSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: "Invalid graph structure" });
    }

    let normalized;
    let plan: ReturnType<typeof buildExecutionPlan>;

    try {
        normalized = normalizeWorkflowGraph(parsed.data);
        plan = buildExecutionPlan(normalized.nodes, normalized.edges);
    } catch (error) {
        return res.status(422).json({ error: errorMessage(error) });
    }

    const changelog = typeof req.body?.changelog === "string"
        ? req.body.changelog.slice(0, 200)
        : undefined;

    const existing = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!existing) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const nextVersion = existing.currentVersion + 1;

    const workflow = await prisma.$transaction(async tx => {
        const updated = await tx.workflow.update({
            where: { id },
            data: {
                graph: normalized as unknown as Prisma.InputJsonValue,
                currentVersion: nextVersion
            }
        });

        await tx.workflowVersion.create({
            data: {
                workflowId: id,
                version: nextVersion,
                graph: normalized as unknown as Prisma.InputJsonValue,
                changelog: changelog ?? `Graph updated (v${nextVersion})`,
                createdById: res.locals.userId
            }
        });

        return updated;
    });

    res.json({
        message: "Workflow saved successfully",
        version: workflow.currentVersion,
        graph: workflow.graph,
        executionPlan: plan
    });
});

// WORKFLOW VERSION HISTORY
graphRouter.get("/:id/versions", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const versions = await prisma.workflowVersion.findMany({
        where: { workflowId: id },
        orderBy: { version: "desc" },
        take: 30
    });

    res.json(versions);
});

graphRouter.post("/:id/versions/:version/restore", async (req, res) => {
    const id = Number(req.params.id);
    const version = Number(req.params.version);
    if (!validId(id) || !Number.isInteger(version) || version <= 0) {
        return res.status(400).json({ error: "Invalid workflow or version ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const targetVersion = await prisma.workflowVersion.findUnique({
        where: { workflowId_version: { workflowId: id, version } }
    });
    if (!targetVersion) {
        return res.status(404).json({ error: "Version not found" });
    }

    const nextVersion = workflow.currentVersion + 1;

    const updated = await prisma.$transaction(async tx => {
        const wf = await tx.workflow.update({
            where: { id },
            data: {
                graph: targetVersion.graph as Prisma.InputJsonValue,
                currentVersion: nextVersion
            }
        });

        await tx.workflowVersion.create({
            data: {
                workflowId: id,
                version: nextVersion,
                graph: targetVersion.graph as Prisma.InputJsonValue,
                changelog: `Restored from v${version}`,
                createdById: res.locals.userId
            }
        });

        return wf;
    });

    res.json({
        message: `Restored v${version} as v${nextVersion}`,
        version: nextVersion,
        graph: updated.graph
    });
});

// EXECUTION PLAN
graphRouter.get("/:id/plan", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const parsed = workflowGraphSchema.safeParse(
        workflow.graph ?? { nodes: [], edges: [] }
    );
    if (!parsed.success) {
        return res.status(422).json({ error: "Invalid workflow graph" });
    }

    try {
        const normalized = normalizeWorkflowGraph(parsed.data);
        res.json(buildExecutionPlan(normalized.nodes, normalized.edges));
    } catch (error) {
        res.status(422).json({ error: errorMessage(error) });
    }
});

// DIRECT WORKFLOW EXECUTION (SYNCHRONOUS)
graphRouter.post("/:id/run", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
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
        return res.status(422).json({ error: errorMessage(error) });
    }

    const executionMode: ExecutionMode =
        req.body?.executionMode === "real" ? "real" : "simulation";

    const result = await executeWorkflow(
        workflow.id,
        normalized.nodes,
        normalized.edges,
        undefined,
        {
            ownerId: res.locals.userId,
            executionMode,
            triggerType: "manual",
            triggerPayload:
                req.body?.triggerPayload && typeof req.body.triggerPayload === "object"
                    ? req.body.triggerPayload
                    : {}
        }
    );

    res.json({
        workflowId: workflow.id,
        workflowName: workflow.name,
        ...result
    });
});

// WEBHOOK TRIGGER (Authenticated owner webhook invocation)
graphRouter.post("/:id/webhook", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const parsed = runnableGraphSchema.safeParse(workflow.graph);
    if (!parsed.success) {
        return res.status(422).json({ error: "Workflow has no runnable graph" });
    }

    const result = await enqueueWorkflowExecution({
        workflowId: workflow.id,
        ownerId: res.locals.userId,
        workflowVersion: workflow.currentVersion,
        rawGraph: parsed.data,
        executionMode: (env.WORKFLOW_EXECUTION_MODE as ExecutionMode) || "simulation",
        triggerType: "webhook",
        triggerPayload:
            req.body && typeof req.body === "object" ? req.body : {},
        correlationId: res.locals.correlationId
    });

    res.status(202).json({
        executionId: result.executionId,
        status: result.status,
        triggerType: "webhook"
    });
});

// WORKFLOW SCHEDULES
const scheduleSchema = z.object({
    cronExpression: z.string().trim().min(9).max(100),
    timezone: z.string().trim().min(1).max(50).optional().default("UTC"),
    enabled: z.boolean().optional().default(true)
});

graphRouter.get("/:id/schedules", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) return res.status(400).json({ error: "Invalid workflow ID" });

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) return res.status(404).json({ error: "Workflow not found" });

    const schedules = await prisma.workflowSchedule.findMany({
        where: { workflowId: id },
        orderBy: { createdAt: "desc" }
    });
    res.json(schedules);
});

graphRouter.post("/:id/schedules", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) return res.status(400).json({ error: "Invalid workflow ID" });

    const parsed = scheduleSchema.safeParse(req.body);
    if (!parsed.success || parsed.data.cronExpression.split(/\s+/).length !== 5) {
        return res.status(400).json({ error: "Valid 5-field cron expression required" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) return res.status(404).json({ error: "Workflow not found" });

    const created = await prisma.workflowSchedule.create({
        data: {
            workflowId: id,
            cronExpression: parsed.data.cronExpression,
            timezone: parsed.data.timezone,
            enabled: parsed.data.enabled
        }
    });

    res.status(201).json(created);
});

graphRouter.delete("/:id/schedules/:scheduleId", async (req, res) => {
    const id = Number(req.params.id);
    const scheduleId = Number(req.params.scheduleId);
    if (!validId(id) || !validId(scheduleId)) {
        return res.status(400).json({ error: "Invalid ID" });
    }

    const deleted = await prisma.workflowSchedule.deleteMany({
        where: {
            id: scheduleId,
            workflowId: id,
            workflow: { ownerId: res.locals.userId }
        }
    });

    if (deleted.count === 0) return res.status(404).json({ error: "Schedule not found" });
    res.json({ message: "Schedule deleted" });
});

// EXECUTION HISTORY FOR A WORKFLOW
graphRouter.get("/:id/executions", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const workflow = await prisma.workflow.findFirst({
        where: { id, ownerId: res.locals.userId }
    });
    if (!workflow) {
        return res.status(404).json({ error: "Workflow not found" });
    }

    const executions = await prisma.workflowExecution.findMany({
        where: {
            workflowId: id,
            workflow: { ownerId: res.locals.userId }
        },
        orderBy: { startedAt: "desc" },
        take: 30,
        select: {
            id: true,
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
            deadLettered: true
        }
    });

    res.json(executions);
});

// EXECUTION DETAILS FOR A WORKFLOW
graphRouter.get("/:id/executions/:executionId", async (req, res) => {
    const id = Number(req.params.id);
    if (!validId(id)) {
        return res.status(400).json({ error: "Invalid workflow ID" });
    }

    const execution = await prisma.workflowExecution.findFirst({
        where: {
            id: req.params.executionId,
            workflowId: id,
            workflow: { ownerId: res.locals.userId }
        },
        include: {
            tasks: { orderBy: { sequence: "asc" } },
            attempts: { orderBy: { attemptNumber: "asc" } },
            events: { orderBy: { id: "asc" }, take: 200 }
        }
    });

    if (!execution) {
        return res.status(404).json({ error: "Execution not found" });
    }

    res.json(execution);
});

// DISTRIBUTED QUEUE ROUTES
graphRouter.use(queueRouter);
