import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express5";
import { GraphQLError } from "graphql";
import type { Express } from "express";
import { prisma } from "./database.js";
import { authenticate } from "./auth.js";
import { enqueueWorkflowExecution, requestExecutionCancellation, retryFailedExecution } from "./resilientEngine.js";
import { runnableGraphSchema } from "./engine/graphSchema.js";
import { env } from "./config/env.js";
import { logger } from "./logging/logger.js";
import type { ExecutionMode } from "./engine/types.js";

interface GraphQLContext {
    userId: number;
}

const typeDefs = `
    type User {
        id: Int!
        email: String!
        name: String
        role: String!
    }

    type Workflow {
        id: Int!
        name: String!
        description: String
        status: String!
        currentVersion: Int!
    }

    type TaskExecutionInfo {
        nodeId: String!
        name: String!
        nodeType: String!
        stage: Int!
        status: String!
        attempt: Int!
        workerId: String
        duration: Int
        error: String
    }

    type ExecutionSummary {
        id: String!
        workflowId: Int!
        status: String!
        executionMode: String!
        triggerType: String!
        totalTasks: Int!
        attempt: Int!
        duration: Int
        startedAt: String!
        completedAt: String
        error: String
        tasks: [TaskExecutionInfo!]!
    }

    type DashboardStats {
        totalWorkflows: Int!
        activeWorkflows: Int!
        inactiveWorkflows: Int!
        totalExecutions: Int!
        successfulExecutions: Int!
        failedExecutions: Int!
    }

    type QueueReceipt {
        executionId: String!
        status: String!
        totalTasks: Int!
    }

    type Query {
        me: User
        workflows: [Workflow!]!
        workflow(id: Int!): Workflow
        executions(workflowId: Int, limit: Int): [ExecutionSummary!]!
        execution(id: String!): ExecutionSummary
        dashboardStats: DashboardStats!
    }

    type Mutation {
        createWorkflow(name: String!, description: String): Workflow!
        updateWorkflow(id: Int!, name: String!, status: String!): Workflow!
        deleteWorkflow(id: Int!): Boolean!
        queueWorkflow(id: Int!, executionMode: String): QueueReceipt!
        retryExecution(id: String!): QueueReceipt!
        cancelExecution(id: String!): Boolean!
    }
`;

const resolvers = {
    Query: {
        me: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
            return prisma.user.findUnique({
                where: { id: context.userId },
                select: { id: true, email: true, name: true, role: true }
            });
        },

        workflows: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
            return prisma.workflow.findMany({
                where: { ownerId: context.userId },
                orderBy: { createdAt: "desc" },
                take: 100
            });
        },

        workflow: async (_parent: unknown, args: { id: number }, context: GraphQLContext) => {
            return prisma.workflow.findFirst({
                where: { id: args.id, ownerId: context.userId }
            });
        },

        executions: async (
            _parent: unknown,
            args: { workflowId?: number; limit?: number },
            context: GraphQLContext
        ) => {
            const take = Math.max(1, Math.min(args.limit ?? 20, 50));
            const rows = await prisma.workflowExecution.findMany({
                where: {
                    ...(args.workflowId ? { workflowId: args.workflowId } : {}),
                    workflow: { ownerId: context.userId }
                },
                orderBy: { startedAt: "desc" },
                take,
                include: { tasks: { orderBy: { sequence: "asc" } } }
            });

            return rows.map(r => ({
                ...r,
                startedAt: r.startedAt.toISOString(),
                completedAt: r.completedAt ? r.completedAt.toISOString() : null
            }));
        },

        execution: async (_parent: unknown, args: { id: string }, context: GraphQLContext) => {
            const row = await prisma.workflowExecution.findFirst({
                where: {
                    id: args.id,
                    workflow: { ownerId: context.userId }
                },
                include: { tasks: { orderBy: { sequence: "asc" } } }
            });
            if (!row) return null;
            return {
                ...row,
                startedAt: row.startedAt.toISOString(),
                completedAt: row.completedAt ? row.completedAt.toISOString() : null
            };
        },

        dashboardStats: async (_parent: unknown, _args: unknown, context: GraphQLContext) => {
            const [active, inactive, totalExecutions, successfulExecutions, failedExecutions] =
                await Promise.all([
                    prisma.workflow.count({ where: { ownerId: context.userId, status: "active" } }),
                    prisma.workflow.count({ where: { ownerId: context.userId, status: "inactive" } }),
                    prisma.workflowExecution.count({ where: { workflow: { ownerId: context.userId } } }),
                    prisma.workflowExecution.count({ where: { workflow: { ownerId: context.userId }, status: "completed" } }),
                    prisma.workflowExecution.count({ where: { workflow: { ownerId: context.userId }, status: "failed" } })
                ]);

            return {
                totalWorkflows: active + inactive,
                activeWorkflows: active,
                inactiveWorkflows: inactive,
                totalExecutions,
                successfulExecutions,
                failedExecutions
            };
        }
    },

    Mutation: {
        createWorkflow: async (
            _parent: unknown,
            args: { name: string; description?: string },
            context: GraphQLContext
        ) => {
            const name = args.name.trim();
            if (!name || name.length > 200) {
                throw new GraphQLError("Workflow name must contain 1-200 characters", {
                    extensions: { code: "BAD_USER_INPUT" }
                });
            }

            return prisma.workflow.create({
                data: {
                    name,
                    description: args.description,
                    ownerId: context.userId
                }
            });
        },

        updateWorkflow: async (
            _parent: unknown,
            args: { id: number; name: string; status: string },
            context: GraphQLContext
        ) => {
            const name = args.name.trim();
            if (!name || (args.status !== "active" && args.status !== "inactive")) {
                throw new GraphQLError("Invalid workflow update input", {
                    extensions: { code: "BAD_USER_INPUT" }
                });
            }

            const existing = await prisma.workflow.findFirst({
                where: { id: args.id, ownerId: context.userId }
            });
            if (!existing) {
                throw new GraphQLError("Workflow not found", {
                    extensions: { code: "NOT_FOUND" }
                });
            }

            return prisma.workflow.update({
                where: { id: args.id },
                data: { name, status: args.status }
            });
        },

        deleteWorkflow: async (
            _parent: unknown,
            args: { id: number },
            context: GraphQLContext
        ) => {
            const deleted = await prisma.workflow.deleteMany({
                where: { id: args.id, ownerId: context.userId }
            });
            return deleted.count > 0;
        },

        queueWorkflow: async (
            _parent: unknown,
            args: { id: number; executionMode?: string },
            context: GraphQLContext
        ) => {
            const workflow = await prisma.workflow.findFirst({
                where: { id: args.id, ownerId: context.userId }
            });
            if (!workflow) {
                throw new GraphQLError("Workflow not found", {
                    extensions: { code: "NOT_FOUND" }
                });
            }

            const parsed = runnableGraphSchema.safeParse(workflow.graph);
            if (!parsed.success) {
                throw new GraphQLError("Create and save a valid workflow graph first", {
                    extensions: { code: "BAD_USER_INPUT" }
                });
            }

            const mode: ExecutionMode =
                args.executionMode === "real"
                    ? "real"
                    : (env.WORKFLOW_EXECUTION_MODE as ExecutionMode);

            const receipt = await enqueueWorkflowExecution({
                workflowId: workflow.id,
                ownerId: context.userId,
                workflowVersion: workflow.currentVersion,
                rawGraph: parsed.data,
                executionMode: mode,
                triggerType: "graphql"
            });

            return {
                executionId: receipt.executionId,
                status: receipt.status,
                totalTasks: receipt.totalTasks
            };
        },

        retryExecution: async (_parent: unknown, args: { id: string }, context: GraphQLContext) => {
            const result = await retryFailedExecution(args.id, context.userId, false);
            if (!result) {
                throw new GraphQLError("Execution not found", {
                    extensions: { code: "NOT_FOUND" }
                });
            }
            return {
                executionId: result.executionId,
                status: result.status,
                totalTasks: 0
            };
        },

        cancelExecution: async (_parent: unknown, args: { id: string }, context: GraphQLContext) => {
            const result = await requestExecutionCancellation(args.id, context.userId, false);
            return Boolean(result);
        }
    }
};

export async function mountGraphQL(app: Express) {
    const server = new ApolloServer<GraphQLContext>({
        typeDefs,
        resolvers,
        includeStacktraceInErrorResponses: false
    });

    await server.start();

    app.use(
        "/graphql",
        authenticate,
        expressMiddleware(server, {
            context: async ({ res }) => {
                const userId = res.locals.userId;
                if (!Number.isInteger(userId) || userId <= 0) {
                    throw new GraphQLError("Unauthorized", {
                        extensions: { code: "UNAUTHENTICATED" }
                    });
                }
                return { userId };
            }
        })
    );

    logger.info("GraphQL API initialized");
}
