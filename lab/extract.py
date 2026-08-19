"""Video normalizado -> JSONL de landmarks, un frame por línea.

Ésta es la única parte que se implementa dos veces (aquí en Python para el lab,
en el teléfono con MediaPipe Tasks). No tiene lógica de negocio: solo landmarks.
"""
import argparse, json, time
from multiprocessing import Pool
from pathlib import Path

import cv2
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision

MODELS = Path(__file__).resolve().parent.parent / "models"


def extract(args):
    video, out_path, model = args
    cap = cv2.VideoCapture(str(video))
    fps = cap.get(cv2.CAP_PROP_FPS)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

    opts = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(MODELS / f"pose_landmarker_{model}.task")),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=1,
        min_pose_detection_confidence=0.5,
        min_pose_presence_confidence=0.5,
        min_tracking_confidence=0.5,
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    detected = 0
    with vision.PoseLandmarker.create_from_options(opts) as landmarker, open(out_path, "w") as f:
        f.write(json.dumps({"v": 1, "video": video.stem, "fps": fps, "w": w, "h": h,
                            "frames": total, "model": model}) + "\n")
        i = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            ts = int(i * 1000 / fps)
            image = mp.Image(image_format=mp.ImageFormat.SRGB,
                             data=cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            res = landmarker.detect_for_video(image, ts)
            if res.pose_landmarks:
                detected += 1
                lm = [[round(p.x, 4), round(p.y, 4), round(p.z, 4), round(p.visibility, 3)]
                      for p in res.pose_landmarks[0]]
                wl = [[round(p.x, 4), round(p.y, 4), round(p.z, 4)]
                      for p in res.pose_world_landmarks[0]]
                f.write(json.dumps({"i": i, "t": ts, "ok": True, "lm": lm, "w": wl}) + "\n")
            else:
                f.write(json.dumps({"i": i, "t": ts, "ok": False}) + "\n")
            i += 1
    cap.release()
    dt = time.time() - t0
    return {"video": video.stem, "frames": i, "detected": detected,
            "pct_detected": round(100 * detected / max(i, 1), 1),
            "seconds": round(dt, 1), "fps_proc": round(i / dt, 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--videos", default="data/normalized")
    ap.add_argument("--out", default="data/landmarks")
    ap.add_argument("--model", default="full", choices=["lite", "full", "heavy"])
    args = ap.parse_args()

    vids = sorted(Path(args.videos).glob("*.mp4"))
    jobs = [(v, Path(args.out) / f"{v.stem}.jsonl", args.model) for v in vids]
    with Pool(len(jobs)) as pool:
        for r in pool.imap_unordered(extract, jobs):
            print(f"{r['video']:5} {r['frames']:6} frames  detectado {r['pct_detected']:5.1f}%  "
                  f"{r['fps_proc']:6.1f} fps de proceso  ({r['seconds']:.0f}s)")


if __name__ == "__main__":
    main()
