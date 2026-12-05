import test from "node:test";
import assert from "node:assert/strict";
import { buildExecutionPlan, isEdgeActiveForBranch } from "./dag.js";

test("Linear workflow", () => {
    const result = buildExecutionPlan(
        [{ id: "A" }, { id: "B" }, { id: "C" }],
        [
            { source: "A", target: "B" },
            { source: "B", target: "C" }
        ]
    );

    assert.deepEqual(result.executionOrder, ["A", "B", "C"]);
    assert.deepEqual(result.entryNodes, ["A"]);
    assert.deepEqual(result.terminalNodes, ["C"]);
});

test("Circular dependency detection", () => {
    assert.throws(() => {
        buildExecutionPlan(
            [{ id: "A" }, { id: "B" }],
            [
                { source: "A", target: "B" },
                { source: "B", target: "A" }
            ]
        );
    }, /Circular dependency/);
});

test("Self-loop detection", () => {
    assert.throws(() => {
        buildExecutionPlan([{ id: "A" }], [{ source: "A", target: "A" }]);
    }, /Self-loop/);
});

test("Duplicate node ID detection", () => {
    assert.throws(() => {
        buildExecutionPlan([{ id: "A" }, { id: "A" }], []);
    }, /Duplicate node ID/);
});

test("Duplicate edge ID detection", () => {
    assert.throws(() => {
        buildExecutionPlan(
            [{ id: "A" }, { id: "B" }],
            [
                { id: "e1", source: "A", target: "B" },
                { id: "e1", source: "A", target: "B" }
            ]
        );
    }, /Duplicate edge ID/);
});

test("Parallel task execution stages (diamond fan-out / fan-in)", () => {
    const result = buildExecutionPlan(
        [{ id: "A" }, { id: "B" }, { id: "C" }, { id: "D" }],
        [
            { source: "A", target: "B" },
            { source: "A", target: "C" },
            { source: "B", target: "D" },
            { source: "C", target: "D" }
        ]
    );

    assert.deepEqual(result.stages, [["A"], ["B", "C"], ["D"]]);
});

test("Multiple entry and multiple terminal nodes", () => {
    const result = buildExecutionPlan(
        [{ id: "E1" }, { id: "E2" }, { id: "T1" }, { id: "T2" }],
        [
            { source: "E1", target: "T1" },
            { source: "E2", target: "T2" }
        ]
    );

    assert.deepEqual(result.entryNodes, ["E1", "E2"]);
    assert.deepEqual(result.terminalNodes, ["T1", "T2"]);
});

test("Invalid node connection", () => {
    assert.throws(() => {
        buildExecutionPlan([{ id: "A" }], [{ source: "A", target: "X" }]);
    }, /Invalid connection/);
});

test("Conditional branch edge filtering", () => {
    assert.equal(isEdgeActiveForBranch({ condition: "true" }, "true"), true);
    assert.equal(isEdgeActiveForBranch({ condition: "true" }, "false"), false);
    assert.equal(isEdgeActiveForBranch({ sourceHandle: "false" }, "false"), true);
    assert.equal(isEdgeActiveForBranch({ condition: "always" }, "false"), true);
});
