import type { WorkflowEdge } from "./types.js";

export interface GraphNode {
    id: string;
}

export interface GraphEdge {
    id?: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    condition?: "true" | "false" | "always";
}

export interface ExecutionPlan {
    valid: true;
    executionOrder: string[];
    stages: string[][];
    entryNodes: string[];
    terminalNodes: string[];
    parentsByNode: Record<string, string[]>;
    childrenByNode: Record<string, string[]>;
}

export function buildExecutionPlan(
    nodes: GraphNode[],
    edges: GraphEdge[]
): ExecutionPlan {
    const adjacency = new Map<string, string[]>();
    const parents = new Map<string, string[]>();
    const inDegree = new Map<string, number>();

    for (const node of nodes) {
        if (inDegree.has(node.id)) {
            throw new Error("Duplicate node ID");
        }

        adjacency.set(node.id, []);
        parents.set(node.id, []);
        inDegree.set(node.id, 0);
    }

    const edgeIds = new Set<string>();

    for (const edge of edges) {
        if (edge.id) {
            if (edgeIds.has(edge.id)) {
                throw new Error("Duplicate edge ID");
            }
            edgeIds.add(edge.id);
        }

        if (edge.source === edge.target) {
            throw new Error("Self-loop detected");
        }

        if (!adjacency.has(edge.source) || !adjacency.has(edge.target)) {
            throw new Error("Invalid connection");
        }

        adjacency.get(edge.source)!.push(edge.target);
        parents.get(edge.target)!.push(edge.source);
        inDegree.set(edge.target, inDegree.get(edge.target)! + 1);
    }

    const entryNodes = nodes
        .filter(node => inDegree.get(node.id) === 0)
        .map(node => node.id);

    const terminalNodes = nodes
        .filter(node => adjacency.get(node.id)!.length === 0)
        .map(node => node.id);

    let queue = [...entryNodes];
    const executionOrder: string[] = [];
    const stages: string[][] = [];

    while (queue.length > 0) {
        const currentStage = [...queue];
        const nextStage: string[] = [];

        stages.push(currentStage);

        for (const nodeId of currentStage) {
            executionOrder.push(nodeId);

            for (const target of adjacency.get(nodeId)!) {
                const degree = inDegree.get(target)! - 1;
                inDegree.set(target, degree);

                if (degree === 0) {
                    nextStage.push(target);
                }
            }
        }

        queue = nextStage;
    }

    if (executionOrder.length !== nodes.length) {
        throw new Error("Circular dependency detected");
    }

    const parentsByNode: Record<string, string[]> = {};
    const childrenByNode: Record<string, string[]> = {};
    for (const node of nodes) {
        parentsByNode[node.id] = parents.get(node.id)!;
        childrenByNode[node.id] = adjacency.get(node.id)!;
    }

    return {
        valid: true,
        executionOrder,
        stages,
        entryNodes,
        terminalNodes,
        parentsByNode,
        childrenByNode
    };
}

export function isEdgeActiveForBranch(
    edge: Pick<WorkflowEdge, "condition" | "sourceHandle">,
    sourceBranch?: "true" | "false"
): boolean {
    const cond = edge.condition ?? (edge.sourceHandle === "true" || edge.sourceHandle === "false" ? edge.sourceHandle : "always");
    if (!cond || cond === "always") {
        return true;
    }
    if (!sourceBranch) {
        return true;
    }
    return cond === sourceBranch;
}
