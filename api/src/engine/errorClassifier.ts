import type { ErrorCategory } from "./types.js";

export class PermanentTaskError extends Error {
    readonly category: ErrorCategory = "PERMANENT";
    constructor(message: string) {
        super(message);
        this.name = "PermanentTaskError";
    }
}

export class TransientTaskError extends Error {
    readonly category: ErrorCategory = "TRANSIENT";
    constructor(message: string) {
        super(message);
        this.name = "TransientTaskError";
    }
}

export class TimeoutTaskError extends Error {
    readonly category: ErrorCategory = "TIMEOUT";
    constructor(message: string) {
        super(message);
        this.name = "TimeoutTaskError";
    }
}

export class CancelledTaskError extends Error {
    readonly category: ErrorCategory = "CANCELLED";
    constructor(message = "Workflow execution cancelled") {
        super(message);
        this.name = "CancelledTaskError";
    }
}

export function classifyError(error: unknown): ErrorCategory {
    if (error instanceof PermanentTaskError) return "PERMANENT";
    if (error instanceof TransientTaskError) return "TRANSIENT";
    if (error instanceof TimeoutTaskError) return "TIMEOUT";
    if (error instanceof CancelledTaskError) return "CANCELLED";

    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();

    if (message.includes("cancelled") || message.includes("aborted")) {
        return "CANCELLED";
    }
    if (message.includes("timeout") || message.includes("timed out") || message.includes("etimedout")) {
        return "TIMEOUT";
    }
    if (
        message.includes("ssrf") ||
        message.includes("disallowed") ||
        message.includes("validation failed") ||
        message.includes("invalid") ||
        message.includes("unauthorized") ||
        message.includes("forbidden") ||
        message.includes("missing required") ||
        message.includes("http 4")
    ) {
        return "PERMANENT";
    }
    if (
        message.includes("econnrefused") ||
        message.includes("econnreset") ||
        message.includes("enotfound") ||
        message.includes("eai_again") ||
        message.includes("temporary") ||
        message.includes("http 5") ||
        message.includes("http 429") ||
        message.includes("rate limit")
    ) {
        return "TRANSIENT";
    }
    if (message.includes("lost execution ownership") || message.includes("already claimed")) {
        return "SYSTEM";
    }

    return "TRANSIENT";
}

export function isRetryableCategory(category: ErrorCategory): boolean {
    return category === "TRANSIENT" || category === "TIMEOUT";
}
