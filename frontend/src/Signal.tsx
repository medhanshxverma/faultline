import { scaleLinear } from "d3-scale";
import { type Run, at, length } from "./model";
export function Signal({
  run,
  time,
  onSeek,
}: {
  run: Run;
  time: number;
  onSeek: (n: number) => void;
}) {
  const total = length(run),
    x = scaleLinear().domain([0, total]).range([0, 720]);
  let n = 0,
    max = 0;
  const pts: [number, number][] = [[0, 0]];
  const queued = new Set<number>();
  for (const e of run.events) {
    if (at(run, e) > time) break;
    if (!e.job_id) continue;
    if (e.kind === "queued" || e.kind === "retry_wait") queued.add(e.job_id);
    else if (e.kind === "running" || e.kind === "cancelled")
      queued.delete(e.job_id);
    else continue;
    n = queued.size;
    pts.push([at(run, e), n]);
    max = Math.max(max, n);
  }
  pts.push([time, n]);
  const y = scaleLinear()
    .domain([0, Math.max(1, max)])
    .range([77, 8]);
  let line = "M0 77";
  for (const [t, v] of pts) line += " H" + x(t) + " V" + y(v);
  return (
    <div className="signal">
      <svg
        viewBox="0 0 720 88"
        preserveAspectRatio="none"
        role="img"
        aria-label={"Queue depth through the cursor, peak " + max}
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          onSeek(
            Math.max(
              0,
              Math.min(total, (total * (e.clientX - b.left)) / b.width),
            ),
          );
        }}
      >
        {[10, 43, 77].map((yy) => (
          <line
            key={yy}
            x1="0"
            x2="720"
            y1={yy}
            y2={yy}
            stroke="#36444e"
            strokeDasharray="3 5"
          />
        ))}
        <path d={line + " V77 H0 Z"} fill="#607f98" opacity=".48" />
        <path
          d={line}
          fill="none"
          stroke="#a3c7e4"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1={x(time)}
          x2={x(time)}
          y1="1"
          y2="81"
          stroke="#ff9b59"
          strokeDasharray="3 3"
        />
      </svg>
      <div className="axis">
        <span>0.00 s</span>
        <span>{(total / 2000).toFixed(2)} s</span>
        <span>{(total / 1000).toFixed(2)} s</span>
      </div>
    </div>
  );
}
