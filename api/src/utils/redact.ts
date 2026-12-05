const SENSITIVE_KEYS = new Set([
    "password",
    "passwordhash",
    "token",
    "accesstoken",
    "refreshtoken",
    "authorization",
    "cookie",
    "set-cookie",
    "secret",
    "jwt_secret",
    "apikey",
    "api_key",
    "x-api-key",
    "smtppass",
    "smtp_pass",
    "client_secret",
    "google_client_secret",
    "database_url"
]);

export function redactSensitive(value: unknown, depth = 0): unknown {
    if (depth > 8 || value === null || value === undefined) {
        return value;
    }

    if (Array.isArray(value)) {
        return value.map(item => redactSensitive(item, depth + 1));
    }

    if (typeof value === "object") {
        const result: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(value)) {
            if (SENSITIVE_KEYS.has(key.toLowerCase())) {
                result[key] = "[REDACTED]";
            } else {
                result[key] = redactSensitive(val, depth + 1);
            }
        }
        return result;
    }

    if (typeof value === "string" && value.length > 0) {
        if (/^Bearer\s+\S+/i.test(value)) {
            return "Bearer [REDACTED]";
        }
    }

    return value;
}
