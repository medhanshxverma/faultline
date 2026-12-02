import { useState } from "react";
import { FlaskConical, Download, Play } from "lucide-react";
import { type Config, api, download } from "./model";
type Row = {
  relative_arrival_ms: number;
  expected_duration_ms: number;
  source_dataset: string;
  synthetic: boolean;
};
const sources = Object.fromEntries(
  Object.entries(
    import.meta.glob<Row[]>("../../data/workloads/*.json", {
      eager: true,
      import: "default",
    }),
  ).map(([p, r]) => [p.split("/").pop()!.replace(".json", ""), r]),
);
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
  const bins = Array.from({ length: 26 }, () => 0);
  for (const r of chosen)
    bins[Math.min(25, Math.floor((r.relative_arrival_ms / maxT) * 26))]++;
  async function submit() {
    fail("");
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
                  speed: w.startsWith("azure") ? 100 : 1,
                  duration_scale: w.startsWith("azure") ? 0.012 : 1,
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
              ["count", "Job count", 1, rows.length, 1],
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
          {err && <p role="alert">{err}</p>}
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
              {cfg.workload === "azure-2021"
                ? "Invocation records"
                : cfg.workload === "azure-2019"
                  ? "Generated within observed minutes"
                  : "Seeded fixture"}
            </dd>
            <dt>Execution model</dt>
            <dd>Duration replay</dd>
          </dl>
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
