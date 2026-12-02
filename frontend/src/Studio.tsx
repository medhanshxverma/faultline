import { useState } from "react";
import { FlaskConical, Download, Play } from "lucide-react";
import { type Config, api, download } from "./model";
type Row = {
  relative_arrival_ms: number;
  expected_duration_ms: number;
  source_dataset: string;
  synthetic: boolean;
  workload_type: string;
};
const sources = Object.fromEntries(
  Object.entries(
    import.meta.glob<Row[]>("../../data/workloads/*.json", {
      eager: true,
      import: "default",
    }),
  ).map(([p, r]) => [p.split("/").pop()!.replace(".json", ""), r]),
);
const origins: Record<string, string> = {
  "aggregate-derived": "Modeled within measured minutes",
  "task-event-trace": "Observed task event timestamps",
  "invocation-trace": "Observed invocation timestamps",
  "synthetic-duration": "Seeded synthetic arrivals",
};
const actions: Record<string, string> = {
  crash:
    "Terminate the worker process. Its unfinished leases can expire and be claimed again.",
  drain: "Stop new claims on the target worker while its active jobs finish.",
  slow: "Delay execution on the target worker while its leases remain active.",
  latency: "Delay traffic on the workers’ PostgreSQL proxy.",
  disconnect:
    "Interrupt the workers’ PostgreSQL connections through the proxy.",
};
function scales(rows: Row[]) {
  if (rows[0].workload_type === "synthetic-duration")
    return { speed: 1, duration_scale: 1 };
  const peak = Math.max(...rows.map((r) => r.expected_duration_ms));
  // Keep the largest task in the source near one second for interactive trials.
  return {
    speed: 100,
    duration_scale: Math.max(
      0.001,
      Math.min(0.012, Math.floor(1000000 / Math.max(1, peak)) / 1000),
    ),
  };
}
export function Studio({
  fault,
  live,
  token,
  onStart,
}: {
  fault: boolean;
  live: boolean;
  token: string;
  onStart: (id: string) => void;
}) {
  const [cfg, set] = useState<Config>({
    name: fault ? "Worker recovery trial" : "Trace replay",
    workload: fault ? "crash" : "azure-2021",
    count: 28,
    speed: fault ? 1 : 100,
    duration_scale: fault ? 0.45 : 0.012,
    policy: "fifo",
    max_attempts: 3,
    immediate_retry: false,
    capacity: 1000,
    fault: fault ? "crash" : "none",
    target: "worker-a",
    fault_ms: 1800,
    onset_ms: 400,
  });
  const [err, fail] = useState(""),
    [busy, wait] = useState(false);
  const change = <K extends keyof Config>(k: K, v: Config[K]) =>
    set((c) => ({ ...c, [k]: v }));
  const rows = sources[cfg.workload],
    chosen = rows.slice(0, cfg.count),
    maxT = Math.max(1, chosen.at(-1)?.relative_arrival_ms || 0);
  const durations = chosen
    .map((r) => Math.round(r.expected_duration_ms * cfg.duration_scale))
    .sort((a, b) => a - b);
  const q = (p: number) => {
    if (!durations.length) return "—";
    const x = p * (durations.length - 1);
    return (
      Math.round(
        durations[Math.floor(x)] * (1 - (x % 1)) +
          durations[Math.ceil(x)] * (x % 1),
      ) + " ms"
    );
  };
  const invalid = chosen.some(
    (r) => r.expected_duration_ms * cfg.duration_scale > 10000,
  )
    ? "The longest task exceeds 10 seconds. Reduce the duration multiplier."
    : maxT / cfg.speed > 300000
      ? "The arrival window exceeds five minutes. Increase the arrival speed."
      : "";
  const bins = Array.from({ length: 26 }, () => 0);
  for (const r of chosen)
    bins[Math.min(25, Math.floor((r.relative_arrival_ms / maxT) * 26))]++;
  async function submit() {
    fail("");
    if (invalid) return;
    if (!live) {
      download("faultline-experiment.json", cfg);
      return;
    }
    wait(true);
    try {
      onStart((await api<{ id: string }>("experiments", cfg, token)).id);
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="configGrid">
      <form
        className="paper"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="panelhead">
          <h2>{fault ? "Fault configuration" : "Replay configuration"}</h2>
          <FlaskConical size={19} />
        </div>
        <div className="fields">
          <label>
            Experiment name
            <input
              required
              maxLength={80}
              value={cfg.name}
              onChange={(e) => change("name", e.target.value)}
            />
          </label>
          <label>
            Workload
            <select
              aria-label="Workload"
              value={cfg.workload}
              onChange={(e) => {
                const w = e.target.value;
                set((c) => ({
                  ...c,
                  workload: w,
                  count: Math.min(c.count, sources[w].length),
                  ...scales(sources[w]),
                }));
              }}
            >
              {Object.keys(sources)
                .sort()
                .map((k) => (
                  <option key={k}>{k}</option>
                ))}
            </select>
          </label>
          {(
            [
              ["count", "Job count", 1, Math.min(rows.length, 1000), 1],
              ["speed", "Arrival speed multiplier", 0.1, 10000, 0.1],
              ["duration_scale", "Duration multiplier", 0.001, 10, 0.001],
              ["capacity", "Admission limit", 1, 1000, 1],
              ["max_attempts", "Maximum attempts", 1, 8, 1],
            ] as const
          ).map(([k, label, min, max, step]) => (
            <label key={k}>
              {label}
              <input
                type="number"
                required
                min={min}
                max={max}
                step={step}
                value={cfg[k]}
                onChange={(e) => change(k, Number(e.target.value))}
              />
            </label>
          ))}
          <label>
            Scheduling policy
            <select
              value={cfg.policy}
              onChange={(e) => change("policy", e.target.value)}
            >
              <option value="fifo">FIFO</option>
              <option value="priority">Priority</option>
            </select>
          </label>
          <label>
            Retry delay
            <select
              value={String(cfg.immediate_retry)}
              onChange={(e) =>
                change("immediate_retry", e.target.value === "true")
              }
            >
              <option value="false">Backoff with jitter</option>
              <option value="true">Immediate</option>
            </select>
          </label>
          {fault && (
            <>
              <label>
                Fault type
                <select
                  value={cfg.fault}
                  onChange={(e) => {
                    const k = e.target.value;
                    set((c) => ({
                      ...c,
                      fault: k,
                      target: ["latency", "disconnect"].includes(k)
                        ? "worker-db"
                        : "worker-a",
                    }));
                  }}
                >
                  {["crash", "drain", "slow", "disconnect", "latency"].map(
                    (f) => (
                      <option key={f}>{f}</option>
                    ),
                  )}
                </select>
              </label>
              <label>
                Target
                <select
                  value={cfg.target}
                  onChange={(e) => change("target", e.target.value)}
                >
                  {(["latency", "disconnect"].includes(cfg.fault)
                    ? ["worker-db"]
                    : ["worker-a", "worker-b"]
                  ).map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label>
                Fault duration (ms)
                <input
                  type="number"
                  required
                  min="300"
                  max="30000"
                  value={cfg.fault_ms}
                  onChange={(e) => change("fault_ms", +e.target.value)}
                />
              </label>
              <label>
                Onset (ms)
                <input
                  type="number"
                  required
                  min="0"
                  max="60000"
                  value={cfg.onset_ms}
                  onChange={(e) => change("onset_ms", +e.target.value)}
                />
              </label>
            </>
          )}
        </div>
        <div className="formfoot">
          <button className="primary" disabled={busy}>
            {live ? <Play size={15} /> : <Download size={15} />}
            {live ? "Start experiment" : "Export configuration"}
          </button>
          {(invalid || err) && <p role="alert">{invalid || err}</p>}
        </div>
      </form>
      <aside className="paper preview">
        <div className="panelhead">
          <h2>Arrival distribution</h2>
        </div>
        <div className="pad">
          <p className="mono">{rows[0].source_dataset}</p>
          <div className="bars" aria-label="Arrival histogram">
            {bins.map((v, i) => (
              <span
                key={i}
                title={v + " arrivals"}
                style={{ height: (v / Math.max(...bins)) * 100 + "%" }}
              />
            ))}
          </div>
          <div className="axis">
            <span>0 s</span>
            <span>{(maxT / cfg.speed / 1000).toFixed(2)} s</span>
          </div>
          <dl>
            <dt>Selected arrivals</dt>
            <dd>{chosen.length}</dd>
            <dt>Timing source</dt>
            <dd>
              {origins[rows[0].workload_type] ||
                (rows[0].synthetic ? "Modeled arrivals" : "Observed timing")}
            </dd>
            <dt>Execution model</dt>
            <dd>Duration replay</dd>
            <dt>Scaled task p50 / p95</dt>
            <dd>
              {q(0.5)} / {q(0.95)}
            </dd>
            <dt>Longest scaled task</dt>
            <dd>{q(1)}</dd>
          </dl>
          {fault && (
            <section className="faultWindow">
              <h3>Fault window</h3>
              <p>
                <b>{cfg.target}</b> · +{(cfg.onset_ms / 1000).toFixed(2)} to +
                {((cfg.onset_ms + cfg.fault_ms) / 1000).toFixed(2)} s
              </p>
              <p>{actions[cfg.fault]}</p>
            </section>
          )}
          {!live && (
            <p className="note">
              This recorded workspace exports configurations. The local lab
              executes them against PostgreSQL workers.
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
