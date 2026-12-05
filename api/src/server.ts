import { env } from "./config/env.js";
import { logger } from "./logging/logger.js";
import { prisma } from "./database.js";
import { createApp } from "./app.js";
import { closeQueues } from "./queueConfig.js";
import { closeEventPublisher } from "./services/executionEvents.js";
import { startOutboxAndReconciliationLoop } from "./queue/outboxRelay.js";
import { seedWorkflowTemplates } from "./routes/templates.js";

const app = await createApp({ mountGraphQL: true });

await seedWorkflowTemplates().catch(err => {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Template seed skipped");
});

const stopRelay = startOutboxAndReconciliationLoop({ runSchedules: true });

const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, `NexusFlow Backend Started on http://localhost:${env.PORT}`);
});

let closing = false;
async function shutdown(signal: string) {
    if (closing) return;
    closing = true;
    logger.info({ signal }, "Gracefully shutting down NexusFlow API...");
    stopRelay();

    await new Promise<void>(resolve => {
        server.close(() => resolve());
    });

    await closeQueues();
    await closeEventPublisher();
    await prisma.$disconnect();
    process.exit(0);
}

process.once("SIGINT", () => {
    void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
});
