import { useEffect, useState } from "react";
import {
    Layers,
    Activity,
    CheckCircle2,
    AlertOctagon,
    Gauge,
    Clock,
    Server,
    ListOrdered,
    RefreshCw
} from "lucide-react";
import { queueApi, type DashboardStats } from "../services/queueApi";
import { formatDuration, formatRelativeTime, statusBadgeClass } from "../utils/statusStyles";

interface Props {
    onNavigateExecutions: (executionId?: string) => void;
    onNavigateWorkflows: () => void;
}

export default function OverviewPage({ onNavigateExecutions, onNavigateWorkflows }: Props) {
    const [stats, setStats] = useState<DashboardStats | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    async function load() {
        setLoading(true);
        setError("");
        try {
            const data = await queueApi.getDashboardStats();
            setStats(data);
        } catch {
            setError("Unable to load dashboard metrics.");
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        let cancelled = false;
        const fetchStats = () => {
            queueApi
                .getDashboardStats()
                .then(data => {
                    if (!cancelled) {
                        setStats(data);
                        setError("");
                    }
                })
                .catch(() => {
                    if (!cancelled) setError("Unable to load dashboard metrics.");
                })
                .finally(() => {
                    if (!cancelled) setLoading(false);
                });
        };
        fetchStats();
        const timer = setInterval(fetchStats, 10000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, []);

    if (loading && !stats) {
        return <div className="text-slate-400 text-sm">Loading platform telemetry...</div>;
    }

    if (error && !stats) {
        return <div className="text-red-400 bg-red-500/10 p-4 rounded-xl text-sm">{error}</div>;
    }

    if (!stats) return null;

    const kpis = [
        { label: "Total Workflows", value: stats.totalWorkflows, icon: Layers, accent: "text-indigo-400" },
        { label: "Active Workflows", value: stats.activeWorkflows, icon: Activity, accent: "text-emerald-400" },
        { label: "Total Executions", value: stats.totalExecutions, icon: ListOrdered, accent: "text-cyan-400" },
        { label: "Success Rate", value: `${stats.successRate}%`, icon: Gauge, accent: "text-emerald-400" },
        { label: "Successful Runs", value: stats.successfulExecutions, icon: CheckCircle2, accent: "text-emerald-400" },
        { label: "Failed Runs", value: stats.failedExecutions, icon: AlertOctagon, accent: "text-red-400" },
        { label: "Avg Duration", value: formatDuration(stats.avgDurationMs), icon: Clock, accent: "text-amber-400" },
        { label: "Active Workers", value: stats.activeWorkers, icon: Server, accent: "text-blue-400" }
    ];

    const maxDaily = Math.max(
        1,
        ...stats.dailySeries.map(d => d.completed + d.failed + d.other)
    );

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h2 className="text-2xl font-bold">Platform Overview</h2>
                    <p className="text-sm text-slate-400 mt-1">
                        Real-time orchestration metrics · Queue depth: {stats.queueDepth} jobs
                    </p>
                </div>
                <button
                    onClick={() => void load()}
                    className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
                >
                    <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
                </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {kpis.map(item => (
                    <div
                        key={item.label}
                        className="bg-[#0c111c] border border-slate-800 rounded-xl p-5 flex items-start justify-between"
                    >
                        <div>
                            <p className="text-xs text-slate-400">{item.label}</p>
                            <p className="text-2xl font-bold mt-2">{item.value}</p>
                        </div>
                        <item.icon size={20} className={item.accent} />
                    </div>
                ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* 7-day execution chart */}
                <div className="lg:col-span-2 bg-[#0c111c] border border-slate-800 rounded-xl p-6">
                    <div className="flex items-center justify-between mb-6">
                        <div>
                            <h3 className="font-semibold">7-Day Execution Activity</h3>
                            <p className="text-xs text-slate-400 mt-0.5">Completed vs failed workflow runs</p>
                        </div>
                        <div className="flex items-center gap-4 text-xs text-slate-400">
                            <span className="flex items-center gap-1.5">
                                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Completed
                            </span>
                            <span className="flex items-center gap-1.5">
                                <span className="w-2.5 h-2.5 rounded-sm bg-red-500" /> Failed
                            </span>
                        </div>
                    </div>

                    <div className="flex items-end gap-3 h-48 pt-4">
                        {stats.dailySeries.map(day => {
                            const total = day.completed + day.failed + day.other;
                            const completedH = Math.round((day.completed / maxDaily) * 140);
                            const failedH = Math.round((day.failed / maxDaily) * 140);
                            const otherH = Math.round((day.other / maxDaily) * 140);
                            return (
                                <div key={day.date} className="flex-1 flex flex-col items-center gap-2">
                                    <span className="text-[11px] text-slate-400">{total}</span>
                                    <div className="w-full max-w-[44px] flex flex-col justify-end h-36 bg-slate-900/60 rounded-md overflow-hidden p-1 gap-0.5">
                                        {otherH > 0 && (
                                            <div className="w-full bg-indigo-500 rounded-xs" style={{ height: `${otherH}px` }} />
                                        )}
                                        {failedH > 0 && (
                                            <div className="w-full bg-red-500 rounded-xs" style={{ height: `${failedH}px` }} />
                                        )}
                                        {completedH > 0 && (
                                            <div className="w-full bg-emerald-500 rounded-xs" style={{ height: `${completedH}px` }} />
                                        )}
                                    </div>
                                    <span className="text-[11px] text-slate-500">{day.date.slice(5)}</span>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* Recent Activity */}
                <div className="bg-[#0c111c] border border-slate-800 rounded-xl p-6">
                    <div className="flex items-center justify-between mb-4">
                        <h3 className="font-semibold">Recent Executions</h3>
                        <button
                            onClick={() => onNavigateExecutions()}
                            className="text-xs text-indigo-400 hover:underline cursor-pointer"
                        >
                            View all
                        </button>
                    </div>

                    {stats.recentExecutions.length === 0 ? (
                        <div className="text-sm text-slate-500 py-8 text-center">
                            No executions yet.{" "}
                            <button onClick={onNavigateWorkflows} className="text-indigo-400 hover:underline cursor-pointer">
                                Run a workflow
                            </button>
                        </div>
                    ) : (
                        <div className="space-y-2.5">
                            {stats.recentExecutions.map(ex => (
                                <button
                                    key={ex.id}
                                    onClick={() => onNavigateExecutions(ex.id)}
                                    className="w-full text-left border border-slate-800 hover:border-indigo-500/60 rounded-lg p-3 transition-colors cursor-pointer"
                                >
                                    <div className="flex justify-between items-center gap-2">
                                        <span className="text-sm font-medium truncate">{ex.workflow.name}</span>
                                        <span className={`text-[10px] px-2 py-0.5 rounded-full border uppercase ${statusBadgeClass(ex.status)}`}>
                                            {ex.status}
                                        </span>
                                    </div>
                                    <div className="flex justify-between text-xs text-slate-400 mt-1.5">
                                        <span>{formatRelativeTime(ex.startedAt)}</span>
                                        <span>{formatDuration(ex.duration)}</span>
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
