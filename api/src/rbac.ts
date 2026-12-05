import type { Request, Response, NextFunction } from "express";
import { prisma } from "./database.js";

export function requireRole(...roles: string[]) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const user = await prisma.user.findUnique({
            where: {
                id: res.locals.userId
            },
            select: {
                role: true
            }
        });

        if (!user) {
            return res.status(401).json({
                error: "User not found"
            });
        }

        res.locals.userRole = user.role;

        if (!roles.includes(user.role)) {
            return res.status(403).json({
                error: "Access denied"
            });
        }

        next();
    };
}
