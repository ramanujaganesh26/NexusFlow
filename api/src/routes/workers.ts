import { Router } from "express";
import { prisma } from "../database.js";
import { authenticate } from "../auth.js";
import { getTaskQueue, getWorkflowQueue } from "../queueConfig.js";

export const workersRouter = Router();

workersRouter.use(authenticate);

workersRouter.get("/", async (_req, res) => {
    const [workers, wfCounts, taskCounts] = await Promise.all([
        prisma.workerHeartbeat.findMany({
            orderBy: [{ status: "asc" }, { lastHeartbeatAt: "desc" }],
            take: 100
        }),
        getWorkflowQueue().getJobCounts("waiting", "active", "delayed", "completed", "failed").catch(() => ({
            waiting: 0,
            active: 0,
            delayed: 0,
            completed: 0,
            failed: 0
        })),
        getTaskQueue().getJobCounts("waiting", "active", "delayed", "completed", "failed").catch(() => ({
            waiting: 0,
            active: 0,
            delayed: 0,
            completed: 0,
            failed: 0
        }))
    ]);

    const now = Date.now();
    res.json({
        workers: workers.map(w => ({
            ...w,
            uptimeMs: w.status === "offline" ? 0 : Math.max(0, now - w.startedAt.getTime())
        })),
        queues: {
            workflows: wfCounts,
            tasks: taskCounts
        }
    });
});
