"""Video anotado: esqueleto + estado de la máquina + señal + gate, cuadro a cuadro.

Es la herramienta de revisión: si el conteo falla, aquí se ve en qué frame y por qué.
"""
import argparse, json, subprocess
from multiprocessing import Pool
from pathlib import Path

import cv2
import numpy as np

CONN = [(11, 12), (11, 23), (12, 24), (23, 24),
        (11, 13), (13, 15), (12, 14), (14, 16),
        (23, 25), (25, 27), (24, 26), (26, 28),
        (27, 29), (29, 31), (27, 31), (28, 30), (30, 32), (28, 32)]
LEFT = {11, 13, 15, 23, 25, 27, 29, 31}
NAME = {"squat": "SENTADILLA", "hipthrust": "HIP THRUST", "plank": "PLANCHA"}
# La máquina es una sola: BAJADA/FONDO/SUBIDA son fases genéricas (ida, extremo,
# vuelta). Cada ejercicio las muestra con el nombre que tienen en ese ejercicio.
STATES = {
    "squat": {"BAJADA": "BAJANDO", "FONDO": "FONDO", "SUBIDA": "SUBIENDO"},
    "hipthrust": {"BAJADA": "SUBIENDO", "FONDO": "BLOQUEO", "SUBIDA": "BAJANDO"},
    "plank": {},
}
GREEN, RED, YELLOW, WHITE, GRAY = (120, 255, 120), (60, 60, 255), (60, 220, 255), (255, 255, 255), (150, 150, 150)
STRIP_H, WIN = 90, 180  # 6 s de historia a 30 fps


def read_jsonl(path):
    with open(path) as f:
        return [json.loads(l) for l in f if l.strip()]


def draw_skeleton(img, lm, side, gate):
    h, w = img.shape[:2]
    pts = [(int(x * w), int(y * h), v) for x, y, _z, v in lm]
    for a, b in CONN:
        if pts[a][2] < 0.3 or pts[b][2] < 0.3:
            continue
        near = (a in LEFT) == (side == "L")
        col = (GREEN if gate else RED) if near else GRAY
        cv2.line(img, pts[a][:2], pts[b][:2], col, 3 if near else 1, cv2.LINE_AA)
    for i, (x, y, v) in enumerate(pts):
        if v < 0.3 or i > 32:
            continue
        oob = not (0 <= x < w and 0 <= y < h)
        cv2.circle(img, (x, y), 5 if (i in LEFT) == (side == "L") else 3,
                   RED if oob else WHITE, -1, cv2.LINE_AA)


def draw_strip(img, ticks, k, cfg):
    h, w = img.shape[:2]
    y0 = h - STRIP_H
    cv2.rectangle(img, (0, y0), (w, h), (25, 25, 25), -1)
    lo, hi = max(0, k - WIN), k + 1
    xs = np.linspace(0, w, WIN)
    if cfg:
        for name, val, col in (("start", cfg["start"], YELLOW), ("enter", cfg["enter"], GREEN),
                               ("exit", cfg["exit"], GRAY)):
            y = int(h - val * (STRIP_H - 10) - 5)
            cv2.line(img, (0, y), (w, y), col, 1, cv2.LINE_AA)
            cv2.putText(img, name, (w - 46, y - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.32, col, 1, cv2.LINE_AA)
    prev = None
    for j, t in enumerate(ticks[lo:hi]):
        x = int(xs[min(j, WIN - 1)])
        e = t.get("effort")
        if e is None or not np.isfinite(e):
            prev = None
            cv2.line(img, (x, y0), (x, h), (0, 0, 90), 1)
            continue
        y = int(h - e * (STRIP_H - 10) - 5)
        if prev:
            cv2.line(img, prev, (x, y), WHITE, 2, cv2.LINE_AA)
        prev = (x, y)
        if t.get("event") == "rep":
            cv2.line(img, (x, y0), (x, h), GREEN, 2)


def draw_hud(img, tick, sm, exercise, last_rep):
    h, w = img.shape[:2]
    pad = np.zeros((104, w, 3), np.uint8)
    img[0:104] = cv2.addWeighted(img[0:104], 0.25, pad, 0.75, 0)
    gate = tick["gate"]
    state = tick["state"]
    cv2.putText(img, NAME.get(exercise, exercise), (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.72, WHITE, 2, cv2.LINE_AA)
    cv2.putText(img, f"ESTADO {STATES.get(exercise, {}).get(state, state)}", (12, 56), cv2.FONT_HERSHEY_SIMPLEX, 0.6,
                GREEN if gate else RED, 2, cv2.LINE_AA)
    if exercise == "plank":
        cv2.putText(img, f"{tick['holdMs']/1000:6.1f} s", (w - 190, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.0,
                    GREEN if state == "SOSTIENE" else GRAY, 2, cv2.LINE_AA)
    else:
        cv2.putText(img, f"REPS {tick['reps']}", (w - 190, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.0, WHITE, 2, cv2.LINE_AA)
    cv2.putText(img, f"vis {tick['vis']:.2f}  lado {tick.get('side','-')}"
                     + ("" if gate else "   FUERA DE CUADRO"),
                (12, 80), cv2.FONT_HERSHEY_SIMPLEX, 0.5, GREEN if gate else RED, 1, cv2.LINE_AA)
    extra = []
    if tick.get("hipNorm") is not None:
        extra.append(f"hipNorm {tick['hipNorm']:.2f}")
    if tick.get("hip") is not None:
        extra.append(f"cadera {tick['hip']:.0f}")
    if tick.get("torso") is not None:
        extra.append(f"torso {tick['torso']:.0f}")
    if tick.get("bodyLine") is not None and exercise == "plank":
        extra.append(f"linea {tick['bodyLine']:.0f}")
    cv2.putText(img, "  ".join(extra), (12, 99), cv2.FONT_HERSHEY_SIMPLEX, 0.45, YELLOW, 1, cv2.LINE_AA)
    if not gate:
        cv2.rectangle(img, (2, 2), (w - 3, h - 3), RED, 4)
    if last_rep is not None and tick["t"] - last_rep <= 700:
        cv2.putText(img, f"REP {tick['reps']}", (int(w / 2) - 90, int(h / 2)),
                    cv2.FONT_HERSHEY_SIMPLEX, 1.6, GREEN, 4, cv2.LINE_AA)


def render(job):
    v, exercise, root = job
    root = Path(root)
    cap = cv2.VideoCapture(str(root / "data/normalized" / f"{v}.mp4"))
    lms = read_jsonl(root / "data/landmarks" / f"{v}.jsonl")[1:]
    ticks = read_jsonl(root / "data/states" / f"{v}.jsonl")
    summary = json.loads((root / "data/states" / f"{v}.summary.json").read_text())
    cfg = None if exercise == "plank" else {"start": 0.30, "enter": 0.62 if exercise == "squat" else 0.60, "exit": 0.22}

    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    out = root / "data/annotated" / f"{v}.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)
    ff = subprocess.Popen(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
         "-s", f"{w}x{h}", "-r", "30", "-i", "-", "-c:v", "libx264", "-preset", "veryfast",
         "-crf", "23", "-pix_fmt", "yuv420p", str(out)], stdin=subprocess.PIPE)

    last_rep = None
    for k in range(min(len(ticks), len(lms))):
        ok, frame = cap.read()
        if not ok:
            break
        t, l = ticks[k], lms[k]
        if l.get("ok"):
            draw_skeleton(frame, l["lm"], t.get("side", "L"), t["gate"])
        if t.get("event") == "rep":
            last_rep = t["t"]
        draw_hud(frame, t, summary, exercise, last_rep)
        draw_strip(frame, ticks, k, cfg)
        ff.stdin.write(frame.tobytes())
    ff.stdin.close()
    ff.wait()
    cap.release()
    return f"{v} -> {out.name}"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    args = ap.parse_args()
    videos = json.loads(Path(args.root, "data/videos.json").read_text())
    jobs = [(v, e, args.root) for v, e in videos.items()]
    with Pool(len(jobs)) as p:
        for r in p.imap_unordered(render, jobs):
            print(r)
