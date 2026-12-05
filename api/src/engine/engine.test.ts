import test from "node:test";
import assert from "node:assert/strict";
import { interpolateValue } from "./template.js";
import { assertSafeExternalUrl, isPrivateOrReservedIp } from "./ssrfGuard.js";
import { normalizeWorkflowGraph } from "./graphSchema.js";
import { classifyError, isRetryableCategory, PermanentTaskError, TransientTaskError } from "./errorClassifier.js";
import { executeTaskNode } from "./taskHandlers.js";
import { shouldCronFireAt } from "../queue/outboxRelay.js";

test("Template interpolation resolves node outputs, trigger, and vars safely", () => {
    const scope = {
        nodes: {
            n1: { output: { user: { name: "Ada", id: 42 } } }
        },
        trigger: { payload: { env: "prod" } },
        vars: { region: "us-east-1" }
    };

    const resolved = interpolateValue(
        {
            exact: "{{nodes.n1.output.user.id}}",
            greeting: "Hello {{nodes.n1.output.user.name}} in {{vars.region}} ({{trigger.payload.env}})",
            blocked: "{{nodes.n1.output.__proto__.polluted}}"
        },
        scope
    ) as Record<string, unknown>;

    assert.equal(resolved.exact, 42);
    assert.equal(resolved.greeting, "Hello Ada in us-east-1 (prod)");
    assert.equal(resolved.blocked, null);
});

test("SSRF guard blocks private, loopback, metadata, and non-HTTP URLs", async () => {
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("10.0.1.5"), true);
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("192.168.1.10"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);

    await assert.rejects(() => assertSafeExternalUrl("http://127.0.0.1:5000/api"), /SSRF|restricted/);
    await assert.rejects(() => assertSafeExternalUrl("http://169.254.169.254/latest/meta-data"), /SSRF|restricted/);
    await assert.rejects(() => assertSafeExternalUrl("http://localhost:6379"), /SSRF|restricted/);
    await assert.rejects(() => assertSafeExternalUrl("file:///etc/passwd"), /Disallowed URL protocol/);
});

test("Legacy label-only workflow graphs normalize cleanly", () => {
    const normalized = normalizeWorkflowGraph({
        nodes: [
            { id: "1", position: { x: 0, y: 0 }, data: { label: "Start" } },
            { id: "2", position: { x: 200, y: 0 }, data: { label: "Validate Input" } },
            { id: "3", position: { x: 400, y: 0 }, data: { label: "Send Notification" } },
            { id: "4", position: { x: 600, y: 0 }, data: { label: "Complete" } }
        ],
        edges: [
            { id: "e1", source: "1", target: "2" },
            { id: "e2", source: "2", target: "3" },
            { id: "e3", source: "3", target: "4" }
        ]
    });

    assert.equal(normalized.nodes[0]?.data.nodeType, "manual_trigger");
    assert.equal(normalized.nodes[1]?.data.nodeType, "input_validation");
    assert.equal(normalized.nodes[2]?.data.nodeType, "email_notification");
    assert.equal(normalized.nodes[3]?.data.nodeType, "workflow_completion");
});

test("Error classifier distinguishes transient vs permanent errors", () => {
    const transient = classifyError(new TransientTaskError("503 upstream"));
    const permanent = classifyError(new PermanentTaskError("Validation failed"));
    assert.equal(transient, "TRANSIENT");
    assert.equal(isRetryableCategory(transient), true);
    assert.equal(permanent, "PERMANENT");
    assert.equal(isRetryableCategory(permanent), false);
});

test("Task handlers execute conditional branch, JSON parser, data transform, and local email transport", async () => {
    const baseCtx = {
        executionId: "exec-unit-1",
        workflowId: 1,
        ownerId: 1,
        executionMode: "real" as const,
        triggerType: "manual",
        triggerPayload: { approved: true, rawJson: '{"order":101,"total":99}', secret: "do-not-leak" },
        nodeOutputs: {},
        variables: {},
        attempt: 1,
        workerId: "unit-worker",
        signal: AbortSignal.timeout(5000)
    };

    const parsed = await executeTaskNode(
        {
            id: "parse",
            position: { x: 0, y: 0 },
            data: { label: "Parse", nodeType: "json_parser", config: { input: "{{trigger.payload.rawJson}}" } }
        },
        baseCtx
    );
    assert.deepEqual(parsed.data.parsed, { order: 101, total: 99 });

    const cond = await executeTaskNode(
        {
            id: "cond",
            position: { x: 0, y: 0 },
            data: {
                label: "Check",
                nodeType: "conditional_branch",
                config: { left: "{{trigger.payload.approved}}", operator: "equals", right: true }
            }
        },
        baseCtx
    );
    assert.equal(cond.branch, "true");

    const email = await executeTaskNode(
        {
            id: "mail",
            position: { x: 0, y: 0 },
            data: {
                label: "Notify",
                nodeType: "email_notification",
                config: { to: "test@nexusflow.local", subject: "Unit Test", body: "Hello" }
            }
        },
        baseCtx
    );
    assert.equal(email.data.transport, "local-json-test");
});

test("Cron matcher evaluates 5-field UTC expressions", () => {
    const d = new Date("2026-12-05T14:30:00Z");
    assert.equal(shouldCronFireAt("30 14 * * *", d), true);
    assert.equal(shouldCronFireAt("*/15 * * * *", d), true);
    assert.equal(shouldCronFireAt("0 14 * * *", d), false);
});
