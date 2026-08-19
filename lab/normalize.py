"""Normaliza los videos crudos: aplica rotación de metadata, baja a 720p, CFR 30, H.264.

La rotación es el punto: ffmpeg la aplica, OpenCV no. Después de pasar por aquí,
todos los consumidores ven el frame derecho sin tener que saber nada.
"""
import argparse, json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FPS = 30


def probe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height,nb_frames,codec_name",
         "-show_entries", "stream_side_data=rotation",
         "-show_entries", "format=duration",
         "-of", "json", str(path)],
        capture_output=True, text=True, check=True).stdout
    d = json.loads(out)
    st = d["streams"][0]
    rot = 0
    for sd in st.get("side_data_list", []):
        if "rotation" in sd:
            rot = int(sd["rotation"])
    return {
        "codec": st["codec_name"],
        "src_w": st["width"], "src_h": st["height"],
        "src_frames": int(st.get("nb_frames", 0)),
        "rotation": rot,
        "duration": float(d["format"]["duration"]),
    }


def normalize(src: Path, dst: Path) -> dict:
    meta = probe(src)
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src),
         "-vf", "scale=w=1280:h=1280:force_original_aspect_ratio=decrease:force_divisible_by=2",
         "-fps_mode", "cfr", "-r", str(FPS),
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
         "-pix_fmt", "yuv420p", "-an", str(dst)],
        check=True)
    out = probe(dst)
    meta.update({"src": src.name, "dst": dst.name, "fps": FPS,
                 "w": out["src_w"], "h": out["src_h"], "frames": out["src_frames"]})
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="data/raw")
    ap.add_argument("--out", default="data/normalized")
    args = ap.parse_args()

    raw = Path(args.raw)
    out = Path(args.out)
    vids = sorted(p for p in raw.iterdir() if p.suffix.lower() in {".mp4", ".mov", ".avi", ".mkv"})
    if not vids:
        sys.exit(f"sin videos en {raw}")

    jobs = [(v, out / f"v{i}.mp4") for i, v in enumerate(vids, 1)]
    with ThreadPoolExecutor(max_workers=len(jobs)) as ex:
        metas = list(ex.map(lambda j: normalize(*j), jobs))

    (out / "index.json").write_text(json.dumps(metas, indent=2))
    for m in metas:
        print(f"{m['dst']:8} {m['src']:32} {m['src_w']}x{m['src_h']} rot={m['rotation']:>4} "
              f"-> {m['w']}x{m['h']} {m['frames']} frames  {m['duration']:.0f}s")


if __name__ == "__main__":
    main()
