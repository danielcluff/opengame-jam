"""Generate a fully local clip index with a frame-synced 2D reprojection of the body track."""
import json
from pathlib import Path
import sys

folder = Path(sys.argv[1])
takes = json.loads((folder / "takes.json").read_text())
for clip in takes:
    data = json.loads((folder / clip["file"]).with_suffix(".body.json").read_text())
    clip["frames"] = [
        [round(f["t"], 4), {n: [round(x, 5), round(y, 5)] for n, (x,y) in f["image"].items()}]
        for f in data["frames"]
    ]
html = (Path(__file__).parent / "review.html").read_text()
payload = json.dumps(takes, separators=(",", ":"), allow_nan=False).replace("<", "\\u003c")
with (folder / "Review.html").open("x") as page:
    page.write(html.replace("/*TAKES*/[]", payload))
