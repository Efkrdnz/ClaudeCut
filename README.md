# ARK VIDEO

A personal AI video studio. You find a reel, analyze its structure, write your own version in your brand voice, film it (or generate it), let Claude edit it, and publish. See `PLAN.md` for the roadmap and `docs/BUILD_PROMPT.md` for the full spec.

**Status:** Slices 1–5 are done: the shell, three-pane workspace, brands and voice check; the Swipe Analyzer; Scripts with format transfer; the teleprompter and recorder; and the timeline editor with AutoCut and export. Hardware checks for your PC are in `docs/WINDOWS_CHECKLIST.md`.

## Setup on Windows

1. **Node.js 22 or newer.**
2. **Claude Code**, logged in with your Claude subscription. In a terminal, run `claude` once and sign in. The app calls `claude -p` in headless mode for voice checks and, later, for scripts and edits. No API key is needed.
3. **Gemini API key.** Copy `.env.example` to `.env` and set `GEMINI_API_KEY`. Gemini watches the reel and labels each shot's type and role.
4. **Local transcription on your GPU** (recommended):
   - Download the whisper.cpp Windows **cuBLAS** release zip, which includes `whisper-cli.exe`.
   - Download a model, for example `ggml-small.en.bin` or `ggml-medium.bin`.
   - Set `WHISPER_CPP_PATH` and `WHISPER_MODEL_PATH` in `.env`.
   - Without whisper.cpp, Gemini transcribes instead, with approximate word timings.
5. Install and run:

```bash
npm install
```

```bash
npm run dev:electron
```

Or run it in the browser with hot reload, with the server on :5178 and the UI on http://localhost:5173:

```bash
npm run dev
```

To build a Windows installer into `release/`:

```bash
npm run dist:win
```

App data, which includes the database, the swipe cache and `bin/yt-dlp.exe`, lives in `%APPDATA%\ark-video`. In Electron it is the app's userData folder. A `.env` placed there is read as well.

## How the Swipe Analyzer works

Paste a URL or drop a video. The pipeline then runs these steps:
1. Download the reel with yt-dlp, which is fetched on first use.
2. Read the file's details with ffprobe.
3. Score every frame for scene changes with ffmpeg. A frame counts as a cut when it is a local peak that clears a hard threshold or stands well above the local median.
4. Extract a keyframe for each shot.
5. Transcribe with word timings, using whisper.cpp or Gemini.
6. Label each shot's type and role with Gemini, using the whole video. If Gemini is not set up, Claude labels from the transcript only, and if neither is available a position-based guess is used.
7. Compute the stats line in code.

Downloaded reels are kept for analysis only.

## Scripts and format transfer (Slice 3)

- **Adapt to my topic** is available on a swipe, or from a script's **More** menu.
  - The **shot structure is fixed by code**: shot count, durations, Hook/Setup/Payoff/CTA order, and slot types (camera, screen recording, b-roll, text card). Claude, running on your subscription, writes only the spoken lines, the on-screen text and the visual direction, in the brand's voice.
  - Each shot's **word budget** is what the original said in that shot. Silent shots stay silent. Without a transcript the budget falls back to duration × 2.6 words a second.
  - The answer is checked to have exactly one segment per shot, and is retried once if not.
- **The editor** has these parts:
  - The title with its type badge.
  - **Prompt**: shows the generation prompt and a hand-off prompt for Claude, HeyGen or an editor.
  - **Film This Reel**: creates a session named after the script, plus its Main timeline.
  - Tags and quick tags, Save For Later, Folder, Video Type and WPM.
  - **Hook Bank**: holds your saved hooks, Claude's alternative hooks and the hooks from your swipes. Hooks are inserted at the cursor.
  - Live word count, read time and section count. **Match pace** sets WPM to the swipe's speaking rate.
  - A shot plan showing each shot's word count against its budget.
  - The swipe reference card.
- **Check Against Voice** works on any script, from its **More** menu.

## Studio: teleprompter and recorder (Slice 4)

**How to film**
1. In the **Film Queue**, press **Film** on a session. The **Studio** opens with that session selected.
2. Press **Prompter** to open the prompter window (or show it as a pane).
3. Press **Record**. The prompter counts down and scrolls.
4. Each shot the prompter reaches is saved as a marker on the take. AutoCut will use these markers.

**Multiview**
- Layouts: 1, 2, 4, or one large camera with a strip.
- Each camera tile has a source, Auto chart (white balance and exposure from a grey card), a look preset and a colour profile.
- 9:16 guides show the vertical crop.
- Buttons: Preview, Prompter, Slate (flash and beep sync point).
- A preflight badge reports problems ("2 To Fix Before You Film, 1 To Check").
- Setup presets: "Last setup" is saved automatically, and you can save others under a name.

**Recording**
- Every camera records an ISO file, with the mic as synced scratch audio.
- Recording uses MediaRecorder and streams 1-second chunks to disk. Chunks are written strictly in order, so a crash loses about one second.
- Then each camera gets an edit-ready MP4 (H.264 30p, AAC 48 kHz) with time-of-day timecode. It is encoded on the GPU with NVENC, QSV or AMF when available.
- The raw file is never modified, and any take can be re-processed.

**Mixer**
- A MIC 1 meter with peak hold and clip warning, plus mute and headphone Listen.
- Controls: low cut, noise reduction, EQ preset, limiter with ceiling, and "Enhance new takes (studio sound)" with a strength setting.
- These settings become the ffmpeg chain applied to each take: `highpass`, `afftdn`, EQ, `acompressor`, `deesser`, `loudnorm` and `alimiter`. The exact chain is shown under the mixer.

**Teleprompter**
- Scroll speed follows each shot's own word count at the script's WPM. Silent shots hold for their length.
- The current shot is highlighted, with "next: screen recording 3.2 s" shown above.
- Mirror mode, and a separate window for a prompter monitor.
- Keys: Space/B play or pause, ↑↓ speed, ←→ or PageUp/PageDown (foot pedals) previous/next shot, Home restart, M mirror, F full screen.

## Timeline and AutoCut (Slice 5)

**Editor**
- Lanes: G1 Graphics, T2 Titles, T1 Captions, V2 B-roll, V1 Camera, A1 Voice, A2 Music, A3 SFX. Each lane can be hidden or muted, and locked.
- A 9:16 canvas preview draws what the export renders.
- Tools: select/move/trim, razor, ripple, slip, hand, zoom and text, with snapping.
- Unlimited undo and autosave.
- An inspector for the selected clip, a media bin (import, then add at the playhead), and a list of Claude's decisions.
- **Make Reel / Live / PiP** tabs: Live records another take without leaving the editor; PiP puts the face cam over b-roll.

**AutoCut**
1. Each take is transcribed: whisper.cpp first, then Gemini, then (as a fallback) the prompter's shot markers.
2. Every delivery of every script line is found and scored, retakes included.
3. Claude picks a take per line (on a near-tie, the latest), plus cameras, punch-ins, b-roll from your media, titles, badges, SFX and music, and explains each choice.
4. Code then cuts fillers and long pauses and lays everything out: linked picture and voice, word-timed captions, titles, b-roll or a labelled placeholder showing what to capture, SFX at cuts, and music ducked under the voice.

The result arrives as one undo step.

**Export**
- ffmpeg renders H.264 1080×1920 30p, encoded on the GPU when available.
- Captions and titles are burned in through libass, using the bundled Inter font.
- Music is ducked with a sidechain compressor.
- Loudness is normalised to −14 LUFS in two passes.
- A `.srt` sidecar is written, and a "Last export" chip shows the result.

## Tests

`npm test` runs the unit tests: stats, cut picking, scripts, the audio chain, EDL operations, captions, alignment and assembly.

`scripts/make-test-reel.sh` builds a synthetic reel whose cut times are known.

`scripts/apply-fixture-labels.ts <swipe_id>` adds a realistic transcript and labels to that reel. Use it to test format transfer without Gemini or whisper.
