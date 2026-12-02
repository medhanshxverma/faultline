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
export const length = (r: Run) =>
  Math.max(
    1,
    ms(r.experiment.completed_at || new Date().toISOString()) -
      ms(r.experiment.started_at),
  );
export const at = (r: Run, e: Ev) => ms(e.at) - ms(r.experiment.started_at);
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
    experiment_started: "Experiment started",
    experiment_completed: "Run reconciled",
  })[k] || k.replaceAll("_", " ");
export function frame(r: Run, t: number) {
  const es = r.events.filter((e) => at(r, e) <= t),
    states = new Map<number, Ev>();
  for (const e of es)
    if (
      e.job_id &&
      [
        "queued",
        "running",
        "retry_wait",
        "cancelled",
        "succeeded",
        "dead_lettered",
      ].includes(e.kind)
    )
      states.set(e.job_id, e);
  const jobs = Array.from(states.values()),
    queued = jobs.filter((e) =>
      ["queued", "retry_wait"].includes(e.kind),
    ).length,
    running = jobs.filter((e) => e.kind === "running").length,
    complete = jobs.filter((e) => e.kind === "succeeded").length;
  const activeFault = es
    .filter((e) =>
      ["fault_applied", "fault_ended", "fault_error"].includes(e.kind),
    )
    .at(-1);
  const lat = jobs
    .filter((e) => e.kind === "succeeded")
    .map(
      (e) => ms(e.at) - ms(r.jobs.find((j) => j.id === e.job_id)!.created_at),
    )
    .sort((a, b) => a - b);
  const pos = (lat.length - 1) * 0.95,
    lo = Math.floor(pos);
  return {
    es,
    states,
    queued,
    running,
    complete,
    activeFault: activeFault?.kind === "fault_applied" ? activeFault : null,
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
