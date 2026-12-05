import { setTimeout as delay } from "node:timers/promises";
import nodemailer from "nodemailer";
import { prisma } from "../database.js";
import { env } from "../config/env.js";
import { redactSensitive } from "../utils/redact.js";
import { interpolateValue, type InterpolationScope } from "./template.js";
import { assertSafeExternalUrl } from "./ssrfGuard.js";
import {
    CancelledTaskError,
    PermanentTaskError,
    TimeoutTaskError,
    TransientTaskError
} from "./errorClassifier.js";
import type { TaskOutput, TaskRuntimeContext, WorkflowNode } from "./types.js";

function createEmailTransport() {
    if (env.SMTP_HOST && env.SMTP_HOST !== "json") {
        return nodemailer.createTransport({
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            secure: env.SMTP_PORT === 465,
            auth: env.SMTP_USER
                ? {
                    user: env.SMTP_USER,
                    pass: env.SMTP_PASS
                }
                : undefined
        });
    }

    // Safe local test transport when no SMTP server is configured
    return nodemailer.createTransport({
        jsonTransport: true
    });
}

const mailTransport = createEmailTransport();

function buildScope(ctx: TaskRuntimeContext): InterpolationScope {
    const nodes: InterpolationScope["nodes"] = {};
    for (const [nodeId, output] of Object.entries(ctx.nodeOutputs)) {
        nodes[nodeId] = { output };
    }

    return {
        nodes,
        trigger: {
            type: ctx.triggerType,
            executionId: ctx.executionId,
            workflowId: ctx.workflowId,
            timestamp: new Date().toISOString(),
            payload: ctx.triggerPayload
        },
        vars: ctx.variables
    };
}

function asRecord(value: unknown): Record<string, unknown> {
    if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return {};
}

function evaluateCondition(
    left: unknown,
    operator: string,
    right: unknown
): boolean {
    switch (operator) {
        case "equals":
            return left === right;
        case "notEquals":
            return left !== right;
        case "gt":
            return Number(left) > Number(right);
        case "gte":
            return Number(left) >= Number(right);
        case "lt":
            return Number(left) < Number(right);
        case "lte":
            return Number(left) <= Number(right);
        case "contains":
            if (typeof left === "string") return left.includes(String(right ?? ""));
            if (Array.isArray(left)) return left.includes(right);
            return false;
        case "exists":
            return left !== undefined && left !== null && left !== "";
        case "truthy":
            return Boolean(left);
        default:
            throw new PermanentTaskError(`Unsupported condition operator: ${operator}`);
    }
}

async function runWithCancellationAndTimeout<T>(
    timeoutMs: number,
    signal: AbortSignal,
    fn: (taskSignal: AbortSignal) => Promise<T>
): Promise<T> {
    if (signal.aborted) {
        throw new CancelledTaskError();
    }

    const controller = new AbortController();
    const onParentAbort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", onParentAbort, { once: true });

    const timer = setTimeout(() => {
        controller.abort(new TimeoutTaskError(`Task timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
        return await Promise.race([
            fn(controller.signal),
            new Promise<never>((_resolve, reject) => {
                controller.signal.addEventListener(
                    "abort",
                    () => {
                        const reason = controller.signal.reason;
                        if (reason instanceof Error) {
                            reject(reason);
                        } else if (signal.aborted) {
                            reject(new CancelledTaskError());
                        } else {
                            reject(new TimeoutTaskError(`Task timed out after ${timeoutMs}ms`));
                        }
                    },
                    { once: true }
                );
            })
        ]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onParentAbort);
    }
}

export async function executeTaskNode(
    node: WorkflowNode,
    ctx: TaskRuntimeContext
): Promise<TaskOutput> {
    const scope = buildScope(ctx);
    const resolvedConfig = asRecord(interpolateValue(node.data.config ?? {}, scope));
    const simulated = ctx.executionMode === "simulation";
    const timeoutMs = node.data.timeoutMs ?? 30000;

    // Explicit fault injection is only active when ALLOW_FAULT_INJECTION=true (or NODE_ENV=test / simulation demo)
    const faultInjectionAllowed = env.allowFaultInjection || simulated;
    const failTimes = faultInjectionAllowed
        ? Number(resolvedConfig.simulateTransientFailureTimes ?? 0)
        : 0;
    if (Number.isInteger(failTimes) && failTimes > 0 && ctx.attempt <= failTimes) {
        throw new TransientTaskError(
            `Simulated temporary failure on "${node.data.label}" (attempt ${ctx.attempt}/${failTimes})`
        );
    }

    if (faultInjectionAllowed && resolvedConfig.simulatePermanentFailure === true) {
        throw new PermanentTaskError(
            `Simulated permanent failure on "${node.data.label}"`
        );
    }

    return runWithCancellationAndTimeout(timeoutMs, ctx.signal, async taskSignal => {
        switch (node.data.nodeType) {
            case "manual_trigger":
            case "scheduled_trigger":
            case "webhook_trigger": {
                if (simulated) await delay(150, undefined, { signal: taskSignal });
                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        triggeredBy: node.data.nodeType,
                        triggerType: ctx.triggerType,
                        payload: Object.keys(ctx.triggerPayload).length > 0
                            ? ctx.triggerPayload
                            : asRecord(resolvedConfig.payload),
                        triggeredAt: new Date().toISOString()
                    }
                };
            }

            case "input_validation": {
                if (simulated) await delay(200, undefined, { signal: taskSignal });
                const source = asRecord(
                    resolvedConfig.source ?? ctx.triggerPayload
                );
                const requiredFields = Array.isArray(resolvedConfig.requiredFields)
                    ? resolvedConfig.requiredFields.map(String)
                    : [];
                const fieldTypes = asRecord(resolvedConfig.fieldTypes);

                const missingFields = requiredFields.filter(field => {
                    const val = source[field];
                    return val === undefined || val === null || val === "";
                });

                const typeErrors: string[] = [];
                for (const [field, expectedType] of Object.entries(fieldTypes)) {
                    if (source[field] !== undefined && typeof source[field] !== String(expectedType)) {
                        typeErrors.push(`${field} expected ${String(expectedType)}`);
                    }
                }

                if (missingFields.length > 0 || typeErrors.length > 0) {
                    throw new PermanentTaskError(
                        `Validation failed: missing=[${missingFields.join(", ")}] typeErrors=[${typeErrors.join(", ")}]`
                    );
                }

                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        valid: true,
                        validatedFields: Object.keys(source),
                        payload: source
                    }
                };
            }

            case "json_parser": {
                if (simulated) await delay(150, undefined, { signal: taskSignal });
                const rawInput = resolvedConfig.input;
                let parsed: unknown;
                if (typeof rawInput === "string") {
                    if (rawInput.length > 1_000_000) {
                        throw new PermanentTaskError("JSON payload exceeds 1MB limit");
                    }
                    try {
                        parsed = JSON.parse(rawInput);
                    } catch {
                        throw new PermanentTaskError("Invalid JSON input");
                    }
                } else if (rawInput && typeof rawInput === "object") {
                    parsed = rawInput;
                } else {
                    parsed = { parsed: true, empty: true };
                }

                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        parsed
                    }
                };
            }

            case "data_transform": {
                if (simulated) await delay(250, undefined, { signal: taskSignal });
                const source = asRecord(resolvedConfig.source ?? ctx.triggerPayload);
                const operation = String(resolvedConfig.operation ?? "passthrough");
                let transformed: Record<string, unknown> = { ...source };

                if (operation === "pick" && Array.isArray(resolvedConfig.fields)) {
                    transformed = {};
                    for (const field of resolvedConfig.fields.map(String)) {
                        if (Object.prototype.hasOwnProperty.call(source, field)) {
                            transformed[field] = source[field];
                        }
                    }
                } else if (operation === "omit" && Array.isArray(resolvedConfig.fields)) {
                    const omitSet = new Set(resolvedConfig.fields.map(String));
                    transformed = {};
                    for (const [k, v] of Object.entries(source)) {
                        if (!omitSet.has(k)) transformed[k] = v;
                    }
                } else if (operation === "rename") {
                    const renameMap = asRecord(resolvedConfig.renameMap);
                    transformed = {};
                    for (const [k, v] of Object.entries(source)) {
                        const targetKey = typeof renameMap[k] === "string" ? String(renameMap[k]) : k;
                        transformed[targetKey] = v;
                    }
                } else if (operation === "template") {
                    transformed = asRecord(resolvedConfig.template);
                }

                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        operation,
                        result: transformed
                    }
                };
            }

            case "conditional_branch": {
                if (simulated) await delay(150, undefined, { signal: taskSignal });
                const operator = String(resolvedConfig.operator ?? "truthy");
                const left = resolvedConfig.left;
                const right = resolvedConfig.right;
                const matched = evaluateCondition(left, operator, right);
                const branch: "true" | "false" = matched ? "true" : "false";

                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    branch,
                    data: {
                        matched,
                        branch,
                        operator,
                        evaluatedLeft: redactSensitive(left)
                    }
                };
            }

            case "variable_assignment": {
                if (simulated) await delay(100, undefined, { signal: taskSignal });
                const variablesDelta = asRecord(resolvedConfig.variables);
                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    variablesDelta,
                    data: {
                        assignedKeys: Object.keys(variablesDelta),
                        variables: variablesDelta
                    }
                };
            }

            case "merge_data": {
                if (simulated) await delay(150, undefined, { signal: taskSignal });
                const merged: Record<string, unknown> = {};
                for (const [depNodeId, output] of Object.entries(ctx.nodeOutputs)) {
                    merged[depNodeId] = output;
                }
                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        mergedCount: Object.keys(merged).length,
                        sources: merged
                    }
                };
            }

            case "http_request": {
                const method = String(resolvedConfig.method ?? "GET").toUpperCase();
                if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
                    throw new PermanentTaskError(`Unsupported HTTP method: ${method}`);
                }
                const rawUrl = String(resolvedConfig.url ?? "");
                if (!rawUrl) {
                    throw new PermanentTaskError("HTTP request node requires a target URL");
                }
                const safeUrl = await assertSafeExternalUrl(rawUrl);

                if (simulated) {
                    await delay(300, undefined, { signal: taskSignal });
                    return {
                        simulated: true,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: {
                            simulated: true,
                            method,
                            url: safeUrl.toString(),
                            statusCode: 200,
                            body: { ok: true, note: "Simulated HTTP request (no outbound call made)" }
                        }
                    };
                }

                const headers = new Headers();
                for (const [key, val] of Object.entries(asRecord(resolvedConfig.headers))) {
                    if (typeof val === "string") {
                        headers.set(key, val);
                    }
                }
                const hasBody = method !== "GET" && method !== "DELETE" && resolvedConfig.body != null;
                if (hasBody && !headers.has("content-type")) {
                    headers.set("content-type", "application/json");
                }

                const response = await fetch(safeUrl, {
                    method,
                    headers,
                    body: hasBody ? JSON.stringify(resolvedConfig.body) : undefined,
                    redirect: "manual",
                    signal: taskSignal
                });

                if (response.status >= 300 && response.status < 400) {
                    throw new PermanentTaskError(
                        `Unsafe redirect (${response.status}) blocked for HTTP request node`
                    );
                }

                const text = await response.text();
                const truncatedText = text.slice(0, 65536);
                let parsedBody: unknown = truncatedText;
                try {
                    parsedBody = JSON.parse(truncatedText);
                } catch {
                    // keep plain text
                }

                if (response.status === 429 || response.status >= 500) {
                    throw new TransientTaskError(`HTTP ${response.status} from ${safeUrl.hostname}`);
                }
                if (response.status >= 400) {
                    throw new PermanentTaskError(`HTTP ${response.status} from ${safeUrl.hostname}`);
                }

                return {
                    simulated: false,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        simulated: false,
                        method,
                        url: safeUrl.toString(),
                        statusCode: response.status,
                        body: redactSensitive(parsedBody)
                    }
                };
            }

            case "delay_timer": {
                const requestedMs = Number(resolvedConfig.delayMs ?? 500);
                const boundedMs = Math.max(50, Math.min(Number.isFinite(requestedMs) ? requestedMs : 500, 30000));
                await delay(boundedMs, undefined, { signal: taskSignal });
                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        delayedMs: boundedMs
                    }
                };
            }

            case "postgres_query": {
                const operation = String(resolvedConfig.operation ?? "count_workflows");
                const limit = Math.max(1, Math.min(Number(resolvedConfig.limit ?? 10) || 10, 25));

                if (simulated) {
                    await delay(250, undefined, { signal: taskSignal });
                    return {
                        simulated: true,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: {
                            simulated: true,
                            operation,
                            rowCount: 1,
                            note: "Simulated restricted PostgreSQL operation"
                        }
                    };
                }

                // Restricted, parameterized operations scoped strictly to workflow owner
                if (operation === "count_workflows") {
                    const count = await prisma.workflow.count({
                        where: { ownerId: ctx.ownerId }
                    });
                    return {
                        simulated: false,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: { operation, count }
                    };
                }

                if (operation === "list_recent_executions") {
                    const recent = await prisma.workflowExecution.findMany({
                        where: {
                            workflow: { ownerId: ctx.ownerId }
                        },
                        orderBy: { startedAt: "desc" },
                        take: limit,
                        select: {
                            id: true,
                            workflowId: true,
                            status: true,
                            duration: true,
                            startedAt: true
                        }
                    });
                    return {
                        simulated: false,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: { operation, count: recent.length, rows: recent }
                    };
                }

                if (operation === "read_workflow_summary") {
                    const wf = await prisma.workflow.findFirst({
                        where: { id: ctx.workflowId, ownerId: ctx.ownerId },
                        select: {
                            id: true,
                            name: true,
                            status: true,
                            currentVersion: true,
                            updatedAt: true
                        }
                    });
                    return {
                        simulated: false,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: { operation, workflow: wf }
                    };
                }

                if (operation === "record_workflow_metric") {
                    await prisma.auditLog.create({
                        data: {
                            userId: ctx.ownerId,
                            action: "WORKFLOW_TASK_METRIC",
                            resourceType: "workflow_execution",
                            resourceId: ctx.executionId,
                            details: redactSensitive({
                                workflowId: ctx.workflowId,
                                nodeId: node.id,
                                label: node.data.label
                            }) as object
                        }
                    });
                    return {
                        simulated: false,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: { operation, recorded: true }
                    };
                }

                throw new PermanentTaskError(`Disallowed PostgreSQL operation: ${operation}`);
            }

            case "email_notification": {
                const to = String(resolvedConfig.to ?? "ops@nexusflow.local").trim();
                const subject = String(resolvedConfig.subject ?? "NexusFlow Notification").slice(0, 200);
                const body = String(resolvedConfig.body ?? "Workflow event notification").slice(0, 5000);

                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
                    throw new PermanentTaskError(`Invalid recipient email: ${to}`);
                }

                if (simulated) {
                    await delay(200, undefined, { signal: taskSignal });
                    return {
                        simulated: true,
                        nodeType: node.data.nodeType,
                        status: "completed",
                        data: {
                            simulated: true,
                            transport: "simulation",
                            to,
                            subject
                        }
                    };
                }

                const info = await mailTransport.sendMail({
                    from: env.SMTP_FROM,
                    to,
                    subject,
                    text: body
                });

                return {
                    simulated: false,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        simulated: false,
                        transport: env.SMTP_HOST && env.SMTP_HOST !== "json" ? "smtp" : "local-json-test",
                        messageId: info.messageId,
                        to,
                        subject
                    }
                };
            }

            case "logging": {
                const level = String(resolvedConfig.level ?? "info");
                const message = String(resolvedConfig.message ?? node.data.label);
                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    logs: [`[${level.toUpperCase()}] ${message}`],
                    data: {
                        level,
                        message,
                        loggedAt: new Date().toISOString()
                    }
                };
            }

            case "workflow_completion": {
                if (simulated) await delay(100, undefined, { signal: taskSignal });
                return {
                    simulated,
                    nodeType: node.data.nodeType,
                    status: "completed",
                    data: {
                        summaryMessage: String(resolvedConfig.summaryMessage ?? "Workflow completed"),
                        completedOutputsCount: Object.keys(ctx.nodeOutputs).length,
                        variables: redactSensitive(ctx.variables)
                    }
                };
            }

            default:
                throw new PermanentTaskError(`Unknown node type: ${String(node.data.nodeType)}`);
        }
    });
}
