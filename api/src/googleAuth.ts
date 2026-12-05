import { Router } from "express";
import type { CookieOptions } from "express";
import { OAuth2Client } from "google-auth-library";
import { randomBytes, createHash } from "node:crypto";
import { env } from "./config/env.js";
import { prisma } from "./database.js";
import { createSession, destroySession } from "./session.js";
import { recordAuditLog } from "./services/auditService.js";
import { logger } from "./logging/logger.js";

export const googleRouter = Router();

const CLIENT_ID = env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI = env.GOOGLE_REDIRECT_URI;
const FRONTEND_URL = env.FRONTEND_URL;

const googleClient = new OAuth2Client(
    CLIENT_ID,
    CLIENT_SECRET,
    REDIRECT_URI
);

const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/api/auth/google"
};

googleRouter.get("/", (_req, res) => {
    if (!CLIENT_ID || !CLIENT_SECRET || !REDIRECT_URI) {
        return res.status(503).send("Google authentication is not configured");
    }

    const state = randomBytes(32).toString("hex");
    const nonce = randomBytes(32).toString("hex");
    const verifier = randomBytes(32).toString("hex");

    const challenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");

    res.cookie("googleOAuth", `${state}.${nonce}.${verifier}`, {
        ...cookieOptions,
        maxAge: 10 * 60 * 1000
    });

    const params = new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: "code",
        scope: "openid email profile",
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "select_account"
    });

    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

googleRouter.get("/callback", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");

    const saved = req.cookies?.googleOAuth;
    res.clearCookie("googleOAuth", cookieOptions);

    if (typeof saved !== "string") {
        return res.status(400).send("OAuth session expired");
    }

    const [state, nonce, verifier] = saved.split(".");
    const code = req.query.code;

    if (
        !state || !nonce || !verifier ||
        req.query.state !== state ||
        typeof code !== "string"
    ) {
        return res.status(400).send("Invalid OAuth request");
    }

    try {
        const { tokens } = await googleClient.getToken({
            code,
            codeVerifier: verifier,
            redirect_uri: REDIRECT_URI
        });

        if (!tokens.id_token) {
            return res.status(401).send("Missing ID token");
        }

        const ticket = await googleClient.verifyIdToken({
            idToken: tokens.id_token,
            audience: CLIENT_ID
        });

        const payload = ticket.getPayload();

        if (
            !payload ||
            !payload.sub ||
            !payload.email ||
            !payload.email_verified ||
            !("nonce" in payload) ||
            payload.nonce !== nonce
        ) {
            return res.status(401).send("Google identity verification failed");
        }

        const email = payload.email.trim().toLowerCase();

        let user = await prisma.user.findUnique({
            where: { googleId: payload.sub }
        });

        if (!user) {
            const existing = await prisma.user.findUnique({
                where: { email }
            });

            if (existing) {
                return res.status(409).send(
                    "Account already exists. Use password login."
                );
            }

            user = await prisma.user.create({
                data: {
                    email,
                    name: payload.name ?? null,
                    googleId: payload.sub,
                    role: "MEMBER"
                }
            });
        }

        await destroySession(req.cookies?.refreshToken, res);
        await createSession(user.id, res, {
            userAgent: req.get("user-agent"),
            ipAddress: req.ip
        });

        await recordAuditLog({
            userId: user.id,
            action: "AUTH_GOOGLE_LOGIN",
            resourceType: "user",
            resourceId: user.id,
            ipAddress: req.ip
        });

        res.redirect(FRONTEND_URL);
    } catch {
        logger.error("Google authentication failed");
        res.status(500).send("Google authentication failed. Please retry.");
    }
});
