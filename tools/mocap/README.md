# Auburn Motion

Run `zsh build.sh` from this folder on a Mac with the Swift compiler and Vision 3D pose support. Open `build/Auburn Motion.app` and allow the built-in camera and microphone. The live preview starts immediately. Space starts a seven-second countdown. Say each move name, pause briefly, then perform it with hands and feet in frame. Space again stops the take. The app saves a continuous movie with audio in `~/Movies/Auburn Motion`.

## Process a recording locally

The tracker uses Apple Vision. The clip tools use Python 3, FFmpeg and ffprobe. For speech cues, set up Python 3.12 in `build/venv` with NumPy and `pywhispercpp==1.5.1` (macOS wheel with libwhisper 1.8.5). Place [base.en](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin) and [Silero v5.1.2](https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin) in `build/`, keeping the downloaded filenames.

Use the actual movie name for `src`. Keep recordings, transcripts and extracted poses outside the game workspace.

```sh
umask 077
src="$HOME/Movies/Auburn Motion/Session_example.mov"
base="${src%.mov}"
out="$base - Takes"
build/track "$src"
build/venv/bin/python cues.py "$src" > "$base.cues.json"
```

Check the speech timestamps against the movie. Write `$base.edits.json` as an ordered list of ranges in seconds from the beginning of the movie, for example `[{"name":"Walk","start":3.04,"end":11.87}]`. Leave some space around the motion. Use a new output folder for revised cuts.

```sh
python3 split.py "$src" "$base.edits.json" "$out"
python3 joints.py "$base.body.json" "$out"
python3 review.py "$out"
open "$out/Review.html"
```

Each MP4 has a matching `.body.json`. Times are relative to the clip. The 3D joints are unmirrored, hip-relative estimates in metres. The 2D overlay uses normalized coordinates with a lower-left origin. A complete skeleton can include inferred joints outside the frame. Check the video before using a pose as animation reference. These files stay separate from the runtime character.
