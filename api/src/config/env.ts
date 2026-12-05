import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    REDIS_HOST: z.string().min(1).default("127.0.0.1"),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
    REDIS_PASSWORD: z.string().optional().default(""),
    JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
    FRONTEND_URL: z.string().url().default("http://localhost:5173"),
    CORS_ORIGINS: z.string().optional().default(""),
    GOOGLE_CLIENT_ID: z.string().optional().default(""),
    GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
    GOOGLE_REDIRECT_URI: z.string().optional().default(""),
    SMTP_HOST: z.string().optional().default(""),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_USER: z.string().optional().default(""),
    SMTP_PASS: z.string().optional().default(""),
    SMTP_FROM: z.string().optional().default("noreply@nexusflow.local"),
    METRICS_TOKEN: z.string().optional().default(""),
    WORKFLOW_EXECUTION_MODE: z.enum(["simulation", "real"]).default("simulation"),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    TASK_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(6),
    HTTP_ALLOWLIST_HOSTS: z.string().optional().default(""),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(60000).default(2000),
    HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
    STALE_WORKER_THRESHOLD_MS: z.coerce.number().int().min(5000).max(300000).default(25000),
    ALLOW_FAULT_INJECTION: z.enum(["true", "false"]).default("false"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info")
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
    const formatted = parsed.error.issues
        .map(issue => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
    throw new Error(`Invalid environment configuration: ${formatted}`);
}

export const env = {
    ...parsed.data,
    corsOrigins: Array.from(
        new Set(
            [
                parsed.data.FRONTEND_URL,
                ...parsed.data.CORS_ORIGINS.split(",")
                    .map(origin => origin.trim())
                    .filter(Boolean)
            ]
        )
    ),
    httpAllowlistHosts: parsed.data.HTTP_ALLOWLIST_HOSTS.split(",")
        .map(host => host.trim().toLowerCase())
        .filter(Boolean),
    allowFaultInjection:
        parsed.data.ALLOW_FAULT_INJECTION === "true" || parsed.data.NODE_ENV === "test"
};
