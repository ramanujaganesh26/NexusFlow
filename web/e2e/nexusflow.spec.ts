import { test, expect } from "@playwright/test";
import { execSync } from "node:child_process";
import path from "node:path";

const UNIQUE = Date.now();
const E2E_EMAIL = `e2e-${UNIQUE}@nexusflow.local`;
const E2E_PASSWORD = "E2EPassword!2026";
const WORKFLOW_NAME = `E2E Pipeline ${UNIQUE}`;

test.afterAll(() => {
    const apiDir = path.resolve(process.cwd(), "..", "api");
    const script = `
import { prisma } from "./src/database.js";
const u = await prisma.user.findUnique({ where: { email: "${E2E_EMAIL}" } });
if (u) {
  await prisma.workflow.deleteMany({ where: { ownerId: u.id } });
  await prisma.user.delete({ where: { id: u.id } });
}
await prisma.$disconnect();
`;
    execSync(`npx tsx --input-type=module -`, {
        cwd: apiDir,
        input: script,
        stdio: "inherit"
    });
});

test("End-to-end user journey: register, design DAG, execute live, inspect history & navigation", async ({ page }) => {
    await page.goto("/");

    // Switch to registration
    await page.getByRole("button", { name: /Don't have an account\? Register/i }).click();
    await page.getByLabel("Full name").fill("E2E Tester");
    await page.getByLabel("Email address").fill(E2E_EMAIL);
    await page.getByLabel("Password").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Create Account" }).click();

    // Verify authenticated workspace loads
    await expect(page.getByRole("heading", { name: "Workflows" })).toBeVisible({ timeout: 15000 });

    // Create a new workflow
    await page.getByRole("button", { name: /New Workflow/i }).click();
    await page.getByPlaceholder("Enter workflow name").fill(WORKFLOW_NAME);
    await page.getByPlaceholder("Describe this workflow").fill("Playwright E2E workflow");
    await page.getByRole("button", { name: "Create Workflow" }).click();

    const row = page.locator("tr", { hasText: WORKFLOW_NAME });
    await expect(row).toBeVisible();

    // Open Workflow Designer
    await row.getByRole("button", { name: /Design/i }).click();
    await expect(page.getByText("Task Library")).toBeVisible();

    // Add two nodes from Task Library
    await page.getByRole("button", { name: "Manual Trigger" }).click();
    await page.getByRole("button", { name: "Workflow Completion" }).click();

    // Verify unsaved changes indicator and save graph
    await expect(page.getByText("Unsaved changes")).toBeVisible();
    await page.getByRole("button", { name: /^Save$/i }).click();
    await expect(page.getByText("Workflow saved successfully")).toBeVisible();

    // Execute distributed workflow and wait for live SSE completion
    await page.getByRole("button", { name: /Execute/i }).click();
    await expect(page.getByText("Execution Monitor")).toBeVisible();
    await expect(page.getByText("completed", { exact: true }).first()).toBeVisible({ timeout: 20000 });

    // Check History panel inside designer
    await page.getByRole("button", { name: /History/i }).click();
    await expect(page.getByText("Execution History")).toBeVisible();

    // Return to main dashboard and verify navigation pages
    await page.getByRole("button", { name: "Back" }).click();
    await page.getByRole("button", { name: "Overview" }).click();
    await expect(page.getByRole("heading", { name: "Platform Overview" })).toBeVisible();

    await page.getByRole("button", { name: "Executions" }).click();
    await expect(page.getByRole("heading", { name: "Execution History" })).toBeVisible();
    await expect(page.locator("table").getByText(WORKFLOW_NAME).first()).toBeVisible();

    await page.getByRole("button", { name: "Workers" }).click();
    await expect(page.getByRole("heading", { name: "Distributed Workers" })).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Account & Platform Settings" })).toBeVisible();
});
