import { useEffect, useState } from "react";
import { ShieldCheck, Users, Activity, RefreshCw } from "lucide-react";
import { api } from "../services/workflowApi";
import { queueApi } from "../services/queueApi";

interface AdminUser {
    id: number;
    email: string;
    name: string | null;
    role: "MEMBER" | "ADMIN";
    createdAt: string;
    _count: { workflows: number; sessions: number };
}

interface AuditItem {
    id: number;
    action: string;
    resourceType: string;
    resourceId: string | null;
    ipAddress: string | null;
    createdAt: string;
    user: { id: number; email: string } | null;
}

export default function AdminPage() {
    const [stats, setStats] = useState<Record<string, number> | null>(null);
    const [users, setUsers] = useState<AdminUser[]>([]);
    const [auditLogs, setAuditLogs] = useState<AuditItem[]>([]);
    const [health, setHealth] = useState<{ status: string; database: string; redis: string } | null>(null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    async function load() {
        setLoading(true);
        setError("");
        try {
            const [s, u, a, h] = await Promise.all([
                queueApi.getAdminStats(),
                queueApi.getAdminUsers(1),
                queueApi.getAuditLogs(1),
                api.get("/health/ready").then(r => r.data).catch(() => ({ status: "degraded", database: "unknown", redis: "unknown" }))
            ]);
            setStats(s);
            setUsers(u.items);
            setAuditLogs(a.items);
            setHealth(h);
        } catch {
            setError("Administrator access required.");
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        let cancelled = false;
        Promise.all([
            queueApi.getAdminStats(),
            queueApi.getAdminUsers(1),
            queueApi.getAuditLogs(1),
            api.get("/health/ready").then(r => r.data).catch(() => ({ status: "degraded", database: "unknown", redis: "unknown" }))
        ])
            .then(([s, u, a, h]) => {
                if (cancelled) return;
                setStats(s);
                setUsers(u.items);
                setAuditLogs(a.items);
                setHealth(h);
                setError("");
            })
            .catch(() => {
                if (!cancelled) setError("Administrator access required.");
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-2xl font-bold">System Administration</h2>
                    <p className="text-sm text-slate-400 mt-1">
                        RBAC user management, infrastructure health, and security audit trail
                    </p>
                </div>
                <button
                    onClick={() => void load()}
                    className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
                >
                    <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
                </button>
            </div>

            {error && <div className="text-red-400 bg-red-500/10 border border-red-500/20 p-4 rounded-xl text-sm">{error}</div>}

            {health && (
                <div className="bg-[#0c111c] border border-slate-800 rounded-xl p-5 flex flex-wrap gap-6 items-center text-sm">
                    <div className="flex items-center gap-2 font-semibold">
                        <Activity size={16} className={health.status === "ready" ? "text-emerald-400" : "text-red-400"} />
                        System: <span className="uppercase">{health.status}</span>
                    </div>
                    <span className="text-slate-400">PostgreSQL: <strong className="text-slate-200">{health.database}</strong></span>
                    <span className="text-slate-400">Redis: <strong className="text-slate-200">{health.redis}</strong></span>
                </div>
            )}

            {stats && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {[
                        ["Total Users", stats.totalUsers],
                        ["Total Workflows", stats.totalWorkflows],
                        ["Total Executions", stats.totalExecutions],
                        ["Online Workers", stats.onlineWorkers],
                        ["Active Sessions", stats.activeSessions],
                        ["Failed Executions", stats.failedExecutions],
                        ["Dead-Lettered", stats.deadLetteredExecutions],
                        ["Pending Outbox", stats.pendingOutbox]
                    ].map(([label, val]) => (
                        <div key={String(label)} className="bg-[#0c111c] border border-slate-800 rounded-xl p-4">
                            <p className="text-xs text-slate-400">{label}</p>
                            <p className="text-2xl font-bold mt-1">{val}</p>
                        </div>
                    ))}
                </div>
            )}

            {/* User Management */}
            <div className="bg-[#0c111c] border border-slate-800 rounded-xl overflow-x-auto">
                <div className="p-4 border-b border-slate-800 flex items-center gap-2 font-semibold text-sm">
                    <Users size={16} className="text-indigo-400" /> Users & Roles
                </div>
                <table className="w-full text-left text-sm">
                    <thead className="text-xs text-slate-400 uppercase border-b border-slate-800">
                        <tr>
                            <th className="p-4">ID</th>
                            <th className="p-4">Email</th>
                            <th className="p-4">Workflows</th>
                            <th className="p-4">Role</th>
                        </tr>
                    </thead>
                    <tbody>
                        {users.map(u => (
                            <tr key={u.id} className="border-b border-slate-800/70">
                                <td className="p-4 text-slate-400">#{u.id}</td>
                                <td className="p-4">
                                    <div>{u.email}</div>
                                    {u.name && <div className="text-xs text-slate-500">{u.name}</div>}
                                </td>
                                <td className="p-4 text-xs text-slate-300">{u._count.workflows}</td>
                                <td className="p-4">
                                    <select
                                        value={u.role}
                                        onChange={async e => {
                                            await queueApi.updateUserRole(u.id, e.target.value as "MEMBER" | "ADMIN");
                                            await load();
                                        }}
                                        className="bg-[#080c14] border border-slate-700 rounded-lg px-2.5 py-1 text-xs"
                                    >
                                        <option value="MEMBER">MEMBER</option>
                                        <option value="ADMIN">ADMIN</option>
                                    </select>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* Audit Logs */}
            <div className="bg-[#0c111c] border border-slate-800 rounded-xl overflow-x-auto">
                <div className="p-4 border-b border-slate-800 flex items-center gap-2 font-semibold text-sm">
                    <ShieldCheck size={16} className="text-emerald-400" /> Recent Audit Logs
                </div>
                <table className="w-full text-left text-xs">
                    <thead className="text-slate-400 uppercase border-b border-slate-800">
                        <tr>
                            <th className="p-3.5">Time</th>
                            <th className="p-3.5">User</th>
                            <th className="p-3.5">Action</th>
                            <th className="p-3.5">Resource</th>
                            <th className="p-3.5">IP</th>
                        </tr>
                    </thead>
                    <tbody>
                        {auditLogs.map(log => (
                            <tr key={log.id} className="border-b border-slate-800/70">
                                <td className="p-3.5 text-slate-400">{new Date(log.createdAt).toLocaleString()}</td>
                                <td className="p-3.5">{log.user?.email ?? "system"}</td>
                                <td className="p-3.5 font-mono text-indigo-300">{log.action}</td>
                                <td className="p-3.5 text-slate-300">{log.resourceType}{log.resourceId ? `:${log.resourceId}` : ""}</td>
                                <td className="p-3.5 text-slate-500 font-mono">{log.ipAddress ?? "-"}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
