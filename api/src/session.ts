import { randomBytes, createHash } from "node:crypto";
import type { Response, CookieOptions } from "express";
import { env } from "./config/env.js";
import { prisma } from "./database.js";

const SESSION_DURATION = 7 * 24 * 60 * 60 * 1000;

const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/auth"
};

function hashToken(token: string) {
    return createHash("sha256").update(token).digest("hex");
}

function generateToken() {
    return randomBytes(32).toString("hex");
}

export async function createSession(
    userId: number,
    res: Response,
    meta?: { userAgent?: string; ipAddress?: string }
) {
    const token = generateToken();

    await prisma.session.create({
        data: {
            userId,
            tokenHash: hashToken(token),
            userAgent: meta?.userAgent?.slice(0, 250),
            ipAddress: meta?.ipAddress?.slice(0, 64),
            expiresAt: new Date(Date.now() + SESSION_DURATION)
        }
    });

    res.cookie("refreshToken", token, {
        ...cookieOptions,
        maxAge: SESSION_DURATION
    });
}

export async function refreshSession(
    token: string,
    res: Response
) {
    const oldHash = hashToken(token);
    const newToken = generateToken();

    const session = await prisma.$transaction(async tx => {
        const existing = await tx.session.findUnique({
            where: { tokenHash: oldHash },
            include: { user: true }
        });

        if (!existing || existing.expiresAt <= new Date()) {
            return null;
        }

        const updated = await tx.session.updateMany({
            where: {
                id: existing.id,
                tokenHash: oldHash,
                expiresAt: { gt: new Date() }
            },
            data: {
                tokenHash: hashToken(newToken),
                lastUsedAt: new Date()
            }
        });

        return updated.count === 1 ? existing : null;
    });

    if (!session) return null;

    res.cookie("refreshToken", newToken, {
        ...cookieOptions,
        maxAge: Math.max(0, session.expiresAt.getTime() - Date.now())
    });

    return {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        role: session.user.role
    };
}

export async function destroySession(
    token: string | undefined,
    res: Response
) {
    if (token) {
        await prisma.session.deleteMany({
            where: {
                tokenHash: hashToken(token)
            }
        });
    }

    res.clearCookie("refreshToken", cookieOptions);
}
