import { Router } from "express";
import { prisma } from "../database.js";
import { authenticate } from "../auth.js";
import type { Prisma } from "../generated/prisma/client.js";

export const templatesRouter = Router();

export const DEMO_TEMPLATES = [
    {
        slug: "employee-onboarding",
        name: "Employee Onboarding Automation",
        category: "HR & Operations",
        description: "Manual Trigger → Validate Employee Data → Parallel Provisioning (DB Record + Welcome Email) → Complete",
        graph: {
            nodes: [
                {
                    id: "trigger-1",
                    type: "nexusNode",
                    position: { x: 60, y: 180 },
                    data: {
                        label: "Manual Trigger",
                        nodeType: "manual_trigger",
                        config: {
                            payload: {
                                employeeName: "Alex Rivera",
                                email: "alex.rivera@nexusflow.local",
                                department: "Platform Engineering"
                            }
                        }
                    }
                },
                {
                    id: "validate-1",
                    type: "nexusNode",
                    position: { x: 300, y: 180 },
                    data: {
                        label: "Validate Employee Data",
                        nodeType: "input_validation",
                        config: {
                            source: "{{nodes.trigger-1.output.payload}}",
                            requiredFields: ["employeeName", "email", "department"]
                        }
                    }
                },
                {
                    id: "db-record-1",
                    type: "nexusNode",
                    position: { x: 560, y: 80 },
                    data: {
                        label: "Create Employee Record",
                        nodeType: "postgres_query",
                        config: {
                            operation: "record_workflow_metric"
                        }
                    }
                },
                {
                    id: "email-1",
                    type: "nexusNode",
                    position: { x: 560, y: 280 },
                    data: {
                        label: "Send Test Welcome Email",
                        nodeType: "email_notification",
                        config: {
                            to: "{{nodes.trigger-1.output.payload.email}}",
                            subject: "Welcome to NexusFlow!",
                            body: "Hi {{nodes.trigger-1.output.payload.employeeName}}, welcome to {{nodes.trigger-1.output.payload.department}}!"
                        }
                    }
                },
                {
                    id: "complete-1",
                    type: "nexusNode",
                    position: { x: 840, y: 180 },
                    data: {
                        label: "Onboarding Complete",
                        nodeType: "workflow_completion",
                        config: {
                            summaryMessage: "Employee onboarding workflow finished"
                        }
                    }
                }
            ],
            edges: [
                { id: "e1", source: "trigger-1", target: "validate-1" },
                { id: "e2", source: "validate-1", target: "db-record-1" },
                { id: "e3", source: "validate-1", target: "email-1" },
                { id: "e4", source: "db-record-1", target: "complete-1" },
                { id: "e5", source: "email-1", target: "complete-1" }
            ]
        }
    },
    {
        slug: "api-data-pipeline",
        name: "API Data Processing Pipeline",
        category: "Data Engineering",
        description: "Scheduled Trigger → HTTP Request → Parse JSON → Transform Data → Store Results → Complete",
        graph: {
            nodes: [
                {
                    id: "sched-1",
                    type: "nexusNode",
                    position: { x: 40, y: 160 },
                    data: {
                        label: "Scheduled Trigger",
                        nodeType: "scheduled_trigger",
                        config: { cron: "0 * * * *", timezone: "UTC" }
                    }
                },
                {
                    id: "http-1",
                    type: "nexusNode",
                    position: { x: 260, y: 160 },
                    data: {
                        label: "Fetch External API",
                        nodeType: "http_request",
                        config: {
                            method: "GET",
                            url: "https://httpbin.org/json"
                        }
                    }
                },
                {
                    id: "parse-1",
                    type: "nexusNode",
                    position: { x: 480, y: 160 },
                    data: {
                        label: "Parse JSON Payload",
                        nodeType: "json_parser",
                        config: {
                            input: "{{nodes.http-1.output.body}}"
                        }
                    }
                },
                {
                    id: "transform-1",
                    type: "nexusNode",
                    position: { x: 700, y: 160 },
                    data: {
                        label: "Transform Data",
                        nodeType: "data_transform",
                        config: {
                            source: "{{nodes.parse-1.output.parsed}}",
                            operation: "template",
                            template: {
                                processedAt: "{{trigger.timestamp}}",
                                statusCode: "{{nodes.http-1.output.statusCode}}"
                            }
                        }
                    }
                },
                {
                    id: "store-1",
                    type: "nexusNode",
                    position: { x: 920, y: 160 },
                    data: {
                        label: "Store Results",
                        nodeType: "postgres_query",
                        config: { operation: "record_workflow_metric" }
                    }
                },
                {
                    id: "done-1",
                    type: "nexusNode",
                    position: { x: 1140, y: 160 },
                    data: {
                        label: "Pipeline Complete",
                        nodeType: "workflow_completion",
                        config: { summaryMessage: "API data pipeline completed" }
                    }
                }
            ],
            edges: [
                { id: "e1", source: "sched-1", target: "http-1" },
                { id: "e2", source: "http-1", target: "parse-1" },
                { id: "e3", source: "parse-1", target: "transform-1" },
                { id: "e4", source: "transform-1", target: "store-1" },
                { id: "e5", source: "store-1", target: "done-1" }
            ]
        }
    },
    {
        slug: "conditional-order-processing",
        name: "Conditional Order Processing",
        category: "Commerce & Routing",
        description: "Manual Trigger → Validate Order → Conditional Branch → Approved or Rejected Path → Merge → Complete",
        graph: {
            nodes: [
                {
                    id: "order-trigger",
                    type: "nexusNode",
                    position: { x: 40, y: 180 },
                    data: {
                        label: "Order Trigger",
                        nodeType: "manual_trigger",
                        config: {
                            payload: { orderId: "ORD-9042", amount: 249.5, approved: true }
                        }
                    }
                },
                {
                    id: "validate-order",
                    type: "nexusNode",
                    position: { x: 260, y: 180 },
                    data: {
                        label: "Validate Order",
                        nodeType: "input_validation",
                        config: {
                            source: "{{nodes.order-trigger.output.payload}}",
                            requiredFields: ["orderId", "amount"]
                        }
                    }
                },
                {
                    id: "check-approval",
                    type: "nexusNode",
                    position: { x: 490, y: 180 },
                    data: {
                        label: "Check Order Approved",
                        nodeType: "conditional_branch",
                        config: {
                            left: "{{nodes.order-trigger.output.payload.approved}}",
                            operator: "equals",
                            right: true
                        }
                    }
                },
                {
                    id: "approved-path",
                    type: "nexusNode",
                    position: { x: 740, y: 80 },
                    data: {
                        label: "Fulfill Approved Order",
                        nodeType: "logging",
                        config: {
                            level: "info",
                            message: "Order {{nodes.order-trigger.output.payload.orderId}} approved for fulfillment"
                        }
                    }
                },
                {
                    id: "rejected-path",
                    type: "nexusNode",
                    position: { x: 740, y: 280 },
                    data: {
                        label: "Flag Rejected Order",
                        nodeType: "logging",
                        config: {
                            level: "warn",
                            message: "Order {{nodes.order-trigger.output.payload.orderId}} rejected"
                        }
                    }
                },
                {
                    id: "merge-paths",
                    type: "nexusNode",
                    position: { x: 980, y: 180 },
                    data: {
                        label: "Merge Order Outcome",
                        nodeType: "merge_data",
                        config: { strategy: "shallow_merge" }
                    }
                },
                {
                    id: "complete-order",
                    type: "nexusNode",
                    position: { x: 1200, y: 180 },
                    data: {
                        label: "Order Complete",
                        nodeType: "workflow_completion",
                        config: { summaryMessage: "Conditional order processing completed" }
                    }
                }
            ],
            edges: [
                { id: "e1", source: "order-trigger", target: "validate-order" },
                { id: "e2", source: "validate-order", target: "check-approval" },
                { id: "e3", source: "check-approval", target: "approved-path", sourceHandle: "true", condition: "true", label: "true" },
                { id: "e4", source: "check-approval", target: "rejected-path", sourceHandle: "false", condition: "false", label: "false" },
                { id: "e5", source: "approved-path", target: "merge-paths" },
                { id: "e6", source: "rejected-path", target: "merge-paths" },
                { id: "e7", source: "merge-paths", target: "complete-order" }
            ]
        }
    },
    {
        slug: "failure-recovery-demo",
        name: "Failure Recovery Demonstration",
        category: "Fault Tolerance",
        description: "Start → Checkpoint Task → Temporary Failure (Auto-Retry + Backoff) → Checkpoint Recovery → Complete",
        graph: {
            nodes: [
                {
                    id: "start-1",
                    type: "nexusNode",
                    position: { x: 60, y: 160 },
                    data: {
                        label: "Start Recovery Demo",
                        nodeType: "manual_trigger",
                        config: { payload: { batchId: "BATCH-2026" } }
                    }
                },
                {
                    id: "stable-1",
                    type: "nexusNode",
                    position: { x: 300, y: 160 },
                    data: {
                        label: "Checkpoint Preparation",
                        nodeType: "variable_assignment",
                        config: {
                            variables: { checkpointReady: true }
                        }
                    }
                },
                {
                    id: "flaky-1",
                    type: "nexusNode",
                    position: { x: 560, y: 160 },
                    data: {
                        label: "Transient Failure Step",
                        nodeType: "delay_timer",
                        retryPolicy: { maxAttempts: 3, backoffType: "exponential", delayMs: 800 },
                        config: {
                            delayMs: 250,
                            simulateTransientFailureTimes: 1
                        }
                    }
                },
                {
                    id: "recover-1",
                    type: "nexusNode",
                    position: { x: 820, y: 160 },
                    data: {
                        label: "Verify Recovered State",
                        nodeType: "logging",
                        config: {
                            level: "info",
                            message: "Recovered cleanly after transient error; checkpointReady={{vars.checkpointReady}}"
                        }
                    }
                },
                {
                    id: "end-1",
                    type: "nexusNode",
                    position: { x: 1060, y: 160 },
                    data: {
                        label: "Recovery Complete",
                        nodeType: "workflow_completion",
                        config: { summaryMessage: "Fault-tolerance recovery succeeded" }
                    }
                }
            ],
            edges: [
                { id: "e1", source: "start-1", target: "stable-1" },
                { id: "e2", source: "stable-1", target: "flaky-1" },
                { id: "e3", source: "flaky-1", target: "recover-1" },
                { id: "e4", source: "recover-1", target: "end-1" }
            ]
        }
    },
    {
        slug: "distributed-processing-demo",
        name: "Distributed Processing Demonstration",
        category: "Distributed Systems",
        description: "Fan-Out Trigger → 4 Independent Parallel Worker Tasks → Fan-In Merge → Complete",
        graph: {
            nodes: [
                {
                    id: "fanout-trigger",
                    type: "nexusNode",
                    position: { x: 60, y: 210 },
                    data: {
                        label: "Dispatch Fan-Out",
                        nodeType: "manual_trigger",
                        config: { payload: { dataset: "telemetry-q4" } }
                    }
                },
                {
                    id: "shard-a",
                    type: "nexusNode",
                    position: { x: 340, y: 40 },
                    data: {
                        label: "Worker Shard A",
                        nodeType: "delay_timer",
                        config: { delayMs: 400 }
                    }
                },
                {
                    id: "shard-b",
                    type: "nexusNode",
                    position: { x: 340, y: 150 },
                    data: {
                        label: "Worker Shard B",
                        nodeType: "delay_timer",
                        config: { delayMs: 600 }
                    }
                },
                {
                    id: "shard-c",
                    type: "nexusNode",
                    position: { x: 340, y: 260 },
                    data: {
                        label: "Worker Shard C",
                        nodeType: "delay_timer",
                        config: { delayMs: 500 }
                    }
                },
                {
                    id: "shard-d",
                    type: "nexusNode",
                    position: { x: 340, y: 370 },
                    data: {
                        label: "Worker Shard D",
                        nodeType: "delay_timer",
                        config: { delayMs: 450 }
                    }
                },
                {
                    id: "fanin-merge",
                    type: "nexusNode",
                    position: { x: 640, y: 210 },
                    data: {
                        label: "Fan-In Merge Results",
                        nodeType: "merge_data",
                        config: { strategy: "shallow_merge" }
                    }
                },
                {
                    id: "fanin-complete",
                    type: "nexusNode",
                    position: { x: 900, y: 210 },
                    data: {
                        label: "Distributed Job Complete",
                        nodeType: "workflow_completion",
                        config: { summaryMessage: "All 4 distributed shards merged" }
                    }
                }
            ],
            edges: [
                { id: "e1", source: "fanout-trigger", target: "shard-a" },
                { id: "e2", source: "fanout-trigger", target: "shard-b" },
                { id: "e3", source: "fanout-trigger", target: "shard-c" },
                { id: "e4", source: "fanout-trigger", target: "shard-d" },
                { id: "e5", source: "shard-a", target: "fanin-merge" },
                { id: "e6", source: "shard-b", target: "fanin-merge" },
                { id: "e7", source: "shard-c", target: "fanin-merge" },
                { id: "e8", source: "shard-d", target: "fanin-merge" },
                { id: "e9", source: "fanin-merge", target: "fanin-complete" }
            ]
        }
    }
];

export async function seedWorkflowTemplates() {
    for (const tpl of DEMO_TEMPLATES) {
        await prisma.workflowTemplate.upsert({
            where: { slug: tpl.slug },
            create: {
                slug: tpl.slug,
                name: tpl.name,
                description: tpl.description,
                category: tpl.category,
                graph: tpl.graph as unknown as Prisma.InputJsonValue
            },
            update: {
                name: tpl.name,
                description: tpl.description,
                category: tpl.category,
                graph: tpl.graph as unknown as Prisma.InputJsonValue
            }
        });
    }
}

templatesRouter.use(authenticate);

templatesRouter.get("/", async (_req, res) => {
    const templates = await prisma.workflowTemplate.findMany({
        orderBy: { id: "asc" }
    });
    res.json(templates);
});

templatesRouter.post("/:slug/instantiate", async (req, res) => {
    const slug = String(req.params.slug);
    const tpl = await prisma.workflowTemplate.findUnique({ where: { slug } });
    if (!tpl) {
        return res.status(404).json({ error: "Template not found" });
    }

    const customName = typeof req.body?.name === "string" && req.body.name.trim()
        ? req.body.name.trim().slice(0, 200)
        : tpl.name;

    const workflow = await prisma.$transaction(async tx => {
        const created = await tx.workflow.create({
            data: {
                name: customName,
                description: tpl.description,
                status: "active",
                ownerId: res.locals.userId,
                graph: tpl.graph as Prisma.InputJsonValue,
                currentVersion: 1
            }
        });

        await tx.workflowVersion.create({
            data: {
                workflowId: created.id,
                version: 1,
                graph: tpl.graph as Prisma.InputJsonValue,
                changelog: `Created from template "${tpl.name}"`,
                createdById: res.locals.userId
            }
        });

        return created;
    });

    res.status(201).json(workflow);
});
