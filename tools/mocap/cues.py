"""Locate spoken slates in a local recording. No uploads or transcription service."""
import json
import ctypes as ct
from pathlib import Path
import subprocess
import sys

import numpy as np
import _pywhispercpp as whisper
from pywhispercpp.model import Model

BUILD = Path(__file__).resolve().parent / "build"
RATE = 16000


# The macOS pywhispercpp 1.5.1 wheel omits its VAD context binding. Call the
# matching bundled libwhisper 1.8.5 speech detector directly.
class Options(ct.Structure):
    _fields_ = [("n_threads", ct.c_int), ("use_gpu", ct.c_bool), ("gpu_device", ct.c_int)]


def speech(pcm):
    lib = ct.CDLL(str(Path(whisper.__file__).with_name("libwhisper.1.8.5.dylib")))
    def bind(name, result, *args):
        fn = getattr(lib, "whisper_vad_" + name)
        fn.argtypes, fn.restype = args, result
        return fn
    ptr = ct.c_void_p
    init = bind("init_from_file_with_params", ptr, ct.c_char_p, Options)
    detect = bind("detect_speech", ct.c_bool, ptr, ptr, ct.c_int)
    n = bind("n_probs", ct.c_int, ptr)
    probs = bind("probs", ct.POINTER(ct.c_float), ptr)
    free = bind("free", None, ptr)
    ctx = init(bytes(BUILD / "ggml-silero-v5.1.2.bin"), Options(3, False, 0))
    if not ctx:
        raise RuntimeError("Could not load the speech detector")
    try:
        if not detect(ctx, pcm.ctypes.data, len(pcm)):
            raise RuntimeError("Audio analysis failed")
        scores = np.ctypeslib.as_array(probs(ctx), shape=(n(ctx),)).copy()
    finally:
        free(ctx)
    # One 512-sample window per score. Join words within a single announcement.
    windows = np.flatnonzero(scores > .4)
    groups = np.split(windows, np.flatnonzero(np.diff(windows) > 25) + 1)
    return [(round(max(0., float(g[0]*.032-.08)), 3),
             round(min(len(pcm)/RATE, float((g[-1]+1)*.032+.08)), 3))
            for g in groups if len(g) >= 4]


def detect(path):
    # Pad stream offsets to keep the movie timeline and the speech timeline identical.
    raw = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-map", "0:a:0",
                                   "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", str(RATE),
                                   "-f", "f32le", "-"])
    pcm = np.frombuffer(raw, dtype="<f4").copy()
    spans = speech(pcm)
    weights = BUILD / "ggml-base.en.bin"
    if not weights.is_file():
        raise FileNotFoundError(weights)
    model = Model(str(weights), language="en", print_progress=False, print_realtime=False,
                  n_threads=4, no_context=True, context_params={"use_gpu": False})
    cues = []
    for start, end in spans:
        samples = pcm[max(0, int((start-0.18)*RATE)):int((end+0.22)*RATE)]
        samples = np.pad(samples, (0, max(0, 2*RATE - len(samples))))
        words = model.transcribe(samples, extract_probability=True)
        transcript = " ".join(w.text.strip() for w in words).strip()
        confidence = min((w.probability for w in words), default=0)
        cues.append(dict(start=start, end=end, text=transcript, score=round(float(confidence), 3) if np.isfinite(confidence) else 0))
    return dict(duration=round(len(pcm)/RATE, 3), cues=cues)


if __name__ == "__main__":
    print(json.dumps(detect(Path(sys.argv[1])), indent=2))
