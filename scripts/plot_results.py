"""Render the paired healthy/crash runs from their archived summaries (matplotlib)."""
import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

root=Path(__file__).resolve().parents[1]
fig, axes=plt.subplots(1,2,figsize=(9.5,3.1),layout="constrained")
fig.patch.set_facecolor("#f8faf3")
for ax,key,title in zip(axes,["throughput","p95_ms"],["Successful jobs / second","End-to-end p95 (milliseconds)"]):
    for i,(name,color) in enumerate([("baseline","#4c7059"),("worker-crash","#bc613c")]):
        ys=[json.loads((root/"experiments"/(name+suffix+".json")).read_text())["summary"][key] for suffix in ("","-repeat2","-repeat3")]
        ax.scatter([i-.06,i,i+.06],ys,s=38,color=color,zorder=3)
        ax.hlines(sum(ys)/len(ys),i-.19,i+.19,color=color,linewidth=1)
    ax.set(xticks=[0,1],xticklabels=["Healthy","Worker crash"],xlim=(-.45,1.45),ylim=(0,None))
    ax.set_facecolor("#f8faf3");ax.set_title(title,loc="left",fontsize=12,fontweight="bold")
    ax.grid(axis="y",color="#d7dfd6");ax.spines[["top","right","left"]].set_visible(False)
fig.suptitle("Same 28 arrivals, three trials per condition",ha="left",x=.01,fontsize=15,fontweight="bold")
fig.savefig(root/"docs/media/paired-trials.png",dpi=160)
