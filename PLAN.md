# ARK VIDEO — Build Plan

A local, Windows-first desktop studio where Claude does the directing and editing.
The pipeline is **Swipe → Analyze → Script → Film / HeyGen → AutoCut → Deliver**.
The spec is `docs/BUILD_PROMPT.md`. The reference screenshots are in `docs/refs/`.

---

## 1. What the reference screenshots tell us

| Ref | Details to copy exactly |
|---|---|
| **01 Swipe analyzer** | The 9:16 player sits on the left. Stats run on one line as `42 s · 21 shots · 1.99 s a shot · 28.7 cuts a minute · 2.6 words a second`. Under it is `Shot 4 of 21: talking head, setup, 0.6 s`. The **phase bar** is drawn proportional to time and coloured by role (Hook orange, Setup blue, Payoff green, CTA red), with thin dark ticks at each cut. A lighter shade marks the selected shot, and a pointer cursor appears over the bar. Below it sit two equal buttons, `Previous Shot` and `Next Shot`, then a legend. At the top right is an underlined `Open Original`, and the header reads `Swipe Reference @creator`. |
| **02/06 Script editor + library** | The `IG REEL` badge is red. Below the title sit two buttons, `Prompt` (gold) and `··· More`. Under them is the full-width brushed-gold **Film This Reel** button, with a helper line beneath it. Tag chips have a gold outline and an `×`. The `Add a tag` input has an `Add` button, followed by the quick tags `+music +talking head +b-roll +batch`. Next come `Save For Later`, the Folder select, then Video Type, WPM and Hook Bank. Finally there are stat pills: `66 words`, `0:22 read time at 184 wpm`, `0 sections`. In the library, each row shows a thumbnail, a rank number, `title (kit xxxx)`, and stats in the form `43K c · 12K l · 861K v`. Each row also has a bookmark and a `…` menu, and the selected row gets a gold outline. Each pane header has a gold label chip (`Right`) and a module select (`Studio`). |
| **03 Timeline** | The timelines list shows the name, the date, the duration in mono, a red `REC` chip and `…`. It has a search box, a `Newest` sort and a gold `+`. The top switcher reads `Video / 📷 / GFX` and shows a timecode. The tabs are `Make Reel`, `● Live`, `PiP` and a fit icon. Above the preview is a `Last export` chip. The transport runs `[ ⏮ ◀ ▶ ▶ ⏭ ]` and is followed by `RAM`, loop, a safe-area toggle and fullscreen. The tool row contains select, track-select, ripple, roll, slip, razor, crop, transform, hand, zoom and text. The format readout is `1080x1920 · 30p`, and there is a `+ Add Lane` button. Each lane header has an ID, a name, an eye toggle and a lock. Clips are rounded and colour-coded by lane (G1 orange, T1 purple, V2 thumbnails, and so on). |
| **04 Multiview + mixer** | There is a vertical icon rail with Export, Editor, Inspector, Effects, Background, Style, AI Tools and Preview. Multiview has a gold `Cameras` tab and five layout buttons. The camera tile has a red border while armed and shows the label `1 - CAM 1`. Below the tile are a source select, a gold `Auto chart`, a look preset, a colour profile, a gear and an ×. A dashed tile reads `+ Add camera`. Then come Preview, Prompter and Slate, and a red preflight pill. A Setup select comes next, with Load and `…`. A large timecode sits at the top right. The Mixer is a vertical strip holding the MIC meter, Mute, Low cut, Noise, EQ, Limiter and Ceiling. |
| **05 Brands** | In the top bar the brand button shows a logo, the name and a caret, all inside a gold outline. The dropdown starts with `All · All brands / none · No brand filter`, then a workspace group heading, then each brand row with its logo, name and slug on the right. The active brand row has a gold left bar. The footer holds `Manage Brands` and `Add Connection`. Beside the brand button are the project button (folder icon) and the token meter `0% 345 / 400k`. The sidebar items each have an icon, with the group label (`Edit`, `Design`) right-aligned on the first item of the group. |

`07_layout_wireframe_concept.png` was not among the uploads. Everything else is enough to lay out the whole app.

> The ARK VIDEO name and the brand names in the screenshots belong to the original creator. We will build the same *layout and flow*, but we will seed **your own** brands and app name. If you want to keep "ARK VIDEO" as the working title, it is a single constant.

---

## 2. Stack — kept as specified, with three deliberate changes

| Area | Choice | Note |
|---|---|---|
| Shell | **Electron + electron-vite + React 18 + TypeScript + Tailwind** | electron-vite gives main, preload and renderer one build and hot reload. |
| Backend | **Fastify inside the main process**, bound to `127.0.0.1` on a random port, with a per-launch bearer token | The renderer talks to it over HTTP, and later the Claude tool-use loop can call the same routes. Electron IPC is used only for native things: file dialogs, the camera list and the keychain. |
| DB | **better-sqlite3** + **Drizzle** (typed schema, migrations) | `electron-builder install-app-deps` rebuilds it for the Electron ABI on Windows. |
| State/UI | Zustand, TanStack Query, Radix primitives (dropdown, dialog, tooltip), lucide icons | |
| Media | **ffmpeg-static / ffprobe-static** | Covers cuts, keyframes, proxies, waveforms, renders and loudnorm. |
| ⚠ Cut detection | **ffmpeg `scdet` / `select='gt(scene,T)'`**, *not* PySceneDetect | This removes the Python dependency on Windows. There is an adaptive threshold plus a minimum shot length of 0.25 s, and it is tunable per swipe. |
| ⚠ Transcription | **whisper.cpp** (prebuilt Windows exe, ggml `base.en`/`small` model, word timestamps) by default. The **OpenAI Whisper API** can be switched on in Settings. | faster-whisper needs Python and CUDA wheels, which is fragile to ship. whisper.cpp is a single exe. |
| ⚠ Downloader | **yt-dlp.exe**, fetched on first use into `%APPDATA%/ark-video/bin` | It is not bundled because it updates often. It is used for analysis only, and the downloaded files stay in a `swipes/` cache. |
| AI | `@anthropic-ai/sdk`. **Opus** handles format-transfer, autocut-director and voice-check. **Sonnet** handles per-shot vision classification, because it is cheap and parallel. | Every call goes through one `claude.ts` wrapper. The wrapper validates JSON against a Zod/JSON schema, retries once, logs `usage` into the token meter, and supports prompt caching for brand voice and swipe JSON. |
| Secrets | `.env` for development. In production, keys are stored through Electron **safeStorage** (DPAPI on Windows). Platform OAuth tokens are encrypted the same way. | |
| Packaging | electron-builder → NSIS installer | |

**Token meter:** the Anthropic API exposes per-call `usage` but no account budget. So the app sums `input + output` tokens locally for each period and shows them against a budget you set (default 400k), giving `0% 345 / 400k`.

---

### Update after your answers (good GPU, Claude subscription, Gemini key)

- **Claude has no API key, so the app uses your subscription through Claude Code.** The app runs `claude -p --output-format json --json-schema … --tools ""`, and the answer comes back already validated in `structured_output`. Usage is read from the CLI's JSON and feeds the token meter. If you ever add `ANTHROPIC_API_KEY`, the same wrapper switches to the API.
- **Gemini handles video understanding.** It uploads the whole reel once and labels every detected shot (type, role, on-screen text, notes) in a single call. This works better than sending a keyframe per shot. It is also the fallback transcriber.
- **GPU:** whisper.cpp's CUDA build is used for transcripts. In Slice 5 the export will use NVENC when your ffmpeg has it (you can override with `FFMPEG_PATH`).
- **SQLite:** this now uses Node's built-in `node:sqlite` instead of better-sqlite3. That means no native module to rebuild for Electron on Windows.
- **Still open:** which platforms you have API access for (Slice 7), and your real brands. The app currently starts with 3 demo brands, which you can edit in the Brand pane.

## 3. Repository layout

```
ClaudeCut/
├─ docs/                       BUILD_PROMPT.md, refs/, decisions.md
├─ prompts/                    shot-classifier.md, format-transfer.md, voice-check.md, autocut-director.md
├─ schemas/                    edl.json, shot.json, script-segments.json, voice-check.json
├─ src/
│  ├─ main/                    Electron main
│  │  ├─ index.ts              window, safeStorage, app paths
│  │  ├─ server/               Fastify: routes/{brands,projects,swipes,scripts,timelines,assets,usage,publish}.ts
│  │  ├─ db/                   drizzle schema.ts, migrations/, seed.ts
│  │  ├─ media/                ffmpeg.ts, probe.ts, scenes.ts, keyframes.ts, waveform.ts, proxy.ts, render.ts
│  │  ├─ ai/                   claude.ts (wrapper+usage), classify.ts, formatTransfer.ts, voiceCheck.ts, autocut.ts
│  │  ├─ transcribe/           whispercpp.ts, openaiWhisper.ts
│  │  ├─ ingest/               ytdlp.ts, intakeWatcher.ts
│  │  ├─ integrations/         heygen.ts, platforms/{instagram,tiktok,youtube,facebook}.ts
│  │  └─ jobs/                 queue.ts (progress over SSE to renderer)
│  ├─ preload/                 typed bridge (dialogs, devices, keychain)
│  ├─ renderer/
│  │  ├─ app/                  TopBar, Sidebar, PaneWorkspace, Pane, ModuleRegistry
│  │  ├─ modules/              scripts/, swipe/, timeline/, studio/ (multiview, mixer), teleprompter/,
│  │  │                        library/, brand/, deliver/, avatar/, thumbnail/, viral/, whiteboard/, intake/
│  │  ├─ ui/                   GoldButton, Chip, Select, StatPill, PhaseBar, IconRail, Badge …
│  │  ├─ edl/                  model.ts, ops.ts (pure, undoable), history.ts, preview/ (canvas compositor)
│  │  └─ styles/               tokens.css, tailwind.config (charcoal/gold tokens, brushed-gold texture)
│  └─ shared/                  types.ts (Shot, Swipe, Script, EDL …), zod schemas shared main↔renderer
├─ resources/                  icons, whisper model download manifest, brushed-gold.png
└─ tests/                      vitest (edl ops, stats math, schema), playwright (UI smoke + screenshots)
```

---

## 4. Core data shapes

The tables match §5 of the spec. These are the shapes that matter:

```ts
Shot      { index, start, end, duration, type: 'talking_head'|'screen_recording'|'broll'|'text_card'|'product'|'other',
            role: 'hook'|'setup'|'payoff'|'cta', words: string, onscreen_text, notes, keyframe }
SwipeStats{ duration, shots, avgShot, cutsPerMin, wordsPerSec }   // computed, never asked of the model
EDL       { version, fps:30, width:1080, height:1920, duration,
            lanes: [{ id:'G1'|'T2'|'T1'|'V2'|'V1'|'A1'|'A2'|'A3', kind, muted, locked }],
            clips: [{ id, lane, assetId?, in, out, start, text?, style?, effects?: [], gain?, duck? }],
            markers: [], decisions: [{ id, by:'claude'|'user', summary, clipIds }] }
```

Every edit, whether you make it or Claude does, is a pure `op` applied to the EDL and pushed onto an undo stack. A Claude edit is one grouped op with a matching `decisions[]` entry, which drives the "Claude's decisions" panel. Original media files are never written to.

---

## 5. Slices, in build order, with acceptance checks

Each slice is committed and pushed separately, and comes with screenshots. I stop after **Slice 2** so you can review.

**Slice 1 — Shell, panes and brands** ✅ done
- Style tokens, the brushed-gold button, and the top bar with the brand dropdown, project dropdown and token meter.
- The collapsible sidebar with all of the §1 groups.
- The 3-pane workspace, where each pane's module is chosen independently and the layout is stored per project.
- Brand CRUD, plus the voice editor with **Check Against Voice** and Show/Open Brand.
- ✅ Done when: switching brands filters the lists, the pane layout survives a restart, and voice-check returns a score and rewrites.

**Slice 2 — Swipe Analyzer** ✅ done
- The URL or file input feeds a job pipeline: yt-dlp → ffprobe → scdet → keyframes → whisper.cpp → Sonnet classification for each shot, in parallel.
- Stats are computed exactly. The analyzer card is pixel-matched to ref 01.
- The phase bar handles click-to-seek and arrow-key shot stepping.
- Swipes are saved to the library with folder, tags, bookmark and kit id.
- ✅ Done when: a local test reel produces the stats line, a coloured bar and correct seeking. The UI screenshot sits next to ref 01.

**Slice 3 — Scripts and format transfer** ✅ done
- The library list (ref 06) and the editor (ref 02), with the Hook Bank and the live word, read-time and section counts.
- **Adapt to my topic** returns the script plus a shot list that has the same shot count, durations, role proportions and slot types, with word budgets of about duration × the swipe's own words per second.

**Slice 4 — Teleprompter and recorder** ✅ done (hardware checks: `docs/WINDOWS_CHECKLIST.md`)
- A mirrored, shot-aware prompter that supports keys and a foot pedal.
- Multiview in 1/2/4-up, using `getUserMedia` (the ATEM shows up as a UVC source).
- One `MediaRecorder` ISO per camera, remuxed to MP4 by ffmpeg, plus timecode.
- Preflight checks, and a mixer built on Web Audio for monitoring. The same settings are written as an ffmpeg chain (`highpass, afftdn, equalizer, alimiter, loudnorm`) that is applied to new takes.
- Setup presets, and the Film Queue that turns a script into a session and its Main timeline.

**Slice 5 — Timeline and AutoCut** ✅ done
- The lane editor from ref 03 with all its tools, waveforms (from ffmpeg `showwavespic` / peaks JSON), proxies, and a canvas preview compositor.
- **AutoCut** works in deterministic stages:
  1. Silence and filler detection, plus retake grouping by transcript similarity. This step is local.
  2. Opus receives the compact transcript, shot list and assets, and returns an EDL that is validated against the schema.
  3. Local post-processing adds word-highlight captions, SFX at cuts, music ducking and −14 LUFS loudness.
- Export as an ffmpeg filtergraph to H.264 1080x1920 MP4 plus `.srt`.
- PiP and Live modes.

**Slice 6 — HeyGen.** ✅ done. Adds a Film myself / HeyGen toggle and an avatar and voice picker. The script is sent, the job is polled, and the finished clip lands on V1, after which AutoCut runs.

**Slice 7 — Deliver.** ✅ done.
- Per-brand OAuth connections, plus caption, hashtags and a cover-frame picker.
- Schedule or **Publish now**, always behind a confirmation dialog, with a post log.

**Editor mode (done).** An Editor / Studio switch, "New edit from video" (import or drop, format from the video's shape), and talk-to-cut clean-up (dead air, fillers, speech-only, captions), previewed and applied as one undo step.

**Slice 8 — Extras.** Thumbnail and Templates, Viral Studio ranking, Whiteboard, and the Intake folder watcher.

---

## 6. Risks and how they are handled

1. **Platform publishing access is the biggest external risk.**
   - **Instagram** needs a Business or Creator account linked to a FB Page, a Meta app, and app review for `instagram_content_publish`.
   - **TikTok** needs Content Posting API approval. Until the app is audited, posts are private-only.
   - **YouTube** Data API is straightforward, but the quota is 1,600 units per upload.
   - **Plan:** build YouTube first and keep the others behind an adapter interface. For any platform without approval, fall back to "export + copy caption + open the upload page".
2. **Building on Linux, running on Windows.** I'm building in a Linux cloud container. Everything except DirectShow device names and the NSIS installer can be built and screenshotted here, using Playwright against the renderer and Electron under xvfb. Camera, ATEM and foot-pedal behaviour has to be checked on your PC. I'll list the exact manual checks for each slice.
3. **Preview performance with 8 lanes.** The preview uses proxies (540x960 H.264, all-intra) and canvas compositing. If that turns out to be too slow, the fallback is to render only the visible lanes and pre-render captions to an overlay.
4. **Model JSON reliability.** All four prompts use strict schemas, either through tool-use / structured output or through Zod validation with one repair retry. Stats and timings are always computed in code and never trusted from the model.
5. **Whisper accuracy for retakes.** The `small` model is the default. You can choose `medium` if the GPU or CPU allows.
6. **Third-party reels.** They are kept in a local cache for analysis only. Nothing downloaded can be put on a timeline that gets published. This is enforced by `asset.kind = 'swipe_ref'`.

---

## 7. Decisions I need from you (blocking)

1. **Platforms:** which of IG, TikTok, YouTube and FB do you already have developer apps or API approval for? This only blocks Slice 7.
2. **Transcription:** whisper.cpp running locally (free, offline) or the OpenAI Whisper API (faster, needs a key)? The default is local.
3. **Brands to seed:** your real brand names, slugs and logos, or neutral demo brands for now?
4. **GPU:** NVIDIA or not? This decides whether ffmpeg uses NVENC for export and whether whisper.cpp uses CUDA.
