import { randomUUID } from "node:crypto";
import { prisma } from "../api/src/database.js";

const API_URL = process.env.API_URL || "http://localhost:5000";
const CONCURRENT_API_REQUESTS = Number(process.env.CONCURRENT_API_REQUESTS || 100);
const WORKFLOW_SUBMISSIONS = Number(process.env.WORKFLOW_SUBMISSIONS || 24);

function percentile(sorted, p) {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return Math.round(sorted[idx] * 100) / 100;
}

async function run() {
    const email = `perf-${randomUUID().slice(0, 8)}@nexusflow.local`;
    const password = "PerfTestPassword!2026";

    const reg = await fetch(`${API_URL}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5173" },
        body: JSON.stringify({ email, password, name: "Load Test Runner" })
    });
    if (!reg.ok) throw new Error(`Register failed: ${reg.status}`);
    const { token, user } = await reg.json();

    const wfRes = await fetch(`${API_URL}/api/workflows`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: "Load Test Fanout DAG" })
    });
    const wf = await wfRes.json();

    const graph = {
        nodes: [
            { id: "n1", position: { x: 0, y: 100 }, data: { label: "Start", nodeType: "manual_trigger", config: {} } },
            { id: "n2", position: { x: 250, y: 0 }, data: { label: "Branch A", nodeType: "delay_timer", config: { delayMs: 60 } } },
            { id: "n3", position: { x: 250, y: 200 }, data: { label: "Branch B", nodeType: "delay_timer", config: { delayMs: 60 } } },
            { id: "n4", position: { x: 500, y: 100 }, data: { label: "Merge", nodeType: "merge_data", config: {} } }
        ],
        edges: [
            { id: "e1", source: "n1", target: "n2" },
            { id: "e2", source: "n1", target: "n3" },
            { id: "e3", source: "n2", target: "n4" },
            { id: "e4", source: "n3", target: "n4" }
        ]
    };

    await fetch(`${API_URL}/api/workflows/${wf.id}/graph`, {
        method: "PUT",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(graph)
    });

    // 1. Concurrent API Read Benchmark
    const apiLatencies = [];
    let apiSuccess = 0;
    const apiStart = performance.now();
    await Promise.all(
        Array.from({ length: CONCURRENT_API_REQUESTS }, async () => {
            const t0 = performance.now();
            const res = await fetch(`${API_URL}/api/workflows`, {
                headers: { authorization: `Bearer ${token}` }
            });
            apiLatencies.push(performance.now() - t0);
            if (res.ok) apiSuccess++;
        })
    );
    const apiWallMs = performance.now() - apiStart;
    apiLatencies.sort((a, b) => a - b);

    // 2. Concurrent Distributed Workflow Submission & Completion Benchmark
    const submitLatencies = [];
    const execIds = [];
    const queueStart = performance.now();
    await Promise.all(
        Array.from({ length: WORKFLOW_SUBMISSIONS }, async () => {
            const t0 = performance.now();
            const res = await fetch(`${API_URL}/api/workflows/${wf.id}/queue`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
                body: JSON.stringify({ executionMode: "real" })
            });
            submitLatencies.push(performance.now() - t0);
            if (res.status === 202) {
                const body = await res.json();
                execIds.push(body.executionId);
            }
        })
    );
    submitLatencies.sort((a, b) => a - b);

    // Wait for all submitted executions to finish
    let completed = 0;
    let failed = 0;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
        const rows = await prisma.workflowExecution.findMany({
            where: { id: { in: execIds } },
            select: { status: true, duration: true }
        });
        completed = rows.filter(r => r.status === "completed").length;
        failed = rows.filter(r => r.status === "failed").length;
        if (completed + failed >= execIds.length) break;
        await new Promise(r => setTimeout(r, 200));
    }
    const queueWallMs = performance.now() - queueStart;

    const finalRows = await prisma.workflowExecution.findMany({
        where: { id: { in: execIds } },
        select: { duration: true }
    });
    const execDurations = finalRows.map(r => r.duration ?? 0).sort((a, b) => a - b);

    const taskDist = await prisma.taskExecution.groupBy({
        by: ["workerId"],
        where: { executionId: { in: execIds } },
        _count: { _all: true }
    });

    const summary = {
        timestamp: new Date().toISOString(),
        apiBenchmark: {
            requests: CONCURRENT_API_REQUESTS,
            success: apiSuccess,
            wallMs: Math.round(apiWallMs),
            rps: Math.round((CONCURRENT_API_REQUESTS / (apiWallMs / 1000)) * 100) / 100,
            p50Ms: percentile(apiLatencies, 50),
            p95Ms: percentile(apiLatencies, 95),
            p99Ms: percentile(apiLatencies, 99)
        },
        workflowBenchmark: {
            submitted: execIds.length,
            completed,
            failed,
            totalTasksExecuted: execIds.length * 4,
            totalWallMs: Math.round(queueWallMs),
            workflowThroughputPerSec: Math.round((completed / (queueWallMs / 1000)) * 100) / 100,
            taskThroughputPerSec: Math.round(((completed * 4) / (queueWallMs / 1000)) * 100) / 100,
            submitP50Ms: percentile(submitLatencies, 50),
            submitP95Ms: percentile(submitLatencies, 95),
            execDurationP50Ms: percentile(execDurations, 50),
            execDurationP95Ms: percentile(execDurations, 95),
            workerDistribution: taskDist.map(d => ({ workerId: d.workerId, tasks: d._count._all }))
        }
    };

    console.log(JSON.stringify(summary, null, 2));

    // Clean up ephemeral load test data
    await prisma.workflow.deleteMany({ where: { ownerId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
}

run().catch(async err => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
});
