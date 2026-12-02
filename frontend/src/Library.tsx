import { useState } from "react";
import { Benchmarks } from "./Benchmarks";
import { Search } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  recordings,
  api,
  localSummary,
  type Run,
  type Experiment,
} from "./model";
import performanceFigure from "../../docs/media/performance-v2.png?inline";
import replayFigure from "../../docs/media/v2/incident-replay.png?inline";

const figures: Record<string, string> = {
  "media/performance-v2.png": performanceFigure,
  "media/v2/incident-replay.png": replayFigure,
};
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
  const [key, set] = useState("architecture"),
    [terms, search] = useState("");
  const matches = Object.keys(docs)
    .filter((k) =>
      (k.replaceAll("_", " ") + " " + docs[k])
        .toLowerCase()
        .includes(terms.trim().toLowerCase()),
    )
    .sort();
  return (
    <div className="library">
      <aside className="paper">
        <div className="panelhead">
          <h2>Lab notes</h2>
        </div>
        <label className="docSearch">
          <Search size={14} />
          <input
            type="search"
            aria-label="Search research library"
            placeholder="Find in library"
            value={terms}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {!matches.length && <p className="pad">No matching notes.</p>}
        {matches.map((k) => (
          <button
            className={"docbtn " + (key === k ? "active" : "")}
            key={k}
            aria-current={key === k ? "page" : undefined}
            onClick={() => set(k)}
          >
            {k.replaceAll("_", " ")}
          </button>
        ))}
      </aside>
      <article className="paper prose">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => <h2>{children}</h2>,
            img: ({ src, alt }) =>
              typeof src === "string" && figures[src] ? (
                <img src={figures[src]} alt={alt || ""} style={{ maxWidth: "100%", height: "auto" }} />
              ) : null,
            table: ({ children }) => (
              <div className="tableScroll">
                <table>{children}</table>
              </div>
            ),
            a: ({ href, children }) =>
              href?.startsWith("https://") ? (
                <a href={href}>{children}</a>
              ) : href?.endsWith(".md") &&
                docs[href.split("/").pop()!.slice(0, -3)] ? (
                <button
                  className="docLink"
                  onClick={() => set(href.split("/").pop()!.slice(0, -3))}
                >
                  {children}
                </button>
              ) : (
                <code title={href}>{children}</code>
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
  const [view, set] = useState("Experiment runs");
  return (
    <>
      <div className="viewTabs" aria-label="Comparison view">
        {["Experiment runs", "Scale benchmarks"].map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => set(v)}>
            {v}
          </button>
        ))}
      </div>
      {view === "Experiment runs" ? (
        <RunComparison localRuns={localRuns} />
      ) : (
        <Benchmarks />
      )}
    </>
  );
}
function RunComparison({ localRuns }: { localRuns: Experiment[] }) {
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
        <div
          className="pairBars"
          aria-label="Throughput and completion latency comparison"
        >
          {[
            ["Completion throughput", "throughput", "jobs/s"],
            ["End-to-end p95", "p95_ms", "ms"],
          ].map(([name, k, unit]) => {
            const values = runs.map((r) => r.summary?.[k] ?? null),
              ceiling = Math.max(...values.map((v) => v ?? 0), 1);
            return (
              <div key={k}>
                <h3>{name}</h3>
                {values.map((v, i) => (
                  <div className="pairRow" key={i}>
                    <span>{i ? "Comparison" : "Baseline"}</span>
                    <div className="pairTrack">
                      <i
                        className={i ? "alternative" : ""}
                        style={{ width: ((v ?? 0) / ceiling) * 100 + "%" }}
                      />
                    </div>
                    <b>
                      {v ?? "—"} {unit}
                    </b>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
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
