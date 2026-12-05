import type { TaskStatus, ExecutionStatus } from "../services/queueApi";

export function statusBadgeClass(status: string): string {
    switch (status) {
        case "completed":
            return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
        case "running":
            return "bg-blue-500/15 text-blue-400 border-blue-500/30";
        case "queued":
            return "bg-amber-500/15 text-amber-300 border-amber-500/30";
        case "retrying":
            return "bg-orange-500/15 text-orange-400 border-orange-500/30";
        case "failed":
            return "bg-red-500/15 text-red-400 border-red-500/30";
        case "cancelled":
            return "bg-rose-500/15 text-rose-300 border-rose-500/30";
        case "skipped":
            return "bg-slate-800/80 text-slate-500 border-slate-700";
        case "pending":
        default:
            return "bg-slate-800 text-slate-300 border-slate-700";
    }
}

export function nodeStatusBorderClass(status?: TaskStatus | ExecutionStatus): string {
    switch (status) {
        case "completed":
            return "border-emerald-500 shadow-emerald-500/20";
        case "running":
            return "border-blue-500 shadow-blue-500/30 ring-2 ring-blue-500/30 animate-pulse";
        case "queued":
            return "border-amber-400 shadow-amber-500/20";
        case "retrying":
            return "border-orange-500 shadow-orange-500/25";
        case "failed":
            return "border-red-500 shadow-red-500/25";
        case "cancelled":
            return "border-rose-500 shadow-rose-500/20";
        case "skipped":
            return "border-slate-700 opacity-60";
        case "pending":
        default:
            return "border-slate-700";
    }
}

export function formatDuration(duration: number | null | undefined): string {
    if (duration == null) return "-";
    if (duration < 1000) return `${duration}ms`;
    return `${(duration / 1000).toFixed(2)}s`;
}

export function formatRelativeTime(isoDate: string): string {
    const diffMs = Date.now() - new Date(isoDate).getTime();
    if (diffMs < 5000) return "just now";
    if (diffMs < 60000) return `${Math.floor(diffMs / 1000)}s ago`;
    if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}m ago`;
    if (diffMs < 86400000) return `${Math.floor(diffMs / 3600000)}h ago`;
    return new Date(isoDate).toLocaleDateString();
}
