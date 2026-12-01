# ARK VIDEO

A personal AI video studio. You find a reel, analyze its structure, write your own version in your brand voice, film it (or generate it), let Claude edit it, and publish. See `PLAN.md` for the roadmap and `docs/BUILD_PROMPT.md` for the full spec.

**Status:** Slices 1–3 are done: the shell, three-pane workspace, brands and voice check; the Swipe Analyzer; and Scripts with format transfer.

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

## Tests

`npm test` runs the unit tests for the stats line, cut picking and role ordering.

`scripts/make-test-reel.sh` builds a synthetic reel whose cut times are known.

`scripts/apply-fixture-labels.ts <swipe_id>` adds a realistic transcript and labels to that reel. Use it to test format transfer without Gemini or whisper.
