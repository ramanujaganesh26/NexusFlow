import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "./config/env.js";
import { prisma } from "./database.js";
import { createSession, refreshSession, destroySession } from "./session.js";
import { recordAuditLog } from "./services/auditService.js";
import type { Prisma } from "./generated/prisma/client.js";

const SECRET = env.JWT_SECRET;
export const authRouter = Router();

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many authentication attempts" }
});

// Origin validation for cookie-mutating POST routes
authRouter.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "POST") {
        const origin = req.get("origin");
        if (origin && !env.corsOrigins.includes(origin)) {
            return res.status(403).json({
                error: "Invalid request origin"
            });
        }
        // In browser requests, Origin is always present on cross-origin POST;
        // if absent (e.g. non-browser integration test), require explicit same-site or no cookie abuse
        if (!origin && env.NODE_ENV === "production" && req.cookies?.refreshToken) {
            return res.status(403).json({
                error: "Origin header required"
            });
        }
    }
    next();
});

function deriveKey(password: string, salt: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(
            password,
            salt,
            64,
            { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
            (error, key) => {
                if (error) reject(error);
                else resolve(key);
            }
        );
    });
}

export async function hashPassword(password: string) {
    const salt = randomBytes(16).toString("hex");
    const key = await deriveKey(password, salt);
    return `${salt}:${key.toString("hex")}`;
}

export async function verifyPassword(password: string, hash: string) {
    const [salt, storedKey] = hash.split(":");
    if (!salt || !storedKey) return false;
    const key = await deriveKey(password, salt);
    const stored = Buffer.from(storedKey, "hex");
    return key.length === stored.length && timingSafeEqual(key, stored);
}

export function createToken(userId: number, role = "MEMBER") {
    return jwt.sign({ role }, SECRET, {
        subject: String(userId),
        algorithm: "HS256",
        expiresIn: "15m"
    });
}

export function createSseTicket(userId: number, executionId: string) {
    return jwt.sign({ purpose: "sse", executionId }, SECRET, {
        subject: String(userId),
        algorithm: "HS256",
        expiresIn: "60s"
    });
}

export function verifySseTicket(ticket: string, executionId: string): number | null {
    try {
        const payload = jwt.verify(ticket, SECRET, { algorithms: ["HS256"] });
        if (typeof payload === "string") return null;
        if (payload.purpose !== "sse" || payload.executionId !== executionId) return null;
        const userId = Number(payload.sub);
        return Number.isInteger(userId) && userId > 0 ? userId : null;
    } catch {
        return null;
    }
}

// REGISTER
authRouter.post("/register", authLimiter, async (req, res) => {
    const { email, password, name } = req.body ?? {};

    if (
        typeof email !== "string" ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        email.length > 254 ||
        typeof password !== "string" ||
        password.length < 12 ||
        password.length > 128
    ) {
        return res.status(400).json({
            error: "Valid email and 12-128 character password required"
        });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const existing = await prisma.user.findUnique({
        where: { email: normalizedEmail }
    });

    if (existing) {
        return res.status(409).json({
            error: "Account already exists"
        });
    }

    const user = await prisma.user.create({
        data: {
            email: normalizedEmail,
            name: typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : null,
            passwordHash: await hashPassword(password)
        }
    });

    await destroySession(req.cookies?.refreshToken, res);
    await createSession(user.id, res, {
        userAgent: req.get("user-agent"),
        ipAddress: req.ip
    });

    await recordAuditLog({
        userId: user.id,
        action: "AUTH_REGISTER",
        resourceType: "user",
        resourceId: user.id,
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.status(201).json({
        token: createToken(user.id, user.role),
        user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role
        }
    });
});

// LOGIN
authRouter.post("/login", authLimiter, async (req, res) => {
    const { email, password } = req.body ?? {};

    if (
        typeof email !== "string" ||
        typeof password !== "string" ||
        password.length > 128
    ) {
        return res.status(400).json({
            error: "Invalid credentials"
        });
    }

    const user = await prisma.user.findUnique({
        where: { email: email.trim().toLowerCase() }
    });

    if (!user || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
        return res.status(401).json({
            error: "Invalid email or password"
        });
    }

    await destroySession(req.cookies?.refreshToken, res);
    await createSession(user.id, res, {
        userAgent: req.get("user-agent"),
        ipAddress: req.ip
    });

    await recordAuditLog({
        userId: user.id,
        action: "AUTH_LOGIN",
        resourceType: "user",
        resourceId: user.id,
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json({
        token: createToken(user.id, user.role),
        user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role
        }
    });
});

// REFRESH TOKEN
authRouter.post("/refresh", async (req, res) => {
    const token = req.cookies?.refreshToken;
    if (typeof token !== "string") {
        return res.status(401).json({ error: "Session not found" });
    }

    const user = await refreshSession(token, res);
    if (!user) {
        return res.status(401).json({ error: "Session expired" });
    }

    res.json({
        token: createToken(user.id, user.role),
        user
    });
});

// LOGOUT
authRouter.post("/logout", async (req, res) => {
    await destroySession(req.cookies?.refreshToken, res);
    res.json({ message: "Logged out successfully" });
});

// JWT AUTHENTICATION MIDDLEWARE
export function authenticate(
    req: Request,
    res: Response,
    next: NextFunction
) {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith("Bearer ")) {
        return res.status(401).json({ error: "Authentication required" });
    }

    try {
        const payload = jwt.verify(authorization.slice(7), SECRET, {
            algorithms: ["HS256"]
        });

        if (typeof payload === "string" || payload.purpose === "sse") {
            throw new Error("Invalid token");
        }

        const userId = Number(payload.sub);
        if (!Number.isInteger(userId) || userId <= 0) {
            throw new Error("Invalid user");
        }

        res.locals.userId = userId;
        res.locals.tokenRole = typeof payload.role === "string" ? payload.role : "MEMBER";
        next();
    } catch {
        res.status(401).json({ error: "Invalid or expired token" });
    }
}

// USER PROFILE & SETTINGS ROUTES
authRouter.get("/me", authenticate, async (_req, res) => {
    const user = await prisma.user.findUnique({
        where: { id: res.locals.userId },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            googleId: true,
            passwordHash: true,
            notificationPrefs: true,
            executionDefaults: true,
            createdAt: true
        }
    });

    if (!user) {
        return res.status(404).json({ error: "User not found" });
    }

    res.json({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        hasPassword: Boolean(user.passwordHash),
        hasGoogleAuth: Boolean(user.googleId),
        notificationPrefs: user.notificationPrefs ?? {
            emailOnFailure: true,
            emailOnSuccess: false,
            realtimeToast: true
        },
        executionDefaults: user.executionDefaults ?? {
            executionMode: "simulation",
            maxAttempts: 3,
            timeoutMs: 300000
        },
        createdAt: user.createdAt
    });
});

const profileUpdateSchema = z.object({
    name: z.string().trim().max(100).nullable().optional(),
    notificationPrefs: z.object({
        emailOnFailure: z.boolean().optional(),
        emailOnSuccess: z.boolean().optional(),
        realtimeToast: z.boolean().optional()
    }).optional(),
    executionDefaults: z.object({
        executionMode: z.enum(["simulation", "real"]).optional(),
        maxAttempts: z.number().int().min(1).max(10).optional(),
        timeoutMs: z.number().int().min(5000).max(3600000).optional()
    }).optional()
});

authRouter.put("/profile", authenticate, async (req, res) => {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: "Invalid profile settings" });
    }

    const updated = await prisma.user.update({
        where: { id: res.locals.userId },
        data: {
            ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
            ...(parsed.data.notificationPrefs !== undefined
                ? { notificationPrefs: parsed.data.notificationPrefs as Prisma.InputJsonValue }
                : {}),
            ...(parsed.data.executionDefaults !== undefined
                ? { executionDefaults: parsed.data.executionDefaults as Prisma.InputJsonValue }
                : {})
        },
        select: {
            id: true,
            email: true,
            name: true,
            role: true,
            notificationPrefs: true,
            executionDefaults: true
        }
    });

    await recordAuditLog({
        userId: res.locals.userId,
        action: "USER_PROFILE_UPDATED",
        resourceType: "user",
        resourceId: res.locals.userId,
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json(updated);
});

authRouter.put("/password", authenticate, async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (
        typeof newPassword !== "string" ||
        newPassword.length < 12 ||
        newPassword.length > 128
    ) {
        return res.status(400).json({ error: "New password must be 12-128 characters" });
    }

    const user = await prisma.user.findUnique({ where: { id: res.locals.userId } });
    if (!user) return res.status(404).json({ error: "User not found" });

    if (user.passwordHash) {
        if (typeof currentPassword !== "string" || !(await verifyPassword(currentPassword, user.passwordHash))) {
            return res.status(401).json({ error: "Current password is incorrect" });
        }
    }

    await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(newPassword) }
    });

    await recordAuditLog({
        userId: user.id,
        action: "USER_PASSWORD_CHANGED",
        resourceType: "user",
        resourceId: user.id,
        ipAddress: req.ip,
        correlationId: res.locals.correlationId
    });

    res.json({ message: "Password updated successfully" });
});

authRouter.get("/sessions", authenticate, async (_req, res) => {
    const sessions = await prisma.session.findMany({
        where: {
            userId: res.locals.userId,
            expiresAt: { gt: new Date() }
        },
        orderBy: { lastUsedAt: "desc" },
        select: {
            id: true,
            userAgent: true,
            ipAddress: true,
            expiresAt: true,
            lastUsedAt: true,
            createdAt: true
        }
    });

    res.json(sessions);
});

authRouter.delete("/sessions/:sessionId", authenticate, async (req, res) => {
    const sessionId = Number(req.params.sessionId);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
        return res.status(400).json({ error: "Invalid session ID" });
    }

    const deleted = await prisma.session.deleteMany({
        where: { id: sessionId, userId: res.locals.userId }
    });

    if (deleted.count === 0) {
        return res.status(404).json({ error: "Session not found" });
    }

    res.json({ message: "Session revoked" });
});
