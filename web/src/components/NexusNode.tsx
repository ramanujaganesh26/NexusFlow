import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
    Play,
    Clock,
    Webhook,
    Shuffle,
    Braces,
    ShieldCheck,
    GitFork,
    Variable,
    Merge,
    Globe,
    Timer,
    Database,
    Mail,
    Terminal,
    CheckCircle2
} from "lucide-react";
import type { WorkflowNodeType } from "../services/workflowApi";
import type { TaskStatus } from "../services/queueApi";
import { nodeStatusBorderClass, statusBadgeClass, formatDuration } from "../utils/statusStyles";

export interface NexusNodeData extends Record<string, unknown> {
    label: string;
    nodeType?: WorkflowNodeType;
    description?: string;
    config?: Record<string, unknown>;
    retryPolicy?: {
        maxAttempts?: number;
        backoffType?: "exponential" | "fixed";
        delayMs?: number;
    };
    timeoutMs?: number;
    execStatus?: TaskStatus;
    execDuration?: number | null;
    execAttempt?: number;
    execWorkerId?: string | null;
}

export type NexusFlowNode = Node<NexusNodeData, "nexusNode">;

function renderNodeIcon(nodeType?: WorkflowNodeType) {
    switch (nodeType) {
        case "manual_trigger":
            return <Play size={16} />;
        case "scheduled_trigger":
            return <Clock size={16} />;
        case "webhook_trigger":
            return <Webhook size={16} />;
        case "data_transform":
            return <Shuffle size={16} />;
        case "json_parser":
            return <Braces size={16} />;
        case "input_validation":
            return <ShieldCheck size={16} />;
        case "conditional_branch":
            return <GitFork size={16} />;
        case "variable_assignment":
            return <Variable size={16} />;
        case "merge_data":
            return <Merge size={16} />;
        case "http_request":
            return <Globe size={16} />;
        case "delay_timer":
            return <Timer size={16} />;
        case "postgres_query":
            return <Database size={16} />;
        case "email_notification":
            return <Mail size={16} />;
        case "logging":
            return <Terminal size={16} />;
        case "workflow_completion":
        default:
            return <CheckCircle2 size={16} />;
    }
}

function getCategoryAccent(nodeType?: WorkflowNodeType) {
    if (
        nodeType === "manual_trigger" ||
        nodeType === "scheduled_trigger" ||
        nodeType === "webhook_trigger"
    ) {
        return "text-emerald-400 bg-emerald-500/10";
    }
    if (
        nodeType === "data_transform" ||
        nodeType === "json_parser" ||
        nodeType === "input_validation" ||
        nodeType === "conditional_branch" ||
        nodeType === "variable_assignment" ||
        nodeType === "merge_data"
    ) {
        return "text-indigo-400 bg-indigo-500/10";
    }
    return "text-cyan-400 bg-cyan-500/10";
}

export default function NexusNode({ data, selected }: NodeProps<NexusFlowNode>) {
    const nodeType = data.nodeType ?? "data_transform";
    const accent = getCategoryAccent(nodeType);
    const isConditional = nodeType === "conditional_branch";
    const borderClass = data.execStatus
        ? nodeStatusBorderClass(data.execStatus)
        : selected
            ? "border-indigo-500 ring-2 ring-indigo-500/30"
            : "border-slate-700 hover:border-slate-500";

    return (
        <div
            className={`min-w-[210px] max-w-[260px] rounded-xl bg-[#0f172a] border-2 shadow-lg transition-all ${borderClass}`}
        >
            <Handle
                type="target"
                position={Position.Left}
                className="!w-3 !h-3 !bg-slate-400 !border-2 !border-[#0f172a]"
            />

            <div className="p-3">
                <div className="flex items-start gap-2.5">
                    <div className={`p-2 rounded-lg shrink-0 ${accent}`}>
                        {renderNodeIcon(nodeType)}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-slate-400 uppercase tracking-wider truncate">
                            {nodeType.replace(/_/g, " ")}
                        </div>
                        <div className="text-sm font-semibold text-slate-100 truncate mt-0.5">
                            {data.label}
                        </div>
                    </div>
                </div>

                {(data.execStatus || data.retryPolicy?.maxAttempts) && (
                    <div className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-slate-800/80 text-[11px]">
                        {data.execStatus ? (
                            <span
                                className={`px-2 py-0.5 rounded-full border capitalize font-medium ${statusBadgeClass(
                                    data.execStatus
                                )}`}
                            >
                                {data.execStatus}
                            </span>
                        ) : (
                            <span className="text-slate-500">
                                Retries: {data.retryPolicy?.maxAttempts ?? 3}
                            </span>
                        )}

                        {data.execDuration != null && (
                            <span className="text-slate-400 font-mono">
                                {formatDuration(data.execDuration)}
                            </span>
                        )}
                    </div>
                )}
            </div>

            {isConditional ? (
                <>
                    <Handle
                        type="source"
                        id="true"
                        position={Position.Right}
                        style={{ top: "32%" }}
                        className="!w-3 !h-3 !bg-emerald-400 !border-2 !border-[#0f172a]"
                    />
                    <Handle
                        type="source"
                        id="false"
                        position={Position.Right}
                        style={{ top: "68%" }}
                        className="!w-3 !h-3 !bg-rose-400 !border-2 !border-[#0f172a]"
                    />
                    <div className="absolute -right-8 top-[24%] text-[10px] text-emerald-400 font-semibold pointer-events-none">
                        T
                    </div>
                    <div className="absolute -right-8 top-[60%] text-[10px] text-rose-400 font-semibold pointer-events-none">
                        F
                    </div>
                </>
            ) : (
                <Handle
                    type="source"
                    position={Position.Right}
                    className="!w-3 !h-3 !bg-indigo-400 !border-2 !border-[#0f172a]"
                />
            )}
        </div>
    );
}
