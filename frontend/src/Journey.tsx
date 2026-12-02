import { Route, SquareArrowOutUpRight } from "lucide-react";
import { at, human, type Ev, type Run } from "./model";

export function recoveryJob(r: Run) {
  return (
    r.events.find((e) => e.job_id && e.kind === "retry_wait")?.job_id ??
    r.jobs[0]?.id ??
    null
  );
}

export function eventNode(e: Ev) {
  if (e.kind === "queued") return "gateway";
  if (e.kind === "retry_wait" || e.kind === "dead_lettered") return "scheduler";
  if (e.kind === "succeeded" || e.kind === "cancelled") return "postgres";
  return e.worker === "worker-db" ? "postgres" : e.worker || "scheduler";
}

function stepsFor(r: Run, id: number) {
  // Include a worker fault only during an attempt owned by that worker.
  const attempts = r.attempts.filter((a) => a.job_id === id);
  return r.events.filter(
    (e) =>
      e.job_id === id ||
      (["fault_applied", "process_exit", "precommit_observed"].includes(
        e.kind,
      ) &&
        attempts.some(
          (a) =>
            a.worker === e.worker &&
            Date.parse(e.at) >= Date.parse(a.started_at) &&
            (!a.finished_at || Date.parse(e.at) <= Date.parse(a.finished_at)),
        )),
  );
}

const titles: Record<string, string> = {
  queued: "Admitted",
  retry_wait: "Retry scheduled",
  succeeded: "Result committed",
  dead_lettered: "Dead-lettered",
  cancelled: "Cancelled",
};
export function stepTitle(e: Ev) {
  if (e.kind === "fault_applied")
    return e.detail === "crash" ? "Worker crash" : "Fault applied";
  if (e.kind === "running")
    return (e.attempt || 0) > 1 ? "New lease" : "Lease acquired";
  if (e.kind === "retry_wait" && e.detail === "lease expired")
    return "Lease expired";
  return titles[e.kind] || human(e.kind);
}
export function Journey({
  run,
  id,
  time,
  change,
  seek,
  inspect,
}: {
  run: Run;
  id: number;
  time: number;
  change: (id: number) => void;
  seek: (e: Ev) => void;
  inspect: () => void;
}) {
  const steps = stepsFor(run, id),
    current = steps.filter((e) => at(run, e) <= time).at(-1);
  return (
    <section className="paper journey" aria-label="Recorded job journey">
      <div className="panelhead">
        <h2>
          <Route size={17} /> Job journey
        </h2>
        <div className="inlineControls">
          <select
            value={id}
            aria-label="Tracked job"
            onChange={(e) => change(Number(e.target.value))}
          >
            {run.jobs.map((j) => (
              <option key={j.id} value={j.id}>
                Job {j.id}
              </option>
            ))}
          </select>
          <button
            className="tiny"
            onClick={inspect}
            aria-label={"Open inspector for job " + id}
          >
            <SquareArrowOutUpRight size={14} /> Inspect
          </button>
        </div>
      </div>
      <ol className="steps">
        {steps.map((e) => (
          <li
            key={e.id}
            className={
              (current?.id === e.id
                ? "current"
                : at(run, e) < time
                  ? "past"
                  : "next") +
              " " +
              e.kind
            }
          >
            <button
              aria-label={stepTitle(e) + " at " + at(run, e) + " milliseconds"}
              aria-current={current?.id === e.id ? "step" : undefined}
              onClick={() => seek(e)}
            >
              <span className="stepClock">
                <i />+{(at(run, e) / 1000).toFixed(3)} s
              </span>
              <b>{stepTitle(e)}</b>
              <span>
                {e.worker || "API gateway"}
                {e.attempt ? " · g" + e.attempt : ""}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
