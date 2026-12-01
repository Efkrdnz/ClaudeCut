#!/usr/bin/env python3
"""
ARK vision pack: follow objects frame by frame and cut out their outlines.

  info                      -> JSON: which backends work here
  track --video F --start S --end E --fps N --box x,y,w,h [--box ...] --out DIR [--masks] [--backend auto|sam2|opencv]
                            -> DIR/track.json (+ DIR/m_00000.png ... when --masks)

Boxes are fractions of the source frame at --start (Gemini gives these). Output boxes are in
the same space. Masks are RGBA PNGs: white, alpha = union of the objects' masks, at the
processing size (the source scaled to WORK_W wide); ARK scales them like the video.
"""
import argparse
import json
import os
import sys
import tempfile

WORK_W = 640


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ── capability probe ─────────────────────────────────────────────────────────
def probe():
    out = {"opencv": False, "sam2": False, "cuda": False, "device": "cpu", "sam2_checkpoint": None, "errors": []}
    try:
        import cv2  # noqa: F401

        out["opencv"] = True
        out["opencv_version"] = cv2.__version__
    except Exception as e:  # pragma: no cover
        out["errors"].append(f"opencv: {e}")
    try:
        import torch

        out["cuda"] = bool(torch.cuda.is_available())
        if out["cuda"]:
            out["device"] = torch.cuda.get_device_name(0)
    except Exception as e:
        out["errors"].append(f"torch: {e}")
    try:
        import sam2  # noqa: F401

        ckpt = sam2_checkpoint()
        out["sam2_checkpoint"] = ckpt
        out["sam2"] = bool(ckpt) and out["cuda"]
        if not ckpt:
            out["errors"].append("sam2: checkpoint not found (models/sam2.1_hiera_small.pt)")
    except Exception as e:
        out["errors"].append(f"sam2: {e}")
    return out


def sam2_checkpoint():
    here = os.path.dirname(os.path.abspath(__file__))
    for p in [os.environ.get("ARK_SAM2_CKPT", ""), os.path.join(here, "models", "sam2.1_hiera_small.pt"), os.path.join(here, "..", "models", "sam2.1_hiera_small.pt")]:
        if p and os.path.isfile(p):
            return os.path.abspath(p)
    return None


# ── frames ───────────────────────────────────────────────────────────────────
def read_frames(video, start, end, fps):
    """Frames sampled at `fps` between start and end (seconds), resized to WORK_W wide (BGR)."""
    import cv2

    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        raise RuntimeError(f"cannot open {video}")
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frames, times = [], []
    # One seek, then read sequentially and keep the frames nearest each sample time.
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, start) * 1000.0)
    step = 1.0 / fps
    want = start
    while want <= end + 1e-6:
        ok, f = cap.read()
        if not ok:
            break
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
        if t + 0.5 / src_fps < want:
            continue
        h, w = f.shape[:2]
        scale = WORK_W / float(w)
        f = cv2.resize(f, (WORK_W, max(2, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
        frames.append(f)
        times.append(round(want - start, 4))
        want += step
    cap.release()
    if not frames:
        raise RuntimeError("no frames decoded in that range")
    return frames, times, src_fps


def to_px(box, w, h):
    x, y, bw, bh = box
    return [int(round(x * w)), int(round(y * h)), max(2, int(round(bw * w))), max(2, int(round(bh * h)))]


def to_norm(r, w, h):
    x, y, bw, bh = r
    return [round(x / w, 5), round(y / h, 5), round(bw / w, 5), round(bh / h, 5)]


# ── OpenCV backend: tracker + GrabCut ────────────────────────────────────────
def make_tracker():
    import cv2

    for name in ("TrackerCSRT_create",):
        if hasattr(cv2, name):
            return getattr(cv2, name)()
        if hasattr(cv2, "legacy") and hasattr(cv2.legacy, name):
            return getattr(cv2.legacy, name)()
    return None


class TemplateTracker:
    """Fallback: normalised cross-correlation search around the last position."""

    def __init__(self, frame, r):
        import cv2

        self.cv2 = cv2
        x, y, w, h = r
        self.r = list(r)
        self.tpl = cv2.cvtColor(frame[y : y + h, x : x + w], cv2.COLOR_BGR2GRAY)

    def update(self, frame):
        cv2 = self.cv2
        g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        x, y, w, h = self.r
        pad = max(w, h)
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(g.shape[1], x + w + pad), min(g.shape[0], y + h + pad)
        roi = g[y0:y1, x0:x1]
        if roi.shape[0] < h or roi.shape[1] < w:
            return False, tuple(self.r)
        res = cv2.matchTemplate(roi, self.tpl, cv2.TM_CCOEFF_NORMED)
        _, score, _, loc = cv2.minMaxLoc(res)
        if score < 0.35:
            return False, tuple(self.r)
        self.r = [x0 + loc[0], y0 + loc[1], w, h]
        return True, tuple(self.r)


def grabcut_mask(frame, r, iters=3):
    """Foreground mask for the object in box r, computed on a crop around it (fast)."""
    import cv2
    import numpy as np

    H, W = frame.shape[:2]
    x, y, w, h = r
    x, y = max(0, min(W - 2, x)), max(0, min(H - 2, y))
    w, h = max(2, min(W - x, w)), max(2, min(H - y, h))
    mx, my = max(8, w // 3), max(8, h // 3)
    cx0, cy0 = max(0, x - mx), max(0, y - my)
    cx1, cy1 = min(W, x + w + mx), min(H, y + h + my)
    crop = frame[cy0:cy1, cx0:cx1]
    cm = np.zeros(crop.shape[:2], np.uint8)
    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    out = np.zeros((H, W), np.uint8)
    try:
        cv2.grabCut(crop, cm, (x - cx0, y - cy0, w, h), bgd, fgd, iters, cv2.GC_INIT_WITH_RECT)
        m = np.where((cm == cv2.GC_FGD) | (cm == cv2.GC_PR_FGD), 255, 0).astype("uint8")
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        m = cv2.morphologyEx(cv2.morphologyEx(m, cv2.MORPH_CLOSE, k), cv2.MORPH_OPEN, k)
        out[cy0:cy1, cx0:cx1] = m
    except cv2.error:
        pass
    if out.sum() == 0:  # GrabCut gave up: fall back to the box
        out[y : y + h, x : x + w] = 255
    return out


def track_opencv(frames, boxes, want_masks):
    import numpy as np

    H, W = frames[0].shape[:2]
    rects = [to_px(b, W, H) for b in boxes]
    trackers = []
    for r in rects:
        t = make_tracker()
        if t is not None:
            t.init(frames[0], tuple(r))
            trackers.append(("csrt", t))
        else:
            trackers.append(("tpl", TemplateTracker(frames[0], r)))
    out_boxes, out_masks = [], []
    current = [list(r) for r in rects]
    for i, f in enumerate(frames):
        if i > 0:
            for j, (_, t) in enumerate(trackers):
                ok, r = t.update(f)
                if ok:
                    current[j] = [int(v) for v in r]
        out_boxes.append([to_norm(r, W, H) for r in current])
        if want_masks:
            m = np.zeros((H, W), np.uint8)
            for r in current:
                m = np.maximum(m, grabcut_mask(f, r))
            out_masks.append(m)
    return out_boxes, out_masks, ("csrt" if trackers and trackers[0][0] == "csrt" else "template") + "+grabcut"


# ── SAM 2 backend ────────────────────────────────────────────────────────────
def track_sam2(frames, boxes, want_masks):
    import cv2
    import numpy as np
    import torch
    from sam2.build_sam import build_sam2_video_predictor

    H, W = frames[0].shape[:2]
    ckpt = sam2_checkpoint()
    predictor = build_sam2_video_predictor("configs/sam2.1/sam2.1_hiera_s.yaml", ckpt, device="cuda")
    with tempfile.TemporaryDirectory() as d:
        for i, f in enumerate(frames):  # SAM 2 reads a folder of JPEGs named by index
            cv2.imwrite(os.path.join(d, f"{i:05d}.jpg"), f, [cv2.IMWRITE_JPEG_QUALITY, 95])
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            state = predictor.init_state(video_path=d)
            for j, b in enumerate(boxes):
                x, y, w, h = to_px(b, W, H)
                predictor.add_new_points_or_box(state, frame_idx=0, obj_id=j + 1, box=np.array([x, y, x + w, y + h], dtype=np.float32))
            per_frame = {}
            for f_idx, obj_ids, logits in predictor.propagate_in_video(state):
                per_frame[f_idx] = [(logits[k] > 0.0).cpu().numpy().squeeze().astype("uint8") * 255 for k in range(len(obj_ids))]
    out_boxes, out_masks = [], []
    last = [to_px(b, W, H) for b in boxes]
    for i in range(len(frames)):
        ms = per_frame.get(i, [])
        bx = []
        for j in range(len(boxes)):
            m = ms[j] if j < len(ms) else None
            if m is not None and m.any():
                ys, xs = np.where(m > 0)
                last[j] = [int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)]
            bx.append(to_norm(last[j], W, H))
        out_boxes.append(bx)
        if want_masks:
            u = np.zeros((H, W), np.uint8)
            for m in ms:
                u = np.maximum(u, m)
            out_masks.append(u)
    return out_boxes, out_masks, "sam2.1-hiera-small"


# ── CLI ──────────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("info")
    t = sub.add_parser("track")
    t.add_argument("--video", required=True)
    t.add_argument("--start", type=float, required=True)
    t.add_argument("--end", type=float, required=True)
    t.add_argument("--fps", type=float, default=15)
    t.add_argument("--box", action="append", required=True, help="x,y,w,h fractions of the source frame")
    t.add_argument("--out", required=True)
    t.add_argument("--masks", action="store_true")
    t.add_argument("--backend", default="auto", choices=["auto", "sam2", "opencv"])
    a = ap.parse_args()

    if a.cmd == "info":
        print(json.dumps(probe()))
        return

    import cv2

    boxes = [[float(v) for v in b.split(",")] for b in a.box]
    frames, times, _ = read_frames(a.video, a.start, a.end, a.fps)
    caps = probe() if a.backend in ("auto", "sam2") else {"sam2": False}
    use_sam2 = a.backend == "sam2" or (a.backend == "auto" and caps.get("sam2"))
    if use_sam2:
        try:
            bxs, masks, backend = track_sam2(frames, boxes, a.masks)
        except Exception as e:  # GPU trouble: fall back, but say so
            log(f"sam2 failed, using opencv: {e}")
            bxs, masks, backend = track_opencv(frames, boxes, a.masks)
            backend += " (sam2 failed)"
    else:
        bxs, masks, backend = track_opencv(frames, boxes, a.masks)

    os.makedirs(a.out, exist_ok=True)
    H, W = frames[0].shape[:2]
    if a.masks:
        import numpy as np

        for i, m in enumerate(masks):
            rgba = np.dstack([np.full((H, W), 255, np.uint8)] * 3 + [m])
            cv2.imwrite(os.path.join(a.out, f"m_{i:05d}.png"), rgba)
    res = {"backend": backend, "fps": a.fps, "start": a.start, "work": [W, H], "frames": [{"t": t, "boxes": b} for t, b in zip(times, bxs)], "masks": len(masks) if a.masks else 0}
    with open(os.path.join(a.out, "track.json"), "w") as f:
        json.dump(res, f)
    print(json.dumps({"ok": True, "backend": backend, "frames": len(times)}))


if __name__ == "__main__":
    main()
