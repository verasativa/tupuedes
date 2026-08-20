"""Video anotado de las series grabadas por la app en el teléfono.

`render.py` anota los videos del laboratorio; este anota lo que quedó grabado en
el gimnasio, con las inferencias que hizo el propio teléfono. Sirve para mirar
el ruido de landmarks y las oclusiones reales, que es lo que no se ve en un
gráfico de la señal.

Sincroniza por tiempo, no por índice: el video sale de `canvas.captureStream`
y los landmarks del bucle de inferencia, que son dos relojes distintos y
derivan. Cada frame del video se empareja con el tick más cercano en el tiempo.

Uso:  python3 lab/render_sesion.py [--root .] [--sesion <id>] [--jobs 4]
"""
import argparse
import json
import subprocess
import sys
from bisect import bisect_left
from multiprocessing import Pool
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render import draw_hud, draw_skeleton, draw_strip, read_jsonl  # noqa: E402

# 6 s de historia: a 10 fps son 60 cuadros, no los 180 del laboratorio a 30 fps.
import render as _r
_r.WIN = 60

CFG = {
    "squat": {"start": 0.30, "enter": 0.62, "exit": 0.22},
    "hipthrust": {"start": 0.32, "enter": 0.60, "exit": 0.25},
}


def emparejar(ticks, t_ms):
    """Índice del tick más cercano a t_ms. Los ticks vienen ordenados."""
    ts = [t["t"] for t in ticks]
    i = bisect_left(ts, t_ms)
    if i <= 0:
        return 0
    if i >= len(ts):
        return len(ts) - 1
    return i if abs(ts[i] - t_ms) < abs(ts[i - 1] - t_ms) else i - 1


def render(job):
    jsonl, out_path = Path(job[0]), Path(job[1])
    webm = jsonl.with_suffix(".webm")
    states = jsonl.with_name(jsonl.stem + ".states.jsonl")
    if not webm.exists() or not states.exists():
        return f"{jsonl.parent.name}/{jsonl.stem}: faltan webm o states, saltado"

    with open(jsonl) as f:
        hdr = json.loads(f.readline())
    exercise = hdr["exercise"]
    lms = read_jsonl(jsonl)[1:]
    ticks = read_jsonl(states)
    if not ticks:
        return f"{jsonl.stem}: sin ticks"
    t0 = ticks[0]["t"]

    cap = cv2.VideoCapture(str(webm))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    if not w or not h:
        cap.release()
        return f"{jsonl.stem}: no se pudo abrir el webm"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    ff = subprocess.Popen(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
         "-s", f"{w}x{h}", "-r", "10", "-i", "-", "-c:v", "libx264", "-preset", "veryfast",
         "-crf", "24", "-pix_fmt", "yuv420p", str(out_path)], stdin=subprocess.PIPE)

    last_rep, n = None, 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        pos = cap.get(cv2.CAP_PROP_POS_MSEC)
        k = emparejar(ticks, t0 + pos)
        t = ticks[k]
        lm = lms[k] if k < len(lms) else None
        if lm and lm.get("ok"):
            draw_skeleton(frame, lm["lm"], t.get("side", "L"), t["gate"])
        if t.get("event") == "rep":
            last_rep = t["t"]
        draw_hud(frame, t, None, exercise, last_rep)
        draw_strip(frame, ticks, k, CFG.get(exercise))
        ff.stdin.write(frame.tobytes())
        n += 1
    ff.stdin.close()
    ff.wait()
    cap.release()
    return f"{jsonl.parent.name}/{jsonl.stem} · {exercise} · {n} cuadros -> {out_path.name}"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    ap.add_argument("--sesion", default=None, help="id de una sesión; por defecto, todas")
    ap.add_argument("--jobs", type=int, default=4)
    args = ap.parse_args()

    base = Path(args.root, "data/sesiones")
    dest = Path(args.root, "data/anotados")
    jobs = []
    for ses in sorted(base.iterdir()):
        if not ses.is_dir() or (args.sesion and ses.name != args.sesion):
            continue
        for jsonl in sorted(ses.glob("serie-*.jsonl")):
            if jsonl.name.endswith(".states.jsonl"):
                continue
            jobs.append((str(jsonl), str(dest / f"{ses.name}_{jsonl.stem}.mp4")))

    if not jobs:
        print("no hay series que renderizar")
        raise SystemExit(1)
    with Pool(min(args.jobs, len(jobs))) as p:
        for r in p.imap_unordered(render, jobs):
            print(r)
