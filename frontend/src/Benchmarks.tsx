import { useState } from "react";
import { Download } from "lucide-react";
import { download } from "./model";

type Quantiles = { p50: number; p95: number; p99: number };
type Trial = {
  version: string;
  jobs: number;
  workers: number;
  throughput_jps: number;
  queue_ms: Quantiles;
  latency_ms: Quantiles;
  retries: number;
  duration_s: number;
  lock_sample_pct: number;
  peak_rss_mib: number;
  accepted: number;
  succeeded: number;
};
const trials = Object.entries(
  import.meta.glob<Trial>("../../benchmarks/scale-v2/*.json", {
    eager: true,
    import: "default",
  }),
)
  .filter(
    ([, r]) =>
      Number.isFinite(r.throughput_jps) && !!r.latency_ms && !!r.queue_ms,
  )
  .map(([path, row]) => ({
    id: path.split("/").pop()!.replace(".json", ""),
    row,
  }))
  .sort(
    (a, b) =>
      a.row.jobs - b.row.jobs ||
      a.row.workers - b.row.workers ||
      a.id.localeCompare(b.id),
  );
const pretty = (v: number | undefined, digits = 0) =>
  v == null
    ? "—"
    : v.toLocaleString("en-US", { maximumFractionDigits: digits });
function Scaling({ rows }: { rows: typeof trials }) {
  const groups = new Map<string, number[]>();
  for (const { row } of rows) {
    const label =
      row.version.toUpperCase() +
      " · " +
      row.workers +
      " worker" +
      (row.workers === 1 ? "" : "s");
    const rates = groups.get(label) || [];
    rates.push(row.throughput_jps);
    groups.set(label, rates);
  }
  const bands = Array.from(groups, ([label, values]) => {
    values.sort((a, b) => a - b);
    const mid = (values.length - 1) / 2;
    return {
      label,
      median: (values[Math.floor(mid)] + values[Math.ceil(mid)]) / 2,
      repeats: values.length,
    };
  });
  const max = Math.max(1, ...bands.map((b) => b.median));
  return (
    <section className="scaling" aria-label="Throughput by worker count">
      <h3>Throughput by worker count</h3>
      <span className="muted">
        Median completed jobs per second · selected input size
      </span>
      <div className="bands">
        {bands.map((b) => (
          <div key={b.label} className="scaleBand">
            <span>{b.label}</span>
            <div className="pairTrack">
              <i
                className={b.label.startsWith("V1") ? "" : "alternative"}
                style={{ width: (100 * b.median) / max + "%" }}
              />
            </div>
            <b>{pretty(b.median, 1)} jobs/s</b>
            <small>
              {b.repeats} {b.repeats === 1 ? "trial" : "trials"}
            </small>
          </div>
        ))}
      </div>
    </section>
  );
}
export function Benchmarks() {
  const [count, filter] = useState(String(trials[0]?.row.jobs ?? "all")),
    [selected, pick] = useState(trials[0]?.id || "");
  const rows = trials.filter(
    (t) => count === "all" || t.row.jobs === Number(count),
  );
  const trial = rows.find((r) => r.id === selected) || rows[0];
  return (
    <section className="paper benchTable">
      <div className="panelhead">
        <h2>Scale trials</h2>
        <label className="inlineControls">
          Input size{" "}
          <select
            value={count}
            onChange={(e) => filter(e.target.value)}
            aria-label="Filter scale trials by job count"
          >
            <option value="all">All job counts</option>
            {[...new Set(trials.map((t) => t.row.jobs))].map((n) => (
              <option key={n} value={n}>
                {pretty(n)} jobs
              </option>
            ))}
          </select>
        </label>
      </div>
      {trial ? (
        <>
          {count !== "all" && <Scaling rows={rows} />}
          <div
            className="tableScroll trialScroll"
            tabIndex={0}
            aria-label="Benchmark trials"
          >
            <table>
              <thead>
                <tr>
                  {[
                    "Trial",
                    "Offered",
                    "Workers",
                    "Jobs / s",
                    "Queue p95",
                    "Latency p99",
                    "Retries",
                  ].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ id, row: r }) => (
                  <tr
                    key={id}
                    className={trial.id === id ? "selectedTrial" : ""}
                  >
                    <td>
                      <button
                        aria-label={"Inspect scale trial " + id}
                        onClick={() => pick(id)}
                      >
                        {id}
                      </button>
                    </td>
                    <td>{pretty(r.jobs)}</td>
                    <td>{r.workers}</td>
                    <td>{pretty(r.throughput_jps, 2)}</td>
                    <td>{pretty(r.queue_ms.p95, 1)} ms</td>
                    <td>{pretty(r.latency_ms.p99, 1)} ms</td>
                    <td>{pretty(r.retries)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="trialDetail">
            <div className="panelhead">
              <h2>{trial.id}</h2>
              <button
                className="outline"
                onClick={() => download(trial.id + ".json", trial.row)}
              >
                <Download size={14} />
                Export trial
              </button>
            </div>
            <dl className="trialStats">
              {[
                ["Accepted", pretty(trial.row.accepted)],
                ["Succeeded", pretty(trial.row.succeeded)],
                ["Wall time", pretty(trial.row.duration_s, 2) + " s"],
                [
                  "Peak combined Go RSS",
                  pretty(trial.row.peak_rss_mib, 1) + " MiB",
                ],
                [
                  "Active DB samples waiting on locks",
                  pretty(trial.row.lock_sample_pct, 2) + "%",
                ],
                [
                  "Queue p50 / p95 / p99",
                  ["p50", "p95", "p99"]
                    .map((k) =>
                      pretty(trial.row.queue_ms[k as keyof Quantiles], 1),
                    )
                    .join(" / ") + " ms",
                ],
                [
                  "Completion p50 / p95 / p99",
                  ["p50", "p95", "p99"]
                    .map((k) =>
                      pretty(trial.row.latency_ms[k as keyof Quantiles], 1),
                    )
                    .join(" / ") + " ms",
                ],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </>
      ) : (
        <p className="pad">
          No completed scale trials are bundled in this build.
        </p>
      )}
    </section>
  );
}
