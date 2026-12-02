/** Recreate the media from a production build and its matching experiment files.
 * From frontend/: npm run build && npx playwright install chromium --only-shell
 *                 node scripts/capture.mjs
 */
import { chromium } from "playwright";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const dist = path.join(repo, "frontend", "dist");
const media = path.join(repo, "docs", "media");
const slug = "worker-crash";
const readRun = async (name) =>
  JSON.parse(
    await readFile(path.join(repo, "experiments", name + ".json"), "utf8"),
  );
const run = await readRun(slug);
const baseline = await readRun("baseline");
const selected = run.attempts.find(
  (a) =>
    a.reason === "lease expired" &&
    run.results.some((r) => r.job_id === a.job_id),
);
if (!selected)
  throw new Error("Expected a recorded recovered job with an expired lease");
const job = selected.job_id;
const later = run.attempts.find(
  (a) => a.job_id === job && a.generation > selected.generation,
);
const result = run.results.find((r) => r.job_id === job);
const sourceClock = (timestamp) =>
  Date.parse(timestamp) - Date.parse(run.experiment.started_at);
const fault = run.faults.find((f) => f.kind === "crash" && f.applied_at);
if (!fault || !later || !result) throw new Error("Incomplete crash recording");
const ended = sourceClock(run.experiment.completed_at);
const retryAt = sourceClock(selected.finished_at) + 2;
const width = 1440,
  height = 1000;

// Captions sit BELOW the unmodified application in the movie. The two screenshots
// are direct captures of the application on a separate, caption-free headless page.
const studio = `<!doctype html><meta charset="utf-8"><title>Faultline recording</title>
<style>
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:#17251f;color:#f3f2e9;overflow:hidden}
body{display:grid;grid-template-rows:minmax(0,1fr) 130px;font:18px/1.35 system-ui,sans-serif}
iframe{width:100%;height:100%;border:0;background:#f5f4ef}
aside{padding:17px 43px 19px;border-top:3px solid #d88653;display:grid;grid-template-columns:220px 1fr;align-items:center;column-gap:30px;}
small{color:#e4a479;font:600 14px/1.4 ui-monospace,monospace;letter-spacing:.08em;display:block;margin-bottom:6px}
b{font-size:24px;font-weight:620}p{font-size:24px;line-height:1.35;margin:0;max-width:1050px}
</style><iframe id="console" src="/" title="Recorded Faultline console"></iframe>
<aside><div><small>FAULTLINE</small><b id="chapter">Incident replay</b></div><p id="caption">A recorded worker crash, from job admission through result commit.</p></aside>`;
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".md": "text/markdown",
};
await readFile(path.join(dist, "index.html"));
await mkdir(media, { recursive: true });
const temp = await mkdtemp(path.join(tmpdir(), "faultline-video-"));
const server = createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname,
    );
    if (pathname === "/_recording") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(studio);
      return;
    }
    const file = path.resolve(
      dist,
      "." + (pathname === "/" ? "/index.html" : pathname),
    );
    if (!file.startsWith(dist + path.sep)) {
      res.writeHead(404).end();
      return;
    }
    const stream = createReadStream(file);
    stream.once("error", () => res.writeHead(404).end());
    stream.once("open", () => {
      res.writeHead(200, {
        "Content-Type": types[path.extname(file)] || "application/octet-stream",
      });
      stream.pipe(res);
    });
  } catch {
    res.writeHead(400).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
let browser;

async function selectRun(surface) {
  await surface.getByLabel("Choose recording").selectOption(slug);
  await surface.getByRole("heading", { name: "Service topology" }).waitFor();
}
async function seek(surface, t) {
  const slider = surface.getByRole("slider", { name: "Replay position" });
  await slider.evaluate((el, value) => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(el, String(value));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, Math.round(t));
  await surface
    .getByText((t / 1000).toFixed(2) + " s", { exact: true })
    .first()
    .waitFor();
}
async function showJob(surface) {
  await seek(surface, ended);
  await surface
    .getByLabel("Event filter")
    .selectOption({ label: "Faults & retries" });
  await surface.getByRole("button", { name: "#" + job, exact: true }).click();
  await surface
    .getByRole("dialog", { name: "Job inspector" })
    .getByText(result.outcome, { exact: true })
    .waitFor();
}
async function compare(surface) {
  await surface
    .getByRole("navigation")
    .getByRole("button", { name: "Comparison", exact: true })
    .click();
  await surface.getByRole("heading", { name: "Measured outcomes" }).waitFor();
}

try {
  // Omitting channel with headless:true selects Playwright's Chromium headless shell.
  browser = await chromium.launch({ headless: true });
  const still = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  await still.goto(origin);
  await selectRun(still);
  await seek(still, retryAt);
  await still.evaluate(() => document.fonts.ready);
  await still.screenshot({
    path: path.join(media, "control-room.png"),
    animations: "disabled",
  });
  await showJob(still);
  await still.screenshot({
    path: path.join(media, "job-inspector.png"),
    animations: "disabled",
  });
  await still.close();

  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    recordVideo: { dir: temp, size: { width, height } },
  });
  const page = await ctx.newPage();
  const movie = page.video();
  await page.goto(origin + "/_recording");
  const ui = page.frameLocator("#console");
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function caption(chapter, copy) {
    await page.evaluate(
      ([heading, line]) => {
        document.getElementById("chapter").textContent = heading;
        document.getElementById("caption").textContent = line;
      },
      [chapter, copy],
    );
  }
  await selectRun(ui);
  await seek(ui, Math.max(0, sourceClock(fault.applied_at) - 120));
  await ui.getByLabel("Playback speed").selectOption("0.25");
  await caption(
    "The workload",
    run.summary.accepted +
      " jobs enter a durable PostgreSQL queue. Two independent Go worker processes claim the work.",
  );
  await wait(4700);
  await caption(
    "Worker loss",
    "Play the recorded incident. The highlighted worker exits while it owns unfinished work.",
  );
  await ui.getByRole("button", { name: "Play replay" }).click();
  await ui.getByText("Fault active", { exact: true }).first().waitFor();
  await wait(1400);
  await ui.getByRole("button", { name: "Pause replay" }).click();
  await wait(2500);
  await seek(ui, retryAt);
  await ui
    .getByLabel("Event filter")
    .selectOption({ label: "Faults & retries" });
  await ui
    .getByRole("heading", { name: "Event stream" })
    .scrollIntoViewIfNeeded();
  await caption(
    "Lease expires",
    "Job " +
      job +
      " becomes eligible for another attempt after its worker stops renewing the lease.",
  );
  await wait(4800);
  await showJob(ui);
  await caption(
    "Job inspector",
    "The attempt ledger records " +
      selected.worker +
      " losing generation " +
      selected.generation +
      ". " +
      later.worker +
      " claims generation " +
      later.generation +
      " and commits the result.",
  );
  await wait(6100);
  await ui.getByRole("button", { name: "Close inspector" }).click();
  await compare(ui);
  await caption(
    "Baseline comparison",
    "Both matched runs completed " +
      run.summary.succeeded +
      " jobs. The crash run needed " +
      run.summary.retries +
      (run.summary.retries === 1 ? " retry" : " retries") +
      " and recorded " +
      run.summary.duplicate_results +
      " duplicate results.",
  );
  await wait(5000);
  await caption(
    "Measured cost",
    "Throughput changed from " +
      baseline.summary.throughput +
      " to " +
      run.summary.throughput +
      " jobs/s in these two runs. The comparison keeps their workload and host settings available.",
  );
  await wait(5400);
  await ctx.close();
  await movie.saveAs(path.join(media, "faultline-walkthrough.webm"));
  console.log(
    "Captured two screenshots and the guided walkthrough in docs/media.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
