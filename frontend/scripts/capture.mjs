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
const media = path.join(repo, "docs", "media", "v2");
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
const width = 1440,
  height = 1000;

// Captions sit below the application in the movie. The screenshots
// are direct captures of the application on a separate, caption-free headless page.
const studio = `<!doctype html><meta charset="utf-8"><title>Faultline recording</title>
<style>
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:#151a1f;color:#edf1f4;overflow:hidden}
body{display:grid;grid-template-rows:minmax(0,1fr) 130px;font:18px/1.35 system-ui,sans-serif}
iframe{width:100%;height:100%;border:0;background:#171c21}
aside{padding:17px 43px 19px;border-top:2px solid #ff9758;display:grid;grid-template-columns:220px 1fr;align-items:center;column-gap:30px;}
small{color:#ffa86c;font:600 14px/1.4 ui-monospace,monospace;letter-spacing:.08em;display:block;margin-bottom:6px}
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
async function journey(ui) {
  await ui.getByRole("button", { name: "Trace job " + job }).click();
}
async function milestone(ui, name) {
  await ui
    .getByRole("button", { name: new RegExp("^" + name + " at ") })
    .click();
}
async function showJob(ui) {
  await milestone(ui, "Result committed");
  await ui
    .getByRole("button", { name: "Open inspector for job " + job })
    .click();
  await ui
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
  await still.evaluate(() => document.fonts.ready);
  const capture = (name) =>
    still.screenshot({
      path: path.join(media, name + ".png"),
      animations: "disabled",
    });
  await capture("control-room");
  await journey(still);
  await milestone(still, "Lease expired");
  await capture("incident-replay");
  await showJob(still);
  await capture("job-inspector");
  await still.getByRole("button", { name: "Close inspector" }).click();
  await compare(still);
  await still.getByRole("button", { name: "Scale benchmarks" }).click();
  await still
    .getByLabel("Filter scale trials by job count")
    .selectOption("1000");
  await still
    .getByRole("button", {
      name: "Inspect scale trial v2-1000-w4-t1",
      exact: true,
    })
    .click();
  await capture("scale-benchmarks");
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
  await caption(
    "Control room",
    run.summary.accepted +
      " jobs enter a PostgreSQL queue. Two Go worker processes compete for leases.",
  );
  await wait(4400);
  await journey(ui);
  await milestone(ui, "Lease acquired");
  await caption(
    "Job " + job,
    selected.worker +
      " acquires generation " +
      selected.generation +
      ". Each milestone moves the map, metrics and inspector to the same recorded time.",
  );
  await wait(4400);
  await milestone(ui, "Worker crash");
  await caption(
    "Worker loss",
    "The worker exits while it owns the job. The interrupted database path and the worker inspector show the fault at this instant.",
  );
  await wait(4500);
  await milestone(ui, "Lease expired");
  await caption(
    "Lease expiry",
    "Renewals stop. The scheduler records the expired lease and queues a retry.",
  );
  await wait(4300);
  await milestone(ui, "New lease");
  await caption(
    "Reassignment",
    later.worker +
      " claims generation " +
      later.generation +
      ". A new fencing token identifies the only attempt allowed to commit.",
  );
  await wait(4100);
  await showJob(ui);
  await caption(
    "Result committed",
    "Job " +
      job +
      " finishes. Its ledger contains two attempts and one committed result.",
  );
  await wait(4800);
  await ui.getByRole("button", { name: "Close inspector" }).click();
  await compare(ui);
  await caption(
    "Matched runs",
    "Throughput changed from " +
      baseline.summary.throughput +
      " to " +
      run.summary.throughput +
      " jobs/s in this matched pair. Both completed " +
      run.summary.succeeded +
      " jobs.",
  );
  await wait(4700);
  await ui.getByRole("button", { name: "Scale benchmarks" }).click();
  await ui.getByLabel("Filter scale trials by job count").selectOption("1000");
  await ui
    .getByRole("button", {
      name: "Inspect scale trial v2-1000-w4-t1",
      exact: true,
    })
    .click();
  await caption(
    "Scale trials",
    "Inspect throughput, tail latency and database wait observations for individual trials. Each row exports its original measurements.",
  );
  await wait(4400);
  await ctx.close();
  await movie.saveAs(path.join(media, "faultline-walkthrough.webm"));
  console.log(
    "Captured four screenshots and a guided walkthrough in docs/media/v2.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
