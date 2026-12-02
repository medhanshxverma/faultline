import { X, Database, ChevronRight } from "lucide-react";
import { at, human, seconds, ms, type Run, type Frame } from "./model";
import { serviceIcon, descriptions } from "./Topology";
export function Inspector({
  run,
  f,
  node,
  time,
  open,
}: {
  run: Run;
  f: Frame;
  node: string;
  time: number;
  open: (id: number) => void;
}) {
  const Icon = serviceIcon(node),
    isWorker = node.startsWith("worker-"),
    fault = f.activeFault?.worker === node;
  const related = f.es.filter((e) =>
    isWorker
      ? e.worker === node
      : node === "gateway"
        ? e.kind === "queued"
        : node === "scheduler"
          ? ["queued", "retry_wait", "dead_lettered"].includes(e.kind)
          : true,
  );
  const ids = [
    ...new Set(
      related
        .filter((e) => e.job_id)
        .reverse()
        .map((e) => e.job_id!),
    ),
  ].slice(0, 3);
  return (
    <aside className="paper inspect">
      <div className="panelhead">
        <h2>Service inspector</h2>
        <span className="mini">SELECTED NODE</span>
      </div>
      <div className="pad">
        <div className="nodeTitle">
          <div className={"iconbox " + (fault ? "hot" : "")}>
            <Icon size={23} />
          </div>
          <div>
            <h3>{node}</h3>
            <span className="muted">
              {isWorker ? "Independent Go worker" : descriptions[node]}
            </span>
          </div>
        </div>
        <dl>
          <dt>Observation</dt>
          <dd className={fault ? "fault" : ""}>
            {fault ? "Fault active" : "Recorded activity"}
          </dd>
          <dt>Events at cursor</dt>
          <dd>{related.length}</dd>
          <dt>{isWorker ? "Lease length" : "Replay clock"}</dt>
          <dd>
            {isWorker
              ? seconds(run.experiment.environment.lease_ms)
              : seconds(time)}
          </dd>
        </dl>
        <div className="subhead">Related jobs</div>
        {ids.length ? (
          ids.map((id) => (
            <button className="jobrow" key={id} onClick={() => open(id)}>
              <span className="mono">JOB / {id}</span>
              <span>{human(f.states.get(id)?.kind || "")}</span>
              <ChevronRight size={13} />
            </button>
          ))
        ) : (
          <p className="muted">No jobs at this cursor.</p>
        )}
      </div>
    </aside>
  );
}
export function JobDialog({
  id,
  run,
  time,
  close,
}: {
  id: number;
  run: Run;
  time: number;
  close: () => void;
}) {
  const j = run.jobs.find((x) => x.id === id);
  if (!j) return null;
  const es = run.events.filter((e) => e.job_id === id && at(run, e) <= time),
    c = ms(run.experiment.started_at) + time,
    attempts = run.attempts.filter(
      (a) => a.job_id === id && ms(a.started_at) <= c,
    ),
    result = run.results.find(
      (x) => x.job_id === id && ms(x.committed_at) <= c,
    );
  return (
    <div className="overlay" onClick={close}>
      <section
        role="dialog"
        aria-label="Job inspector"
        aria-modal="true"
        className="drawer"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panelhead">
          <span className="mini">JOB INSPECTOR</span>
          <button aria-label="Close inspector" autoFocus onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="pad">
          <h2>Job {id}</h2>
          <p>{human(es.at(-1)?.kind || "unobserved")}</p>
          <dl>
            <dt>Task</dt>
            <dd>{j.spec.type}</dd>
            <dt>First queue wait</dt>
            <dd>
              {attempts.length
                ? ms(attempts[0].started_at) - ms(j.created_at) + " ms"
                : "Pending"}
            </dd>
            <dt>Attempts</dt>
            <dd>{attempts.length}</dd>
          </dl>
          <h3>Execution history</h3>
          {attempts.map((a) => (
            <p className="history" key={a.generation}>
              <b>
                Attempt {a.generation} · {a.worker}
              </b>
              <br />
              {a.finished_at && ms(a.finished_at) <= c
                ? a.reason || "Result committed"
                : "Lease acquired"}{" "}
              · {seconds(ms(a.started_at) - ms(run.experiment.started_at))}
              {ms(a.heartbeat) <= c && (
                <>
                  <br />
                  <span className="muted">
                    Last recorded lease heartbeat{" "}
                    {seconds(ms(a.heartbeat) - ms(run.experiment.started_at))} ·
                    deadline{" "}
                    {seconds(ms(a.expires) - ms(run.experiment.started_at))}
                  </span>
                </>
              )}
            </p>
          ))}
          <h3>Event timeline</h3>
          {es.map((e) => (
            <div className="eventline" key={e.id}>
              <span className="mono">{seconds(at(run, e))}</span>
              <span>{human(e.kind)}</span>
            </div>
          ))}
          <h3>
            <Database size={15} /> Committed result
          </h3>
          <pre>{result?.outcome || "Pending at cursor"}</pre>
          <h3>Trace context</h3>
          <code className="wrap">{j.traceparent || "No exported context"}</code>
        </div>
      </section>
    </div>
  );
}
