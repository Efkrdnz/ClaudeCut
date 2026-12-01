# AI edit commands: plan

Goal: type what you want ("every time he says 'look at those obsidian towers', make the towers blink red twice") and ARK does it, as one reviewable, undoable edit.

Every command breaks into three parts:

1. **Intent (Claude).** The request becomes a structured plan: trigger(s) → target → action(s).
2. **Perception.** Finds *when* the trigger happens and *where* the target is.
   - Phase A: spoken phrases (word timestamps), markers you drop, explicit times, and regions you draw.
   - Phase B: Gemini video understanding. It finds visual events ("melon block broken", "item picked up") with rough times and boxes.
   - Phase C: a local GPU vision pack. Grounding DINO + SAM 2 give object masks that follow the camera; audio-event matching gives frame-accurate cues (e.g. Minecraft's pickup "pop").
3. **Effects engine.** A new **X1 Effects** lane renders the result, identically in the preview and in the export:
   - stickers/icons with pop or float-up and a "+1" label;
   - text pop-ups;
   - counters that step up at each occurrence;
   - flash, blink and tint, on the whole frame or a region;
   - punch zoom and camera shake;
   - SFX on the A3 lane.

**The review step.** Before applying, ARK lists the occurrences it found: time, matched words, and a click to preview each. You untick wrong ones, draw a region if needed, then Apply. Everything lands as one undo step and is logged in Claude's decisions.

## Phases

| Phase | What works | Status |
|---|---|---|
| **A** | Command bar, effects engine (preview and export), phrase, marker and time triggers, drawn regions, review | ✅ done |
| **B** | "Find the moments" with Gemini: visual events, frame refinement, sound snapping, object boxes tracked over the effect window | ✅ built (tested with scripted vision; real Gemini to be checked on your footage) |
| **C** | Vision pack (Python sidecar): frame-by-frame following + outline masks; Lite = OpenCV (tested), Full = SAM 2.1 on NVIDIA (written, untested here) | ✅ built |

## Phase B: how it works

- **Visual triggers.** Claude writes a precise event description. Then:
  1. Gemini watches the main picture (5 fps for clips up to 60 s, 2 fps up to 5 min, 1 fps beyond) and lists every hit.
  2. Each hit is refined to the exact frame by checking 7 frames ¼ s apart.
  3. When the event has a sound (pickup pop, hit, break), it snaps to the nearest audio onset.
- **Targets.** Claude names the object. Gemini detects its boxes every 0.2 s across each effect's window. Boxes keep their identity across frames (nearest-centre matching), and effects follow them:
  - blinks render as moving colour layers;
  - stickers anchor above the object;
  - zoom centres on it.
- **Review.** Each moment shows a thumbnail with the boxes found and Gemini's confidence. A drawn box is only needed where nothing was found.
- **Caches.** Event search per file and wording (`<file>.vision.json`), and frames (`cache/frames`).
- **Testing without Gemini.** `ARK_FAKE_VISION=<spec.json>` returns scripted events and boxes. See `src/server/vision/index.ts`.

## Phase C: the vision pack

**What it does.** `vision-pack/ark_vision.py` is started per request by the server (`src/server/vision/pack.ts`):
- **Input:** a source video, a time window, and seed boxes (Gemini's, in source-frame fractions).
- **Output:** per-frame boxes at 15 fps, plus RGBA outline masks when a flash targets the object.

**Backends.** Chosen automatically; SAM 2 falls back to Lite if the GPU path fails.
- **Lite:** OpenCV CSRT tracker (template-matching fallback), plus GrabCut on a crop around each box.
- **Full:** the SAM 2.1 hiera-small video predictor on CUDA, seeded with the same boxes.

**Install** (Add Connection → AI vision): `uv` creates `<data>/vision-pack/venv`.
- **Lite:** OpenCV.
- **Full:** also CUDA PyTorch (cu124), SAM 2 from its source zip (`SAM2_BUILD_CUDA=0`, so no Git or compiler is needed), and the checkpoint from `dl.fbaipublicfiles.com`.

**Coordinates.** Source boxes and masks go through the same cover-crop and punch-in as the video (`srcToOut`). The same detections work in 16:9 and 9:16 timelines.

**Rendering.**
- Export: the mask sequence is scaled and cropped like the video, tinted with `colorchannelmixer`, and overlaid on the blink schedule.
- Preview: the canvas uses `destination-in` compositing with the same frames.

**Tested in the build container (CPU only, no model downloads):**
- the Lite install through the app;
- tracking of a panning scene (within ~2–6 px at 1920 wide);
- outline masks;
- export and preview.

The SAM 2 path follows Meta's published video-predictor API, but has only been written, not run here.
