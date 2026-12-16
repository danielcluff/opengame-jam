"""Cut a reviewed list of time ranges from a continuous video without touching the original."""
import argparse
import json
from pathlib import Path
import re
import subprocess


def probe(path):
    info = subprocess.check_output(["ffprobe", "-v", "error", "-of", "json",
        "-show_entries", "stream=codec_type,duration,width,height,nb_frames:format=duration", str(path)])
    data = json.loads(info)
    tracks = {s["codec_type"]: s for s in data["streams"]}
    if not all(key in tracks for key in ("audio", "video")):
        raise ValueError(f"{path} requires video and microphone audio")
    return float(data["format"]["duration"]), tracks["video"]


def split(source, edit, folder):
    duration, original = probe(source)
    for i, cut in enumerate(edit, 1):
        a, b = cut["start"], cut["end"]
        if not 0 <= a < b <= duration + .05:
            raise ValueError(f"Check range for {i} in {duration}s")
        slug = re.sub("[^a-z0-9]+", "-", cut["name"].lower()).strip("-")
        if not slug or len(slug) > 80:
            raise ValueError(f"Check label for {i}")
        cut["file"] = f"{i:02d}-{slug}.mp4"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    index = folder / "takes.json"
    if index.exists() and json.loads(index.read_text()) != edit:
        raise FileExistsError("Use a fresh folder for revised cut points")
    if not index.exists():
        index.write_text(json.dumps(edit, indent=2) + "\n")
    for cut in edit:
        clip = folder / cut["file"]
        length = cut["end"] - cut["start"]
        if not clip.exists():
            partial = clip.with_suffix(".tmp.mp4")
            subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-n",
                "-ss", str(cut["start"]), "-i", str(source), "-t", f"{length:.4f}",
                "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
                "-fps_mode", "passthrough", "-c:a", "aac", "-b:a", "128k",
                "-movflags", "+faststart", str(partial)], check=True)
            partial.rename(clip)
        actual, video = probe(clip)
        if abs(actual-length) > .14 or any(video[k] != original[k] for k in ("height","width")):
            raise ValueError(f"Check export of {clip}")
        print(clip.name, f"{actual:.2f}s", video["nb_frames"], "frames", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("edits", type=Path, help="JSON list of {name,start,end}, times in absolute seconds")
    p.add_argument("folder", type=Path)
    args = p.parse_args()
    split(args.source, json.loads(args.edits.read_text()), args.folder)
