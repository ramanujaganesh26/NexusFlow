import os from "node:os";
import { randomBytes } from "node:crypto";
import { prisma } from "../database.js";
import { env } from "../config/env.js";
import { logger } from "../logging/logger.js";
import { activeWorkersGauge } from "../observability/metrics.js";

export class WorkerHeartbeatManager {
    readonly workerId: string;
    private readonly hostname = os.hostname();
    private readonly pid = process.pid;
    private readonly concurrency: number;
    private activeJobs = 0;
    private completedJobs = 0;
    private failedJobs = 0;
    private timer: NodeJS.Timeout | null = null;
    private status: "online" | "draining" | "offline" = "online";

    constructor(concurrency: number) {
        const suffix = randomBytes(3).toString("hex");
        this.workerId = `${this.hostname}-${this.pid}-${suffix}`;
        this.concurrency = concurrency;
    }

    incrementActive() {
        this.activeJobs++;
    }

    recordCompleted() {
        this.activeJobs = Math.max(0, this.activeJobs - 1);
        this.completedJobs++;
    }

    recordFailed() {
        this.activeJobs = Math.max(0, this.activeJobs - 1);
        this.failedJobs++;
    }

    async pulse() {
        try {
            await prisma.workerHeartbeat.upsert({
                where: { workerId: this.workerId },
                create: {
                    workerId: this.workerId,
                    hostname: this.hostname,
                    pid: this.pid,
                    status: this.status,
                    concurrency: this.concurrency,
                    activeJobs: this.activeJobs,
                    completedJobs: this.completedJobs,
                    failedJobs: this.failedJobs,
                    lastHeartbeatAt: new Date(),
                    metadata: {
                        nodeVersion: process.version,
                        platform: process.platform
                    }
                },
                update: {
                    status: this.status,
                    activeJobs: this.activeJobs,
                    completedJobs: this.completedJobs,
                    failedJobs: this.failedJobs,
                    lastHeartbeatAt: new Date()
                }
            });
        } catch (err) {
            logger.warn(
                { workerId: this.workerId, err: err instanceof Error ? err.message : String(err) },
                "Worker heartbeat update failed"
            );
        }
    }

    async start() {
        await this.pulse();
        this.timer = setInterval(() => {
            void this.pulse();
        }, env.HEARTBEAT_INTERVAL_MS);
        this.timer.unref();
    }

    async markDraining() {
        this.status = "draining";
        await this.pulse();
    }

    async stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        this.status = "offline";
        await this.pulse();
    }
}

export async function sweepStaleWorkers(): Promise<number> {
    const cutoff = new Date(Date.now() - env.STALE_WORKER_THRESHOLD_MS);
    const result = await prisma.workerHeartbeat.updateMany({
        where: {
            status: { in: ["online", "draining"] },
            lastHeartbeatAt: { lt: cutoff }
        },
        data: {
            status: "offline",
            activeJobs: 0
        }
    });

    const counts = await prisma.workerHeartbeat.groupBy({
        by: ["status"],
        _count: { _all: true }
    });

    activeWorkersGauge.reset();
    for (const row of counts) {
        activeWorkersGauge.set({ status: row.status }, row._count._all);
    }

    return result.count;
}
