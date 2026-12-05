import { createContext, useContext } from "react";
import type { AuthUser } from "../services/workflowApi";

export interface AuthContextValue {
    user: AuthUser;
    logout: () => Promise<void>;
    loggingOut: boolean;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
    const ctx = useContext(AuthContext);
    if (!ctx) {
        throw new Error("useAuth must be used inside AuthGate");
    }
    return ctx;
}
