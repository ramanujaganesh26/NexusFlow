import axios from "axios";
import type { InternalAxiosRequestConfig } from "axios";

export const API_ORIGIN =
    import.meta.env.VITE_API_URL !== undefined
        ? import.meta.env.VITE_API_URL.replace(/\/$/, "")
        : "http://localhost:5000";

export type UserRole = "MEMBER" | "ADMIN";
export type ExecutionMode = "simulation" | "real";

export interface AuthUser {
    id: number;
    email: string;
    name?: string | null;
    role: UserRole;
}

export interface AuthResult {
    token: string;
    user: AuthUser;
}

export interface UserProfile extends AuthUser {
    hasPassword: boolean;
    hasGoogleAuth: boolean;
    notificationPrefs: {
        emailOnFailure: boolean;
        emailOnSuccess: boolean;
        realtimeToast: boolean;
    };
    executionDefaults: {
        executionMode: ExecutionMode;
        maxAttempts: number;
        timeoutMs: number;
    };
    createdAt: string;
}

export interface SessionInfo {
    id: number;
    userAgent: string | null;
    ipAddress: string | null;
    expiresAt: string;
    lastUsedAt: string;
    createdAt: string;
}

export interface WorkflowData {
    id: number;
    name: string;
    description?: string | null;
    status: "active" | "inactive";
    currentVersion?: number;
    createdAt?: string;
    updatedAt?: string;
    settings?: Record<string, unknown> | null;
}

export type WorkflowNodeType =
    | "manual_trigger"
    | "scheduled_trigger"
    | "webhook_trigger"
    | "data_transform"
    | "json_parser"
    | "input_validation"
    | "conditional_branch"
    | "variable_assignment"
    | "merge_data"
    | "http_request"
    | "delay_timer"
    | "postgres_query"
    | "email_notification"
    | "logging"
    | "workflow_completion";

export interface NodeTypeDefinition {
    type: WorkflowNodeType;
    label: string;
    category: "trigger" | "processing" | "action";
    description: string;
    defaultConfig: Record<string, unknown>;
}

export interface WorkflowTemplateRecord {
    id: number;
    slug: string;
    name: string;
    description: string;
    category: string;
    graph: {
        nodes: Array<Record<string, unknown>>;
        edges: Array<Record<string, unknown>>;
    };
}

export interface WorkflowVersionRecord {
    id: number;
    workflowId: number;
    version: number;
    changelog: string | null;
    createdAt: string;
    graph: {
        nodes: Array<Record<string, unknown>>;
        edges: Array<Record<string, unknown>>;
    };
}

export interface WorkflowScheduleRecord {
    id: number;
    workflowId: number;
    cronExpression: string;
    timezone: string;
    enabled: boolean;
    lastRunAt: string | null;
    createdAt: string;
}

export const api = axios.create({
    baseURL: `${API_ORIGIN}/api`,
    timeout: 15000,
    withCredentials: true
});

let accessToken: string | null = null;
let pendingRefresh: Promise<AuthResult> | null = null;
let closingSession = false;

export function getAccessToken(): string | null {
    return accessToken;
}

export function setAccessToken(token: string | null) {
    accessToken = token;

    if (token) {
        api.defaults.headers.common.Authorization = `Bearer ${token}`;
    } else {
        delete api.defaults.headers.common.Authorization;
    }
}

export function refreshAccessToken(): Promise<AuthResult> {
    if (closingSession) {
        return Promise.reject(new Error("Session closing"));
    }

    if (!pendingRefresh) {
        pendingRefresh = api
            .post<AuthResult>("/auth/refresh")
            .then(response => {
                setAccessToken(response.data.token);
                return response.data;
            })
            .finally(() => {
                pendingRefresh = null;
            });
    }

    return pendingRefresh;
}

api.interceptors.response.use(
    response => response,
    async error => {
        const config = error.config as
            | (InternalAxiosRequestConfig & { _retry?: boolean })
            | undefined;

        if (
            error.response?.status !== 401 ||
            !config ||
            config._retry ||
            config.url?.startsWith("/auth/") ||
            !accessToken ||
            closingSession
        ) {
            return Promise.reject(error);
        }

        config._retry = true;

        try {
            if (config.headers.get("Authorization") === `Bearer ${accessToken}`) {
                await refreshAccessToken();
            }

            if (!accessToken || closingSession) {
                return Promise.reject(error);
            }

            config.headers.set("Authorization", `Bearer ${accessToken}`);
            return api(config);
        } catch (refreshError) {
            if (
                axios.isAxiosError(refreshError) &&
                refreshError.response?.status === 401
            ) {
                setAccessToken(null);
                window.dispatchEvent(new Event("nexusflow:logout"));
            }
            return Promise.reject(refreshError);
        }
    }
);

export async function signOut() {
    closingSession = true;
    try {
        if (pendingRefresh) {
            await pendingRefresh.catch(() => undefined);
        }
        await api.post("/auth/logout");
        setAccessToken(null);
    } finally {
        closingSession = false;
    }
}

export const authApi = {
    me: async (): Promise<UserProfile> => {
        const res = await api.get("/auth/me");
        return res.data;
    },
    updateProfile: async (payload: {
        name?: string | null;
        notificationPrefs?: UserProfile["notificationPrefs"];
        executionDefaults?: UserProfile["executionDefaults"];
    }) => {
        const res = await api.put("/auth/profile", payload);
        return res.data;
    },
    changePassword: async (currentPassword: string, newPassword: string) => {
        const res = await api.put("/auth/password", { currentPassword, newPassword });
        return res.data;
    },
    listSessions: async (): Promise<SessionInfo[]> => {
        const res = await api.get("/auth/sessions");
        return res.data;
    },
    revokeSession: async (sessionId: number) => {
        await api.delete(`/auth/sessions/${sessionId}`);
    }
};

export const workflowApi = {
    getAll: async (params?: {
        search?: string;
        status?: string;
        sortBy?: string;
        sortDir?: string;
    }): Promise<WorkflowData[]> => {
        const response = await api.get("/workflows", { params });
        return response.data;
    },

    create: async (name: string, description: string): Promise<WorkflowData> => {
        const response = await api.post("/workflows", { name, description });
        return response.data;
    },

    update: async (
        id: number,
        name: string,
        status: WorkflowData["status"],
        description?: string | null
    ): Promise<WorkflowData> => {
        const response = await api.put(`/workflows/${id}`, {
            name,
            status,
            ...(description !== undefined ? { description } : {})
        });
        return response.data;
    },

    delete: async (id: number) => {
        await api.delete(`/workflows/${id}`);
    },

    duplicate: async (id: number): Promise<WorkflowData> => {
        const res = await api.post(`/workflows/${id}/duplicate`);
        return res.data;
    },

    exportJson: async (id: number) => {
        const res = await api.get(`/workflows/${id}/export`);
        return res.data;
    },

    importJson: async (bundle: {
        name: string;
        description?: string | null;
        graph: { nodes: unknown[]; edges: unknown[] };
    }): Promise<WorkflowData> => {
        const res = await api.post("/workflows/import", bundle);
        return res.data;
    },

    getNodeTypes: async (): Promise<NodeTypeDefinition[]> => {
        const res = await api.get("/workflows/node-types");
        return res.data;
    },

    getVersions: async (id: number): Promise<WorkflowVersionRecord[]> => {
        const res = await api.get(`/workflows/${id}/versions`);
        return res.data;
    },

    restoreVersion: async (id: number, version: number) => {
        const res = await api.post(`/workflows/${id}/versions/${version}/restore`);
        return res.data;
    },

    getSchedules: async (id: number): Promise<WorkflowScheduleRecord[]> => {
        const res = await api.get(`/workflows/${id}/schedules`);
        return res.data;
    },

    createSchedule: async (id: number, cronExpression: string, timezone = "UTC") => {
        const res = await api.post(`/workflows/${id}/schedules`, { cronExpression, timezone });
        return res.data;
    },

    deleteSchedule: async (id: number, scheduleId: number) => {
        await api.delete(`/workflows/${id}/schedules/${scheduleId}`);
    },

    listTemplates: async (): Promise<WorkflowTemplateRecord[]> => {
        const res = await api.get("/templates");
        return res.data;
    },

    instantiateTemplate: async (slug: string, name?: string): Promise<WorkflowData> => {
        const res = await api.post(`/templates/${slug}/instantiate`, { name });
        return res.data;
    }
};
