import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  BookOpen,
  CircleDot,
  Download,
  FlaskConical,
  GitCompareArrows,
  List,
  Network,
  Pause,
  Play,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Workflow,
  Route,
} from "lucide-react";
import {
  at,
  api,
  download,
  frame,
  human,
  length,
  recordings,
  seconds,
  type Experiment,
  type Run,
  type Job,
  type Ev,
  type Attempt,
} from "./model";
import { Journey, recoveryJob, eventNode } from "./Journey";
import { Topology, metricIcons } from "./Topology";
import { Signal } from "./Signal";
import { Studio } from "./Studio";
import { Compare, Library } from "./Library";
import { Inspector, JobDialog, type LiveDetails } from "./Inspector";
import "./style.css";
const tabs = [
  ["Control room", Network],
  ["Workload studio", SlidersHorizontal],
  ["Failure lab", FlaskConical],
  ["Incident replay", RotateCcw],
  ["Comparison", GitCompareArrows],
  ["Research library", BookOpen],
] as const;
const live =
  !("FAULTLINE_RECORDED_ONLY" in window) &&
  new URLSearchParams(location.search).get("live") === "1" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
function Mark() {
  return (
    <svg width="29" height="30" viewBox="0 0 29 30" aria-hidden="true">
      <path d="M2 4h23l-8 9h8L10 28l4-12H5l8-8H2z" fill="currentColor" />
    </svg>
  );
}
const initial = recordings["worker-crash"];
const initialTime = (r: Run) => {
  const e =
    r.events.find((x) => x.kind === "retry_wait") ||
    r.events.find((x) => x.kind === "fault_applied");
  return e ? at(r, e) + 1 : length(r);
};
function App() {
  const [tab, setTab] = useState<string>("Control room"),
    [run, setRun] = useState(initial),
    [time, setTime] = useState(initialTime(initial)),
    [playing, play] = useState(false),
    [tracked, track] = useState<number | null>(recoveryJob(initial)),
    [speed, setSpeed] = useState(0.5),
    [node, select] = useState("worker-a"),
    [job, inspect] = useState<number | null>(null),
    [filter, setFilter] = useState("All events"),
    [token, setToken] = useState(""),
    [error, setError] = useState(""),
    [runs, setRuns] = useState<Experiment[]>([]),
    [current, pick] = useState(""),
    [workers, setWorkers] = useState<
      { id: string; healthy: boolean; active: number }[]
    >([]),
    [jobs, setJobs] = useState<Job[]>([]),
    [payload, setPayload] = useState("Faultline"),
    [submitted, submitID] = useState(""),
    [liveJob, showLiveJob] = useState<LiveDetails | null>(null),
    [ready, setReady] = useState(false);
  const total = length(run),
    f = useMemo(() => frame(run, time), [run, time]);
  const followId = useMemo(
    () => (run.jobs.some((j) => j.id === tracked) ? tracked : recoveryJob(run)),
    [run, tracked],
  );
  function load(r: Run) {
    setRun(r);
    track(recoveryJob(r));
    setTime(initialTime(r));
    play(false);
    inspect(null);
    select(r.experiment.participants[0] || "postgres");
  }
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      setTime((t) => Math.min(total, t + dt * speed));
    }, 40);
    return () => clearInterval(timer);
  }, [playing, speed, total]);
  useEffect(() => {
    if (playing && time >= total) play(false);
  }, [time, total, playing]);
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        inspect(null);
        showLiveJob(null);
      }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);
  useEffect(() => {
    if (!live) return;
    let active = true,
      busy = false,
      lastId = run.experiment.id;
    async function poll() {
      if (busy) return;
      busy = true;
      try {
        const [list, ws, js] = await Promise.all([
          api<Experiment[]>("experiments"),
          api<typeof workers>("workers"),
          api<Job[]>("jobs"),
        ]);
        if (!active) return;
        setRuns(list);
        setWorkers(ws);
        setJobs(js);
        let id = current || list[0]?.id;
        if (id) {
          const data = await api<Run>("experiments/" + id);
          if (!active) return;
          setRun(data);
          if (tab !== "Incident replay") setTime(length(data));
          else if (data.experiment.id !== lastId) setTime(0);
          lastId = data.experiment.id;
        }
        setReady(true);
        setError("");
      } catch (e) {
        if (active) setError(String(e));
      } finally {
        busy = false;
      }
    }
    void poll();
    const s = new EventSource("/api/stream");
    s.onmessage = () => void poll();
    const fallback = setInterval(poll, 4000);
    return () => {
      active = false;
      s.close();
      clearInterval(fallback);
    };
  }, [current, tab]);
  async function control(action: string) {
    try {
      await api("experiments/" + run.experiment.id + "/" + action, {}, token);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }
  const showRun = !live || (ready && runs.length > 0);
  const switchTab = (t: string) => {
    setTab(t);
    play(false);
    inspect(null);
  };
  const isConsole = tab === "Control room" || tab === "Incident replay";
  const replay = tab === "Incident replay" || !live;
  const visible = f.es
    .filter(
      (e) =>
        filter === "All events" ||
        (filter === "Faults & retries"
          ? [
              "fault_applied",
              "fault_ended",
              "fault_error",
              "process_exit",
              "process_registered",
              "precommit_observed",
              "stale_completion",
              "retry_wait",
              "dead_lettered",
            ].includes(e.kind)
          : e.worker === node),
    )
    .slice()
    .reverse();
  return (
    <>
      <header>
        <div className="brand">
          <Mark />
          FAULTLINE
        </div>
        <span className="headerlabel">
          Distributed systems <span>/</span> Reliability lab
        </span>
        <span className="env">
          <CircleDot size={13} />
          {live ? "Local environment" : "Recorded environment"}
        </span>
      </header>
      <div className="shell">
        <nav aria-label="Workspace">
          <span className="navhead">Workspace</span>
          {tabs.map(([name, Icon]) => (
            <button
              key={name}
              aria-current={tab === name ? "page" : undefined}
              className={tab === name ? "chosen" : ""}
              onClick={() => switchTab(name)}
            >
              <Icon size={16} />
              {name}
            </button>
          ))}
          <div className="railFoot">
            <div className="mini">Data source</div>
            <strong>{live ? "Local PostgreSQL" : "Event archive"}</strong>
            <span>
              {live
                ? "Authenticated controls"
                : Object.keys(recordings).length + " recorded runs"}
            </span>
          </div>
        </nav>
        <main>
          <div className="title">
            <div>
              <h1>{tab}</h1>
              <p>
                {
                  {
                    "Control room":
                      "Service activity and queue pressure at the experiment clock.",
                    "Incident replay":
                      "Step through worker assignments and durable state changes.",
                    Comparison: "Compare measured runs and scaling trials.",
                    "Failure lab":
                      "Configure a local intervention and its recovery window.",
                    "Workload studio":
                      "Inspect source timings and configure arrival and duration scaling.",
                    "Research library":
                      "Architecture, experimental methods and source provenance.",
                  }[tab]
                }
              </p>
            </div>
            {isConsole && showRun && (
              <div className="titleActions">
                {replay && followId && tab === "Control room" && (
                  <button
                    className="primary traceAction"
                    onClick={() => {
                      switchTab("Incident replay");
                      track(followId);
                    }}
                  >
                    <Route size={16} />
                    Trace job {followId}
                  </button>
                )}
                <button
                  className="outline"
                  onClick={() =>
                    download("faultline-" + run.experiment.id + ".json", run)
                  }
                >
                  <Download size={16} />
                  Export run
                </button>
              </div>
            )}
          </div>
          {live && (
            <section className="localbar">
              <label>
                Operator token{" "}
                <input
                  aria-label="Operator token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              </label>
              <span>
                {ready
                  ? workers.filter((w) => w.healthy).length + " active workers"
                  : "Connecting to local API"}
              </span>
              {runs.length > 0 && (
                <label>
                  Experiment
                  <select
                    aria-label="Local experiment"
                    value={current || runs[0].id}
                    onChange={(e) => pick(e.target.value)}
                  >
                    {runs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} · {r.id.slice(0, 6)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </section>
          )}
          {error && <p role="alert">{error}</p>}
          {isConsole && live && tab === "Control room" && (
            <details className="paper standalone" open={!runs.length}>
              <summary>Job submission & worker status</summary>
              <div className="pad">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      const { id } = await api<{ id: number }>(
                        "jobs",
                        {
                          type: "sha256",
                          text: payload,
                          priority: 0,
                          max_attempts: 3,
                        },
                        token,
                      );
                      submitID("Accepted job " + id);
                      setError("");
                    } catch (err) {
                      setError(String(err));
                    }
                  }}
                >
                  <label>
                    SHA-256 input{" "}
                    <input
                      value={payload}
                      maxLength={4096}
                      onChange={(e) => setPayload(e.target.value)}
                    />
                  </label>
                  <button className="primary">Submit job</button>{" "}
                  <output>{submitted}</output>
                </form>
                <p className="mono">
                  {workers
                    .map(
                      (w) =>
                        w.id +
                        " · " +
                        (w.healthy ? "healthy" : "heartbeat stale") +
                        " · " +
                        w.active +
                        " active",
                    )
                    .join("   /   ")}
                </p>
                <div className="recentjobs">
                  {jobs.slice(0, 6).map((j) => (
                    <button
                      key={j.id}
                      onClick={async () => {
                        try {
                          const [job, attempts, events] = await Promise.all([
                            api<LiveDetails["job"][]>("jobs/" + j.id),
                            api<Attempt[]>("jobs/" + j.id + "/attempts"),
                            api<Ev[]>("jobs/" + j.id + "/events"),
                          ]);
                          if (job[0])
                            showLiveJob({ job: job[0], attempts, events });
                        } catch (e) {
                          setError(String(e));
                        }
                      }}
                    >
                      #{j.id} {j.status}
                    </button>
                  ))}
                </div>
              </div>
            </details>
          )}
          {isConsole && showRun && (
            <>
              <div className="runbar">
                <div>
                  <span className="runicon">
                    <Workflow size={18} />
                  </span>
                  <div>
                    <span className="mini">
                      {replay ? "RECORDING" : "EXPERIMENT"}
                    </span>
                    {!live ? (
                      <select
                        aria-label="Choose recording"
                        value={
                          Object.keys(recordings).find(
                            (k) => recordings[k] === run,
                          ) || "worker-crash"
                        }
                        onChange={(e) => load(recordings[e.target.value])}
                      >
                        {Object.entries(recordings)
                          .sort(([a], [b]) => a.localeCompare(b))
                          .map(([k, r]) => (
                            <option key={k} value={k}>
                              {r.experiment.name}
                              {k.includes("repeat")
                                ? " · " + k.split("-").at(-1)
                                : ""}
                              {k.includes("worker") && k.includes("scale")
                                ? " · " + k
                                : ""}
                            </option>
                          ))}
                      </select>
                    ) : (
                      <strong>{run.experiment.name}</strong>
                    )}
                  </div>
                </div>
                <div className="runmeta">
                  <span>{run.experiment.participants.length} WORKERS</span>
                  <span>{run.experiment.config.policy.toUpperCase()}</span>
                  <span>{run.experiment.config.count} ARRIVALS</span>
                </div>
              </div>
              <div className="metrics">
                {[
                  ["Queue depth", f.queued, "jobs"],
                  ["In flight", f.running, "jobs"],
                  ["Throughput", f.throughput, "jobs/s"],
                  ["End-to-end p95", f.p95 ?? "—", "ms"],
                ].map(([label, value, unit], i) => {
                  const Icon = metricIcons[i];
                  return (
                    <div key={label}>
                      <span className="metriclabel">
                        <Icon size={15} />
                        {label}
                      </span>
                      <div className="num">
                        {value}
                        <small>{unit}</small>
                      </div>
                    </div>
                  );
                })}
              </div>
              {tab === "Incident replay" && followId && (
                <Journey
                  run={run}
                  id={followId}
                  time={time}
                  change={track}
                  seek={(e) => {
                    setTime(Math.min(total, Math.max(0, at(run, e))));
                    select(eventNode(e));
                    play(false);
                  }}
                  inspect={() => inspect(followId)}
                />
              )}
              <div className="maingrid">
                <section className="paper">
                  <div className="panelhead">
                    <h2>
                      <Network size={18} /> Service topology
                    </h2>
                    <span
                      className={
                        "chip " +
                        (f.activeFault || f.offline.size ? "warn" : "")
                      }
                    >
                      <i />
                      {f.offline.size
                        ? f.offline.size +
                          " worker" +
                          (f.offline.size > 1 ? "s" : "") +
                          " offline"
                        : f.activeFault
                          ? "Fault active"
                          : "Operational events"}
                    </span>
                  </div>
                  <Topology
                    run={run}
                    f={f}
                    time={time}
                    selected={node}
                    select={select}
                  />
                </section>
                <Inspector
                  run={run}
                  f={f}
                  node={node}
                  time={time}
                  open={inspect}
                />
              </div>
              {replay ? (
                <div className="transport">
                  <button
                    className="play"
                    aria-label={playing ? "Pause replay" : "Play replay"}
                    onClick={() => {
                      if (time >= total) setTime(0);
                      play(!playing);
                    }}
                  >
                    {playing ? <Pause size={19} /> : <Play size={18} />}
                  </button>
                  <div className="clock">
                    <span className="mini">REPLAY CLOCK</span>
                    <strong>{seconds(time)}</strong>
                  </div>
                  <input
                    aria-label="Replay position"
                    type="range"
                    min="0"
                    max={total}
                    aria-valuetext={seconds(time) + " of " + seconds(total)}
                    value={Math.round(time)}
                    onChange={(e) => {
                      setTime(+e.target.value);
                      play(false);
                    }}
                  />
                  <span className="mono">{seconds(total)}</span>
                  <select
                    aria-label="Playback speed"
                    value={speed}
                    onChange={(e) => setSpeed(+e.target.value)}
                  >
                    {[0.25, 0.5, 1, 2, 4].map((x) => (
                      <option key={x} value={x}>
                        {x}×
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="transport">
                  <Radio size={17} />
                  <span>Experiment {run.experiment.status}</span>
                  {["paused", "running"].includes(run.experiment.status) && (
                    <>
                      <button
                        onClick={() =>
                          control(
                            run.experiment.status === "paused"
                              ? "resume"
                              : "pause",
                          )
                        }
                      >
                        {run.experiment.status === "paused"
                          ? "Resume arrivals"
                          : "Pause arrivals"}
                      </button>
                      <button onClick={() => control("cancel")}>
                        Emergency stop
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="lower">
                <section className="paper">
                  <div className="panelhead">
                    <h2>
                      <Activity size={18} /> Queue pressure
                    </h2>
                    <span className="mini">JOBS / TIME</span>
                  </div>
                  <div className="pad">
                    <Signal
                      run={run}
                      time={time}
                      onSeek={(t) => {
                        if (replay) {
                          setTime(t);
                          play(false);
                        }
                      }}
                    />
                  </div>
                </section>
                <section className="paper">
                  <div className="panelhead">
                    <h2>
                      <List size={18} /> Event stream
                    </h2>
                    <select
                      aria-label="Event filter"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    >
                      {["All events", "Faults & retries", "Selected node"].map(
                        (v) => (
                          <option key={v}>{v}</option>
                        ),
                      )}
                    </select>
                  </div>
                  <div className="eventlist">
                    {visible.length === 0 ? (
                      <p>No matching events at this cursor.</p>
                    ) : (
                      visible.slice(0, 80).map((e) => (
                        <div key={e.id} className="eventline">
                          <time>{seconds(at(run, e))}</time>
                          <span>{human(e.kind)}</span>
                          {e.job_id ? (
                            <button onClick={() => inspect(e.job_id)}>
                              #{e.job_id}
                            </button>
                          ) : (
                            <small>{e.worker || "scheduler"}</small>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
          {isConsole && !showRun && (
            <p className="note">
              {ready
                ? "Start a workload in Workload studio to inspect an experiment."
                : "Waiting for the local experiment registry."}
            </p>
          )}
          {(tab === "Workload studio" || tab === "Failure lab") && (
            <Studio
              key={tab}
              fault={tab === "Failure lab"}
              live={live}
              token={token}
              onStart={(id) => {
                pick(id);
                switchTab("Control room");
              }}
            />
          )}
          {tab === "Comparison" && <Compare localRuns={live ? runs : []} />}
          {tab === "Research library" && <Library />}
          <footer>
            <span>
              <Mark /> FAULTLINE
            </span>
            <span>
              {live ? "Local control room" : "Read-only archive"} · Faultline v2
            </span>
          </footer>
        </main>
      </div>
      {job !== null && (
        <JobDialog id={job} run={run} time={time} close={() => inspect(null)} />
      )}
      {liveJob && <JobDialog live={liveJob} close={() => showLiveJob(null)} />}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
