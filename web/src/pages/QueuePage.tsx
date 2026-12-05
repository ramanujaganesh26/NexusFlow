import { useEffect, useState } from "react";
import { RefreshCw, RotateCcw, Trash2, Zap } from "lucide-react";
import { queueApi } from "../services/queueApi";
import { formatRelativeTime } from "../utils/statusStyles";

interface QueueAdminData {
    workflows: {
        counts: Record<string, number>;
        activeOrWaiting: Array<{ id: string; name: string; attemptsMade: number; timestamp: number }>;
        failed: Array<{ id: string; name: string; failedReason: string; attemptsMade: number; timestamp: number }>;
    };
    tasks: {
        counts: Record<string, number>;
        activeOrWaiting: Array<{ id: string; name: string; nodeId?: string; attemptsMade: number; timestamp: number }>;
        failed: Array<{ id: string; name: string; nodeId?: string; failedReason: string; attemptsMade: number; timestamp: number }>;
    };
    deadLetteredExecutions: Array<{
        id: string;
        workflowId: number;
        error: string | null;
        startedAt: string;
        workflow: { name: string };
    }>;
    outboxEvents: Array<{
        id: string;
        aggregateId: string;
        eventType: string;
        status: string;
        attempts: number;
        lastError: string | null;
        createdAt: string;
    }>;
}

export default function QueuePage() {
    const [data, setData] = useState<QueueAdminData | null>(null);
    const [loading, setLoading] = useState(true);
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");

    async function load() {
        setLoading(true);
        setError("");
        try {
            const res = await queueApi.getAdminQueues();
            setData(res);
        } catch {
            setError("Administrator privileges required to inspect queues.");
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        let cancelled = false;
        queueApi
            .getAdminQueues()
            .then(res => {
                if (!cancelled) {
                    setData(res);
                    setError("");
                }
            })
            .catch(() => {
                if (!cancelled) setError("Administrator privileges required to inspect queues.");
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    async function reconcile() {
        const res = await queueApi.reconcileQueues();
        setNotice(`Reconciled ${res.publishedOutbox} outbox events and swept ${res.sweptWorkers} stale workers.`);
        await load();
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h2 className="text-2xl font-bold">Queue Management</h2>
                    <p className="text-sm text-slate-400 mt-1">
                        BullMQ queue depths, dead-lettered executions, and transactional outbox inspection
                    </p>
                </div>
                <div className="flex gap-2">
                    <button
                        onClick={() => void reconcile()}
                        className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
                    >
                        <Zap size={14} /> Reconcile Outbox
                    </button>
                    <button
                        onClick={() => void load()}
                        className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
                    >
                        <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
                    </button>
                </div>
            </div>

            {notice && <div className="text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 p-3 rounded-lg text-xs">{notice}</div>}
            {error && <div className="text-red-400 bg-red-500/10 border border-red-500/20 p-4 rounded-xl text-sm">{error}</div>}

            {data && (
                <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {(["workflows", "tasks"] as const).map(q => (
                            <div key={q} className="bg-[#0c111c] border border-slate-800 rounded-xl p-5 space-y-4">
                                <h3 className="font-semibold capitalize">nexusflow-{q}</h3>
                                <div className="grid grid-cols-5 gap-2 text-center">
                                    {["waiting", "active", "delayed", "completed", "failed"].map(state => (
                                        <div key={state} className="bg-[#080c14] border border-slate-800 rounded-lg p-2.5">
                                            <p className="text-[11px] text-slate-400 capitalize">{state}</p>
                                            <p className="text-lg font-bold mt-1">{data[q].counts[state] ?? 0}</p>
                                        </div>
                                    ))}
                                </div>

                                {data[q].failed.length > 0 && (
                                    <div className="space-y-2">
                                        <p className="text-xs text-red-400 font-semibold">Failed Queue Jobs</p>
                                        {data[q].failed.map(job => (
                                            <div key={job.id} className="border border-slate-800 rounded-lg p-2.5 text-xs flex justify-between items-center gap-2">
                                                <div className="min-w-0">
                                                    <p className="font-mono truncate">{job.id}</p>
                                                    <p className="text-red-400 truncate">{job.failedReason}</p>
                                                </div>
                                                <div className="flex gap-1.5 shrink-0">
                                                    <button
                                                        onClick={async () => {
                                                            await queueApi.retryQueueJob(q, job.id);
                                                            await load();
                                                        }}
                                                        className="p-1.5 bg-amber-500/15 text-amber-300 rounded hover:bg-amber-500/25 cursor-pointer"
                                                        title="Retry job"
                                                    >
                                                        <RotateCcw size={13} />
                                                    </button>
                                                    <button
                                                        onClick={async () => {
                                                            await queueApi.removeQueueJob(q, job.id);
                                                            await load();
                                                        }}
                                                        className="p-1.5 bg-red-500/15 text-red-400 rounded hover:bg-red-500/25 cursor-pointer"
                                                        title="Remove job"
                                                    >
                                                        <Trash2 size={13} />
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>

                    {/* Dead-lettered executions */}
                    <div className="bg-[#0c111c] border border-slate-800 rounded-xl p-5">
                        <h3 className="font-semibold mb-3">Dead-Lettered Executions ({data.deadLetteredExecutions.length})</h3>
                        {data.deadLetteredExecutions.length === 0 ? (
                            <p className="text-xs text-slate-500">No dead-lettered executions.</p>
                        ) : (
                            <div className="space-y-2">
                                {data.deadLetteredExecutions.map(dl => (
                                    <div key={dl.id} className="flex flex-wrap items-center justify-between gap-3 border border-slate-800 rounded-lg p-3 text-xs">
                                        <div>
                                            <span className="font-semibold">{dl.workflow.name}</span>
                                            <span className="ml-2 font-mono text-slate-500">#{dl.id.slice(0, 8)}</span>
                                            <p className="text-red-400 mt-1">{dl.error}</p>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className="text-slate-500">{formatRelativeTime(dl.startedAt)}</span>
                                            <button
                                                onClick={async () => {
                                                    await queueApi.retryExecution(dl.id);
                                                    setNotice(`Re-queued dead-lettered execution ${dl.id.slice(0, 8)}`);
                                                    await load();
                                                }}
                                                className="flex items-center gap-1 bg-amber-600/20 text-amber-300 border border-amber-500/30 px-3 py-1.5 rounded-lg cursor-pointer"
                                            >
                                                <RotateCcw size={13} /> Retry
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Pending/Failed Outbox */}
                    <div className="bg-[#0c111c] border border-slate-800 rounded-xl p-5">
                        <h3 className="font-semibold mb-3">Transactional Outbox Backlog ({data.outboxEvents.length})</h3>
                        {data.outboxEvents.length === 0 ? (
                            <p className="text-xs text-slate-500">All outbox events published cleanly.</p>
                        ) : (
                            <div className="space-y-2">
                                {data.outboxEvents.map(ev => (
                                    <div key={ev.id} className="border border-slate-800 rounded-lg p-3 text-xs flex justify-between">
                                        <div>
                                            <span className="font-mono">{ev.eventType}</span> · {ev.aggregateId}
                                            {ev.lastError && <p className="text-red-400 mt-1">{ev.lastError}</p>}
                                        </div>
                                        <span className="text-slate-400">
                                            {ev.status} (attempts: {ev.attempts})
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
