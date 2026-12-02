import { useState } from "react";
import Markdown from "react-markdown";
import {
  recordings,
  api,
  localSummary,
  type Run,
  type Experiment,
} from "./model";
const docs = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>("../../docs/*.md", {
      eager: true,
      query: "?raw",
      import: "default",
    }),
  ).map(([p, s]) => [p.split("/").pop()!.replace(".md", ""), s]),
);
export function Library() {
  const [key, set] = useState("architecture");
  return (
    <div className="library">
      <aside className="paper">
        <div className="panelhead">
          <h2>Lab notes</h2>
        </div>
        {Object.keys(docs)
          .sort()
          .map((k) => (
            <button
              className={"docbtn " + (key === k ? "active" : "")}
              key={k}
              onClick={() => set(k)}
            >
              {k.replaceAll("_", " ")}
            </button>
          ))}
      </aside>
      <article className="paper prose">
        <Markdown
          components={{
            a: ({ href, children }) =>
              href?.startsWith("https://") ? (
                <a href={href}>{children}</a>
              ) : (
                <code>{children}</code>
              ),
          }}
        >
          {docs[key] || Object.values(docs)[0]}
        </Markdown>
      </article>
    </div>
  );
}
export function Compare({ localRuns = [] }: { localRuns?: Experiment[] }) {
  const [a, A] = useState("baseline"),
    [b, B] = useState("worker-crash");
  const [loaded, cache] = useState<Record<string, Run>>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function choose(id: string, set: (value: string) => void) {
    if (recordings[id] || loaded[id]) {
      set(id);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await api<Run>("experiments/" + id);
      r.summary = localSummary(r);
      cache((old) => ({ ...old, [id]: r }));
      set(id);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  const runs = [recordings[a] || loaded[a], recordings[b] || loaded[b]];
  const settings = runs.map((r) => r.experiment.config);
  const comparable =
    runs[0].experiment.environment.arch ===
      runs[1].experiment.environment.arch &&
    runs[0].experiment.checksum === runs[1].experiment.checksum &&
    runs[0].experiment.environment.host_class ===
      runs[1].experiment.environment.host_class &&
    ["count", "speed", "duration_scale"].every(
      (k) =>
        settings[0][k as keyof (typeof settings)[0]] ===
        settings[1][k as keyof (typeof settings)[1]],
    );
  return (
    <section className="paper">
      <div className="panelhead">
        <h2>Measured outcomes</h2>
        <span className="chip">
          {comparable ? "Matched workload & host" : "Different inputs or hosts"}
        </span>
      </div>
      <div className="pad">
        <div className="twocol">
          {[a, b].map((v, i) => (
            <label key={i}>
              {i ? "Comparison" : "Baseline"}
              <select
                aria-label={i ? "Comparison run" : "Baseline run"}
                value={v}
                disabled={busy}
                onChange={(e) => void choose(e.target.value, i ? B : A)}
              >
                {localRuns.length > 0 && (
                  <optgroup label="Local completed experiments">
                    {localRuns
                      .filter((r) => r.status === "completed")
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} · {r.id.slice(0, 8)}
                        </option>
                      ))}
                  </optgroup>
                )}
                {Object.entries(recordings).map(([k, r]) => (
                  <option key={k} value={k}>
                    {r.experiment.name} · {k}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <table>
          <thead>
            <tr>
              <th>Measurement</th>
              <th>Baseline</th>
              <th>Comparison</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["Throughput (jobs/s)", "throughput"],
              ["End-to-end p95 (ms)", "p95_ms"],
              ["First queue wait p95 (ms)", "wait_p95_ms"],
              ["Peak queued jobs", "queue_peak"],
              ["Successful jobs", "succeeded"],
              ["Accepted jobs", "accepted"],
              ["Rejected arrivals", "rejected"],
              ["Retries", "retries"],
              ["Duplicate committed results", "duplicate_results"],
              ["Fault to first retried success (ms)", "recovery_ms"],
            ].map(([label, k]) => (
              <tr key={k}>
                <td>{label}</td>
                {runs.map((r, i) => (
                  <td key={i} className="mono">
                    {r.summary?.[k] ?? "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <details>
          <summary>Experiment configurations</summary>
          <div className="twocol">
            {runs.map((r, i) => (
              <pre key={i}>
                {JSON.stringify(
                  {
                    config: r.experiment.config,
                    workers: r.experiment.participants,
                    environment: r.experiment.environment,
                    checksum: r.experiment.checksum,
                  },
                  null,
                  2,
                )}
              </pre>
            ))}
          </div>
        </details>
      </div>
    </section>
  );
}
