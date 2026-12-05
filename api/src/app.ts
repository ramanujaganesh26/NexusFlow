import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { pinoHttp } from "pino-http";
import { randomUUID } from "node:crypto";
import { env } from "./config/env.js";
import { logger } from "./logging/logger.js";
import { prisma } from "./database.js";
import { createRedisClient } from "./queueConfig.js";
import { authRouter, authenticate } from "./auth.js";
import { googleRouter } from "./googleAuth.js";
import { adminRouter } from "./admin.js";
import { graphRouter } from "./workflowGraph.js";
import { executionsRouter } from "./routes/executions.js";
import { templatesRouter } from "./routes/templates.js";
import { workersRouter } from "./routes/workers.js";
import { mountGraphQL } from "./graphql.js";
import { mountOpenApiDocs } from "./docs/openapi.js";
import {
    httpRequestDurationSeconds,
    httpRequestsTotal,
    metricsRegistry
} from "./observability/metrics.js";
import { recordAuditLog } from "./services/auditService.js";
import type { Prisma } from "./generated/prisma/client.js";

export async function createApp(options?: { mountGraphQL?: boolean }) {
    const app = express();
    app.set("trust proxy", 1);

    // Correlation IDs & Structured Request Logging
    app.use((req, res, next) => {
        const correlationId = req.get("x-request-id") || randomUUID();
        res.locals.correlationId = correlationId;
        res.setHeader("X-Request-Id", correlationId);
        next();
    });

    app.use(
        pinoHttp({
            logger,
            genReqId: (_req, res) => String(res.locals.correlationId ?? randomUUID()),
            autoLogging: {
                ignore: req => req.url === "/api/health/live" || req.url === "/metrics"
            }
        })
    );

    // Prometheus HTTP request metrics
    app.use((req, res, next) => {
        const start = process.hrtime.bigint();
        res.on("finish", () => {
            const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
            const route = req.route?.path
                ? `${req.baseUrl}${req.route.path}`
                : req.path;
            const labels = {
                method: req.method,
                route,
                status_code: String(res.statusCode)
            };
            httpRequestsTotal.inc(labels);
            httpRequestDurationSeconds.observe(labels, elapsedSec);
        });
        next();
    });

    // Security Headers & CORS
    app.use(
        helmet({
            contentSecurityPolicy: false // Swagger UI & API compatibility
        })
    );

    app.use(
        cors({
            origin: (origin, callback) => {
                if (!origin || env.corsOrigins.includes(origin)) {
                    callback(null, true);
                } else {
                    callback(new Error("Origin not allowed by CORS"));
                }
            },
            credentials: true
        })
    );

    app.use(express.json({ limit: "2mb" }));
    app.use(cookieParser());

    // Request timeout guard (exclude long-lived SSE streams)
    app.use((req, res, next) => {
        if (!req.path.endsWith("/stream")) {
            req.setTimeout(130000);
        }
        next();
    });

    // Global API rate limiter
    const apiLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: 300,
        standardHeaders: true,
        legacyHeaders: false,
        skip: req =>
            req.path === "/api/health/live" ||
            req.path === "/api/health/ready" ||
            req.path === "/metrics" ||
            req.path.endsWith("/stream")
    });
    app.use("/api", apiLimiter);

    // Root API Info
    app.get("/", (_req, res) => {
        res.json({
            application: "NexusFlow",
            version: "2.0.0",
            docs: "/api/docs",
            graphql: "/graphql",
            health: "/api/health"
        });
    });

    // Health Endpoints
    app.get("/api/health/live", (_req, res) => {
        res.json({
            status: "alive",
            uptimeSeconds: Math.round(process.uptime())
        });
    });

    const checkReadiness = async () => {
        let dbHealthy = false;
        let redisHealthy = false;

        try {
            await prisma.$queryRaw`SELECT 1`;
            dbHealthy = true;
        } catch {
            dbHealthy = false;
        }

        const redis = createRedisClient({ maxRetriesPerRequest: 1 });
        try {
            const pong = await Promise.race([
                redis.ping(),
                new Promise<string>((_, reject) => setTimeout(() => reject(new Error("Redis timeout")), 1500))
            ]);
            redisHealthy = pong === "PONG";
        } catch {
            redisHealthy = false;
        } finally {
            await redis.quit().catch(() => undefined);
        }

        return { dbHealthy, redisHealthy };
    };

    app.get("/api/health/ready", async (_req, res) => {
        const { dbHealthy, redisHealthy } = await checkReadiness();
        const ready = dbHealthy && redisHealthy;
        res.status(ready ? 200 : 503).json({
            status: ready ? "ready" : "degraded",
            database: dbHealthy ? "connected" : "disconnected",
            redis: redisHealthy ? "connected" : "disconnected"
        });
    });

    app.get("/api/health", async (_req, res) => {
        const { dbHealthy, redisHealthy } = await checkReadiness();
        const healthy = dbHealthy && redisHealthy;
        res.status(healthy ? 200 : 503).json({
            status: healthy ? "healthy" : "degraded",
            database: dbHealthy ? "connected" : "disconnected",
            redis: redisHealthy ? "connected" : "disconnected"
        });
    });

    // Prometheus Metrics Endpoint
    app.get("/metrics", async (req, res) => {
        if (env.METRICS_TOKEN) {
            const auth = req.headers.authorization;
            if (auth !== `Bearer ${env.METRICS_TOKEN}`) {
                return res.status(401).json({ error: "Unauthorized metrics access" });
            }
        }
        res.set("Content-Type", metricsRegistry.contentType);
        res.end(await metricsRegistry.metrics());
    });

    // OpenAPI / Swagger Docs
    mountOpenApiDocs(app);

    // Authentication & Admin & Platform Routes
    app.use("/api/auth/google", googleRouter);
    app.use("/api/auth", authRouter);
    app.use("/api/admin", adminRouter);
    app.use("/api/executions", executionsRouter);
    app.use("/api/templates", templatesRouter);
    app.use("/api/workers", workersRouter);

    // Protect workflow APIs
    app.use("/api/workflows", authenticate);
    app.use("/api/workflows", graphRouter);

    // GET - Read workflows (supports search, filter, sort, optional pagination)
    app.get("/api/workflows", async (req, res) => {
        const ownerId = res.locals.userId as number;
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        const statusFilter =
            req.query.status === "active" || req.query.status === "inactive"
                ? req.query.status
                : undefined;
        const sortBy =
            req.query.sortBy === "name" || req.query.sortBy === "updatedAt" || req.query.sortBy === "status"
                ? req.query.sortBy
                : "createdAt";
        const sortDir = req.query.sortDir === "asc" ? "asc" : "desc";

        const where: Prisma.WorkflowWhereInput = {
            ownerId,
            ...(statusFilter ? { status: statusFilter } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search, mode: "insensitive" } },
                        { description: { contains: search, mode: "insensitive" } }
                    ]
                }
                : {})
        };

        if (req.query.paginated === "true") {
            const page = Math.max(1, Number(req.query.page ?? 1) || 1);
            const pageSize = Math.max(1, Math.min(Number(req.query.pageSize ?? 20) || 20, 100));
            const [total, items] = await Promise.all([
                prisma.workflow.count({ where }),
                prisma.workflow.findMany({
                    where,
                    orderBy: { [sortBy]: sortDir },
                    skip: (page - 1) * pageSize,
                    take: pageSize
                })
            ]);
            return res.json({ items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
        }

        const workflows = await prisma.workflow.findMany({
            where,
            orderBy: { [sortBy]: sortDir }
        });

        res.json(workflows);
    });

    // POST - Create workflow
    app.post("/api/workflows", async (req, res) => {
        const { name, description } = req.body ?? {};

        if (typeof name !== "string" || !name.trim() || name.trim().length > 200) {
            return res.status(400).json({ error: "Workflow name is required (1-200 chars)" });
        }

        if (description !== undefined && description !== null && typeof description !== "string") {
            return res.status(400).json({ error: "Invalid description" });
        }

        const workflow = await prisma.workflow.create({
            data: {
                name: name.trim(),
                description: description ?? null,
                ownerId: res.locals.userId
            }
        });

        await recordAuditLog({
            userId: res.locals.userId,
            action: "WORKFLOW_CREATED",
            resourceType: "workflow",
            resourceId: workflow.id,
            ipAddress: req.ip,
            correlationId: res.locals.correlationId
        });

        res.status(201).json(workflow);
    });

    // PUT - Update workflow
    app.put("/api/workflows/:id", async (req, res) => {
        const id = Number(req.params.id);
        const { name, status, description, settings } = req.body ?? {};

        if (
            !Number.isInteger(id) ||
            id <= 0 ||
            typeof name !== "string" ||
            !name.trim() ||
            name.trim().length > 200 ||
            (status !== "active" && status !== "inactive")
        ) {
            return res.status(400).json({ error: "Invalid workflow data" });
        }

        const existing = await prisma.workflow.findFirst({
            where: { id, ownerId: res.locals.userId }
        });
        if (!existing) {
            return res.status(404).json({ error: "Workflow not found" });
        }

        const workflow = await prisma.workflow.update({
            where: { id },
            data: {
                name: name.trim(),
                status,
                ...(description !== undefined ? { description } : {}),
                ...(settings !== undefined ? { settings: settings as Prisma.InputJsonValue } : {})
            }
        });

        res.json(workflow);
    });

    // DELETE - Delete workflow
    app.delete("/api/workflows/:id", async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: "Invalid workflow ID" });
        }

        const deleted = await prisma.workflow.deleteMany({
            where: { id, ownerId: res.locals.userId }
        });
        if (deleted.count === 0) {
            return res.status(404).json({ error: "Workflow not found" });
        }

        await recordAuditLog({
            userId: res.locals.userId,
            action: "WORKFLOW_DELETED",
            resourceType: "workflow",
            resourceId: id,
            ipAddress: req.ip,
            correlationId: res.locals.correlationId
        });

        res.json({ message: "Workflow deleted successfully" });
    });

    if (options?.mountGraphQL !== false) {
        await mountGraphQL(app);
    }

    // Centralized Error Handler
    app.use((
        error: unknown,
        _req: express.Request,
        res: express.Response,
        next: express.NextFunction
    ) => {
        if (res.headersSent) {
            return next(error);
        }

        const prismaCode =
            typeof error === "object" && error !== null && "code" in error
                ? (error as { code?: unknown }).code
                : undefined;

        if (prismaCode === "P2002") {
            return res.status(409).json({ error: "Record already exists" });
        }

        if (prismaCode === "P2025") {
            return res.status(404).json({ error: "Record not found" });
        }

        if (error instanceof Error && error.message === "Origin not allowed by CORS") {
            return res.status(403).json({ error: error.message });
        }

        logger.error({ err: error, correlationId: res.locals.correlationId }, "Unhandled API error");
        res.status(500).json({ error: "Internal server error" });
    });

    return app;
}
