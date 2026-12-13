#!/usr/bin/env python3
"""
ARK vision pack: follow objects frame by frame and cut out their outlines.

  info                      -> JSON: which backends work here
  track --video F --start S --end E --fps N --out DIR [--plan P.json | --box x,y,w,h ...] [--masks] [--backend auto|sam2|opencv]
                            -> DIR/track.json (+ DIR/m_00000.png ... and e_00000.png ... when --masks)

The plan has `keys`: sightings from the vision model over the stretch (seconds from --start, boxes as
fractions of the source frame; an empty list = it is not on screen then). Every sighting re-locks the
tracker, and frames between a sighting and a "not there" check are only kept up to halfway, so the
effect stops when the object leaves. With `map` (the clip's framing: crop + per-frame affine into the
output frame), boxes and masks come out in output-frame space, with outline rings (e_*.png).
Masks are RGBA PNGs: white, alpha = union of the objects' masks.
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
    x, y, bw, bh = [float(v) for v in r]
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


def interp_box(a, b, k):
    return [a[q] + (b[q] - a[q]) * k for q in range(4)]


class Keys:
    """Detections (keyframes) from the vision model: per key a time and boxes; no box = not on screen."""

    def __init__(self, keys, times, fps):
        self.keys = sorted(keys, key=lambda k: k["t"])
        self.times = times
        self.fps = fps
        gaps = [b["t"] - a["t"] for a, b in zip(self.keys, self.keys[1:])]
        gaps.sort()
        self.hold = (gaps[len(gaps) // 2] / 2) if gaps else 0.25  # how long a sighting counts at the ends

    def frame_of(self, t):
        return min(range(len(self.times)), key=lambda i: abs(self.times[i] - t))

    def n_objects(self):
        return max([len(k["boxes"]) for k in self.keys] + [0])

    def bracket(self, t):
        prev = None
        nxt = None
        for k in self.keys:
            if k["t"] <= t + 1e-6:
                prev = k
            elif nxt is None:
                nxt = k
        return prev, nxt

    def present(self, j, t):
        prev, nxt = self.bracket(t)
        has = lambda k: k is not None and len(k["boxes"]) > j
        if prev is None:
            return has(nxt) and nxt["t"] - t <= self.hold
        if nxt is None:
            return has(prev) and t - prev["t"] <= self.hold
        if has(prev) and has(nxt):
            return True
        mid = (prev["t"] + nxt["t"]) / 2
        if has(prev):
            return t < mid
        if has(nxt):
            return t >= mid
        return False

    def guess(self, j, t):
        """Box j at t from the keys alone (linear between sightings)."""
        prev, nxt = self.bracket(t)
        pa = prev is not None and len(prev["boxes"]) > j
        na = nxt is not None and len(nxt["boxes"]) > j
        if pa and na:
            k = (t - prev["t"]) / max(1e-6, nxt["t"] - prev["t"])
            return interp_box(prev["boxes"][j], nxt["boxes"][j], k)
        if pa:
            return prev["boxes"][j]
        if na:
            return nxt["boxes"][j]
        return None


def track_opencv(frames, keys, want_masks):
    """Follow each object with CSRT, re-locked at every sighting; GrabCut cuts out its shape."""
    import numpy as np

    H, W = frames[0].shape[:2]
    n = keys.n_objects()
    key_at = {}
    for k in keys.keys:
        key_at.setdefault(keys.frame_of(k["t"]), k)
    import cv2

    trackers = [None] * n
    sizes = [None] * n  # with keys.fixed: the box keeps the size it was given (trackers' sizes drift)
    good = {}  # obj j -> (last good shape inside its box, box)
    last = [None] * n  # obj j -> its box on the previous frame
    kind = "csrt"
    out_boxes, out_masks = [], []
    for i, f in enumerate(frames):
        t = keys.times[i]
        k = key_at.get(i)
        cur = []
        for j in range(n):
            r = None
            if k is not None and len(k["boxes"]) > j:
                r = to_px(k["boxes"][j], W, H)
                sizes[j] = (r[2], r[3])
                tr = make_tracker()
                if tr is None:
                    tr = TemplateTracker(f, r)
                    kind = "template"
                else:
                    tr.init(f, tuple(r))
                trackers[j] = tr
            elif k is not None:
                trackers[j] = None  # a sighting says it's gone
            elif trackers[j] is not None:
                ok, rr = trackers[j].update(f)
                if ok:
                    r = [int(v) for v in rr]
                    if getattr(keys, "fixed", False) and sizes[j]:
                        w0, h0 = sizes[j]
                        r = [int(r[0] + r[2] / 2 - w0 / 2), int(r[1] + r[3] / 2 - h0 / 2), w0, h0]
                else:
                    trackers[j] = None
            if not keys.present(j, t):
                cur.append(None)
                continue
            g = keys.guess(j, t)
            prev, nxt = keys.bracket(t)
            between = prev is not None and nxt is not None and prev is not nxt and len(prev["boxes"]) > j and len(nxt["boxes"]) > j
            if r is None and not between and last[j] is not None:
                r = last[j]  # lost it after the last sighting: hold where it was last seen (not back at the sighting)
            elif g is not None and (between or r is None):
                gp = to_px(g, W, H)
                # between two sightings and drifted far from the line joining them? trust the sightings
                if r is None or abs((r[0] + r[2] / 2) - (gp[0] + gp[2] / 2)) > 1.5 * max(gp[2], 8) or abs((r[1] + r[3] / 2) - (gp[1] + gp[3] / 2)) > 1.5 * max(gp[3], 8):
                    r = gp
            cur.append(r)
            if r is not None:
                last[j] = r
        out_boxes.append(cur)
        if want_masks:
            m = np.zeros((H, W), np.uint8)
            for j, r in enumerate(cur):
                if r is None:
                    continue
                g = grabcut_mask(f, r)
                x, y, w, h = r
                area = float(np.count_nonzero(g[max(0, y) : y + h, max(0, x) : x + w])) / max(1, w * h)
                if area >= 0.15 and area < 0.98:
                    good[j] = (g[max(0, y) : y + h, max(0, x) : x + w].copy(), r)
                elif good.get(j) is not None:
                    # the cut-out failed here (dark on dark, motion blur): reuse the last good shape, moved and sized to the box
                    shape, _ = good[j]
                    g = np.zeros((H, W), np.uint8)
                    x0, y0 = max(0, x), max(0, y)
                    x1, y1 = min(W, x + w), min(H, y + h)
                    if x1 > x0 and y1 > y0:
                        g[y0:y1, x0:x1] = cv2.resize(shape, (w, h), interpolation=cv2.INTER_NEAREST)[y0 - y : y1 - y, x0 - x : x1 - x]
                m = np.maximum(m, g)
            out_masks.append(m)
    return out_boxes, out_masks, kind + "+grabcut"


# ── SAM 2 backend ────────────────────────────────────────────────────────────
SAM2_CHUNK = 120


def track_sam2(frames, keys, want_masks):
    """SAM 2 video segmentation, prompted with a box at every sighting; long stretches go in chunks."""
    import cv2
    import numpy as np
    import torch
    from sam2.build_sam import build_sam2_video_predictor

    H, W = frames[0].shape[:2]
    n = keys.n_objects()
    predictor = build_sam2_video_predictor("configs/sam2.1/sam2.1_hiera_s.yaml", sam2_checkpoint(), device="cuda")
    masks = [[None] * n for _ in frames]
    carry = {}  # obj j -> mask at the end of the previous chunk
    for c0 in range(0, len(frames), SAM2_CHUNK):
        c1 = min(len(frames), c0 + SAM2_CHUNK)
        prompts = 0
        with tempfile.TemporaryDirectory() as d:
            for i in range(c0, c1):  # SAM 2 reads a folder of JPEGs named by index
                cv2.imwrite(os.path.join(d, f"{i - c0:05d}.jpg"), frames[i], [cv2.IMWRITE_JPEG_QUALITY, 95])
            with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
                try:
                    state = predictor.init_state(video_path=d, offload_video_to_cpu=True)
                except TypeError:
                    state = predictor.init_state(video_path=d)
                for j, m in carry.items():
                    if m is not None and m.any() and keys.present(j, keys.times[c0]):
                        predictor.add_new_mask(state, frame_idx=0, obj_id=j + 1, mask=m > 0)
                        prompts += 1
                for k in keys.keys:
                    fi = keys.frame_of(k["t"])
                    if not (c0 <= fi < c1):
                        continue
                    for j, b in enumerate(k["boxes"][:n]):
                        x, y, w, h = to_px(b, W, H)
                        predictor.add_new_points_or_box(state, frame_idx=fi - c0, obj_id=j + 1, box=np.array([x, y, x + w, y + h], dtype=np.float32))
                        prompts += 1
                if prompts:
                    for f_idx, obj_ids, logits in predictor.propagate_in_video(state):
                        for q, oid in enumerate(obj_ids):
                            j = int(oid) - 1
                            if 0 <= j < n:
                                masks[c0 + f_idx][j] = (logits[q] > 0.0).cpu().numpy().squeeze().astype("uint8") * 255
                predictor.reset_state(state)
        carry = {j: masks[c1 - 1][j] for j in range(n)}
    out_boxes, out_masks = [], []
    for i in range(len(frames)):
        t = keys.times[i]
        bx = []
        u = np.zeros((H, W), np.uint8)
        for j in range(n):
            m = masks[i][j]
            if m is None or not m.any() or not keys.present(j, t):
                bx.append(None)
                continue
            ys, xs = np.where(m > 0)
            bx.append([int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)])
            u = np.maximum(u, m)
        out_boxes.append(bx)
        if want_masks:
            out_masks.append(u)
    return out_boxes, out_masks, "sam2.1-hiera-small"


# ── framing: source → output frame ───────────────────────────────────────────
class Framing:
    """Maps source work pixels to the output frame (crop / fit / position / scale / rotation of the clip)."""

    def __init__(self, spec, W, H):
        ow, oh = spec["out"]
        if ow >= oh:
            self.OW, self.OH = 640, max(2, int(round(640 * oh / ow)))
        else:
            self.OW, self.OH = max(2, int(round(640 * ow / oh))), 640
        self.W, self.H = W, H
        cx0, cy0, cx1, cy1 = spec["crop"]
        self.crop = (int(round(cx0 * W)), int(round(cy0 * H)), int(round(cx1 * W)), int(round(cy1 * H)))
        self.ms = spec["m"]  # per frame [a, b, tx, c, d, ty]: output fractions from source fractions

    def M(self, i):
        import numpy as np

        a, b, tx, c, d, ty = self.ms[min(i, len(self.ms) - 1)]
        return np.array([[self.OW * a / self.W, self.OW * b / self.H, self.OW * tx], [self.OH * c / self.W, self.OH * d / self.H, self.OH * ty]], dtype=np.float32)

    def mask(self, m, i):
        import cv2

        x0, y0, x1, y1 = self.crop
        mm = m.copy()
        mm[:y0, :] = 0
        mm[y1:, :] = 0
        mm[:, :x0] = 0
        mm[:, x1:] = 0
        return cv2.warpAffine(mm, self.M(i), (self.OW, self.OH), flags=cv2.INTER_LINEAR, borderValue=0)

    def box(self, r, i):
        """Source work px box → output fractions (clipped), or None when it's cropped away / off frame."""
        x0, y0, x1, y1 = self.crop
        bx0, by0 = max(x0, r[0]), max(y0, r[1])
        bx1, by1 = min(x1, r[0] + r[2]), min(y1, r[1] + r[3])
        if bx1 - bx0 < 1 or by1 - by0 < 1:
            return None
        M = self.M(i)
        pts = [(bx0, by0), (bx1, by0), (bx0, by1), (bx1, by1)]
        xs = [M[0][0] * x + M[0][1] * y + M[0][2] for x, y in pts]
        ys = [M[1][0] * x + M[1][1] * y + M[1][2] for x, y in pts]
        X0, Y0 = max(0.0, min(xs)), max(0.0, min(ys))
        X1, Y1 = min(float(self.OW), max(xs)), min(float(self.OH), max(ys))
        if X1 - X0 < 1 or Y1 - Y0 < 1:
            return None
        return [round(float(X0) / self.OW, 5), round(float(Y0) / self.OH, 5), round(float(X1 - X0) / self.OW, 5), round(float(Y1 - Y0) / self.OH, 5)]


def outline_of(m, n, prev):
    """The object's outline as n points (fractions of the frame), evenly spaced along it, clockwise, and
    started where the previous frame's outline was (so the points line up from frame to frame and can be
    interpolated). None when there's nothing."""
    import cv2
    import numpy as np

    H, W = m.shape[:2]
    cs, _ = cv2.findContours((m > 127).astype("uint8"), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cs:
        return None
    c = max(cs, key=cv2.contourArea)[:, 0, :].astype(np.float64)
    if len(c) < 3 or cv2.contourArea(c.astype(np.float32)) < 4:
        return None
    closed = np.vstack([c, c[:1]])
    d = np.r_[0.0, np.cumsum(np.hypot(*np.diff(closed, axis=0).T))]
    at = np.linspace(0.0, d[-1], n, endpoint=False)
    p = np.stack([np.interp(at, d, closed[:, 0]) / W, np.interp(at, d, closed[:, 1]) / H], 1)
    x, y = p[:, 0], p[:, 1]
    if np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y) < 0:  # same winding every frame
        p = p[::-1]
    if prev is None:
        k = int(np.argmin(p[:, 1]))  # start at the top
    else:
        k = int(np.argmin([np.sum((np.roll(p, -i, axis=0) - prev) ** 2) for i in range(n)]))
    return np.roll(p, -k, axis=0)


def smooth_outlines(polys):
    """1-2-1 over time (outlines from per-frame cut-outs shimmer a little)."""
    out = []
    for i, p in enumerate(polys):
        if p is None:
            out.append(None)
            continue
        a = polys[i - 1] if i > 0 and polys[i - 1] is not None else p
        b = polys[i + 1] if i + 1 < len(polys) and polys[i + 1] is not None else p
        out.append((a + 2 * p + b) / 4)
    return out


def edge_of(m, width):
    """A ring just outside the shape: its outline."""
    import cv2

    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * width + 1, 2 * width + 1))
    soft = cv2.GaussianBlur(m, (3, 3), 0)
    ring = cv2.subtract(cv2.dilate(soft, k), cv2.erode(soft, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))))
    return ring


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
    t.add_argument("--box", action="append", help="x,y,w,h fractions of the source frame at --start (followed to the end)")
    t.add_argument("--plan", help="JSON: keys (sightings over time, source fractions; [] = not there) and map (framing into the output)")
    t.add_argument("--out", required=True)
    t.add_argument("--masks", action="store_true")
    t.add_argument("--backend", default="auto", choices=["auto", "sam2", "opencv"])
    a = ap.parse_args()

    if a.cmd == "info":
        print(json.dumps(probe()))
        return

    import cv2

    plan = {}
    if a.plan:
        with open(a.plan) as f:
            plan = json.load(f)
    frames, times, _ = read_frames(a.video, a.start, a.end, a.fps)
    reverse = bool(plan.get("reverse"))
    if reverse:
        # track backwards in time: the same tracker on the frames in reverse (times mirrored), flipped back at the end
        span = times[-1]
        frames = frames[::-1]
        times = [round(span - t, 4) for t in times[::-1]]
        plan["keys"] = [{"t": round(span - k["t"], 4), "boxes": k["boxes"]} for k in plan.get("keys", [])]
    if plan.get("keys"):
        keys = Keys(plan["keys"], times, a.fps)
        if len(plan["keys"]) == 1:
            keys.hold = 1e9  # one sighting: follow it to the end
        keys.fixed = bool(plan.get("fixed"))
    else:  # one sighting at the start, followed to the end (older callers)
        boxes = [[float(v) for v in b.split(",")] for b in (a.box or [])]
        keys = Keys([{"t": 0.0, "boxes": boxes}], times, a.fps)
        keys.hold = 1e9
    outline = int(plan.get("outline") or 0)  # rotoscoping: the outline as this many points per frame
    caps = probe() if a.backend in ("auto", "sam2") else {"sam2": False}
    use_sam2 = a.backend == "sam2" or (a.backend == "auto" and caps.get("sam2"))
    if use_sam2:
        try:
            bxs, masks, backend = track_sam2(frames, keys, a.masks or outline)
        except Exception as e:  # GPU trouble: fall back, but say so
            log(f"sam2 failed, using opencv: {e}")
            bxs, masks, backend = track_opencv(frames, keys, a.masks or outline)
            backend += " (sam2 failed)"
    else:
        bxs, masks, backend = track_opencv(frames, keys, a.masks or outline)

    if reverse:
        frames = frames[::-1]
        bxs = bxs[::-1]
        masks = masks[::-1] if masks else masks
        times = [round(span - t, 4) for t in times[::-1]]
    os.makedirs(a.out, exist_ok=True)
    H, W = frames[0].shape[:2]
    fr = Framing(plan["map"], W, H) if plan.get("map") else None
    out_frames = []
    for i, (t, bx) in enumerate(zip(times, bxs)):
        if fr:
            ob = [fr.box(r, i) for r in bx if r is not None]
            out_frames.append({"t": t, "boxes": [b for b in ob if b]})
        else:
            out_frames.append({"t": t, "boxes": [to_norm(r, W, H) for r in bx if r is not None]})
    if outline and masks:
        polys, prev = [], None
        for m in masks:
            p = outline_of(m, outline, prev)
            polys.append(p)
            if p is not None:
                prev = p
        for f, p in zip(out_frames, smooth_outlines(polys)):
            if p is not None:
                f["poly"] = [[round(float(x), 5), round(float(y), 5)] for x, y in p]
    edges = False
    if a.masks:
        import numpy as np

        for i, m in enumerate(masks):
            mm = fr.mask(m, i) if fr else m
            h, w = mm.shape[:2]
            white = np.full((h, w), 255, np.uint8)
            cv2.imwrite(os.path.join(a.out, f"m_{i:05d}.png"), np.dstack([white] * 3 + [mm]))
            if fr:
                e = edge_of(mm, max(2, int(round(min(w, h) * 0.008))))
                cv2.imwrite(os.path.join(a.out, f"e_{i:05d}.png"), np.dstack([white] * 3 + [e]))
                edges = True
    res = {
        "backend": backend,
        "fps": a.fps,
        "start": a.start,
        "work": [W, H],
        "space": "out" if fr else "src",
        "frames": out_frames,
        "masks": len(masks) if a.masks else 0,
        "edges": edges,
    }
    tmp = os.path.join(a.out, "track.json.part")
    with open(tmp, "w") as f:
        json.dump(res, f)
    os.replace(tmp, os.path.join(a.out, "track.json"))  # never leave a half-written result behind
    print(json.dumps({"ok": True, "backend": backend, "frames": len(times)}))


if __name__ == "__main__":
    main()
