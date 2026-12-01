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
| **B** | "Find the moments" with Gemini: visual events and rough boxes, reviewed before applying | next |
| **C** | GPU vision pack (Python sidecar): tracked masks and icons, audio cue matching | needs a sample clip and the GPU install |
