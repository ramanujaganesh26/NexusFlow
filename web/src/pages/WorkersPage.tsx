import { useEffect, useState } from "react";
import { Server, RefreshCw } from "lucide-react";
import { queueApi, type WorkersSnapshot } from "../services/queueApi";
import { formatDuration, formatRelativeTime } from "../utils/statusStyles";

export default function WorkersPage() {
    const [data, setData] = useState<WorkersSnapshot | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    async function load() {
        setLoading(true);
        setError("");
        try {
            const res = await queueApi.getWorkers();
            setData(res);
        } catch {
            setError("Unable to load worker heartbeats.");
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        let cancelled = false;
        const fetchWorkers = () => {
            queueApi
                .getWorkers()
                .then(res => {
                    if (!cancelled) {
                        setData(res);
                        setError("");
                    }
                })
                .catch(() => {
                    if (!cancelled) setError("Unable to load worker heartbeats.");
                })
                .finally(() => {
                    if (!cancelled) setLoading(false);
                });
        };
        fetchWorkers();
        const timer = setInterval(fetchWorkers, 5000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, []);

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-2xl font-bold">Distributed Workers</h2>
                    <p className="text-sm text-slate-400 mt-1">
                        Live worker heartbeats, concurrency slots, and BullMQ queue depth
                    </p>
                </div>
                <button
                    onClick={() => void load()}
                    className="flex items-center gap-2 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
                >
                    <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
                </button>
            </div>

            {error && <div className="text-red-400 bg-red-500/10 p-4 rounded-xl text-sm">{error}</div>}

            {data && (
                <>
                    {/* Queue Depth Summary */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {(["workflows", "tasks"] as const).map(qName => (
                            <div key={qName} className="bg-[#0c111c] border border-slate-800 rounded-xl p-5">
                                <h3 className="text-sm font-semibold capitalize mb-3">
                                    Queue: nexusflow-{qName}
                                </h3>
                                <div className="grid grid-cols-5 gap-2 text-center">
                                    {["waiting", "active", "delayed", "completed", "failed"].map(state => (
                                        <div key={state} className="bg-[#080c14] border border-slate-800 rounded-lg p-2.5">
                                            <p className="text-[11px] text-slate-400 capitalize">{state}</p>
                                            <p className="text-lg font-bold mt-1">
                                                {data.queues[qName]?.[state] ?? 0}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>

                    {/* Worker Fleet Table */}
                    <div className="bg-[#0c111c] border border-slate-800 rounded-xl overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="text-slate-400 text-xs uppercase border-b border-slate-800">
                                <tr>
                                    <th className="p-4">Worker ID</th>
                                    <th className="p-4">Host / PID</th>
                                    <th className="p-4">Status</th>
                                    <th className="p-4">Last Heartbeat</th>
                                    <th className="p-4">Active / Concurrency</th>
                                    <th className="p-4">Completed</th>
                                    <th className="p-4">Failed</th>
                                    <th className="p-4">Uptime</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.workers.map(w => (
                                    <tr key={w.workerId} className="border-b border-slate-800/70">
                                        <td className="p-4 font-mono text-xs flex items-center gap-2">
                                            <Server size={14} className="text-indigo-400" />
                                            {w.workerId}
                                        </td>
                                        <td className="p-4 text-xs text-slate-300">
                                            {w.hostname} · PID {w.pid}
                                        </td>
                                        <td className="p-4">
                                            <span
                                                className={`px-2.5 py-0.5 rounded-full text-xs border capitalize ${
                                                    w.status === "online"
                                                        ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                                                        : w.status === "draining"
                                                            ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                                            : "bg-slate-800 text-slate-400 border-slate-700"
                                                }`}
                                            >
                                                {w.status}
                                            </span>
                                        </td>
                                        <td className="p-4 text-xs text-slate-400">
                                            {formatRelativeTime(w.lastHeartbeatAt)}
                                        </td>
                                        <td className="p-4 text-xs">
                                            {w.activeJobs} / {w.concurrency}
                                        </td>
                                        <td className="p-4 text-xs text-emerald-400 font-semibold">
                                            {w.completedJobs}
                                        </td>
                                        <td className="p-4 text-xs text-red-400 font-semibold">
                                            {w.failedJobs}
                                        </td>
                                        <td className="p-4 text-xs font-mono text-slate-400">
                                            {formatDuration(w.uptimeMs)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>

                        {data.workers.length === 0 && (
                            <p className="p-10 text-center text-sm text-slate-500">
                                No worker processes have registered yet. Start a worker via <code className="text-indigo-400">npm run worker</code> in <code className="text-indigo-400">api/</code>.
                            </p>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
