import { prisma } from "../database.js";
import { redactSensitive } from "../utils/redact.js";
import type { Prisma } from "../generated/prisma/client.js";

export async function recordAuditLog(input: {
    userId?: number | null;
    action: string;
    resourceType: string;
    resourceId?: string | number | null;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
    correlationId?: string | null;
}) {
    try {
        await prisma.auditLog.create({
            data: {
                userId: input.userId ?? null,
                action: input.action,
                resourceType: input.resourceType,
                resourceId: input.resourceId != null ? String(input.resourceId) : null,
                details: input.details
                    ? (redactSensitive(input.details) as Prisma.InputJsonValue)
                    : undefined,
                ipAddress: input.ipAddress ?? null,
                correlationId: input.correlationId ?? null
            }
        });
    } catch {
        // Non-blocking audit logging
    }
}
