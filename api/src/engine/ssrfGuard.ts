import { lookup } from "node:dns/promises";
import net from "node:net";
import { env } from "../config/env.js";

const BLOCKED_HOSTNAMES = new Set([
    "localhost",
    "localhost.localdomain",
    "metadata.google.internal",
    "169.254.169.254"
]);

function ipv4ToInt(ip: string): number {
    const parts = ip.split(".").map(Number);
    return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inCidr(ipInt: number, base: string, prefixLen: number): boolean {
    const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
    return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

export function isPrivateOrReservedIp(ip: string): boolean {
    const normalized = ip.toLowerCase();

    if (normalized.startsWith("::ffff:")) {
        return isPrivateOrReservedIp(normalized.slice(7));
    }

    if (net.isIPv4(normalized)) {
        const val = ipv4ToInt(normalized);
        return (
            inCidr(val, "0.0.0.0", 8) ||
            inCidr(val, "10.0.0.0", 8) ||
            inCidr(val, "100.64.0.0", 10) ||
            inCidr(val, "127.0.0.0", 8) ||
            inCidr(val, "169.254.0.0", 16) ||
            inCidr(val, "172.16.0.0", 12) ||
            inCidr(val, "192.0.0.0", 24) ||
            inCidr(val, "192.168.0.0", 16) ||
            inCidr(val, "198.18.0.0", 15) ||
            inCidr(val, "224.0.0.0", 4) ||
            inCidr(val, "240.0.0.0", 4)
        );
    }

    if (net.isIPv6(normalized)) {
        if (normalized === "::" || normalized === "::1") return true;
        if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA fc00::/7
        if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
            return true; // fe80::/10 link-local
        }
        if (normalized.startsWith("ff")) return true; // multicast
        return false;
    }

    return true;
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error("Invalid HTTP target URL");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Disallowed URL protocol: ${parsed.protocol}`);
    }

    if (parsed.username || parsed.password) {
        throw new Error("Embedded URL credentials are not allowed");
    }

    const hostname = parsed.hostname.toLowerCase();

    if (env.httpAllowlistHosts.includes(hostname)) {
        return parsed;
    }

    if (
        BLOCKED_HOSTNAMES.has(hostname) ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal") ||
        hostname.endsWith(".localhost")
    ) {
        throw new Error(`SSRF protection blocked restricted host: ${hostname}`);
    }

    if (net.isIP(hostname)) {
        if (isPrivateOrReservedIp(hostname)) {
            throw new Error(`SSRF protection blocked private IP: ${hostname}`);
        }
        return parsed;
    }

    const addresses = await lookup(hostname, { all: true, verbatim: true });
    if (addresses.length === 0) {
        throw new Error(`DNS resolution returned no addresses for ${hostname}`);
    }

    for (const addr of addresses) {
        if (isPrivateOrReservedIp(addr.address)) {
            throw new Error(`SSRF protection blocked resolved private IP (${addr.address}) for ${hostname}`);
        }
    }

    return parsed;
}
