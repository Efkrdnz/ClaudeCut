# ARK VIDEO

A personal AI video studio. You find a reel, analyze its structure, write your own version in your brand voice, film it (or generate it), let Claude edit it, and publish. See `PLAN.md` for the roadmap and `docs/BUILD_PROMPT.md` for the full spec.

**Status:** Slice 1 (shell, three-pane workspace, brands, voice check) and Slice 2 (Swipe Analyzer) are done.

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

## Tests

`npm test` runs the unit tests for the stats line, cut picking and role ordering.

`scripts/make-test-reel.sh` builds a synthetic reel whose cut times are known.
