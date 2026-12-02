import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { Run } from "../src/model";

const crash = JSON.parse(
  await readFile(
    new URL("../../experiments/worker-crash.json", import.meta.url),
    "utf8",
  ),
) as Run;
const boundary = JSON.parse(
  await readFile(
    new URL("../../experiments/v2-precommit.json", import.meta.url),
    "utf8",
  ),
) as Run;

test("job 34 can be followed backward and forward through the recorded lease handoff", async ({
  page,
}) => {
  await page.goto("/?recorded=1");
  await page.getByRole("button", { name: "Trace job 34" }).click();
  const pos = page.getByRole("slider", { name: "Replay position" });
  const steps = page.getByRole("region", { name: "Recorded job journey" });
  for (const [label, kind, node, gen] of [
    ["Worker crash", "fault_applied", "Worker A", null],
    ["Lease expired", "retry_wait", "Scheduler", 1],
    ["New lease", "running", "Worker B", 2],
    ["Result committed", "succeeded", "PostgreSQL", 2],
    ["Lease acquired", "running", "Worker A", 1],
  ] as const) {
    const e = crash.events.find(
      (e) =>
        e.kind === kind &&
        (kind === "fault_applied" || e.job_id === 34) &&
        e.attempt === gen,
    )!;
    const elapsed = Date.parse(e.at) - Date.parse(crash.experiment.started_at);
    const button = steps.getByRole("button", {
      name: label + " at " + elapsed + " milliseconds",
    });
    await button.click();
    await expect(button).toHaveAttribute("aria-current", "step");
    await expect(pos).toHaveValue(String(elapsed));
    await expect(
      page.getByRole("button", { name: "Inspect " + node, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await steps
      .getByRole("button", { name: "Open inspector for job 34" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Job inspector" });
    await expect(dialog).toContainText(
      kind === "succeeded"
        ? crash.results.find((r) => r.job_id === 34)!.outcome
        : "Pending at cursor",
    );
    await page.keyboard.press("Escape");
    await expect(
      steps.getByRole("button", { name: "Open inspector for job 34" }),
    ).toBeFocused();
  }
});

test("result fence and supervisor observations remain inspectable after reconciliation", async ({
  page,
}) => {
  await page.goto("/?recorded=1");
  await page.getByLabel("Choose recording").selectOption("v2-precommit");
  await page
    .getByRole("button", { name: "Incident replay", exact: true })
    .click();
  await page.getByRole("button", { name: /^Process exited at/ }).click();
  await expect(page.getByText("1 worker offline")).toBeVisible();
  await page.getByRole("button", { name: /^Stale write rejected at/ }).click();
  await page.getByRole("button", { name: "Open inspector for job 1" }).click();
  await expect(page.getByRole("dialog").locator(".pad>p").first()).toHaveText(
    "Result committed",
  );
  await expect(page.getByRole("dialog")).toContainText("Stale write rejected");
  await page.keyboard.press("Escape");
  const pos = page.getByRole("slider", { name: "Replay position" });
  await pos.focus();
  await pos.press("End");
  await expect(pos).toHaveValue(
    String(
      Date.parse(boundary.events.at(-1)!.at) -
        Date.parse(boundary.experiment.started_at),
    ),
  );
  await page.getByLabel("Event filter").selectOption("Faults & retries");
  await expect(
    page.getByText("Process registered", { exact: true }),
  ).toBeVisible();
});

test("Studio bounds scaled traces and Failure Lab previews its target window", async ({
  page,
}) => {
  await page.goto("/?recorded=1");
  await page
    .getByRole("button", { name: "Workload studio", exact: true })
    .click();
  await page
    .getByLabel("Workload", { exact: true })
    .selectOption("v2-azure-2019-day02");
  await expect(page.getByText("Modeled within measured minutes")).toBeVisible();
  await page
    .getByLabel("Workload", { exact: true })
    .selectOption("v2-borg-2011");
  await expect(page.getByText("Observed task event timestamps")).toBeVisible();
  await page.getByLabel("Job count").fill("128");
  await page.getByLabel("Duration multiplier").fill("1");
  await expect(page.getByRole("alert")).toContainText("longest task exceeds");
  await page.getByLabel("Duration multiplier").fill("0.001");
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export configuration" }).click();
  const file = await (await saving).path();
  expect(JSON.parse(await readFile(file!, "utf8"))).toMatchObject({
    count: 128,
    duration_scale: 0.001,
    workload: "v2-borg-2011",
  });
  await page.getByRole("button", { name: "Failure lab", exact: true }).click();
  await page.getByLabel("Fault type").selectOption("disconnect");
  await expect(page.locator(".faultWindow")).toContainText("worker-db");
  await page.getByLabel("Onset (ms)").fill("1200");
  await expect(page.locator(".faultWindow")).toContainText("+1.20 to +3.00 s");
});

test("benchmark export retains measured quantiles and research search finds source notes", async ({
  page,
}) => {
  await page.goto("/?recorded=1");
  await page.getByRole("button", { name: "Comparison", exact: true }).click();
  await page.getByRole("button", { name: "Scale benchmarks" }).click();
  await page
    .getByLabel("Filter scale trials by job count")
    .selectOption("1000");
  const id = "v2-1000-w4-t1";
  await page
    .getByRole("button", { name: "Inspect scale trial " + id, exact: true })
    .click();
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export trial" }).click();
  const saved = await saving;
  const trial = JSON.parse(await readFile((await saved.path())!, "utf8"));
  expect(trial).toEqual(
    JSON.parse(
      await readFile(
        new URL("../../benchmarks/scale-v2/" + id + ".json", import.meta.url),
        "utf8",
      ),
    ),
  );
  await page.getByRole("button", { name: "Research library" }).click();
  await page.getByLabel("Search research library").fill("LA-UR-05-7318");
  await page.getByRole("button", { name: "data v2", exact: true }).click();
  await expect(page.locator("article")).toContainText("Google Borg");
  await page.getByLabel("Search research library").fill("xxxxxxxxxxxx");
  await expect(page.getByText("No matching notes.")).toBeVisible();
});
