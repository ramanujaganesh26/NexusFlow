import { Worker, UnrecoverableError } from "bullmq";
import { prisma } from "./database.js";
import { env } from "./config/env.js";
import { logger } from "./logging/logger.js";
import {
    startResilientWorkflow,
    executeDistributedTaskJob,
    markExecutionFailed
} from "./resilientEngine.js";
import {
    QUEUE_NAME,
    TASK_QUEUE_NAME,
    redisConnection,
    closeQueues,
    type TaskJob,
    type WorkflowJob
} from "./queueConfig.js";
import { WorkerHeartbeatManager } from "./queue/workerHeartbeat.js";
import { startOutboxAndReconciliationLoop } from "./queue/outboxRelay.js";
import { closeEventPublisher } from "./services/executionEvents.js";
import { stalledJobsTotal } from "./observability/metrics.js";

const heartbeat = new WorkerHeartbeatManager(
    env.WORKER_CONCURRENCY + env.TASK_WORKER_CONCURRENCY
);

const workflowWorker = new Worker<WorkflowJob>(
    QUEUE_NAME,
    async job => {
        if (!job.id) {
            throw new UnrecoverableError("Missing job ID");
        }

        const executionId = job.data.executionId ?? job.id;

        const workflow = await prisma.workflow.findFirst({
            where: {
                id: job.data.workflowId,
                ...(job.data.ownerId > 0 ? { ownerId: job.data.ownerId } : {})
            }
        });

        if (!workflow) {
            throw new UnrecoverableError("Workflow no longer available");
        }

        heartbeat.incrementActive();
        try {
            const result = await startResilientWorkflow(
                executionId,
                job.data,
                job.attemptsStarted,
                heartbeat.workerId
            );
            heartbeat.recordCompleted();
            return result;
        } catch (err) {
            heartbeat.recordFailed();
            throw err;
        }
    },
    {
        connection: {
            ...redisConnection,
            maxRetriesPerRequest: null
        },
        concurrency: env.WORKER_CONCURRENCY,
        lockDuration: 30000,
        stalledInterval: 15000,
        maxStalledCount: 2
    }
);

const taskWorker = new Worker<TaskJob>(
    TASK_QUEUE_NAME,
    async job => {
        if (!job.id) {
            throw new UnrecoverableError("Missing task job ID");
        }

        heartbeat.incrementActive();
        try {
            const result = await executeDistributedTaskJob(
                job.data,
                job.attemptsStarted,
                heartbeat.workerId
            );
            heartbeat.recordCompleted();
            return result;
        } catch (err) {
            heartbeat.recordFailed();
            throw err;
        }
    },
    {
        connection: {
            ...redisConnection,
            maxRetriesPerRequest: null
        },
        concurrency: env.TASK_WORKER_CONCURRENCY,
        lockDuration: 45000,
        stalledInterval: 15000,
        maxStalledCount: 2
    }
);

workflowWorker.on("ready", () => {
    logger.info({ workerId: heartbeat.workerId }, "NexusFlow Workflow Orchestrator Worker Ready");
});

taskWorker.on("ready", () => {
    logger.info({ workerId: heartbeat.workerId }, "NexusFlow Distributed Task Worker Ready");
});

workflowWorker.on("stalled", jobId => {
    stalledJobsTotal.inc({ queue: QUEUE_NAME });
    logger.warn({ workerId: heartbeat.workerId, jobId }, "Stalled workflow job detected; recovering");
});

taskWorker.on("stalled", jobId => {
    stalledJobsTotal.inc({ queue: TASK_QUEUE_NAME });
    logger.warn({ workerId: heartbeat.workerId, jobId }, "Stalled task job detected; recovering");
});

workflowWorker.on("failed", async (job, error) => {
    logger.error({ workerId: heartbeat.workerId, jobId: job?.id, err: error.message }, "Workflow job attempt failed");
    if (!job?.id) return;
    try {
        const state = await job.getState();
        if (state === "failed") {
            const executionId = job.data.executionId ?? job.id;
            await markExecutionFailed(executionId, error.message || "Workflow exhausted recovery attempts");
        }
    } catch (err) {
        logger.error({ err }, "Failure reconciliation error");
    }
});

taskWorker.on("failed", (job, error) => {
    logger.warn(
        { workerId: heartbeat.workerId, jobId: job?.id, nodeId: job?.data?.nodeId, err: error.message },
        "Task job attempt failed"
    );
});

workflowWorker.on("error", err => {
    logger.error({ workerId: heartbeat.workerId, err: err.message }, "Workflow worker error");
});

taskWorker.on("error", err => {
    logger.error({ workerId: heartbeat.workerId, err: err.message }, "Task worker error");
});

await heartbeat.start();
const stopRelay = startOutboxAndReconciliationLoop({ runSchedules: false });

let closing = false;
async function shutdown() {
    if (closing) return;
    closing = true;
    logger.info({ workerId: heartbeat.workerId }, "Gracefully shutting down worker...");

    stopRelay();
    await heartbeat.markDraining();
    await Promise.all([
        workflowWorker.close(),
        taskWorker.close()
    ]);
    await heartbeat.stop();
    await closeQueues();
    await closeEventPublisher();
    await prisma.$disconnect();
    process.exit(0);
}

process.once("SIGINT", () => {
    void shutdown().catch(err => {
        logger.error({ err }, "Worker shutdown error");
        process.exit(1);
    });
});

process.once("SIGTERM", () => {
    void shutdown().catch(err => {
        logger.error({ err }, "Worker shutdown error");
        process.exit(1);
    });
});
