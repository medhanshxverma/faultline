import {
  Activity,
  Database,
  Layers3,
  Router,
  Server,
  Timer,
  Cpu,
  Crosshair,
} from "lucide-react";
import { type Run, type Frame } from "./model";
export const descriptions: Record<string, string> = {
  gateway: "Accepts bounded jobs and idempotency keys.",
  scheduler: "Admits due arrivals and reclaims expired leases.",
  postgres: "Authoritative job, attempt and result store.",
};
export function Topology({
  run,
  f,
  selected,
  select,
}: {
  run: Run;
  f: Frame;
  selected: string;
  select: (id: string) => void;
}) {
  const workers = run.experiment.participants;
  const nodes = [
    {
      id: "gateway",
      name: "API gateway",
      tag: "GO / REST",
      x: 93,
      y: 104,
      Icon: Router,
    },
    {
      id: "scheduler",
      name: "Scheduler",
      tag: "REPLAY CLOCK",
      x: 93,
      y: 245,
      Icon: Timer,
    },
    {
      id: "postgres",
      name: "PostgreSQL",
      tag: "DURABLE QUEUE",
      x: 354,
      y: 174,
      Icon: Database,
    },
    ...workers.map((id, i) => ({
      id,
      name: id
        .replace("worker-", "Worker ")
        .toUpperCase()
        .replace("WORKER", "Worker"),
      tag: "GO / PROCESS",
      x: 623,
      y: workers.length === 1 ? 174 : 57 + (i * 222) / (workers.length - 1),
      Icon: Cpu,
    })),
  ];
  const paths = [
    "M173 104 H211 Q221 104 221 114 V164 Q221 174 231 174 H275",
    "M173 245 H211 Q221 245 221 235 V184 Q221 174 231 174 H275",
    ...nodes.slice(3).map((n) => "M434 174 H489 V" + n.y + " H543"),
  ];
  return (
    <div className="topoCanvas">
      <div className="maplabel">
        <Crosshair size={14} /> SERVICE MAP
      </div>
      <svg
        viewBox="0 0 725 338"
        className="network"
        role="group"
        aria-label="Selectable service topology"
      >
        <defs>
          <pattern
            id="dots"
            width="12"
            height="12"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1" cy="1" r=".8" fill="#839187" opacity=".28" />
          </pattern>
        </defs>
        <rect width="725" height="338" fill="url(#dots)" />
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            fill="none"
            stroke={
              i === 2 && f.activeFault?.worker === workers[0]
                ? "#df895e"
                : "#738c7d"
            }
            strokeWidth="1.6"
            strokeDasharray={i >= 2 ? "4 4" : undefined}
          />
        ))}
        {nodes.map((n) => {
          const fault = n.id === f.activeFault?.worker,
            sel = n.id === selected;
          const Icon = n.Icon;
          return (
            <g
              key={n.id}
              className="mapnode"
              role="button"
              tabIndex={0}
              aria-label={"Inspect " + n.name}
              onClick={() => select(n.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  select(n.id);
                }
              }}
              transform={"translate(" + n.x + "," + n.y + ")"}
            >
              {sel && (
                <rect
                  x="-82"
                  y="-34"
                  width="164"
                  height="68"
                  rx="3"
                  fill="none"
                  stroke="#ebaf80"
                  strokeDasharray="3 4"
                />
              )}
              <rect
                x="-77"
                y="-29"
                width="154"
                height="58"
                rx="3"
                fill={fault ? "#3b302a" : "#293830"}
                stroke={fault ? "#dc8a64" : "#657d6d"}
              />
              <Icon
                x="-64"
                y="-12"
                width="23"
                height="23"
                color={fault ? "#ffb389" : "#adc8b3"}
                strokeWidth="1.5"
              />
              <text
                x="-30"
                y="-3"
                fill="#f3f4e9"
                fontSize="13.5"
                fontWeight="600"
              >
                {n.name}
              </text>
              <text
                x="-30"
                y="13"
                fill={fault ? "#ffae82" : "#a6b9aa"}
                fontSize="9.7"
                letterSpacing="1"
                fontFamily="monospace"
              >
                {fault ? "FAULT ACTIVE" : n.tag}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mapfoot">
        <span>
          <i className="legendwire" /> Database path
        </span>
        <span>
          <i className="legendwire dashed" /> Worker connection
        </span>
      </div>
    </div>
  );
}
export const serviceIcon = (s: string) =>
  s === "postgres"
    ? Database
    : s === "scheduler"
      ? Timer
      : s === "gateway"
        ? Router
        : Server;
export const metricIcons = [Layers3, Cpu, Activity, Timer];
