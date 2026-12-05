import { useState } from "react";
import { Trash2 } from "lucide-react";
import type { NexusFlowNode, NexusNodeData } from "./NexusNode";
import type { TaskResult } from "../services/queueApi";
import type { WorkflowNodeType } from "../services/workflowApi";
import { statusBadgeClass, formatDuration } from "../utils/statusStyles";

interface Props {
    node: NexusFlowNode;
    taskResult?: TaskResult;
    disabled: boolean;
    onUpdate: (nodeId: string, data: Partial<NexusNodeData>) => void;
    onDelete: (nodeId: string) => void;
}

export default function NodeInspector({
    node,
    taskResult,
    disabled,
    onUpdate,
    onDelete
}: Props) {
    const nodeType: WorkflowNodeType = node.data.nodeType ?? "data_transform";
    const config = node.data.config ?? {};
    const [configText, setConfigText] = useState(() => JSON.stringify(config, null, 2));
    const [jsonError, setJsonError] = useState("");

    function updateConfigField(key: string, value: unknown) {
        const next = { ...config, [key]: value };
        setConfigText(JSON.stringify(next, null, 2));
        setJsonError("");
        onUpdate(node.id, { config: next });
    }

    function applyRawConfig(text: string) {
        setConfigText(text);
        try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                setJsonError("");
                onUpdate(node.id, { config: parsed as Record<string, unknown> });
            } else {
                setJsonError("Config must be a JSON object");
            }
        } catch {
            setJsonError("Invalid JSON syntax");
        }
    }

    return (
        <div className="space-y-5 text-sm">
            <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-xs uppercase tracking-wider text-indigo-400 font-semibold">
                        {nodeType.replace(/_/g, " ")}
                    </span>
                    <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onDelete(node.id)}
                        className="text-red-400 hover:text-red-300 disabled:opacity-40 p-1 rounded cursor-pointer"
                        title="Delete node"
                    >
                        <Trash2 size={15} />
                    </button>
                </div>
                <p className="text-xs text-slate-500 font-mono">ID: {node.id}</p>
            </div>

            <div>
                <label className="block text-xs text-slate-400 mb-1.5">Display Name</label>
                <input
                    disabled={disabled}
                    value={node.data.label}
                    onChange={e => onUpdate(node.id, { label: e.target.value.slice(0, 120) })}
                    className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm outline-none focus:border-indigo-500"
                />
            </div>

            {/* Typed Quick Fields */}
            {nodeType === "http_request" && (
                <div className="space-y-3 border border-slate-800 rounded-lg p-3 bg-[#080c14]/60">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">HTTP Method</label>
                        <select
                            disabled={disabled}
                            value={String(config.method ?? "GET")}
                            onChange={e => updateConfigField("method", e.target.value)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        >
                            <option value="GET">GET</option>
                            <option value="POST">POST</option>
                            <option value="PUT">PUT</option>
                            <option value="PATCH">PATCH</option>
                            <option value="DELETE">DELETE</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Target URL (SSRF-guarded)</label>
                        <input
                            disabled={disabled}
                            value={String(config.url ?? "")}
                            onChange={e => updateConfigField("url", e.target.value)}
                            placeholder="https://httpbin.org/get"
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        />
                    </div>
                </div>
            )}

            {nodeType === "conditional_branch" && (
                <div className="space-y-3 border border-slate-800 rounded-lg p-3 bg-[#080c14]/60">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Left Operand / Template</label>
                        <input
                            disabled={disabled}
                            value={String(config.left ?? "")}
                            onChange={e => updateConfigField("left", e.target.value)}
                            placeholder="{{nodes.prev.output.approved}}"
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Operator</label>
                        <select
                            disabled={disabled}
                            value={String(config.operator ?? "equals")}
                            onChange={e => updateConfigField("operator", e.target.value)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        >
                            <option value="equals">equals</option>
                            <option value="notEquals">notEquals</option>
                            <option value="gt">gt</option>
                            <option value="gte">gte</option>
                            <option value="lt">lt</option>
                            <option value="lte">lte</option>
                            <option value="contains">contains</option>
                            <option value="exists">exists</option>
                            <option value="truthy">truthy</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Right Value</label>
                        <input
                            disabled={disabled}
                            value={String(config.right ?? "")}
                            onChange={e => {
                                const raw = e.target.value;
                                if (raw === "true") updateConfigField("right", true);
                                else if (raw === "false") updateConfigField("right", false);
                                else if (raw !== "" && !Number.isNaN(Number(raw))) updateConfigField("right", Number(raw));
                                else updateConfigField("right", raw);
                            }}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        />
                    </div>
                </div>
            )}

            {nodeType === "delay_timer" && (
                <div>
                    <label className="block text-xs text-slate-400 mb-1">Delay (ms, 50-30000)</label>
                    <input
                        type="number"
                        min={50}
                        max={30000}
                        disabled={disabled}
                        value={Number(config.delayMs ?? 500)}
                        onChange={e => updateConfigField("delayMs", Number(e.target.value) || 500)}
                        className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                    />
                </div>
            )}

            {nodeType === "postgres_query" && (
                <div>
                    <label className="block text-xs text-slate-400 mb-1">Restricted DB Operation</label>
                    <select
                        disabled={disabled}
                        value={String(config.operation ?? "count_workflows")}
                        onChange={e => updateConfigField("operation", e.target.value)}
                        className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                    >
                        <option value="count_workflows">count_workflows</option>
                        <option value="list_recent_executions">list_recent_executions</option>
                        <option value="read_workflow_summary">read_workflow_summary</option>
                        <option value="record_workflow_metric">record_workflow_metric</option>
                    </select>
                </div>
            )}

            {nodeType === "email_notification" && (
                <div className="space-y-3 border border-slate-800 rounded-lg p-3 bg-[#080c14]/60">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Recipient</label>
                        <input
                            disabled={disabled}
                            value={String(config.to ?? "")}
                            onChange={e => updateConfigField("to", e.target.value)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Subject</label>
                        <input
                            disabled={disabled}
                            value={String(config.subject ?? "")}
                            onChange={e => updateConfigField("subject", e.target.value)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2 text-sm"
                        />
                    </div>
                </div>
            )}

            {/* Retry & Timeout Policy */}
            <div className="border border-slate-800 rounded-lg p-3 space-y-3">
                <p className="text-xs font-semibold text-slate-300">Fault Tolerance Policy</p>
                <div className="grid grid-cols-2 gap-2">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Max Attempts</label>
                        <input
                            type="number"
                            min={1}
                            max={10}
                            disabled={disabled}
                            value={node.data.retryPolicy?.maxAttempts ?? 3}
                            onChange={e =>
                                onUpdate(node.id, {
                                    retryPolicy: {
                                        ...node.data.retryPolicy,
                                        maxAttempts: Math.max(1, Math.min(10, Number(e.target.value) || 3))
                                    }
                                })
                            }
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-2.5 py-1.5 text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1">Timeout (ms)</label>
                        <input
                            type="number"
                            min={500}
                            max={300000}
                            disabled={disabled}
                            value={node.data.timeoutMs ?? 30000}
                            onChange={e =>
                                onUpdate(node.id, {
                                    timeoutMs: Math.max(500, Number(e.target.value) || 30000)
                                })
                            }
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-2.5 py-1.5 text-sm"
                        />
                    </div>
                </div>
            </div>

            {/* Raw JSON Config */}
            <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                    Node Configuration (JSON, supports {"{{nodes.id.output}}"})
                </label>
                <textarea
                    rows={6}
                    disabled={disabled}
                    value={configText}
                    onChange={e => applyRawConfig(e.target.value)}
                    className="w-full font-mono text-xs bg-[#080c14] border border-slate-700 rounded-lg p-2.5 outline-none focus:border-indigo-500"
                />
                {jsonError && <p className="text-xs text-red-400 mt-1">{jsonError}</p>}
            </div>

            {/* Live Task I/O & Execution Inspection */}
            {taskResult && (
                <div className="border border-slate-800 rounded-lg p-3 bg-[#080c14] space-y-2">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-300">Latest Execution</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full border ${statusBadgeClass(taskResult.status)}`}>
                            {taskResult.status}
                        </span>
                    </div>
                    <div className="text-xs text-slate-400 flex justify-between">
                        <span>Duration: {formatDuration(taskResult.duration)}</span>
                        <span>Attempt: {taskResult.attempt}/{taskResult.maxAttempts}</span>
                    </div>
                    {taskResult.workerId && (
                        <div className="text-xs text-slate-500 font-mono truncate">
                            Worker: {taskResult.workerId}
                        </div>
                    )}
                    {taskResult.error && (
                        <p className="text-xs text-red-400 bg-red-500/10 rounded p-2">{taskResult.error}</p>
                    )}
                    {taskResult.outputData && (
                        <div>
                            <p className="text-xs text-slate-400 mb-1">Output Payload</p>
                            <pre className="text-[11px] font-mono text-emerald-300 bg-slate-950 p-2 rounded overflow-x-auto max-h-48">
                                {JSON.stringify(taskResult.outputData, null, 2)}
                            </pre>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
