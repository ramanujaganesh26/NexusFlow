import pino from "pino";
import { env } from "../config/env.js";

export const logger = pino({
    level: env.LOG_LEVEL,
    base: {
        service: "nexusflow-api",
        pid: process.pid
    },
    redact: {
        paths: [
            "req.headers.authorization",
            "req.headers.cookie",
            "res.headers['set-cookie']",
            "*.password",
            "*.passwordHash",
            "*.token",
            "*.refreshToken",
            "*.secret",
            "*.apiKey",
            "*.smtpPass"
        ],
        censor: "[REDACTED]"
    },
    timestamp: pino.stdTimeFunctions.isoTime
});

export function createChildLogger(bindings: Record<string, unknown>) {
    return logger.child(bindings);
}
