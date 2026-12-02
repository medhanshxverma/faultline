"""Render the scale study from shipped JSON. Requires matplotlib 3.10+."""

import json
from pathlib import Path
from statistics import median

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

root = Path(__file__).resolve().parents[1]
bench = root / "benchmarks"


def series(directory, pattern):
    return [
        json.loads(p.read_bytes())["throughput_jps"]
        for p in (bench / directory).glob(pattern)
    ]


fig, (left, right) = plt.subplots(1, 2, figsize=(10, 4.1), constrained_layout=True)
workers = [1, 2, 4, 8]
for i, w in enumerate(workers):
    points = series("scale-v2", f"v2-1000-w{w}-t*.json")
    left.scatter([i] * len(points), points, color="#335f83", s=35, zorder=3)
    left.annotate(
        f"{median(points):.0f}",
        (i, median(points)),
        xytext=(0, 8),
        textcoords="offset points",
        ha="center",
    )
left.set(
    xticks=range(4),
    xticklabels=workers,
    xlabel="Worker processes · two slots each",
    ylabel="Committed jobs / second",
    title="Worker scaling · 1,000 jobs",
    ylim=(0, 1040),
)
counts = [1000, 5000, 10000, 25000, 50000]
for directory, label, color in [
    ("refill-only", "Worker refill", "#b05d2c"),
    ("scale-v2", "Refill + admission index", "#335f83"),
]:
    y = [median(series(directory, f"v2-{n}-w4-t*.json")) for n in counts]
    right.plot(range(len(y)), y, marker="o", color=color, label=label)
right.set(
    xticks=range(5),
    xticklabels=["1k", "5k", "10k", "25k", "50k"],
    xlabel="Accepted jobs in trial",
    title="Population sweep · four workers",
    ylim=(0, 700),
)
right.legend(loc="lower left", frameon=False)
for ax in (left, right):
    ax.set_axisbelow(True)
    ax.grid(axis="y", color="#d7dce0")
    ax.spines[["top", "right"]].set_visible(False)
fig.savefig(root / "docs/media/performance-v2.png", dpi=170)
