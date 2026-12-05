import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import axios from "axios";
import { Workflow, LockKeyhole, LoaderCircle } from "lucide-react";
import { AuthContext } from "../context/AuthContext";
import {
    API_ORIGIN,
    api,
    setAccessToken,
    refreshAccessToken,
    signOut,
    type AuthResult,
    type AuthUser
} from "../services/workflowApi";

export default function AuthGate({ children }: { children: ReactNode }) {
    const [user, setUser] = useState<AuthUser | null>(null);
    const [initializing, setInitializing] = useState(true);
    const [register, setRegister] = useState(false);
    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    const [loggingOut, setLoggingOut] = useState(false);

    useEffect(() => {
        let cancelled = false;

        refreshAccessToken()
            .then(data => {
                if (!cancelled) {
                    setUser(data.user);
                }
            })
            .catch(err => {
                if (!cancelled && err.response?.status !== 401) {
                    setError("Unable to restore session.");
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setInitializing(false);
                }
            });

        function handleLogout() {
            setUser(null);
            setError("Session expired. Please sign in.");
        }

        window.addEventListener("nexusflow:logout", handleLogout);
        return () => {
            cancelled = true;
            window.removeEventListener("nexusflow:logout", handleLogout);
        };
    }, []);

    async function submit() {
        setLoading(true);
        setError("");

        try {
            const response = await api.post<AuthResult>(
                register ? "/auth/register" : "/auth/login",
                register ? { email, password, name: name.trim() || undefined } : { email, password }
            );

            setAccessToken(response.data.token);
            setUser(response.data.user);
            setPassword("");
        } catch (err) {
            setError(
                axios.isAxiosError(err)
                    ? err.response?.data?.error || "Connection failed"
                    : "Authentication failed"
            );
        } finally {
            setLoading(false);
        }
    }

    async function logout() {
        setLoggingOut(true);
        setError("");
        try {
            await signOut();
            setUser(null);
            setPassword("");
        } catch {
            setError("Logout failed. Please retry.");
        } finally {
            setLoggingOut(false);
        }
    }

    function loginWithGoogle() {
        window.location.href = `${API_ORIGIN}/api/auth/google`;
    }

    if (initializing) {
        return (
            <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-[#080c14]">
                <LoaderCircle size={36} className="animate-spin text-indigo-400" />
                <p className="text-slate-400 text-sm">Restoring NexusFlow session...</p>
            </div>
        );
    }

    if (user) {
        return (
            <AuthContext.Provider value={{ user, logout, loggingOut }}>
                {children}
            </AuthContext.Provider>
        );
    }

    return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#080c14]">
            <div className="w-full max-w-md">
                <div className="flex justify-center items-center gap-3 mb-8">
                    <Workflow size={36} className="text-indigo-400" />
                    <h1 className="text-3xl font-bold tracking-tight">NexusFlow</h1>
                </div>

                <form
                    onSubmit={e => {
                        e.preventDefault();
                        void submit();
                    }}
                    className="bg-[#0c111c] border border-slate-800 rounded-2xl p-8 shadow-2xl"
                >
                    <LockKeyhole className="text-indigo-400 mb-5" />

                    <h2 className="text-2xl font-bold mb-1">
                        {register ? "Create Account" : "Welcome back"}
                    </h2>

                    <p className="text-slate-400 text-sm mb-7">
                        Distributed workflow orchestration platform
                    </p>

                    {register && (
                        <>
                            <label htmlFor="name" className="text-sm text-slate-400">
                                Full name
                            </label>
                            <input
                                id="name"
                                type="text"
                                value={name}
                                onChange={e => setName(e.target.value)}
                                placeholder="Ada Lovelace"
                                className="w-full bg-[#080c14] border border-slate-700 focus:border-indigo-500 rounded-lg p-3 mt-1.5 mb-4 outline-none"
                            />
                        </>
                    )}

                    <label htmlFor="email" className="text-sm text-slate-400">
                        Email address
                    </label>
                    <input
                        id="email"
                        type="email"
                        value={email}
                        onChange={e => setEmail(e.target.value)}
                        required
                        autoComplete="email"
                        placeholder="you@company.com"
                        className="w-full bg-[#080c14] border border-slate-700 focus:border-indigo-500 rounded-lg p-3 mt-1.5 mb-4 outline-none"
                    />

                    <label htmlFor="password" className="text-sm text-slate-400">
                        Password
                    </label>
                    <input
                        id="password"
                        type="password"
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        required
                        minLength={register ? 12 : undefined}
                        maxLength={128}
                        autoComplete={register ? "new-password" : "current-password"}
                        placeholder={register ? "At least 12 characters" : "Enter password"}
                        className="w-full bg-[#080c14] border border-slate-700 focus:border-indigo-500 rounded-lg p-3 mt-1.5 mb-5 outline-none"
                    />

                    {error && (
                        <p role="alert" className="text-red-400 text-sm mb-4 bg-red-500/10 border border-red-500/20 rounded-lg p-3">
                            {error}
                        </p>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full bg-indigo-600 hover:bg-indigo-500 rounded-lg py-3 font-medium disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        {loading
                            ? "Authenticating..."
                            : register
                                ? "Create Account"
                                : "Sign In"}
                    </button>

                    <div className="flex items-center gap-3 my-6">
                        <div className="flex-1 h-px bg-slate-800" />
                        <span className="text-xs text-slate-500">OR</span>
                        <div className="flex-1 h-px bg-slate-800" />
                    </div>

                    <button
                        type="button"
                        disabled={loading}
                        onClick={loginWithGoogle}
                        className="w-full flex items-center justify-center gap-3 bg-white hover:bg-slate-200 text-slate-900 rounded-lg py-3 font-medium disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
                            <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.1v5.1h6.6c3.9-3.6 6.1-8.8 6.1-14.9z" />
                            <path fill="#34A853" d="M24 44c5.5 0 10.2-1.8 13.5-4.6l-6.6-5.1c-1.8 1.2-4.2 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.3A20 20 0 0 0 24 44z" />
                            <path fill="#FBBC05" d="M12.6 27.9a12 12 0 0 1 0-7.8v-5.3H5.8a20 20 0 0 0 0 18.4l6.8-5.3z" />
                            <path fill="#EA4335" d="M24 11.7c3 0 5.6 1 7.7 3l5.8-5.8C34.2 5.8 29.5 4 24 4A20 20 0 0 0 5.8 14.8l6.8 5.3C14.2 15.3 18.7 11.7 24 11.7z" />
                        </svg>
                        Continue with Google
                    </button>

                    <button
                        type="button"
                        disabled={loading}
                        onClick={() => {
                            setRegister(!register);
                            setError("");
                        }}
                        className="w-full mt-5 text-indigo-400 hover:text-indigo-300 text-sm cursor-pointer"
                    >
                        {register
                            ? "Already have an account? Sign in"
                            : "Don't have an account? Register"}
                    </button>
                </form>

                <p className="text-center text-xs text-slate-500 mt-6">
                    NexusFlow — Distributed Workflow Orchestration
                </p>
            </div>
        </div>
    );
}
