import {
  Activity,
  Cpu,
  Database,
  Layers3,
  Router,
  Server,
  Timer,
} from "lucide-react";
import { at, type Ev, type Frame, type Run } from "./model";

export const descriptions: Record<string, string> = {
  gateway: "Accepts bounded jobs and idempotency keys.",
  scheduler: "Admits due arrivals and reclaims expired leases.",
  postgres: "Authoritative job, attempt and result store.",
};
export const serviceIcon = (s: string) =>
  s === "postgres"
    ? Database
    : s === "scheduler"
      ? Timer
      : s === "gateway"
        ? Router
        : Server;
export const metricIcons = [Layers3, Cpu, Activity, Timer];

function Appliance({ id, hot }: { id: string; hot: boolean }) {
  const hue = hot ? "#fb8e56" : id === "postgres" ? "#8cb9e1" : "#9faebd";
  if (id === "postgres")
    return (
      <g stroke={hue} strokeWidth="1.25">
        {[12, 0, -12].map((y) => (
          <g key={y} transform={`translate(0 ${y})`}>
            <path d="M-29 -2V8C-29 18 29 18 29 8V-2" fill="#283c51" />
            <ellipse cy="-2" rx="29" ry="8" fill="#354c64" />
            <path d="M-20 7L-12 9" stroke="#b0c8e4" />
          </g>
        ))}
      </g>
    );
  const cpu = id.startsWith("worker");
  return (
    <g stroke={hue} strokeLinejoin="round" strokeWidth="1.2">
      {[7, -3].map((y) => (
        <g key={y} transform={`translate(0 ${y})`}>
          <path
            d="M-32 -1 2 -13 32 -2 -2 11Z"
            fill={hot ? "#674333" : "#354552"}
          />
          <path
            d="M-32 -1 -2 11 -2 18 -32 6Z"
            fill={hot ? "#33251e" : "#1a252e"}
          />
          <path
            d="M-2 11 32 -2 32 5 -2 18Z"
            fill={hot ? "#463125" : "#273743"}
          />
          <path d="M4 11 11 8 M15 6 24 3" strokeWidth="1.8" />
        </g>
      ))}
      {cpu ? (
        <g>
          <path
            d="M-15 -2 1 -8 16 -3 0 3Z"
            fill={hot ? "#e69264" : "#87a3bb"}
          />
          <path d="M-18 -4 -12 -6 M-12 -7 -7 -9 M9 -9 14 -7 M15 -7 20 -5" />
        </g>
      ) : id === "gateway" ? (
        <path d="M-14 -2 0 -7 12 -2 M0 -7V0" fill="none" />
      ) : (
        <path d="M-7 -4 2 -8 12 -4 3 0Z M2 -7V-4L7 -3" fill="none" />
      )}
    </g>
  );
}
function linkEvent(e: Ev, node: string) {
  if (node === "gateway") return e.kind === "queued";
  if (node === "scheduler")
    return e.kind === "retry_wait" || e.kind === "dead_lettered";
  return e.worker === node && (e.kind === "running" || e.kind === "succeeded");
}
export function Topology({
  run,
  f,
  time,
  selected,
  select,
}: {
  run: Run;
  f: Frame;
  time: number;
  selected: string;
  select: (id: string) => void;
}) {
  const workers = run.experiment.participants,
    count = workers.length;
  const height = Math.max(296, count * 116 + 42),
    middle = height / 2;
  const nodes = [
    {
      id: "gateway",
      label: "API gateway",
      x: 107,
      y: middle - 65,
      note: "HTTP admission",
    },
    {
      id: "scheduler",
      label: "Scheduler",
      x: 107,
      y: middle + 65,
      note: "Lease reclamation",
    },
    {
      id: "postgres",
      label: "PostgreSQL",
      x: 349,
      y: middle,
      note: f.queued + " queued",
    },
    ...workers.map((id, i) => ({
      id,
      label: id.replace(
        /^worker-(.+)$/i,
        (_, s: string) => "Worker " + s.toUpperCase(),
      ),
      x: 588,
      y: count === 1 ? middle : 66 + (i * (height - 132)) / (count - 1),
      note:
        Array.from(f.states.values()).filter(
          (e) => e.kind === "running" && e.worker === id,
        ).length + " leased",
    })),
  ];
  const lastEvents = new Map<string, Ev>();
  for (const e of f.es) {
    const id =
      e.kind === "queued"
        ? "gateway"
        : ["retry_wait", "dead_lettered"].includes(e.kind)
          ? "scheduler"
          : e.worker;
    if (id && linkEvent(e, id)) lastEvents.set(id, e);
  }
  const paths = nodes
    .filter((n) => n.id !== "postgres")
    .map((n) => {
      const worker = n.id.startsWith("worker"),
        x1 = worker ? 395 : 153,
        x2 = worker ? 546 : 305,
        mid = worker ? 467 : 225;
      const y1 = worker ? middle : n.y,
        y2 = worker ? n.y : middle;
      const event = lastEvents.get(n.id);
      const age = event ? time - at(run, event) : Infinity;
      const progress = 1 - Math.max(0, age) / 240;
      return {
        id: n.id,
        d: `M${x1},${y1} H${mid} V${y2} H${x2}`,
        active: age >= 0 && age < 240,
        progress,
        reverse: event?.kind === "succeeded",
        fault:
          f.offline.has(n.id) ||
          f.faults.has(n.id) ||
          (worker && f.faults.has("worker-db")),
      };
    });
  return (
    <div className="topoCanvas">
      <div
        className="mapViewport"
        tabIndex={count > 2 ? 0 : undefined}
        aria-label="Service map"
      >
        <svg
          viewBox={`0 0 700 ${height}`}
          className="network"
          style={{ minHeight: count > 2 ? height : undefined }}
          role="group"
          aria-label="Selectable service topology"
        >
          <defs>
            <pattern
              id="mesh"
              width="22"
              height="22"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M22 0H0V22"
                fill="none"
                stroke="#2a343c"
                strokeWidth=".68"
              />
              <circle r="1" fill="#435361" />
            </pattern>
          </defs>
          <rect width="700" height={height} fill="url(#mesh)" />
          {paths.map((p) => (
            <g
              key={p.id}
              className={p.fault ? "circuit interrupted" : "circuit"}
            >
              <path
                d={p.d}
                pathLength={100}
                fill="none"
                stroke={p.fault ? "#d98251" : "#66839a"}
                strokeWidth="1.5"
                strokeDasharray={p.fault ? "3 4" : undefined}
              />
              {p.active && (
                <path
                  d={p.d}
                  pathLength="100"
                  className="signal-pulse"
                  stroke={p.fault ? "#ff9d57" : "#b7d9f9"}
                  strokeWidth="3"
                  fill="none"
                  strokeDasharray="4 100"
                  strokeDashoffset={
                    -96 * (p.reverse ? p.progress : 1 - p.progress)
                  }
                />
              )}
            </g>
          ))}
          {nodes.map((n) => {
            const hot =
                f.offline.has(n.id) ||
                f.faults.has(n.id) ||
                (n.id === "postgres" && f.faults.has("worker-db")),
              sel = n.id === selected;
            return (
              <g
                key={n.id}
                className={
                  "mapnode " + (sel ? "selected " : "") + (hot ? "faulted" : "")
                }
                role="button"
                tabIndex={0}
                aria-pressed={sel}
                aria-label={"Inspect " + n.label}
                transform={`translate(${n.x} ${n.y})`}
                onClick={() => select(n.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    select(n.id);
                  }
                }}
              >
                <rect
                  className="nodehit"
                  x="-66"
                  y="-43"
                  width="132"
                  height="96"
                  rx="3"
                  fill="transparent"
                />
                {sel && (
                  <path
                    d="M-61 -22V-36H-47 M47 -36H61V-22 M61 35V49H47 M-47 49H-61V35"
                    stroke={hot ? "#e99060" : "#92b9d7"}
                    fill="none"
                    strokeWidth="1.5"
                  />
                )}
                <g transform="translate(0 -8)">
                  <Appliance id={n.id} hot={hot} />
                </g>
                <text y="28" textAnchor="middle" className="mapName">
                  {n.label}
                </text>
                <text
                  y="43"
                  textAnchor="middle"
                  className={hot ? "mapMeta hot" : "mapMeta"}
                >
                  {f.offline.has(n.id)
                    ? "PROCESS EXITED"
                    : hot
                      ? "FAULT ACTIVE"
                      : n.note.toUpperCase()}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="mapfoot">
        <span>
          <i className="legendwire" /> Database path
        </span>
        <span>
          <i className="legendwire interrupted" /> Interrupted path
        </span>
        <span className="clockmark">+{(time / 1000).toFixed(3)} s</span>
      </div>
    </div>
  );
}
