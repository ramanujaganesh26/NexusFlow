import { useCallback, useEffect, useMemo, useState } from "react";
import {
    Workflow,
    LayoutDashboard,
    Activity,
    Server,
    Settings,
    Layers,
    Plus,
    Search,
    Pencil,
    Trash2,
    RefreshCw,
    X,
    GitBranch,
    Copy,
    Download,
    Upload,
    Sparkles,
    Shield,
    ListChecks,
    LogOut,
    Power,
    Menu
} from "lucide-react";

import WorkflowEditor from "./components/WorkflowEditor";
import { useAuth } from "./context/AuthContext";
import OverviewPage from "./pages/OverviewPage";
import ExecutionsPage from "./pages/ExecutionsPage";
import WorkersPage from "./pages/WorkersPage";
import QueuePage from "./pages/QueuePage";
import SettingsPage from "./pages/SettingsPage";
import AdminPage from "./pages/AdminPage";
import {
    workflowApi,
    type WorkflowData,
    type WorkflowTemplateRecord
} from "./services/workflowApi";

type NavSection =
    | "overview"
    | "workflows"
    | "executions"
    | "workers"
    | "queues"
    | "settings"
    | "admin";

function App() {
    const { user, logout, loggingOut } = useAuth();
    const isAdmin = user.role === "ADMIN";

    const [activeNav, setActiveNav] = useState<NavSection>("workflows");
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [selectedExecutionId, setSelectedExecutionId] = useState<string | undefined>(undefined);
    const [selectedWorkflow, setSelectedWorkflow] = useState<WorkflowData | null>(null);

    const [workflows, setWorkflows] = useState<WorkflowData[]>([]);
    const [templates, setTemplates] = useState<WorkflowTemplateRecord[]>([]);
    const [connected, setConnected] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState("all");
    const [sortBy, setSortBy] = useState<"createdAt" | "name" | "status">("createdAt");
    const [page, setPage] = useState(1);
    const pageSize = 8;

    const [showModal, setShowModal] = useState(false);
    const [showTemplates, setShowTemplates] = useState(false);
    const [showImport, setShowImport] = useState(false);
    const [importJsonText, setImportJsonText] = useState("");
    const [importError, setImportError] = useState("");

    const [editing, setEditing] = useState<WorkflowData | null>(null);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [status, setStatus] = useState<WorkflowData["status"]>("inactive");
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState("");

    const loadWorkflows = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const data = await workflowApi.getAll();
            setWorkflows(data);
            setConnected(true);
        } catch {
            setConnected(false);
            setError("Unable to load workflows.");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        workflowApi
            .getAll()
            .then(data => {
                if (!cancelled) {
                    setWorkflows(data);
                    setConnected(true);
                    setError("");
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setConnected(false);
                    setError("Unable to load workflows.");
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });
        return () => {
            cancelled = true;
        };
    }, []);

    async function openTemplatesModal() {
        setShowTemplates(true);
        try {
            const list = await workflowApi.listTemplates();
            setTemplates(list);
        } catch {
            setError("Unable to load workflow templates.");
        }
    }

    function openCreateModal() {
        setEditing(null);
        setName("");
        setDescription("");
        setStatus("inactive");
        setFormError("");
        setShowModal(true);
    }

    function openEditModal(workflow: WorkflowData) {
        setEditing(workflow);
        setName(workflow.name);
        setDescription(workflow.description ?? "");
        setStatus(workflow.status);
        setFormError("");
        setShowModal(true);
    }

    async function saveWorkflow() {
        if (!name.trim()) {
            setFormError("Workflow name is required.");
            return;
        }
        setSaving(true);
        setFormError("");
        try {
            if (editing) {
                await workflowApi.update(editing.id, name.trim(), status, description);
            } else {
                await workflowApi.create(name.trim(), description);
            }
            setShowModal(false);
            await loadWorkflows();
        } catch {
            setFormError("Unable to save workflow.");
        } finally {
            setSaving(false);
        }
    }

    async function toggleWorkflowStatus(workflow: WorkflowData) {
        const nextStatus = workflow.status === "active" ? "inactive" : "active";
        try {
            await workflowApi.update(workflow.id, workflow.name, nextStatus);
            await loadWorkflows();
        } catch {
            setError("Unable to toggle workflow status.");
        }
    }

    async function duplicateWorkflow(workflow: WorkflowData) {
        try {
            await workflowApi.duplicate(workflow.id);
            await loadWorkflows();
        } catch {
            setError("Unable to duplicate workflow.");
        }
    }

    async function exportWorkflow(workflow: WorkflowData) {
        try {
            const bundle = await workflowApi.exportJson(workflow.id);
            const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${workflow.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.nexusflow.json`;
            a.click();
            URL.revokeObjectURL(url);
        } catch {
            setError("Unable to export workflow.");
        }
    }

    async function handleImport(e: React.FormEvent) {
        e.preventDefault();
        setImportError("");
        try {
            const parsed = JSON.parse(importJsonText);
            await workflowApi.importJson(parsed);
            setShowImport(false);
            setImportJsonText("");
            await loadWorkflows();
        } catch {
            setImportError("Invalid workflow JSON bundle. Provide { name, graph: { nodes, edges } }.");
        }
    }

    async function deleteWorkflow(id: number) {
        if (!window.confirm("Delete this workflow and its execution history?")) {
            return;
        }
        try {
            await workflowApi.delete(id);
            await loadWorkflows();
        } catch {
            setError("Unable to delete workflow.");
        }
    }

    const filteredWorkflows = useMemo(() => {
        const list = workflows.filter(wf => {
            const matchesSearch =
                wf.name.toLowerCase().includes(search.toLowerCase()) ||
                (wf.description ?? "").toLowerCase().includes(search.toLowerCase());
            const matchesStatus = filter === "all" || wf.status === filter;
            return matchesSearch && matchesStatus;
        });

        return [...list].sort((a, b) => {
            if (sortBy === "name") return a.name.localeCompare(b.name);
            if (sortBy === "status") return a.status.localeCompare(b.status);
            return b.id - a.id;
        });
    }, [workflows, search, filter, sortBy]);

    const totalPages = Math.max(1, Math.ceil(filteredWorkflows.length / pageSize));
    const pagedWorkflows = filteredWorkflows.slice((page - 1) * pageSize, page * pageSize);

    const activeCount = workflows.filter(wf => wf.status === "active").length;

    const navigation: Array<{
        id: NavSection;
        name: string;
        icon: typeof LayoutDashboard;
        adminOnly?: boolean;
    }> = [
        { id: "overview", name: "Overview", icon: LayoutDashboard },
        { id: "workflows", name: "Workflows", icon: Workflow },
        { id: "executions", name: "Executions", icon: Activity },
        { id: "workers", name: "Workers", icon: Server },
        { id: "queues", name: "Queues & DLQ", icon: ListChecks, adminOnly: true },
        { id: "settings", name: "Settings", icon: Settings },
        { id: "admin", name: "Administration", icon: Shield, adminOnly: true }
    ];

    if (selectedWorkflow) {
        return (
            <WorkflowEditor
                key={selectedWorkflow.id}
                workflow={selectedWorkflow}
                onBack={() => {
                    setSelectedWorkflow(null);
                    void loadWorkflows();
                }}
            />
        );
    }

    return (
        <div className="flex flex-col md:flex-row min-h-screen bg-[#080c14] text-slate-100">
            {/* Mobile Header */}
            <div className="md:hidden flex items-center justify-between bg-[#0c111c] border-b border-slate-800 px-4 py-3">
                <div className="flex items-center gap-2.5">
                    <Workflow className="text-indigo-400" size={22} />
                    <span className="font-bold">NexusFlow</span>
                </div>
                <button
                    onClick={() => setMobileMenuOpen(v => !v)}
                    aria-label="Toggle navigation"
                    className="p-2 rounded-lg border border-slate-800 text-slate-300"
                >
                    {mobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
                </button>
            </div>

            {/* Sidebar */}
            <aside
                className={`${
                    mobileMenuOpen ? "flex" : "hidden"
                } md:flex w-full md:w-64 shrink-0 bg-[#0c111c] border-b md:border-b-0 md:border-r border-slate-800 p-5 flex-col justify-between`}
            >
                <div>
                    <div className="flex items-center gap-3 mb-9 px-2">
                        <Workflow className="text-indigo-400" size={28} />
                        <div>
                            <h1 className="text-lg font-bold tracking-tight">NexusFlow</h1>
                            <p className="text-[11px] text-slate-500">Distributed Orchestrator</p>
                        </div>
                    </div>

                    <p className="text-[11px] font-semibold tracking-wider text-slate-500 px-3 mb-2">
                        WORKSPACE
                    </p>

                    <nav className="space-y-1">
                        {navigation
                            .filter(item => !item.adminOnly || isAdmin)
                            .map(item => {
                                const active = activeNav === item.id;
                                return (
                                    <button
                                        key={item.id}
                                        onClick={() => {
                                            setActiveNav(item.id);
                                            setMobileMenuOpen(false);
                                            if (item.id !== "executions") setSelectedExecutionId(undefined);
                                        }}
                                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                                            active
                                                ? "bg-indigo-500/15 text-indigo-400 border border-indigo-500/25"
                                                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
                                        }`}
                                    >
                                        <item.icon size={18} />
                                        {item.name}
                                    </button>
                                );
                            })}
                    </nav>
                </div>

                {/* User Footer */}
                <div className="border-t border-slate-800 pt-4 space-y-3">
                    <div className="px-2">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-slate-200 truncate">
                                {user.name || user.email}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
                                {user.role}
                            </span>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">{user.email}</p>
                    </div>
                    <button
                        onClick={() => void logout()}
                        disabled={loggingOut}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                    >
                        <LogOut size={15} />
                        {loggingOut ? "Signing out..." : "Sign out"}
                    </button>
                </div>
            </aside>

            {/* Main Content */}
            <main className="flex-1 min-w-0 p-8 overflow-y-auto">
                {activeNav === "overview" && (
                    <OverviewPage
                        onNavigateExecutions={id => {
                            setSelectedExecutionId(id);
                            setActiveNav("executions");
                        }}
                        onNavigateWorkflows={() => setActiveNav("workflows")}
                    />
                )}

                {activeNav === "executions" && (
                    <ExecutionsPage initialExecutionId={selectedExecutionId} />
                )}

                {activeNav === "workers" && <WorkersPage />}
                {activeNav === "queues" && isAdmin && <QueuePage />}
                {activeNav === "settings" && <SettingsPage />}
                {activeNav === "admin" && isAdmin && <AdminPage />}

                {activeNav === "workflows" && (
                    <div>
                        <header className="flex flex-wrap justify-between items-center gap-4 mb-8">
                            <div>
                                <h2 className="text-3xl font-bold">Workflows</h2>
                                <p className="text-slate-400 mt-1 text-sm">
                                    Design, version, schedule, and orchestrate distributed DAG workflows
                                </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                                <span className={`text-xs ${connected ? "text-emerald-400" : "text-red-400"}`}>
                                    {loading ? "Syncing..." : connected ? "● API Connected" : "● Disconnected"}
                                </span>

                                <button
                                    onClick={() => void openTemplatesModal()}
                                    className="flex items-center gap-2 border border-slate-700 hover:border-indigo-500 px-3.5 py-2.5 rounded-lg text-sm cursor-pointer"
                                >
                                    <Sparkles size={16} className="text-indigo-400" />
                                    Templates
                                </button>

                                <button
                                    onClick={() => setShowImport(true)}
                                    className="flex items-center gap-2 border border-slate-700 hover:border-indigo-500 px-3.5 py-2.5 rounded-lg text-sm cursor-pointer"
                                >
                                    <Upload size={16} />
                                    Import
                                </button>

                                <button
                                    onClick={openCreateModal}
                                    className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 rounded-lg text-sm font-medium cursor-pointer"
                                >
                                    <Plus size={18} />
                                    New Workflow
                                </button>
                            </div>
                        </header>

                        {/* Summary Strip */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
                            {[
                                { title: "Total Workflows", value: workflows.length, icon: Layers },
                                { title: "Active Workflows", value: activeCount, icon: Activity },
                                { title: "Inactive Workflows", value: workflows.length - activeCount, icon: Workflow }
                            ].map(item => (
                                <div key={item.title} className="bg-[#0c111c] border border-slate-800 rounded-xl p-5 flex items-center justify-between">
                                    <div>
                                        <p className="text-slate-400 text-xs">{item.title}</p>
                                        <h3 className="text-2xl font-bold mt-1">{item.value}</h3>
                                    </div>
                                    <item.icon className="text-indigo-400" size={22} />
                                </div>
                            ))}
                        </div>

                        {error && (
                            <div className="mb-5 text-red-400 bg-red-500/10 border border-red-500/20 p-3.5 rounded-lg text-sm">
                                {error}
                            </div>
                        )}

                        {/* Search, Filter & Sort */}
                        <div className="flex flex-wrap gap-3 mb-5">
                            <div className="flex flex-1 min-w-[220px] items-center gap-3 bg-[#0c111c] border border-slate-800 rounded-lg px-4">
                                <Search size={17} className="text-slate-400" />
                                <input
                                    value={search}
                                    onChange={e => {
                                        setPage(1);
                                        setSearch(e.target.value);
                                    }}
                                    placeholder="Search workflows..."
                                    className="w-full bg-transparent py-2.5 text-sm outline-none"
                                />
                            </div>

                            <select
                                value={filter}
                                onChange={e => {
                                    setPage(1);
                                    setFilter(e.target.value);
                                }}
                                className="bg-[#0c111c] border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm"
                            >
                                <option value="all">All Status</option>
                                <option value="active">Active</option>
                                <option value="inactive">Inactive</option>
                            </select>

                            <select
                                value={sortBy}
                                onChange={e => setSortBy(e.target.value as "createdAt" | "name" | "status")}
                                className="bg-[#0c111c] border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm"
                            >
                                <option value="createdAt">Newest First</option>
                                <option value="name">Name (A-Z)</option>
                                <option value="status">Status</option>
                            </select>

                            <button
                                onClick={() => void loadWorkflows()}
                                disabled={loading}
                                aria-label="Refresh"
                                className="bg-slate-800 hover:bg-slate-700 p-2.5 rounded-lg disabled:opacity-50 cursor-pointer"
                            >
                                <RefreshCw size={17} className={loading ? "animate-spin" : ""} />
                            </button>
                        </div>

                        {/* Workflow Table */}
                        <section className="bg-[#0c111c] border border-slate-800 rounded-xl overflow-x-auto">
                            <table className="w-full text-left text-sm">
                                <thead className="text-slate-400 text-xs uppercase border-b border-slate-800">
                                    <tr>
                                        <th className="p-4">ID</th>
                                        <th className="p-4">Workflow</th>
                                        <th className="p-4">Version</th>
                                        <th className="p-4">Status</th>
                                        <th className="p-4">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedWorkflows.map(wf => (
                                        <tr key={wf.id} className="border-b border-slate-800/70 hover:bg-slate-800/30">
                                            <td className="p-4 text-slate-400 font-mono text-xs">#{wf.id}</td>
                                            <td className="p-4">
                                                <p className="font-medium">{wf.name}</p>
                                                {wf.description && (
                                                    <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                                                        {wf.description}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="p-4 text-xs font-mono text-slate-400">
                                                v{wf.currentVersion ?? 1}
                                            </td>
                                            <td className="p-4">
                                                <button
                                                    onClick={() => void toggleWorkflowStatus(wf)}
                                                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs border cursor-pointer ${
                                                        wf.status === "active"
                                                            ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                                                            : "bg-slate-800 text-slate-400 border-slate-700"
                                                    }`}
                                                    title="Click to toggle active/inactive"
                                                >
                                                    <Power size={11} />
                                                    {wf.status}
                                                </button>
                                            </td>
                                            <td className="p-4">
                                                <div className="flex items-center gap-3">
                                                    <button
                                                        onClick={() => setSelectedWorkflow(wf)}
                                                        className="flex items-center gap-1.5 text-indigo-400 hover:text-indigo-300 text-xs font-medium cursor-pointer"
                                                        title="Open Workflow Designer"
                                                    >
                                                        <GitBranch size={15} />
                                                        Design
                                                    </button>
                                                    <button
                                                        onClick={() => openEditModal(wf)}
                                                        className="text-slate-400 hover:text-white cursor-pointer"
                                                        title="Edit"
                                                    >
                                                        <Pencil size={15} />
                                                    </button>
                                                    <button
                                                        onClick={() => void duplicateWorkflow(wf)}
                                                        className="text-slate-400 hover:text-white cursor-pointer"
                                                        title="Duplicate"
                                                    >
                                                        <Copy size={15} />
                                                    </button>
                                                    <button
                                                        onClick={() => void exportWorkflow(wf)}
                                                        className="text-slate-400 hover:text-white cursor-pointer"
                                                        title="Export JSON"
                                                    >
                                                        <Download size={15} />
                                                    </button>
                                                    <button
                                                        onClick={() => void deleteWorkflow(wf.id)}
                                                        className="text-red-400 hover:text-red-300 cursor-pointer"
                                                        title="Delete"
                                                    >
                                                        <Trash2 size={15} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {!loading && connected && filteredWorkflows.length === 0 && (
                                <p className="p-10 text-center text-slate-500 text-sm">
                                    No workflows found. Create one or start from a template!
                                </p>
                            )}

                            {filteredWorkflows.length > pageSize && (
                                <div className="flex items-center justify-between px-4 py-3 border-t border-slate-800 text-xs text-slate-400">
                                    <span>Page {page} of {totalPages}</span>
                                    <div className="flex gap-2">
                                        <button
                                            disabled={page <= 1}
                                            onClick={() => setPage(p => Math.max(1, p - 1))}
                                            className="px-2.5 py-1 border border-slate-700 rounded disabled:opacity-40 cursor-pointer"
                                        >
                                            Prev
                                        </button>
                                        <button
                                            disabled={page >= totalPages}
                                            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                                            className="px-2.5 py-1 border border-slate-700 rounded disabled:opacity-40 cursor-pointer"
                                        >
                                            Next
                                        </button>
                                    </div>
                                </div>
                            )}
                        </section>
                    </div>
                )}
            </main>

            {/* Create / Edit Modal */}
            {showModal && (
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
                    <form
                        onSubmit={e => {
                            e.preventDefault();
                            void saveWorkflow();
                        }}
                        className="w-full max-w-md bg-[#0c111c] border border-slate-700 rounded-xl p-6"
                    >
                        <div className="flex justify-between items-center mb-5">
                            <h2 className="text-xl font-bold">
                                {editing ? "Edit Workflow" : "Create Workflow"}
                            </h2>
                            <button type="button" disabled={saving} onClick={() => setShowModal(false)} aria-label="Close">
                                <X size={20} />
                            </button>
                        </div>

                        <label className="text-xs text-slate-400">Workflow Name</label>
                        <input
                            value={name}
                            onChange={e => setName(e.target.value)}
                            placeholder="Enter workflow name"
                            required
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg p-3 mt-1.5 mb-4 text-sm"
                        />

                        <label className="text-xs text-slate-400">Description</label>
                        <textarea
                            value={description}
                            onChange={e => setDescription(e.target.value)}
                            placeholder="Describe this workflow"
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg p-3 mt-1.5 mb-4 text-sm"
                        />

                        {editing && (
                            <>
                                <label className="text-xs text-slate-400">Status</label>
                                <select
                                    value={status}
                                    onChange={e => setStatus(e.target.value as WorkflowData["status"])}
                                    className="w-full bg-[#080c14] border border-slate-700 rounded-lg p-3 mt-1.5 mb-4 text-sm"
                                >
                                    <option value="active">Active</option>
                                    <option value="inactive">Inactive</option>
                                </select>
                            </>
                        )}

                        {formError && <p className="text-red-400 text-xs mb-4">{formError}</p>}

                        <button
                            type="submit"
                            disabled={saving}
                            className="w-full bg-indigo-600 hover:bg-indigo-500 rounded-lg py-2.5 text-sm font-medium disabled:opacity-50 cursor-pointer"
                        >
                            {saving ? "Saving..." : editing ? "Save Changes" : "Create Workflow"}
                        </button>
                    </form>
                </div>
            )}

            {/* Templates Modal */}
            {showTemplates && (
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
                    <div className="w-full max-w-2xl bg-[#0c111c] border border-slate-700 rounded-xl p-6 max-h-[85vh] overflow-y-auto">
                        <div className="flex justify-between items-center mb-5">
                            <div>
                                <h2 className="text-xl font-bold">Workflow Templates</h2>
                                <p className="text-xs text-slate-400 mt-0.5">
                                    Instantiate a ready-to-run demonstration workflow into your workspace
                                </p>
                            </div>
                            <button onClick={() => setShowTemplates(false)} aria-label="Close">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="space-y-3">
                            {templates.map(tpl => (
                                <div key={tpl.slug} className="border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#080c14]/70">
                                    <div>
                                        <span className="text-[11px] uppercase tracking-wider text-indigo-400 font-semibold">
                                            {tpl.category}
                                        </span>
                                        <h3 className="font-semibold text-sm mt-0.5">{tpl.name}</h3>
                                        <p className="text-xs text-slate-400 mt-1">{tpl.description}</p>
                                    </div>
                                    <button
                                        onClick={async () => {
                                            const created = await workflowApi.instantiateTemplate(tpl.slug);
                                            setShowTemplates(false);
                                            await loadWorkflows();
                                            setSelectedWorkflow(created);
                                        }}
                                        className="shrink-0 bg-indigo-600 hover:bg-indigo-500 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
                                    >
                                        Use Template
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Import Modal */}
            {showImport && (
                <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
                    <form
                        onSubmit={handleImport}
                        className="w-full max-w-lg bg-[#0c111c] border border-slate-700 rounded-xl p-6 space-y-4"
                    >
                        <div className="flex justify-between items-center">
                            <h2 className="text-lg font-bold">Import Workflow JSON</h2>
                            <button type="button" onClick={() => setShowImport(false)}>
                                <X size={20} />
                            </button>
                        </div>
                        <textarea
                            rows={10}
                            value={importJsonText}
                            onChange={e => setImportJsonText(e.target.value)}
                            placeholder='{"name": "Imported Workflow", "graph": {"nodes": [...], "edges": [...]}}'
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg p-3 font-mono text-xs"
                            required
                        />
                        {importError && <p className="text-xs text-red-400">{importError}</p>}
                        <button
                            type="submit"
                            className="w-full bg-indigo-600 hover:bg-indigo-500 py-2.5 rounded-lg text-sm font-medium cursor-pointer"
                        >
                            Import Workflow
                        </button>
                    </form>
                </div>
            )}
        </div>
    );
}

export default App;
