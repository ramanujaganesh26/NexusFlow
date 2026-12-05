import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ReactFlow,
    Background,
    Controls,
    MiniMap,
    addEdge,
    useNodesState,
    useEdgesState,
    ReactFlowProvider,
    useReactFlow,
    type Edge,
    type Connection
} from "@xyflow/react";
import {
    ArrowLeft,
    Plus,
    Save,
    Play,
    Square,
    RotateCcw,
    History,
    RefreshCw,
    LoaderCircle,
    X,
    Undo2,
    Redo2,
    Sparkles,
    Sliders,
    GitCommitHorizontal,
    Clock,
    AlertTriangle
} from "lucide-react";
import { isAxiosError } from "axios";
import "@xyflow/react/dist/style.css";

import {
    api,
    workflowApi,
    type ExecutionMode,
    type NodeTypeDefinition,
    type WorkflowData,
    type WorkflowScheduleRecord,
    type WorkflowVersionRecord
} from "../services/workflowApi";
import {
    queueApi,
    subscribeExecutionStream,
    type ExecutionDetails,
    type ExecutionEventRecord,
    type ExecutionRecord
} from "../services/queueApi";
import NexusNode, { type NexusFlowNode, type NexusNodeData } from "./NexusNode";
import NodeInspector from "./NodeInspector";
import { formatDuration, statusBadgeClass } from "../utils/statusStyles";

interface Props {
    workflow: WorkflowData;
    onBack: () => void;
}

interface SnapshotState {
    nodes: NexusFlowNode[];
    edges: Edge[];
}

const nodeTypes = { nexusNode: NexusNode };

function getErrorMessage(error: unknown) {
    if (isAxiosError(error)) {
        const message = error.response?.data?.error;
        return typeof message === "string" ? message : error.message;
    }
    return error instanceof Error ? error.message : "Unexpected error";
}

function autoLayoutDag(nodes: NexusFlowNode[], edges: Edge[]): NexusFlowNode[] {
    if (nodes.length === 0) return nodes;
    const inDegree = new Map<string, number>();
    const children = new Map<string, string[]>();
    for (const n of nodes) {
        inDegree.set(n.id, 0);
        children.set(n.id, []);
    }
    for (const e of edges) {
        if (children.has(e.source) && inDegree.has(e.target)) {
            children.get(e.source)!.push(e.target);
            inDegree.set(e.target, inDegree.get(e.target)! + 1);
        }
    }

    const level = new Map<string, number>();
    const queue = nodes.filter(n => (inDegree.get(n.id) ?? 0) === 0).map(n => n.id);
    for (const id of queue) level.set(id, 0);

    let idx = 0;
    while (idx < queue.length) {
        const current = queue[idx++]!;
        const curLevel = level.get(current) ?? 0;
        for (const next of children.get(current) ?? []) {
            level.set(next, Math.max(level.get(next) ?? 0, curLevel + 1));
            const deg = (inDegree.get(next) ?? 1) - 1;
            inDegree.set(next, deg);
            if (deg === 0) queue.push(next);
        }
    }

    const columns = new Map<number, NexusFlowNode[]>();
    for (const n of nodes) {
        const col = level.get(n.id) ?? 0;
        if (!columns.has(col)) columns.set(col, []);
        columns.get(col)!.push(n);
    }

    const posMap = new Map<string, { x: number; y: number }>();
    for (const [col, list] of columns.entries()) {
        list.forEach((n, row) => {
            posMap.set(n.id, { x: 60 + col * 280, y: 80 + row * 140 });
        });
    }

    return nodes.map(n => ({
        ...n,
        position: posMap.get(n.id) ?? n.position
    }));
}

function ExecutionSummaryPanel({
    execution,
    events,
    onRetry,
    onCancel
}: {
    execution: ExecutionDetails;
    events: ExecutionEventRecord[];
    onRetry?: () => void;
    onCancel?: () => void;
}) {
    const completed = execution.tasks.filter(t => t.status === "completed").length;
    const progressPct =
        execution.progressPct ??
        (execution.totalTasks > 0 ? Math.round((completed / execution.totalTasks) * 100) : 0);
    const active = execution.status === "running" || execution.status === "queued";

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
                <span className={`px-2.5 py-1 rounded-full text-xs border uppercase font-semibold ${statusBadgeClass(execution.status)}`}>
                    {execution.status}
                </span>
                <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    {execution.executionMode === "real" ? "Real Mode" : "Simulation"}
                </span>
            </div>

            <div>
                <div className="flex justify-between text-xs text-slate-400 mb-1">
                    <span>Progress ({completed}/{execution.totalTasks} tasks)</span>
                    <span>{progressPct}%</span>
                </div>
                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div
                        className={`h-full transition-all duration-300 ${
                            execution.status === "failed"
                                ? "bg-red-500"
                                : execution.status === "completed"
                                    ? "bg-emerald-500"
                                    : "bg-indigo-500"
                        }`}
                        style={{ width: `${progressPct}%` }}
                    />
                </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-3">
                    <p className="text-xs text-slate-400">Duration</p>
                    <p className="text-lg font-bold">{formatDuration(execution.duration)}</p>
                </div>
                <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-3">
                    <p className="text-xs text-slate-400">Attempt</p>
                    <p className="text-lg font-bold">#{execution.attempt}</p>
                </div>
            </div>

            {active && onCancel && (
                <button
                    onClick={onCancel}
                    className="w-full flex items-center justify-center gap-2 bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                    <Square size={14} /> Cancel Execution
                </button>
            )}

            {(execution.status === "failed" || execution.status === "cancelled") && onRetry && (
                <button
                    onClick={onRetry}
                    className="w-full flex items-center justify-center gap-2 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                    <RotateCcw size={14} /> Retry from Checkpoint
                </button>
            )}

            {execution.error && (
                <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-2.5">
                    {execution.error}
                </p>
            )}

            <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                    Tasks
                </h3>
                <div className="space-y-2">
                    {execution.tasks.map(task => (
                        <div key={task.nodeId} className="border border-slate-800 bg-[#080c14]/70 rounded-lg p-2.5">
                            <div className="flex justify-between items-center gap-2">
                                <span className="font-medium text-xs truncate">{task.name}</span>
                                <span className={`text-[11px] px-2 py-0.5 rounded-full border capitalize ${statusBadgeClass(task.status)}`}>
                                    {task.status}
                                </span>
                            </div>
                            <div className="flex justify-between text-[11px] text-slate-500 mt-1.5">
                                <span>Stage {task.stage} · Try {task.attempt}/{task.maxAttempts}</span>
                                <span>{formatDuration(task.duration)}</span>
                            </div>
                            {task.workerId && (
                                <p className="text-[10px] font-mono text-slate-500 mt-1 truncate">
                                    Worker: {task.workerId}
                                </p>
                            )}
                            {task.error && (
                                <p className="text-[11px] text-red-400 mt-1">{task.error}</p>
                            )}
                        </div>
                    ))}
                </div>
            </div>

            {events.length > 0 && (
                <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                        Live Execution Logs ({events.length})
                    </h3>
                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 max-h-56 overflow-y-auto space-y-1.5 font-mono text-[11px]">
                        {events.map(ev => (
                            <div key={ev.id} className="leading-relaxed">
                                <span className="text-slate-500">
                                    {new Date(ev.createdAt).toLocaleTimeString()}{" "}
                                </span>
                                <span
                                    className={
                                        ev.level === "error"
                                            ? "text-red-400"
                                            : ev.level === "warn"
                                                ? "text-amber-300"
                                                : "text-slate-300"
                                    }
                                >
                                    {ev.message}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <p className="text-[11px] text-slate-500 font-mono break-all">
                ID: {execution.id}
            </p>
        </div>
    );
}

function EditorInner({ workflow, onBack }: Props) {
    const reactFlow = useReactFlow();

    const [nodes, setNodes, onNodesChange] = useNodesState<NexusFlowNode>([]);
    const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
    const [nodeDefs, setNodeDefs] = useState<NodeTypeDefinition[]>([]);

    const [ready, setReady] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [running, setRunning] = useState(false);
    const [message, setMessage] = useState("");
    const [failed, setFailed] = useState(false);
    const [executionMode, setExecutionMode] = useState<ExecutionMode>("simulation");

    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [panel, setPanel] = useState<"inspector" | "summary" | "history" | "versions" | null>(null);
    const [mobileLibraryOpen, setMobileLibraryOpen] = useState(false);

    const [activeExecution, setActiveExecution] = useState<ExecutionDetails | null>(null);
    const [liveEvents, setLiveEvents] = useState<ExecutionEventRecord[]>([]);
    const [historyRecords, setHistoryRecords] = useState<ExecutionRecord[]>([]);
    const [versions, setVersions] = useState<WorkflowVersionRecord[]>([]);
    const [schedules, setSchedules] = useState<WorkflowScheduleRecord[]>([]);
    const [newCron, setNewCron] = useState("*/15 * * * *");

    const undoStack = useRef<SnapshotState[]>([]);
    const redoStack = useRef<SnapshotState[]>([]);
    const [canUndo, setCanUndo] = useState(false);
    const [canRedo, setCanRedo] = useState(false);
    const streamCleanup = useRef<(() => void) | null>(null);

    const busy = saving || running;

    const pushUndoSnapshot = useCallback((currNodes: NexusFlowNode[], currEdges: Edge[]) => {
        undoStack.current = [
            ...undoStack.current.slice(-24),
            {
                nodes: currNodes.map(n => ({ ...n, data: { ...n.data } })),
                edges: currEdges.map(e => ({ ...e }))
            }
        ];
        redoStack.current = [];
        setCanUndo(true);
        setCanRedo(false);
        setDirty(true);
    }, []);

    // Load initial graph & node type catalog
    useEffect(() => {
        let cancelled = false;

        Promise.all([
            api.get<{ nodes: NexusFlowNode[]; edges: Edge[] }>(`/workflows/${workflow.id}/graph`),
            workflowApi.getNodeTypes()
        ])
            .then(([graphRes, defs]) => {
                if (cancelled) return;
                const loadedNodes = (graphRes.data.nodes ?? []).map(n => ({
                    ...n,
                    type: "nexusNode" as const
                }));
                setNodes(loadedNodes);
                setEdges(graphRes.data.edges ?? []);
                setNodeDefs(defs);
                setReady(true);
                setDirty(false);
            })
            .catch(err => {
                if (!cancelled) {
                    setFailed(true);
                    setMessage(getErrorMessage(err));
                }
            });

        return () => {
            cancelled = true;
            streamCleanup.current?.();
        };
    }, [workflow.id, setNodes, setEdges]);

    const loadHistory = useCallback(async () => {
        try {
            const res = await api.get<ExecutionRecord[]>(`/workflows/${workflow.id}/executions`);
            setHistoryRecords(res.data);
        } catch (err) {
            setFailed(true);
            setMessage(getErrorMessage(err));
        }
    }, [workflow.id]);

    const loadVersionsAndSchedules = useCallback(async () => {
        try {
            const [ver, sched] = await Promise.all([
                workflowApi.getVersions(workflow.id),
                workflowApi.getSchedules(workflow.id)
            ]);
            setVersions(ver);
            setSchedules(sched);
        } catch (err) {
            setFailed(true);
            setMessage(getErrorMessage(err));
        }
    }, [workflow.id]);

    const persistGraph = useCallback(async () => {
        const payload = {
            nodes: nodes.map(n => ({
                id: n.id,
                type: "nexusNode",
                position: n.position,
                data: {
                    label: n.data.label,
                    nodeType: n.data.nodeType ?? "data_transform",
                    description: n.data.description,
                    config: n.data.config ?? {},
                    retryPolicy: n.data.retryPolicy,
                    timeoutMs: n.data.timeoutMs
                }
            })),
            edges: edges.map(e => ({
                id: e.id,
                source: e.source,
                target: e.target,
                sourceHandle: e.sourceHandle ?? null,
                targetHandle: e.targetHandle ?? null,
                condition:
                    e.sourceHandle === "true" || e.sourceHandle === "false"
                        ? (e.sourceHandle as "true" | "false")
                        : undefined,
                label: typeof e.label === "string" ? e.label : undefined
            }))
        };

        await api.put(`/workflows/${workflow.id}/graph`, payload);
        setDirty(false);
    }, [workflow.id, nodes, edges]);

    const saveWorkflow = useCallback(async () => {
        setSaving(true);
        setFailed(false);
        setMessage("");
        try {
            await persistGraph();
            setMessage("Workflow saved successfully");
        } catch (err) {
            setFailed(true);
            setMessage(getErrorMessage(err));
        } finally {
            setSaving(false);
        }
    }, [persistGraph]);

    const handleUndo = useCallback(() => {
        const prev = undoStack.current.pop();
        if (!prev) return;
        redoStack.current.push({ nodes, edges });
        setNodes(prev.nodes);
        setEdges(prev.edges);
        setCanUndo(undoStack.current.length > 0);
        setCanRedo(redoStack.current.length > 0);
        setDirty(true);
    }, [nodes, edges, setNodes, setEdges]);

    const handleRedo = useCallback(() => {
        const next = redoStack.current.pop();
        if (!next) return;
        undoStack.current.push({ nodes, edges });
        setNodes(next.nodes);
        setEdges(next.edges);
        setCanUndo(undoStack.current.length > 0);
        setCanRedo(redoStack.current.length > 0);
        setDirty(true);
    }, [nodes, edges, setNodes, setEdges]);

    // Keyboard shortcuts: Ctrl+S, Ctrl+Z, Ctrl+Y
    useEffect(() => {
        function onKeyDown(e: KeyboardEvent) {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                if (ready && !busy) void saveWorkflow();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
                if (document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
                    e.preventDefault();
                    handleUndo();
                }
            } else if (
                ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
                ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")
            ) {
                if (document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
                    e.preventDefault();
                    handleRedo();
                }
            }
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [ready, busy, saveWorkflow, handleUndo, handleRedo]);

    function addTaskFromDef(def: NodeTypeDefinition, position?: { x: number; y: number }) {
        pushUndoSnapshot(nodes, edges);
        const newNode: NexusFlowNode = {
            id: crypto.randomUUID(),
            type: "nexusNode",
            position: position ?? {
                x: 80 + (nodes.length % 4) * 260,
                y: 80 + Math.floor(nodes.length / 4) * 140
            },
            data: {
                label: def.label,
                nodeType: def.type,
                config: { ...def.defaultConfig },
                retryPolicy: { maxAttempts: 3, backoffType: "exponential", delayMs: 1500 },
                timeoutMs: 30000
            }
        };
        setNodes(curr => [...curr, newNode]);
        setSelectedNodeId(newNode.id);
        setPanel("inspector");
    }

    function onConnect(connection: Connection) {
        if (busy || connection.source === connection.target) return;
        pushUndoSnapshot(nodes, edges);
        const label =
            connection.sourceHandle === "true" || connection.sourceHandle === "false"
                ? connection.sourceHandle
                : undefined;
        setEdges(curr =>
            addEdge(
                {
                    ...connection,
                    label,
                    animated: false
                },
                curr
            )
        );
    }

    function updateNodeData(nodeId: string, patch: Partial<NexusNodeData>) {
        setDirty(true);
        setNodes(curr =>
            curr.map(item =>
                item.id === nodeId
                    ? { ...item, data: { ...item.data, ...patch } }
                    : item
            )
        );
    }

    function deleteNode(nodeId: string) {
        pushUndoSnapshot(nodes, edges);
        setNodes(curr => curr.filter(n => n.id !== nodeId));
        setEdges(curr => curr.filter(e => e.source !== nodeId && e.target !== nodeId));
        if (selectedNodeId === nodeId) {
            setSelectedNodeId(null);
            setPanel(null);
        }
    }

    function handleAutoLayout() {
        pushUndoSnapshot(nodes, edges);
        setNodes(curr => autoLayoutDag(curr, edges));
        setTimeout(() => reactFlow.fitView({ padding: 0.2 }), 50);
    }

    function watchExecution(executionId: string) {
        streamCleanup.current?.();
        setLiveEvents([]);
        setRunning(true);
        setPanel("summary");

        const cleanup = subscribeExecutionStream(executionId, {
            onSnapshot: snapshot => {
                setActiveExecution(snapshot);
                const taskMap = new Map(snapshot.tasks.map(t => [t.nodeId, t]));
                setNodes(curr =>
                    curr.map(n => {
                        const t = taskMap.get(n.id);
                        return {
                            ...n,
                            data: {
                                ...n.data,
                                execStatus: t?.status,
                                execDuration: t?.duration,
                                execAttempt: t?.attempt,
                                execWorkerId: t?.workerId
                            }
                        };
                    })
                );

                if (
                    snapshot.status === "completed" ||
                    snapshot.status === "failed" ||
                    snapshot.status === "cancelled"
                ) {
                    setRunning(false);
                    setFailed(snapshot.status === "failed");
                    setMessage(
                        snapshot.status === "completed"
                            ? "Distributed execution completed"
                            : snapshot.status === "cancelled"
                                ? "Execution cancelled"
                                : snapshot.error || "Execution failed"
                    );
                    cleanup();
                    streamCleanup.current = null;
                }
            },
            onEvent: ev => {
                setLiveEvents(curr =>
                    curr.some(existing => existing.id === ev.id) ? curr : [...curr, ev]
                );
            }
        });

        streamCleanup.current = cleanup;
    }

    async function runDistributedWorkflow() {
        setRunning(true);
        setFailed(false);
        setActiveExecution(null);
        setPanel("summary");
        setMessage("Saving & queueing workflow...");

        try {
            await persistGraph();
            const receipt = await queueApi.queueWorkflow(workflow.id, { executionMode });
            setMessage(`Queued execution ${receipt.executionId.slice(0, 8)}...`);
            watchExecution(receipt.executionId);
        } catch (err) {
            setRunning(false);
            setFailed(true);
            setMessage(getErrorMessage(err));
        }
    }

    async function handleRetryExecution() {
        if (!activeExecution) return;
        try {
            setFailed(false);
            setMessage("Re-queueing execution from checkpoints...");
            await queueApi.retryExecution(activeExecution.id);
            watchExecution(activeExecution.id);
        } catch (err) {
            setFailed(true);
            setMessage(getErrorMessage(err));
        }
    }

    async function handleCancelExecution() {
        if (!activeExecution) return;
        try {
            await queueApi.cancelExecution(activeExecution.id);
            setMessage("Cancellation requested...");
        } catch (err) {
            setFailed(true);
            setMessage(getErrorMessage(err));
        }
    }

    async function openHistoryExecution(executionId: string) {
        try {
            const detail = await queueApi.getExecution(executionId);
            setActiveExecution(detail);
            setLiveEvents(detail.events ?? []);
            const taskMap = new Map(detail.tasks.map(t => [t.nodeId, t]));
            setNodes(curr =>
                curr.map(n => {
                    const t = taskMap.get(n.id);
                    return {
                        ...n,
                        data: {
                            ...n.data,
                            execStatus: t?.status,
                            execDuration: t?.duration,
                            execAttempt: t?.attempt,
                            execWorkerId: t?.workerId
                        }
                    };
                })
            );
            setPanel("summary");
        } catch (err) {
            setFailed(true);
            setMessage(getErrorMessage(err));
        }
    }

    const displayEdges = useMemo(
        () =>
            edges.map(e => ({
                ...e,
                animated: running,
                style: { stroke: running ? "#6366f1" : "#475569", strokeWidth: 2 }
            })),
        [edges, running]
    );

    const selectedNode = useMemo(
        () => nodes.find(n => n.id === selectedNodeId) ?? null,
        [nodes, selectedNodeId]
    );

    const selectedTaskResult = useMemo(
        () => activeExecution?.tasks.find(t => t.nodeId === selectedNodeId),
        [activeExecution, selectedNodeId]
    );

    const groupedDefs = useMemo(
        () => ({
            trigger: nodeDefs.filter(d => d.category === "trigger"),
            processing: nodeDefs.filter(d => d.category === "processing"),
            action: nodeDefs.filter(d => d.category === "action")
        }),
        [nodeDefs]
    );

    const categoryLabels: Record<"trigger" | "processing" | "action", string> = {
        trigger: "Triggers",
        processing: "Processing",
        action: "Actions"
    };

    useEffect(() => {
        if (!ready) return;
        const timer = setTimeout(() => {
            void reactFlow.fitView({ padding: 0.18, duration: 200 });
        }, 80);
        return () => clearTimeout(timer);
    }, [panel, ready, reactFlow]);

    return (
        <div className="flex flex-col h-screen bg-[#080c14]">
            {/* Top Toolbar */}
            <header className="flex flex-wrap items-center justify-between gap-3 bg-[#0c111c] border-b border-slate-800 px-5 py-3">
                <div className="flex items-center gap-4">
                    <button
                        onClick={onBack}
                        disabled={running}
                        aria-label="Back"
                        className="p-2 rounded-lg hover:bg-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer"
                    >
                        <ArrowLeft size={20} />
                    </button>

                    <div>
                        <div className="flex items-center gap-2.5">
                            <h1 className="text-lg font-bold">{workflow.name}</h1>
                            {dirty && (
                                <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    Unsaved changes
                                </span>
                            )}
                        </div>
                        <p className="text-xs text-slate-400">
                            Visual DAG Designer · Ctrl+S Save · Ctrl+Z Undo
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        onClick={() => setMobileLibraryOpen(v => !v)}
                        className="md:hidden flex items-center gap-1.5 border border-slate-700 hover:bg-slate-800 px-2.5 py-2 rounded-lg text-xs cursor-pointer"
                    >
                        <Plus size={15} /> Tasks
                    </button>
                    <button
                        onClick={handleUndo}
                        disabled={busy || !canUndo}
                        title="Undo (Ctrl+Z)"
                        className="p-2 border border-slate-700 hover:bg-slate-800 rounded-lg disabled:opacity-40 cursor-pointer"
                    >
                        <Undo2 size={16} />
                    </button>
                    <button
                        onClick={handleRedo}
                        disabled={busy || !canRedo}
                        title="Redo (Ctrl+Y)"
                        className="p-2 border border-slate-700 hover:bg-slate-800 rounded-lg disabled:opacity-40 cursor-pointer"
                    >
                        <Redo2 size={16} />
                    </button>
                    <button
                        onClick={handleAutoLayout}
                        disabled={busy || nodes.length === 0}
                        title="Auto-layout DAG"
                        className="flex items-center gap-1.5 border border-slate-700 hover:bg-slate-800 px-3 py-2 rounded-lg text-xs disabled:opacity-40 cursor-pointer"
                    >
                        <Sparkles size={15} /> Layout
                    </button>

                    <select
                        value={executionMode}
                        disabled={busy}
                        onChange={e => setExecutionMode(e.target.value as ExecutionMode)}
                        className="bg-[#080c14] border border-slate-700 rounded-lg px-2.5 py-2 text-xs"
                        title="Execution Mode"
                    >
                        <option value="simulation">Simulation Mode</option>
                        <option value="real">Real Execution Mode</option>
                    </select>

                    <button
                        disabled={busy}
                        onClick={() => {
                            setPanel("versions");
                            void loadVersionsAndSchedules();
                        }}
                        className="flex items-center gap-1.5 border border-slate-700 hover:bg-slate-800 px-3 py-2 rounded-lg text-xs disabled:opacity-40 cursor-pointer"
                    >
                        <GitCommitHorizontal size={15} /> Versions
                    </button>

                    <button
                        disabled={busy}
                        onClick={() => {
                            setPanel("history");
                            void loadHistory();
                        }}
                        className="flex items-center gap-1.5 border border-slate-700 hover:bg-slate-800 px-3 py-2 rounded-lg text-xs disabled:opacity-40 cursor-pointer"
                    >
                        <History size={15} /> History
                    </button>

                    <button
                        disabled={!ready || busy}
                        onClick={() => void saveWorkflow()}
                        className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 rounded-lg text-xs font-medium disabled:opacity-50 cursor-pointer"
                    >
                        <Save size={15} /> {saving ? "Saving..." : "Save"}
                    </button>

                    <button
                        disabled={!ready || busy || nodes.length === 0}
                        onClick={() => void runDistributedWorkflow()}
                        className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 rounded-lg text-xs font-medium disabled:opacity-50 cursor-pointer"
                    >
                        {running ? <LoaderCircle size={15} className="animate-spin" /> : <Play size={15} />}
                        {running ? "Running..." : "Execute"}
                    </button>
                </div>
            </header>

            {message && (
                <div
                    role="status"
                    className={`px-5 py-2 text-xs border-b border-slate-800 flex items-center gap-2 ${
                        failed ? "bg-red-950/30 text-red-400" : "bg-[#0c111c] text-slate-300"
                    }`}
                >
                    {failed && <AlertTriangle size={14} />}
                    {message}
                </div>
            )}

            <div className="flex flex-1 min-h-0 relative overflow-hidden">
                {/* Categorized Task Library */}
                <aside
                    className={`${
                        mobileLibraryOpen ? "flex absolute inset-y-0 left-0 z-30" : "hidden md:block"
                    } w-60 shrink-0 bg-[#0c111c] border-r border-slate-800 p-4 overflow-y-auto flex-col space-y-5`}
                >
                    <div className="flex items-center justify-between">
                        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                            Task Library
                        </h2>
                        <button
                            onClick={() => setMobileLibraryOpen(false)}
                            className="md:hidden text-slate-400 hover:text-white"
                            aria-label="Close library"
                        >
                            <X size={16} />
                        </button>
                    </div>

                    {(["trigger", "processing", "action"] as const).map(cat => (
                        <div key={cat}>
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                                {categoryLabels[cat]}
                            </p>
                            <div className="space-y-1.5">
                                {groupedDefs[cat].map(def => (
                                    <button
                                        key={def.type}
                                        draggable={ready && !busy}
                                        onDragStart={e => {
                                            e.dataTransfer.setData("application/nexusflow-node", JSON.stringify(def));
                                            e.dataTransfer.effectAllowed = "move";
                                        }}
                                        disabled={!ready || busy}
                                        onClick={() => addTaskFromDef(def)}
                                        className="flex items-center gap-2 w-full border border-slate-800 hover:border-indigo-500 bg-[#080c14]/70 rounded-lg px-2.5 py-2 text-xs text-left disabled:opacity-40 cursor-pointer transition-colors"
                                        title={def.description}
                                    >
                                        <Plus size={13} className="text-indigo-400 shrink-0" />
                                        <span className="truncate">{def.label}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                </aside>

                {/* Canvas */}
                <main
                    className="flex-1 min-w-0"
                    onDragOver={e => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={e => {
                        e.preventDefault();
                        const raw = e.dataTransfer.getData("application/nexusflow-node");
                        if (!raw || !ready || busy) return;
                        try {
                            const def = JSON.parse(raw) as NodeTypeDefinition;
                            const pos = reactFlow.screenToFlowPosition({
                                x: e.clientX,
                                y: e.clientY
                            });
                            addTaskFromDef(def, pos);
                        } catch {
                            // ignore invalid drop
                        }
                    }}
                >
                    {ready ? (
                        <ReactFlow<NexusFlowNode, Edge>
                            nodes={nodes}
                            edges={displayEdges}
                            nodeTypes={nodeTypes}
                            onNodesChange={changes => {
                                if (changes.some(c => c.type === "remove")) setDirty(true);
                                onNodesChange(changes);
                            }}
                            onEdgesChange={changes => {
                                if (changes.some(c => c.type === "remove")) setDirty(true);
                                onEdgesChange(changes);
                            }}
                            onConnect={onConnect}
                            onNodeClick={(_e, node) => {
                                setSelectedNodeId(node.id);
                                setPanel("inspector");
                            }}
                            nodesDraggable={!busy}
                            nodesConnectable={!busy}
                            deleteKeyCode={busy ? null : ["Backspace", "Delete"]}
                            colorMode="dark"
                            fitView
                        >
                            <Background gap={20} size={1} />
                            <Controls />
                            <MiniMap className="!bg-[#0c111c] !border-slate-800" />
                        </ReactFlow>
                    ) : (
                        <div className="p-8 text-slate-400 text-sm">
                            {message || "Loading workflow..."}
                        </div>
                    )}
                </main>

                {/* Right Side Panel */}
                {panel && (
                    <aside className="absolute md:static inset-y-0 right-0 z-30 w-full sm:w-96 shrink-0 bg-[#0c111c] border-l border-slate-800 p-5 overflow-y-auto">
                        <div className="flex justify-between items-center mb-4 pb-3 border-b border-slate-800">
                            <div className="flex items-center gap-2 text-sm font-bold">
                                {panel === "inspector" && <><Sliders size={16} className="text-indigo-400" /> Node Configuration</>}
                                {panel === "summary" && <><Play size={16} className="text-emerald-400" /> Execution Monitor</>}
                                {panel === "history" && <><History size={16} className="text-indigo-400" /> Execution History</>}
                                {panel === "versions" && <><Clock size={16} className="text-indigo-400" /> Versions & Schedules</>}
                            </div>
                            <button
                                onClick={() => setPanel(null)}
                                aria-label="Close panel"
                                className="p-1 text-slate-400 hover:text-white cursor-pointer"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {panel === "inspector" && (
                            selectedNode ? (
                                <NodeInspector
                                    key={selectedNode.id}
                                    node={selectedNode}
                                    taskResult={selectedTaskResult}
                                    disabled={busy}
                                    onUpdate={updateNodeData}
                                    onDelete={deleteNode}
                                />
                            ) : (
                                <p className="text-xs text-slate-400">Select a node on the canvas to configure it.</p>
                            )
                        )}

                        {panel === "summary" && (
                            activeExecution ? (
                                <ExecutionSummaryPanel
                                    execution={activeExecution}
                                    events={liveEvents}
                                    onRetry={handleRetryExecution}
                                    onCancel={handleCancelExecution}
                                />
                            ) : (
                                <div className="flex items-center gap-3 text-indigo-400 text-sm">
                                    <LoaderCircle className="animate-spin" size={18} />
                                    {message || "Waiting for execution state..."}
                                </div>
                            )
                        )}

                        {panel === "history" && (
                            <div className="space-y-3">
                                <button
                                    onClick={() => void loadHistory()}
                                    className="flex items-center gap-1.5 text-xs text-indigo-400 hover:text-indigo-300 cursor-pointer"
                                >
                                    <RefreshCw size={14} /> Refresh
                                </button>
                                {historyRecords.length === 0 ? (
                                    <p className="text-xs text-slate-400">No executions recorded yet.</p>
                                ) : (
                                    historyRecords.map(rec => (
                                        <button
                                            key={rec.id}
                                            onClick={() => void openHistoryExecution(rec.id)}
                                            className="w-full text-left border border-slate-800 hover:border-indigo-500 rounded-lg p-3 space-y-1.5 cursor-pointer"
                                        >
                                            <div className="flex justify-between items-center">
                                                <span className="text-xs font-mono text-slate-300">#{rec.id.slice(0, 8)}</span>
                                                <span className={`text-[11px] px-2 py-0.5 rounded-full border uppercase ${statusBadgeClass(rec.status)}`}>
                                                    {rec.status}
                                                </span>
                                            </div>
                                            <div className="flex justify-between text-[11px] text-slate-400">
                                                <span>{new Date(rec.startedAt).toLocaleString()}</span>
                                                <span>{formatDuration(rec.duration)}</span>
                                            </div>
                                        </button>
                                    ))
                                )}
                            </div>
                        )}

                        {panel === "versions" && (
                            <div className="space-y-6">
                                <div>
                                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                                        Cron Schedules
                                    </h3>
                                    <form
                                        onSubmit={async e => {
                                            e.preventDefault();
                                            try {
                                                await workflowApi.createSchedule(workflow.id, newCron);
                                                await loadVersionsAndSchedules();
                                            } catch (err) {
                                                setFailed(true);
                                                setMessage(getErrorMessage(err));
                                            }
                                        }}
                                        className="flex gap-2 mb-3"
                                    >
                                        <input
                                            value={newCron}
                                            onChange={e => setNewCron(e.target.value)}
                                            placeholder="*/15 * * * *"
                                            className="flex-1 bg-[#080c14] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                                        />
                                        <button
                                            type="submit"
                                            className="bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
                                        >
                                            Add
                                        </button>
                                    </form>
                                    <div className="space-y-2">
                                        {schedules.map(s => (
                                            <div key={s.id} className="flex justify-between items-center border border-slate-800 rounded-lg px-3 py-2 text-xs">
                                                <span className="font-mono">{s.cronExpression}</span>
                                                <button
                                                    onClick={async () => {
                                                        await workflowApi.deleteSchedule(workflow.id, s.id);
                                                        await loadVersionsAndSchedules();
                                                    }}
                                                    className="text-red-400 hover:text-red-300 text-xs cursor-pointer"
                                                >
                                                    Remove
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                                        Version History
                                    </h3>
                                    <div className="space-y-2">
                                        {versions.map(v => (
                                            <div key={v.id} className="border border-slate-800 rounded-lg p-3 text-xs space-y-1.5">
                                                <div className="flex justify-between items-center">
                                                    <span className="font-semibold text-indigo-400">v{v.version}</span>
                                                    <button
                                                        onClick={async () => {
                                                            await workflowApi.restoreVersion(workflow.id, v.version);
                                                            const res = await api.get<{ nodes: NexusFlowNode[]; edges: Edge[] }>(`/workflows/${workflow.id}/graph`);
                                                            setNodes(res.data.nodes.map(n => ({ ...n, type: "nexusNode" as const })));
                                                            setEdges(res.data.edges);
                                                            setDirty(false);
                                                            await loadVersionsAndSchedules();
                                                        }}
                                                        className="text-indigo-400 hover:underline cursor-pointer"
                                                    >
                                                        Restore
                                                    </button>
                                                </div>
                                                <p className="text-slate-400">{v.changelog || "Saved graph"}</p>
                                                <p className="text-[11px] text-slate-500">
                                                    {new Date(v.createdAt).toLocaleString()}
                                                </p>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        )}
                    </aside>
                )}
            </div>

            <footer className="flex items-center justify-between border-t border-slate-800 bg-[#0c111c] px-5 py-2 text-xs text-slate-400">
                <div className="flex gap-5">
                    <span>Nodes: {nodes.length}</span>
                    <span>Connections: {edges.length}</span>
                </div>
                <span>NexusFlow Distributed Orchestration Engine v2.0</span>
            </footer>
        </div>
    );
}

export default function WorkflowEditor(props: Props) {
    return (
        <ReactFlowProvider>
            <EditorInner {...props} />
        </ReactFlowProvider>
    );
}
