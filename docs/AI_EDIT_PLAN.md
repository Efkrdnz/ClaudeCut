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
| **C** | GPU vision pack (Python sidecar): tracked masks and icons, audio cue matching | needs a sample clip and the GPU install |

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
