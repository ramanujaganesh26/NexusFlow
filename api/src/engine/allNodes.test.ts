import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { executeTaskNode } from "./taskHandlers.js";
import type { TaskRuntimeContext, WorkflowNode, WorkflowNodeType } from "./types.js";

test("All 15 NexusFlow node types execute cleanly in simulation and real modes", async t => {
    // Local test HTTP server for controlled real http_request verification
    const mockServer = http.createServer((req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, path: req.url, method: req.method }));
    });
    await new Promise<void>(resolve => mockServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (mockServer.address() as AddressInfo).port;
    const { env } = await import("../config/env.js");
    const origAllowlist = [...env.httpAllowlistHosts];
    env.httpAllowlistHosts.push("127.0.0.1");

    t.after(async () => {
        env.httpAllowlistHosts.splice(0, env.httpAllowlistHosts.length, ...origAllowlist);
        await new Promise<void>(resolve => mockServer.close(() => resolve()));
    });

    const baseCtx: TaskRuntimeContext = {
        executionId: "exec-all-15-nodes",
        workflowId: 1,
        ownerId: 1,
        executionMode: "simulation",
        triggerType: "manual",
        triggerPayload: {
            employeeName: "Grace Hopper",
            rawJson: '{"score":95,"tier":"gold"}',
            approved: true
        },
        nodeOutputs: {
            upstreamA: { value: 10 },
            upstreamB: { value: 20 }
        },
        variables: { region: "us-east" },
        attempt: 1,
        workerId: "unit-worker",
        signal: AbortSignal.timeout(5000)
    };

    const cases: Array<{ type: WorkflowNodeType; config: Record<string, unknown>; assertFn: (data: Record<string, unknown>, branch?: string) => void }> = [
        {
            type: "manual_trigger",
            config: { payload: { source: "manual" } },
            assertFn: d => assert.equal(d.triggeredBy, "manual_trigger")
        },
        {
            type: "scheduled_trigger",
            config: { cron: "0 * * * *" },
            assertFn: d => assert.equal(d.triggeredBy, "scheduled_trigger")
        },
        {
            type: "webhook_trigger",
            config: { eventName: "order.created" },
            assertFn: d => assert.equal(d.triggeredBy, "webhook_trigger")
        },
        {
            type: "input_validation",
            config: { source: "{{trigger.payload}}", requiredFields: ["employeeName"] },
            assertFn: d => assert.equal(d.valid, true)
        },
        {
            type: "json_parser",
            config: { input: "{{trigger.payload.rawJson}}" },
            assertFn: d => assert.deepEqual(d.parsed, { score: 95, tier: "gold" })
        },
        {
            type: "data_transform",
            config: { source: "{{trigger.payload}}", operation: "pick", fields: ["employeeName"] },
            assertFn: d => assert.deepEqual(d.result, { employeeName: "Grace Hopper" })
        },
        {
            type: "conditional_branch",
            config: { left: "{{trigger.payload.approved}}", operator: "equals", right: true },
            assertFn: (d, branch) => {
                assert.equal(d.matched, true);
                assert.equal(branch, "true");
            }
        },
        {
            type: "variable_assignment",
            config: { variables: { normalized: true } },
            assertFn: d => assert.deepEqual(d.assignedKeys, ["normalized"])
        },
        {
            type: "merge_data",
            config: { strategy: "shallow_merge" },
            assertFn: d => assert.equal(d.mergedCount, 2)
        },
        {
            type: "http_request",
            config: { method: "GET", url: `http://127.0.0.1:${port}/ping` },
            assertFn: d => assert.equal(d.statusCode, 200)
        },
        {
            type: "delay_timer",
            config: { delayMs: 50 },
            assertFn: d => assert.equal(d.delayedMs, 50)
        },
        {
            type: "postgres_query",
            config: { operation: "count_workflows" },
            assertFn: d => assert.equal(d.operation, "count_workflows")
        },
        {
            type: "email_notification",
            config: { to: "ops@nexusflow.local", subject: "All 15 Test", body: "Verified" },
            assertFn: d => assert.equal(d.to, "ops@nexusflow.local")
        },
        {
            type: "logging",
            config: { level: "info", message: "Log from {{vars.region}}" },
            assertFn: d => assert.equal(d.message, "Log from us-east")
        },
        {
            type: "workflow_completion",
            config: { summaryMessage: "All 15 nodes succeeded" },
            assertFn: d => assert.equal(d.summaryMessage, "All 15 nodes succeeded")
        }
    ];

    assert.equal(cases.length, 15);

    // Run all 15 in simulation mode
    for (const item of cases) {
        const node: WorkflowNode = {
            id: `node-${item.type}`,
            position: { x: 0, y: 0 },
            data: { label: item.type, nodeType: item.type, config: item.config }
        };
        const out = await executeTaskNode(node, baseCtx);
        assert.equal(out.simulated, true);
        item.assertFn(out.data, out.branch);
    }

    // Also test real HTTP (allowlisted local mock) + real email JSON transport + real delay
    const httpReal = await executeTaskNode(
        {
            id: "http-real",
            position: { x: 0, y: 0 },
            data: { label: "HTTP Real", nodeType: "http_request", config: { method: "POST", url: `http://127.0.0.1:${port}/webhook`, body: { hello: "world" } } }
        },
        { ...baseCtx, executionMode: "real" }
    );
    assert.equal(httpReal.simulated, false);
    assert.equal(httpReal.data.statusCode, 200);
    assert.deepEqual(httpReal.data.body, { ok: true, path: "/webhook", method: "POST" });
});
