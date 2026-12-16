"""Match an extracted body track to the same time ranges as the movie clips."""
import json
from pathlib import Path
import subprocess
import sys

source, folder = map(Path, sys.argv[1:])
data = json.loads(source.read_text())
cuts = json.loads((folder / "takes.json").read_text())
for take in cuts:
    dest = folder / take["file"]
    start, end = take["start"], take["end"]
    frames = [f for f in data["frames"] if start <= f["t"] < end]
    if not frames:
        raise ValueError(f"Missing samples for {dest.name}")
    for f in frames:
        f["t"] = round(f["t"]-start, 6)
    complete = sum(len(f["joints"]) == 17 for f in frames)
    observed = sum(len(f["image"]) == 17 and all(.0 < x < 1.0 and .0 < y < 1.0 for x, y in f["image"].values()) for f in frames)
    movie_duration = float(subprocess.check_output(["ffprobe","-v","error","-of","csv=p=0",
        "-show_entries","format=duration",str(dest)]))
    if abs(movie_duration - (end-start)) > .14 or abs(frames[-1]["t"]-movie_duration) > .2:
        raise ValueError(f"Timing mismatch in {dest.name}")
    result = {"space":data["space"],"duration":end-start,"sourceStart":start,
              "name":take["name"],"frames":frames}
    with dest.with_suffix(".body.json").open("x") as out:
        json.dump(result, out, separators=(",", ":"), allow_nan=False)
    print(dest.name, f"{complete}/{len(frames)} estimates, {100*observed/len(frames):.1f}% inside frame")
