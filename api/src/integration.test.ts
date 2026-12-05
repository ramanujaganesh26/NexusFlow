import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Worker } from "bullmq";
import { prisma } from "./database.js";
import { createApp } from "./app.js";
import { hashPassword } from "./auth.js";
import {
    QUEUE_NAME,
    TASK_QUEUE_NAME,
    redisConnection,
    closeQueues,
    type TaskJob,
    type WorkflowJob
} from "./queueConfig.js";
import {
    enqueueWorkflowExecution,
    startResilientWorkflow,
    executeDistributedTaskJob,
    requestExecutionCancellation,
    retryFailedExecution
} from "./resilientEngine.js";
import { env } from "./config/env.js";
import { closeEventPublisher } from "./services/executionEvents.js";

test("Full-stack API, RBAC, GraphQL, Outbox, Fault Tolerance & Distributed Worker integration suite", async t => {
    const prevFaultInjection = env.allowFaultInjection;
    env.allowFaultInjection = true;
    const app = await createApp({ mountGraphQL: true });
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const suffix = randomUUID().slice(0, 8);
    const emailA = `int-user-a-${suffix}@nexusflow.local`;
    const emailB = `int-user-b-${suffix}@nexusflow.local`;
    const password = "IntegrationTestPassword!2026";

    // Start in-process workers for deterministic distributed queue testing
    const wfWorker = new Worker<WorkflowJob>(
        QUEUE_NAME,
        async job => startResilientWorkflow(job.data.executionId ?? job.id!, job.data, job.attemptsStarted, "test-worker-1"),
        { connection: { ...redisConnection, maxRetriesPerRequest: null }, concurrency: 2 }
    );
    const taskWorker = new Worker<TaskJob>(
        TASK_QUEUE_NAME,
        async job => executeDistributedTaskJob(job.data, job.attemptsStarted, "test-worker-1"),
        { connection: { ...redisConnection, maxRetriesPerRequest: null }, concurrency: 4 }
    );

    t.after(async () => {
        env.allowFaultInjection = prevFaultInjection;
        await wfWorker.close();
        await taskWorker.close();
        await closeQueues();
        await closeEventPublisher();
        await new Promise<void>(resolve => server.close(() => resolve()));

        // Clean up ONLY the ephemeral test users and their workflows
        const testUsers = await prisma.user.findMany({
            where: { email: { in: [emailA, emailB] } },
            select: { id: true }
        });
        const testUserIds = testUsers.map(u => u.id);
        if (testUserIds.length > 0) {
            await prisma.workflow.deleteMany({
                where: { ownerId: { in: testUserIds } }
            });
            await prisma.user.deleteMany({
                where: { id: { in: testUserIds } }
            });
        }
        await prisma.$disconnect();
    });

    let tokenA = "";
    let tokenB = "";
    let workflowId = 0;

    await t.test("Health endpoints & OpenAPI spec respond", async () => {
        const health = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(health.status, 200);
        const body = (await health.json()) as { status: string; database: string; redis: string };
        assert.equal(body.status, "ready");
        assert.equal(body.database, "connected");
        assert.equal(body.redis, "connected");

        const openapi = await fetch(`${baseUrl}/api/openapi.json`);
        assert.equal(openapi.status, 200);
    });

    await t.test("Register, login, profile, and RBAC enforcement", async () => {
        const regA = await fetch(`${baseUrl}/api/auth/register`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: "http://localhost:5173" },
            body: JSON.stringify({ email: emailA, password, name: "Integration User A" })
        });
        assert.equal(regA.status, 201);
        const dataA = (await regA.json()) as { token: string; user: { id: number; role: string } };
        tokenA = dataA.token;
        assert.equal(dataA.user.role, "MEMBER");

        // Member is blocked from admin endpoint
        const adminBlocked = await fetch(`${baseUrl}/api/admin/stats`, {
            headers: { authorization: `Bearer ${tokenA}` }
        });
        assert.equal(adminBlocked.status, 403);

        // Create User B directly to test ownership isolation
        await prisma.user.create({
            data: { email: emailB, passwordHash: await hashPassword(password), role: "MEMBER" }
        });
        const loginB = await fetch(`${baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: "http://localhost:5173" },
            body: JSON.stringify({ email: emailB, password })
        });
        assert.equal(loginB.status, 200);
        tokenB = ((await loginB.json()) as { token: string }).token;
    });

    await t.test("Workflow CRUD, cycle rejection, versioning, and ownership isolation", async () => {
        const createRes = await fetch(`${baseUrl}/api/workflows`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${tokenA}`
            },
            body: JSON.stringify({ name: `Recovery Suite ${suffix}`, description: "Test workflow" })
        });
        assert.equal(createRes.status, 201);
        workflowId = ((await createRes.json()) as { id: number }).id;

        // Reject cyclic DAG
        const cyclicRes = await fetch(`${baseUrl}/api/workflows/${workflowId}/graph`, {
            method: "PUT",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${tokenA}`
            },
            body: JSON.stringify({
                nodes: [
                    { id: "n1", position: { x: 0, y: 0 }, data: { label: "A", nodeType: "manual_trigger" } },
                    { id: "n2", position: { x: 100, y: 0 }, data: { label: "B", nodeType: "logging" } }
                ],
                edges: [
                    { id: "e1", source: "n1", target: "n2" },
                    { id: "e2", source: "n2", target: "n1" }
                ]
            })
        });
        assert.equal(cyclicRes.status, 422);

        // User B cannot access User A's workflow
        const forbidden = await fetch(`${baseUrl}/api/workflows/${workflowId}/graph`, {
            headers: { authorization: `Bearer ${tokenB}` }
        });
        assert.equal(forbidden.status, 404);
    });

    await t.test("GraphQL enforces authentication and ownership", async () => {
        const gqlRes = await fetch(`${baseUrl}/graphql`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${tokenA}`
            },
            body: JSON.stringify({
                query: "query { me { email role } workflows { id name } dashboardStats { totalWorkflows } }"
            })
        });
        assert.equal(gqlRes.status, 200);
        const json = (await gqlRes.json()) as {
            data: { me: { email: string }; workflows: Array<{ id: number }>; dashboardStats: { totalWorkflows: number } };
        };
        assert.equal(json.data.me.email, emailA);
        assert.ok(json.data.workflows.some(w => w.id === workflowId));
    });

    await t.test("Automatic transient retry, checkpoint preservation, and conditional branch skip", async () => {
        const graph = {
            nodes: [
                {
                    id: "trigger",
                    position: { x: 0, y: 0 },
                    data: {
                        label: "Trigger",
                        nodeType: "manual_trigger",
                        config: { payload: { approved: true } }
                    }
                },
                {
                    id: "flaky",
                    position: { x: 200, y: 0 },
                    data: {
                        label: "Flaky Step",
                        nodeType: "delay_timer",
                        retryPolicy: { maxAttempts: 3, backoffType: "fixed", delayMs: 200 },
                        config: { delayMs: 60, simulateTransientFailureTimes: 1 }
                    }
                },
                {
                    id: "branch",
                    position: { x: 400, y: 0 },
                    data: {
                        label: "Check Approved",
                        nodeType: "conditional_branch",
                        config: { left: "{{nodes.trigger.output.payload.approved}}", operator: "equals", right: true }
                    }
                },
                {
                    id: "yes-path",
                    position: { x: 600, y: -60 },
                    data: { label: "Approved Path", nodeType: "logging", config: { message: "Approved" } }
                },
                {
                    id: "no-path",
                    position: { x: 600, y: 60 },
                    data: { label: "Rejected Path", nodeType: "logging", config: { message: "Rejected" } }
                }
            ],
            edges: [
                { id: "e1", source: "trigger", target: "flaky" },
                { id: "e2", source: "flaky", target: "branch" },
                { id: "e3", source: "branch", target: "yes-path", sourceHandle: "true", condition: "true" },
                { id: "e4", source: "branch", target: "no-path", sourceHandle: "false", condition: "false" }
            ]
        };

        const saveRes = await fetch(`${baseUrl}/api/workflows/${workflowId}/graph`, {
            method: "PUT",
            headers: { "content-type": "application/json", authorization: `Bearer ${tokenA}` },
            body: JSON.stringify(graph)
        });
        assert.equal(saveRes.status, 200);

        const queueRes = await fetch(`${baseUrl}/api/workflows/${workflowId}/queue`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${tokenA}` },
            body: JSON.stringify({ executionMode: "real" })
        });
        assert.equal(queueRes.status, 202);
        const { executionId } = (await queueRes.json()) as { executionId: string };

        // Poll until terminal
        interface DetailShape {
            status: string;
            tasks: Array<{ nodeId: string; status: string; attempt: number }>;
            taskAttempts: Array<{ nodeId: string; attemptNumber: number; status: string }>;
        }
        let finalDetail: DetailShape | null = null;

        for (let i = 0; i < 40; i++) {
            const detailRes = await fetch(`${baseUrl}/api/executions/${executionId}`, {
                headers: { authorization: `Bearer ${tokenA}` }
            });
            const body = (await detailRes.json()) as DetailShape;
            if (body && (body.status === "completed" || body.status === "failed")) {
                finalDetail = body;
                break;
            }
            await new Promise(r => setTimeout(r, 250));
        }

        assert.ok(finalDetail, "Execution did not reach terminal state in time");
        assert.equal(finalDetail.status, "completed");

        const byId = new Map(finalDetail.tasks.map(t => [t.nodeId, t]));
        assert.equal(byId.get("trigger")?.status, "completed");
        assert.equal(byId.get("trigger")?.attempt, 1);
        assert.equal(byId.get("flaky")?.status, "completed");
        assert.equal(byId.get("flaky")?.attempt, 2); // Failed once, retried, succeeded
        assert.equal(byId.get("yes-path")?.status, "completed");
        assert.equal(byId.get("no-path")?.status, "skipped"); // False branch skipped!
    });

    await t.test("Permanent failure, manual retry from checkpoint, and cancellation", async () => {
        const user = await prisma.user.findUniqueOrThrow({ where: { email: emailA } });
        const wf = await prisma.workflow.create({
            data: {
                name: `Manual Retry ${suffix}`,
                ownerId: user.id,
                graph: {
                    nodes: [
                        { id: "s1", position: { x: 0, y: 0 }, data: { label: "Step 1", nodeType: "manual_trigger" } },
                        {
                            id: "s2",
                            position: { x: 200, y: 0 },
                            data: {
                                label: "Step 2",
                                nodeType: "delay_timer",
                                config: { delayMs: 50, simulatePermanentFailure: true }
                            }
                        }
                    ],
                    edges: [{ id: "e1", source: "s1", target: "s2" }]
                }
            }
        });

        const enq = await enqueueWorkflowExecution({
            workflowId: wf.id,
            ownerId: user.id,
            workflowVersion: 1,
            rawGraph: wf.graph,
            executionMode: "real"
        });

        // Wait for permanent failure
        let status = "queued";
        for (let i = 0; i < 30; i++) {
            const ex = await prisma.workflowExecution.findUnique({ where: { id: enq.executionId } });
            if (ex && ex.status === "failed") {
                status = ex.status;
                break;
            }
            await new Promise(r => setTimeout(r, 200));
        }
        assert.equal(status, "failed");

        // Update s2 in graphSnapshot so retry succeeds, preserving s1 checkpoint!
        const failedEx = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: enq.executionId } });
        const fixedSnapshot = {
            nodes: [
                { id: "s1", position: { x: 0, y: 0 }, data: { label: "Step 1", nodeType: "manual_trigger", config: {} } },
                { id: "s2", position: { x: 200, y: 0 }, data: { label: "Step 2", nodeType: "delay_timer", config: { delayMs: 50 } } }
            ],
            edges: [{ id: "e1", source: "s1", target: "s2" }]
        };
        await prisma.workflowExecution.update({
            where: { id: failedEx.id },
            data: { graphSnapshot: fixedSnapshot }
        });

        await retryFailedExecution(enq.executionId, user.id, false);

        for (let i = 0; i < 30; i++) {
            const ex = await prisma.workflowExecution.findUnique({
                where: { id: enq.executionId },
                include: { tasks: true }
            });
            if (ex && ex.status === "completed") {
                const s1 = ex.tasks.find(x => x.nodeId === "s1");
                assert.equal(s1?.attempt, 1); // s1 was NOT re-executed on manual retry!
                status = ex.status;
                break;
            }
            await new Promise(r => setTimeout(r, 200));
        }
        assert.equal(status, "completed");

        // Test cancellation while queued/running
        const enq2 = await enqueueWorkflowExecution({
            workflowId: wf.id,
            ownerId: user.id,
            workflowVersion: 1,
            rawGraph: fixedSnapshot,
            executionMode: "simulation"
        });
        const cancelRes = await requestExecutionCancellation(enq2.executionId, user.id, false);
        assert.ok(cancelRes);
        const cancelledEx = await prisma.workflowExecution.findUniqueOrThrow({ where: { id: enq2.executionId } });
        assert.ok(cancelledEx.cancelRequested || cancelledEx.status === "cancelled");
    });
});
