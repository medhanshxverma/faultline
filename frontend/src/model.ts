export type Ev = {
  id: number;
  job_id: number | null;
  at: string;
  kind: string;
  worker: string | null;
  attempt: number | null;
  detail: string;
};
export type Job = {
  id: number;
  status: string;
  created_at: string;
  updated_at: string;
  attempt: number;
  worker: string | null;
  reason: string;
  traceparent: string;
  spec: { type: string; duration_ms?: number; text?: string };
};
export type Attempt = {
  job_id: number;
  generation: number;
  worker: string;
  started_at: string;
  finished_at: string | null;
  expires: string;
  heartbeat: string;
  reason: string | null;
};
export type Config = {
  name: string;
  workload: string;
  count: number;
  speed: number;
  duration_scale: number;
  policy: string;
  max_attempts: number;
  immediate_retry: boolean;
  capacity: number;
  fault: string;
  target: string;
  fault_ms: number;
  onset_ms: number;
};
export type Experiment = {
  id: string;
  name: string;
  config: Config;
  participants: string[];
  started_at: string;
  completed_at: string | null;
  checksum: string;
  source: string;
  status: string;
  environment: { host_class: string; lease_ms: number; arch: string };
  rejected: number;
  code_version: string;
};
export type Run = {
  experiment: Experiment;
  jobs: Job[];
  events: Ev[];
  attempts: Attempt[];
  results: { job_id: number; outcome: string; committed_at: string }[];
  summary?: Record<string, number | null>;
};
export const recordings = Object.fromEntries(
  Object.entries(
    import.meta.glob<Run>("../../experiments/*.json", {
      eager: true,
      import: "default",
    }),
  ).map(([name, data]) => [name.split("/").pop()!.replace(".json", ""), data]),
);
export const ms = (s: string) => Date.parse(s);
const runDuration = (r: Run) =>
  Math.max(
    1,
    ms(r.experiment.completed_at || new Date().toISOString()) -
      ms(r.experiment.started_at),
  );
export const at = (r: Run, e: Ev) => ms(e.at) - ms(r.experiment.started_at);
// Audit records can follow the experiment's terminal reconciliation.
export const length = (r: Run) =>
  Math.max(
    runDuration(r),
    r.events.length ? at(r, r.events[r.events.length - 1]) : 0,
  );
export const lifecycle = new Set([
  "queued",
  "running",
  "retry_wait",
  "cancelled",
  "succeeded",
  "dead_lettered",
]);
export const seconds = (n: number) => (n / 1000).toFixed(2) + " s";
export const human = (k: string) =>
  ({
    queued: "Job admitted",
    running: "Lease acquired",
    succeeded: "Result committed",
    retry_wait: "Retry scheduled",
    dead_lettered: "Dead-lettered",
    fault_applied: "Fault applied",
    fault_ended: "Fault cleared",
    process_exit: "Process exited",
    process_registered: "Process registered",
    stale_completion: "Stale write rejected",
    precommit_observed: "Result fence reached",
    experiment_started: "Experiment started",
    experiment_completed: "Run reconciled",
  })[k] || k.replaceAll("_", " ");
export function frame(r: Run, t: number) {
  const es = r.events.filter((e) => at(r, e) <= t),
    states = new Map<number, Ev>();
  for (const e of es)
    if (e.job_id && lifecycle.has(e.kind)) states.set(e.job_id, e);
  const jobs = Array.from(states.values()),
    queued = jobs.filter((e) =>
      ["queued", "retry_wait"].includes(e.kind),
    ).length,
    running = jobs.filter((e) => e.kind === "running").length,
    complete = jobs.filter((e) => e.kind === "succeeded").length;
  const faults = new Map<string, Ev>();
  const offline = new Set<string>();
  for (const e of es) {
    if (!e.worker) continue;
    if (e.kind === "process_exit") offline.add(e.worker);
    if (e.kind === "process_registered") offline.delete(e.worker);
    if (e.kind === "fault_applied") faults.set(e.worker, e);
    if (e.kind === "fault_ended" || e.kind === "fault_error")
      faults.delete(e.worker);
  }
  const created = new Map(r.jobs.map((j) => [j.id, ms(j.created_at)]));
  const lat = jobs
    .filter((e) => e.kind === "succeeded")
    .map((e) => ms(e.at) - created.get(e.job_id!)!)
    .sort((a, b) => a - b);
  const pos = (lat.length - 1) * 0.95,
    lo = Math.floor(pos);
  return {
    es,
    states,
    queued,
    running,
    complete,
    faults,
    offline,
    activeFault: Array.from(faults.values()).at(-1) || null,
    throughput: es.filter((e) => e.kind === "succeeded" && at(r, e) > t - 1000)
      .length,
    p95: lat.length
      ? Math.round(lat[lo] + (lat[Math.ceil(pos)] - lat[lo]) * (pos - lo))
      : null,
  };
}
export type Frame = ReturnType<typeof frame>;
export function download(name: string, data: unknown) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
export async function api<T>(
  path: string,
  data?: unknown,
  token?: string,
): Promise<T> {
  const res = await fetch(
    "/api/" + path,
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify(data),
        },
  );
  if (!res.ok) {
    const text = await res.text();
    try {
      throw new Error(JSON.parse(text).error);
    } catch (err) {
      if (err instanceof SyntaxError)
        throw new Error("Live API returned HTTP " + res.status);
      throw err;
    }
  }
  return res.json();
}

/** Compute the comparison columns for a completed local run from its read-consistent export. */
export function localSummary(r: Run): NonNullable<Run["summary"]> {
  const queued = new Set<number>();
  let peak = 0;
  for (const e of r.events) {
    if (!e.job_id) continue;
    if (e.kind === "queued" || e.kind === "retry_wait") queued.add(e.job_id);
    if (e.kind === "running" || e.kind === "cancelled") queued.delete(e.job_id);
    peak = Math.max(peak, queued.size);
  }
  const successes = r.jobs.filter((j) => j.status === "succeeded");
  const jobs = new Map(r.jobs.map((j) => [j.id, j]));
  function p95(samples: number[]) {
    if (!samples.length) return null;
    samples.sort((a, b) => a - b);
    const pos = (samples.length - 1) * 0.95,
      lo = Math.floor(pos);
    return (
      Math.round(
        (samples[lo] + (samples[Math.ceil(pos)] - samples[lo]) * (pos - lo)) *
          100,
      ) / 100
    );
  }
  const onset = r.events.find((e) => e.kind === "fault_applied");
  const recovered =
    onset &&
    r.events.find(
      (e) =>
        e.kind === "succeeded" &&
        (e.attempt ?? 0) > 1 &&
        ms(e.at) >= ms(onset.at),
    );
  return {
    throughput: Math.round((successes.length / runDuration(r)) * 100000) / 100,
    accepted: r.jobs.length,
    succeeded: successes.length,
    rejected: r.experiment.rejected,
    p95_ms: p95(successes.map((j) => ms(j.updated_at) - ms(j.created_at))),
    wait_p95_ms: p95(
      r.attempts
        .filter((a) => a.generation === 1)
        .map((a) => ms(a.started_at) - ms(jobs.get(a.job_id)!.created_at)),
    ),
    queue_peak: peak,
    retries: r.jobs.reduce((n, j) => n + Math.max(0, j.attempt - 1), 0),
    duplicate_results:
      r.results.length - new Set(r.results.map((x) => x.job_id)).size,
    recovery_ms: onset && recovered ? ms(recovered.at) - ms(onset.at) : null,
  };
}
