import { useEffect, useState } from "react";
import { Save, Shield, Trash2 } from "lucide-react";
import {
    authApi,
    type ExecutionMode,
    type SessionInfo,
    type UserProfile
} from "../services/workflowApi";

export default function SettingsPage() {
    const [profile, setProfile] = useState<UserProfile | null>(null);
    const [sessions, setSessions] = useState<SessionInfo[]>([]);
    const [name, setName] = useState("");
    const [emailOnFailure, setEmailOnFailure] = useState(true);
    const [emailOnSuccess, setEmailOnSuccess] = useState(false);
    const [realtimeToast, setRealtimeToast] = useState(true);
    const [executionMode, setExecutionMode] = useState<ExecutionMode>("simulation");
    const [maxAttempts, setMaxAttempts] = useState(3);
    const [timeoutMs, setTimeoutMs] = useState(300000);

    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");

    async function load() {
        const [me, sess] = await Promise.all([authApi.me(), authApi.listSessions()]);
        setProfile(me);
        setSessions(sess);
        setName(me.name ?? "");
        setEmailOnFailure(me.notificationPrefs.emailOnFailure);
        setEmailOnSuccess(me.notificationPrefs.emailOnSuccess);
        setRealtimeToast(me.notificationPrefs.realtimeToast);
        setExecutionMode(me.executionDefaults.executionMode);
        setMaxAttempts(me.executionDefaults.maxAttempts);
        setTimeoutMs(me.executionDefaults.timeoutMs);
    }

    useEffect(() => {
        let cancelled = false;
        Promise.all([authApi.me(), authApi.listSessions()])
            .then(([me, sess]) => {
                if (cancelled) return;
                setProfile(me);
                setSessions(sess);
                setName(me.name ?? "");
                setEmailOnFailure(me.notificationPrefs.emailOnFailure);
                setEmailOnSuccess(me.notificationPrefs.emailOnSuccess);
                setRealtimeToast(me.notificationPrefs.realtimeToast);
                setExecutionMode(me.executionDefaults.executionMode);
                setMaxAttempts(me.executionDefaults.maxAttempts);
                setTimeoutMs(me.executionDefaults.timeoutMs);
            })
            .catch(() => {
                if (!cancelled) setError("Unable to load settings.");
            });
        return () => {
            cancelled = true;
        };
    }, []);

    async function saveProfile(e: React.FormEvent) {
        e.preventDefault();
        setNotice("");
        setError("");
        try {
            await authApi.updateProfile({
                name: name.trim() || null,
                notificationPrefs: { emailOnFailure, emailOnSuccess, realtimeToast },
                executionDefaults: { executionMode, maxAttempts, timeoutMs }
            });
            setNotice("Profile and execution defaults saved.");
        } catch {
            setError("Failed to save settings.");
        }
    }

    async function updatePassword(e: React.FormEvent) {
        e.preventDefault();
        setNotice("");
        setError("");
        try {
            await authApi.changePassword(currentPassword, newPassword);
            setCurrentPassword("");
            setNewPassword("");
            setNotice("Password updated successfully.");
            await load();
        } catch {
            setError("Unable to update password. Verify current password and 12+ character minimum.");
        }
    }

    if (!profile) {
        return <div className="text-sm text-slate-400">Loading account settings...</div>;
    }

    return (
        <div className="space-y-6 max-w-4xl">
            <div>
                <h2 className="text-2xl font-bold">Account & Platform Settings</h2>
                <p className="text-sm text-slate-400 mt-1">
                    Manage your profile, security sessions, notification preferences, and execution defaults
                </p>
            </div>

            {notice && <div className="text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 p-3 rounded-lg text-xs">{notice}</div>}
            {error && <div className="text-red-400 bg-red-500/10 border border-red-500/20 p-3 rounded-lg text-xs">{error}</div>}

            <form onSubmit={saveProfile} className="bg-[#0c111c] border border-slate-800 rounded-xl p-6 space-y-5">
                <h3 className="font-semibold">Profile & Defaults</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1.5">Email</label>
                        <input
                            disabled
                            value={profile.email}
                            className="w-full bg-[#080c14] border border-slate-800 rounded-lg px-3 py-2.5 text-sm text-slate-400"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1.5">Display Name</label>
                        <input
                            value={name}
                            onChange={e => setName(e.target.value)}
                            placeholder="Your name"
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm"
                        />
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-800">
                    <div>
                        <label className="block text-xs text-slate-400 mb-1.5">Default Execution Mode</label>
                        <select
                            value={executionMode}
                            onChange={e => setExecutionMode(e.target.value as ExecutionMode)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm"
                        >
                            <option value="simulation">Simulation</option>
                            <option value="real">Real Execution</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1.5">Default Max Retries</label>
                        <input
                            type="number"
                            min={1}
                            max={10}
                            value={maxAttempts}
                            onChange={e => setMaxAttempts(Number(e.target.value) || 3)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-slate-400 mb-1.5">Default Timeout (ms)</label>
                        <input
                            type="number"
                            min={5000}
                            max={3600000}
                            value={timeoutMs}
                            onChange={e => setTimeoutMs(Number(e.target.value) || 300000)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm"
                        />
                    </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-800 text-sm">
                    <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Notifications</p>
                    <label className="flex items-center gap-2.5">
                        <input type="checkbox" checked={emailOnFailure} onChange={e => setEmailOnFailure(e.target.checked)} />
                        Notify on permanent workflow failure
                    </label>
                    <label className="flex items-center gap-2.5">
                        <input type="checkbox" checked={emailOnSuccess} onChange={e => setEmailOnSuccess(e.target.checked)} />
                        Notify on workflow completion
                    </label>
                    <label className="flex items-center gap-2.5">
                        <input type="checkbox" checked={realtimeToast} onChange={e => setRealtimeToast(e.target.checked)} />
                        Enable live SSE status updates
                    </label>
                </div>

                <button
                    type="submit"
                    className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 rounded-lg text-sm font-medium cursor-pointer"
                >
                    <Save size={15} /> Save Preferences
                </button>
            </form>

            {/* Password Management */}
            <form onSubmit={updatePassword} className="bg-[#0c111c] border border-slate-800 rounded-xl p-6 space-y-4">
                <h3 className="font-semibold flex items-center gap-2">
                    <Shield size={16} className="text-indigo-400" />
                    {profile.hasPassword ? "Change Password" : "Set Local Password"}
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {profile.hasPassword && (
                        <div>
                            <label className="block text-xs text-slate-400 mb-1.5">Current Password</label>
                            <input
                                type="password"
                                required
                                value={currentPassword}
                                onChange={e => setCurrentPassword(e.target.value)}
                                className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm"
                            />
                        </div>
                    )}
                    <div>
                        <label className="block text-xs text-slate-400 mb-1.5">New Password (12+ chars)</label>
                        <input
                            type="password"
                            required
                            minLength={12}
                            value={newPassword}
                            onChange={e => setNewPassword(e.target.value)}
                            className="w-full bg-[#080c14] border border-slate-700 rounded-lg px-3 py-2.5 text-sm"
                        />
                    </div>
                </div>
                <button
                    type="submit"
                    className="bg-slate-800 hover:bg-slate-700 px-4 py-2 rounded-lg text-sm cursor-pointer"
                >
                    Update Password
                </button>
            </form>

            {/* Active Sessions */}
            <div className="bg-[#0c111c] border border-slate-800 rounded-xl p-6 space-y-3">
                <h3 className="font-semibold">Active Refresh Sessions ({sessions.length})</h3>
                {sessions.map(s => (
                    <div key={s.id} className="flex items-center justify-between gap-3 border border-slate-800 rounded-lg p-3 text-xs">
                        <div>
                            <p className="text-slate-200 truncate max-w-md">{s.userAgent || "Browser / API Session"}</p>
                            <p className="text-slate-500 mt-0.5">
                                IP: {s.ipAddress || "unknown"} · Last used: {new Date(s.lastUsedAt).toLocaleString()}
                            </p>
                        </div>
                        <button
                            onClick={async () => {
                                await authApi.revokeSession(s.id);
                                await load();
                            }}
                            className="flex items-center gap-1 text-red-400 hover:text-red-300 cursor-pointer"
                        >
                            <Trash2 size={14} /> Revoke
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
}
