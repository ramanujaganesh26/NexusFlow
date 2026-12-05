const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const TEMPLATE_EXACT = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/;
const TEMPLATE_INLINE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export interface InterpolationScope {
    nodes: Record<string, { output?: Record<string, unknown> }>;
    trigger: Record<string, unknown>;
    vars: Record<string, unknown>;
}

function getByPath(root: unknown, segments: string[]): unknown {
    let current: unknown = root;

    for (const segment of segments) {
        if (!segment || BLOCKED_KEYS.has(segment)) {
            return undefined;
        }
        if (current === null || current === undefined || typeof current !== "object") {
            return undefined;
        }
        if (!Object.prototype.hasOwnProperty.call(current, segment)) {
            return undefined;
        }
        current = (current as Record<string, unknown>)[segment];
    }

    return current;
}

export function resolvePath(expression: string, scope: InterpolationScope): unknown {
    const parts = expression.trim().split(".");
    if (parts.length === 0) return undefined;

    const [rootKey, ...rest] = parts;
    if (!rootKey || BLOCKED_KEYS.has(rootKey)) return undefined;

    if (rootKey === "nodes") {
        // Supports both {{nodes.nodeId.output.field}} and {{nodes.nodeId.field}}
        const [nodeId, second, ...tail] = rest;
        if (!nodeId || BLOCKED_KEYS.has(nodeId)) return undefined;
        const nodeEntry = scope.nodes[nodeId];
        if (!nodeEntry) return undefined;
        if (!second) return nodeEntry.output;
        if (second === "output") {
            return getByPath(nodeEntry.output ?? {}, tail);
        }
        return getByPath(nodeEntry.output ?? {}, [second, ...tail]);
    }

    if (rootKey === "trigger") {
        return getByPath(scope.trigger, rest);
    }

    if (rootKey === "vars") {
        return getByPath(scope.vars, rest);
    }

    return undefined;
}

export function interpolateValue(
    value: unknown,
    scope: InterpolationScope,
    depth = 0
): unknown {
    if (depth > 10 || value === null || value === undefined) {
        return value;
    }

    if (typeof value === "string") {
        const exactMatch = TEMPLATE_EXACT.exec(value);
        if (exactMatch?.[1]) {
            const resolved = resolvePath(exactMatch[1], scope);
            return resolved === undefined ? null : resolved;
        }

        return value.replace(TEMPLATE_INLINE, (_full, expr: string) => {
            const resolved = resolvePath(expr, scope);
            if (resolved === undefined || resolved === null) return "";
            if (typeof resolved === "object") return JSON.stringify(resolved);
            return String(resolved);
        });
    }

    if (Array.isArray(value)) {
        return value.map(item => interpolateValue(item, scope, depth + 1));
    }

    if (typeof value === "object") {
        const result: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) {
            if (!BLOCKED_KEYS.has(key)) {
                result[key] = interpolateValue(item, scope, depth + 1);
            }
        }
        return result;
    }

    return value;
}
