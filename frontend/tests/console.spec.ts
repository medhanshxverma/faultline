import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";
test("replay clock controls every observation and exports the actual run", async ({
  page,
}) => {
  await page.goto("/?recorded=1");
  await expect(
    page.getByRole("heading", { name: "Control room" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Inspect Worker B" }).click();
  await expect(page.getByRole("heading", { name: "worker-b" })).toBeVisible();
  const pos = page.getByRole("slider", { name: "Replay position" });
  await pos.focus();
  await pos.press("Home");
  await expect(page.getByText("No jobs at this cursor.")).toBeVisible();
  await page.getByRole("button", { name: "Play replay" }).click();
  await expect(
    page.getByRole("button", { name: "Pause replay" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Pause replay" }).click();
  await pos.focus();
  await pos.press("End");
  await page.getByLabel("Event filter").selectOption("Faults & retries");
  await expect(
    page.getByText("Retry scheduled", { exact: true }),
  ).toBeVisible();
  await page.locator(".eventlist button").first().click();
  await expect(page.getByRole("dialog")).toContainText("lease expired");
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export run" }).click();
  expect((await download).suggestedFilename()).toMatch(/faultline-.*json/);
});
test("studio, failure recipes, comparisons and research at phone width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?recorded=1");
  for (const name of ["Workload studio", "Failure lab"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Arrival distribution" }),
    ).toBeVisible();
    await page.getByLabel("Job count").fill("12");
    const save = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export configuration" }).click();
    await save;
  }
  await page.getByRole("button", { name: "Comparison", exact: true }).click();
  await expect(page.getByText("Duplicate committed results")).toBeVisible();
  await page.getByRole("button", { name: "Research library" }).click();
  await page.getByRole("button", { name: "data sources", exact: true }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
test("local operator submits a job and launches a measured workload", async ({
  page,
}) => {
  test.skip(!process.env.OPERATOR_TOKEN, "local lab token required");
  await page.goto("/?live=1");
  await page.getByLabel("Operator token").fill(process.env.OPERATOR_TOKEN!);
  const details = page.locator(".standalone");
  if ((await details.getAttribute("open")) === null)
    await details.locator("summary").click();
  await page.getByLabel("SHA-256 input").fill("playwright");
  await page.getByRole("button", { name: "Submit job" }).click();
  await expect(page.locator("output")).toContainText("Accepted job");
  const id = (await page.locator("output").innerText()).match(
    /Accepted job (\d+)/,
  )![1];
  await page
    .getByRole("button", { name: "#" + id + " succeeded", exact: true })
    .click();
  const inspector = page.getByRole("dialog", { name: "Job inspector" });
  await expect(inspector).toContainText(
    createHash("sha256").update("playwright").digest("hex"),
  );
  await inspector.getByRole("button", { name: "Close inspector" }).click();
  await page.getByRole("button", { name: "Workload studio" }).click();
  await page.getByLabel("Experiment name").fill("Browser integration trial");
  await page.getByLabel("Workload", { exact: true }).selectOption("short");
  await page.getByLabel("Job count").fill("6");
  await page.getByRole("button", { name: "Start experiment" }).click();
  await expect(page.locator(".runbar")).toContainText(
    "Browser integration trial",
  );
  await expect(page.locator(".transport")).toContainText("completed", {
    timeout: 12000,
  });
  await page.getByRole("button", { name: "Comparison", exact: true }).click();
  const local = page
    .getByLabel("Comparison run")
    .locator("optgroup option")
    .filter({ hasText: "Browser integration trial" })
    .first();
  await page
    .getByLabel("Comparison run")
    .selectOption((await local.getAttribute("value")) as string);
  await expect(
    page
      .locator("tr")
      .filter({ hasText: "Accepted jobs" })
      .locator("td")
      .last(),
  ).toHaveText("6");
});
test("wrong operator token shows actual API error", async ({ page }) => {
  test.skip(!process.env.OPERATOR_TOKEN, "local lab required");
  await page.goto("/?live=1");
  await page.getByLabel("Operator token").fill("wrong");
  await page.getByRole("button", { name: "Workload studio" }).click();
  await page.getByRole("button", { name: "Start experiment" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "local operator token required",
  );
});
