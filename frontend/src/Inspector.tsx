import { useEffect, useRef } from "react";
import { X, Database, ChevronRight } from "lucide-react";
import {
  human,
  seconds,
  ms,
  lifecycle,
  type Job,
  type Attempt,
  type Ev,
  type Run,
  type Frame,
} from "./model";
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
    fault =
      f.faults.has(node) ||
      f.offline.has(node) ||
      (node === "postgres" && f.faults.has("worker-db"));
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
            {f.offline.has(node)
              ? "Process exited"
              : fault
                ? "Fault active"
                : "Recorded activity"}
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
export type LiveDetails = {
  job: Job & { outcome: string | null };
  attempts: Attempt[];
  events: Ev[];
};
export function JobDialog(
  props: ({ id: number; run: Run; time: number } | { live: LiveDetails }) & {
    close: () => void;
  },
) {
  const { close } = props;
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = drawer.current;
    const trigger = document.activeElement;
    el?.showModal();
    return () => {
      el?.close();
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, []);
  const j =
    "live" in props
      ? props.live.job
      : props.run.jobs.find((x) => x.id === props.id);
  if (!j) return null;
  const id = j.id,
    origin = ms(
      "live" in props ? j.created_at : props.run.experiment.started_at,
    );
  const c = "live" in props ? Infinity : origin + props.time;
  const es =
    "live" in props
      ? props.live.events
      : props.run.events.filter((e) => e.job_id === id && ms(e.at) <= c);
  const attempts =
    "live" in props
      ? props.live.attempts
      : props.run.attempts.filter(
          (a) => a.job_id === id && ms(a.started_at) <= c,
        );
  const outcome =
    "live" in props
      ? props.live.job.outcome
      : props.run.results.find(
          (x) => x.job_id === id && ms(x.committed_at) <= c,
        )?.outcome;
  return (
    <dialog
      ref={drawer}
      onCancel={close}
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          e.clientX < e.currentTarget.getBoundingClientRect().left
        )
          close();
      }}
      role="dialog"
      aria-label="Job inspector"
      aria-modal="true"
      className="drawer"
    >
      <div className="panelhead">
        <span className="mini">JOB INSPECTOR</span>
        <button aria-label="Close inspector" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="pad">
        <h2>Job {id}</h2>
        <p>
          {human(
            es.filter((e) => lifecycle.has(e.kind)).at(-1)?.kind ||
              "unobserved",
          )}
        </p>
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
            · {seconds(ms(a.started_at) - origin)}
            {ms(a.heartbeat) <= c && (
              <>
                <br />
                <span className="muted">
                  Last recorded lease heartbeat{" "}
                  {seconds(ms(a.heartbeat) - origin)} · deadline{" "}
                  {seconds(ms(a.expires) - origin)}
                </span>
              </>
            )}
          </p>
        ))}
        <h3>Event timeline</h3>
        {es.map((e) => (
          <div className="eventline" key={e.id}>
            <span className="mono">{seconds(ms(e.at) - origin)}</span>
            <span>{human(e.kind)}</span>
          </div>
        ))}
        <h3>
          <Database size={15} /> Committed result
        </h3>
        <pre>
          {outcome ??
            ("live" in props ? "No committed result" : "Pending at cursor")}
        </pre>
        <h3>Trace context</h3>
        <code className="wrap">{j.traceparent || "No exported context"}</code>
      </div>
    </dialog>
  );
}
