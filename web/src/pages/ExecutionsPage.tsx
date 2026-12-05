import { useCallback, useEffect, useState } from "react";
import {
    Search,
    RefreshCw,
    RotateCcw,
    Square,
    ChevronLeft,
    ChevronRight,
    Terminal
} from "lucide-react";
import { queueApi, subscribeExecutionStream, type ExecutionDetails, type ExecutionRecord } from "../services/queueApi";
import { workflowApi, type WorkflowData } from "../services/workflowApi";
import { formatDuration, statusBadgeClass } from "../utils/statusStyles";

export default function ExecutionsPage({ initialExecutionId }: { initialExecutionId?: string }) {
    const [items, setItems] = useState<ExecutionRecord[]>([]);
    const [workflows, setWorkflows] = useState<WorkflowData[]>([]);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [total, setTotal] = useState(0);

    const [statusFilter, setStatusFilter] = useState("");
    const [workflowFilter, setWorkflowFilter] = useState("");
    const [search, setSearch] = useState("");
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");

    const [loading, setLoading] = useState(true);
    const [selected, setSelected] = useState<ExecutionDetails | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);

    const loadList = useCallback(async () => {
        setLoading(true);
        try {
            const res = await queueApi.listExecutions({
                page,
                pageSize: 15,
                status: statusFilter || undefined,
                workflowId: workflowFilter ? Number(workflowFilter) : undefined,
                q: search || undefined,
                from: fromDate || undefined,
                to: toDate || undefined
            });
            setItems(res.items);
            setTotalPages(res.totalPages);
            setTotal(res.total);
        } finally {
            setLoading(false);
        }
    }, [page, statusFilter, workflowFilter, search, fromDate, toDate]);

    useEffect(() => {
        void workflowApi.getAll().then(setWorkflows).catch(() => undefined);
    }, []);

    useEffect(() => {
        let cancelled = false;
        queueApi
            .listExecutions({
                page,
                pageSize: 15,
                status: statusFilter || undefined,
                workflowId: workflowFilter ? Number(workflowFilter) : undefined,
                q: search || undefined,
                from: fromDate || undefined,
                to: toDate || undefined
            })
            .then(res => {
                if (!cancelled) {
                    setItems(res.items);
                    setTotalPages(res.totalPages);
                    setTotal(res.total);
                }
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [page, statusFilter, workflowFilter, search, fromDate, toDate]);

    const openDetail = useCallback(async (id: string) => {
        setDetailLoading(true);
        try {
            const detail = await queueApi.getExecution(id);
            setSelected(detail);
        } finally {
            setDetailLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!initialExecutionId) return;
        let cancelled = false;
        queueApi.getExecution(initialExecutionId).then(detail => {
            if (!cancelled) setSelected(detail);
        });
        return () => {
            cancelled = true;
        };
    }, [initialExecutionId]);

    const selectedId = selected?.id;
    const selectedStatus = selected?.status;

    // Subscribe to live SSE updates when viewing an active execution
    useEffect(() => {
        if (!selectedId || (selectedStatus !== "running" && selectedStatus !== "queued")) {
            return;
        }
        const cleanup = subscribeExecutionStream(selectedId, {
            onSnapshot: snap => {
                setSelected(curr => (curr ? { ...curr, ...snap } : snap));
                if (snap.status === "completed" || snap.status === "failed" || snap.status === "cancelled") {
                    void loadList();
                }
            },
            onEvent: ev => {
                setSelected(curr => {
                    if (!curr) return curr;
                    const prevEvents = curr.events ?? [];
                    if (prevEvents.some(e => e.id === ev.id)) return curr;
                    return { ...curr, events: [...prevEvents, ev] };
                });
            }
        });
        return cleanup;
    }, [selectedId, selectedStatus, loadList]);

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h2 className="text-2xl font-bold">Execution History</h2>
                    <p className="text-sm text-slate-400 mt-1">
                        {total} persisted workflow executions with task checkpoints and logs
                    </p>
                </div>
                <button
                    onClick={() => void loadList()}
                    className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
                >
                    <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
                </button>
            </div>

            {/* Filters */}
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                <div className="md:col-span-2 flex items-center gap-2.5 bg-[#0c111c] border border-slate-800 rounded-lg px-3">
                    <Search size={16} className="text-slate-400" />
                    <input
                        value={search}
                        onChange={e => {
                            setPage(1);
                            setSearch(e.target.value);
                        }}
                        placeholder="Search by execution ID, workflow, error..."
                        className="w-full bg-transparent py-2.5 text-sm outline-none"
                    />
                </div>

                <select
                    value={statusFilter}
                    onChange={e => {
                        setPage(1);
                        setStatusFilter(e.target.value);
                    }}
                    className="bg-[#0c111c] border border-slate-800 rounded-lg px-3 py-2.5 text-sm"
                >
                    <option value="">All Statuses</option>
                    <option value="queued">Queued</option>
                    <option value="running">Running</option>
                    <option value="completed">Completed</option>
                    <option value="failed">Failed</option>
                    <option value="cancelled">Cancelled</option>
                </select>

                <select
                    value={workflowFilter}
                    onChange={e => {
                        setPage(1);
                        setWorkflowFilter(e.target.value);
                    }}
                    className="bg-[#0c111c] border border-slate-800 rounded-lg px-3 py-2.5 text-sm"
                >
                    <option value="">All Workflows</option>
                    {workflows.map(wf => (
                        <option key={wf.id} value={wf.id}>{wf.name}</option>
                    ))}
                </select>

                <div className="flex gap-2">
                    <input
                        type="date"
                        value={fromDate}
                        onChange={e => {
                            setPage(1);
                            setFromDate(e.target.value);
                        }}
                        title="From date"
                        className="w-1/2 bg-[#0c111c] border border-slate-800 rounded-lg px-2 py-2 text-xs"
                    />
                    <input
                        type="date"
                        value={toDate}
                        onChange={e => {
                            setPage(1);
                            setToDate(e.target.value);
                        }}
                        title="To date"
                        className="w-1/2 bg-[#0c111c] border border-slate-800 rounded-lg px-2 py-2 text-xs"
                    />
                </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
                {/* Table */}
                <div className="xl:col-span-3 bg-[#0c111c] border border-slate-800 rounded-xl overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="text-slate-400 text-xs uppercase border-b border-slate-800">
                            <tr>
                                <th className="p-4">Execution</th>
                                <th className="p-4">Workflow</th>
                                <th className="p-4">Status</th>
                                <th className="p-4">Tasks</th>
                                <th className="p-4">Duration</th>
                                <th className="p-4">Started</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.map(item => (
                                <tr
                                    key={item.id}
                                    onClick={() => void openDetail(item.id)}
                                    className={`border-b border-slate-800/70 hover:bg-slate-800/40 cursor-pointer ${
                                        selected?.id === item.id ? "bg-indigo-500/10" : ""
                                    }`}
                                >
                                    <td className="p-4 font-mono text-xs text-slate-300">
                                        #{item.id.slice(0, 8)}
                                    </td>
                                    <td className="p-4 font-medium">
                                        {item.workflow?.name ?? `#${item.workflowId}`}
                                        <span className="block text-[11px] text-slate-500">
                                            {item.triggerType} · {item.executionMode}
                                        </span>
                                    </td>
                                    <td className="p-4">
                                        <span className={`px-2.5 py-0.5 rounded-full text-xs border uppercase ${statusBadgeClass(item.status)}`}>
                                            {item.status}
                                        </span>
                                    </td>
                                    <td className="p-4 text-xs text-slate-300">
                                        {item.completedTasks ?? 0}/{item.totalTasks}
                                    </td>
                                    <td className="p-4 text-xs font-mono text-slate-300">
                                        {formatDuration(item.duration)}
                                    </td>
                                    <td className="p-4 text-xs text-slate-400">
                                        {new Date(item.startedAt).toLocaleString()}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    {!loading && items.length === 0 && (
                        <p className="p-10 text-center text-sm text-slate-500">
                            No matching executions found.
                        </p>
                    )}

                    <div className="flex items-center justify-between p-4 border-t border-slate-800 text-xs text-slate-400">
                        <span>Page {page} of {totalPages}</span>
                        <div className="flex gap-2">
                            <button
                                disabled={page <= 1}
                                onClick={() => setPage(p => Math.max(1, p - 1))}
                                className="p-1.5 border border-slate-700 rounded disabled:opacity-40 cursor-pointer"
                            >
                                <ChevronLeft size={16} />
                            </button>
                            <button
                                disabled={page >= totalPages}
                                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                                className="p-1.5 border border-slate-700 rounded disabled:opacity-40 cursor-pointer"
                            >
                                <ChevronRight size={16} />
                            </button>
                        </div>
                    </div>
                </div>

                {/* Detail Drawer */}
                <div className="xl:col-span-2 bg-[#0c111c] border border-slate-800 rounded-xl p-5 space-y-5">
                    {detailLoading ? (
                        <p className="text-sm text-slate-400">Loading execution details...</p>
                    ) : !selected ? (
                        <p className="text-sm text-slate-500 py-10 text-center">
                            Select an execution row to inspect its DAG timeline, retry attempts, and logs.
                        </p>
                    ) : (
                        <>
                            <div className="flex items-start justify-between gap-2">
                                <div>
                                    <h3 className="font-bold text-base">
                                        {selected.workflow?.name ?? `Workflow #${selected.workflowId}`}
                                    </h3>
                                    <p className="text-xs font-mono text-slate-500 mt-0.5">{selected.id}</p>
                                </div>
                                <div className="flex gap-2">
                                    {(selected.status === "failed" || selected.status === "cancelled") && (
                                        <button
                                            onClick={async () => {
                                                await queueApi.retryExecution(selected.id);
                                                await openDetail(selected.id);
                                                await loadList();
                                            }}
                                            className="flex items-center gap-1.5 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                                        >
                                            <RotateCcw size={13} /> Retry
                                        </button>
                                    )}
                                    {(selected.status === "running" || selected.status === "queued") && (
                                        <button
                                            onClick={async () => {
                                                await queueApi.cancelExecution(selected.id);
                                                await openDetail(selected.id);
                                            }}
                                            className="flex items-center gap-1.5 bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                                        >
                                            <Square size={13} /> Cancel
                                        </button>
                                    )}
                                </div>
                            </div>

                            {selected.error && (
                                <div className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-3">
                                    {selected.error}
                                </div>
                            )}

                            {/* Task Duration Timeline */}
                            <div>
                                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                                    Task Timeline
                                </h4>
                                <div className="space-y-2">
                                    {selected.tasks.map(t => {
                                        const pct = selected.duration && t.duration
                                            ? Math.max(8, Math.min(100, Math.round((t.duration / selected.duration) * 100)))
                                            : 12;
                                        return (
                                            <div key={t.nodeId} className="border border-slate-800 rounded-lg p-2.5 bg-[#080c14]/70">
                                                <div className="flex justify-between text-xs mb-1">
                                                    <span className="font-medium">{t.name}</span>
                                                    <span className={`px-2 py-0.2 rounded-full border text-[10px] ${statusBadgeClass(t.status)}`}>
                                                        {t.status}
                                                    </span>
                                                </div>
                                                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden my-1.5">
                                                    <div
                                                        className={t.status === "failed" ? "h-full bg-red-500" : t.status === "skipped" ? "h-full bg-slate-600" : "h-full bg-indigo-500"}
                                                        style={{ width: `${pct}%` }}
                                                    />
                                                </div>
                                                <div className="flex justify-between text-[11px] text-slate-500">
                                                    <span>Stage {t.stage} · Attempt {t.attempt}/{t.maxAttempts}</span>
                                                    <span>{formatDuration(t.duration)}</span>
                                                </div>
                                                {t.error && <p className="text-[11px] text-red-400 mt-1">{t.error}</p>}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Attempts */}
                            {selected.attempts && selected.attempts.length > 0 && (
                                <div>
                                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                                        Execution Attempts ({selected.attempts.length})
                                    </h4>
                                    <div className="space-y-1.5">
                                        {selected.attempts.map(a => (
                                            <div key={a.id} className="flex justify-between text-xs border border-slate-800 rounded-lg px-3 py-2">
                                                <span className="font-mono">Attempt #{a.attemptNumber} · {a.workerId}</span>
                                                <span className="text-slate-400">{a.status} ({formatDuration(a.duration)})</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Event Logs */}
                            {selected.events && selected.events.length > 0 && (
                                <div>
                                    <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                                        <Terminal size={13} /> Event Stream
                                    </h4>
                                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 max-h-52 overflow-y-auto space-y-1 font-mono text-[11px]">
                                        {selected.events.map(ev => (
                                            <div key={ev.id}>
                                                <span className="text-slate-500">{new Date(ev.createdAt).toLocaleTimeString()} </span>
                                                <span className={ev.level === "error" ? "text-red-400" : ev.level === "warn" ? "text-amber-300" : "text-slate-300"}>
                                                    {ev.message}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
