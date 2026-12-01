# BUILD PROMPT — "ARK VIDEO": a personal AI Director / Video Studio (CapCut/Premiere replacement driven by Claude)

> Paste this whole file into Claude Code from inside `D:\ai temp`. Reference screenshots are in `./refs/` (numbered 01–07). Read them first; they are the visual spec.

## 0. What this video showed (source analysis)

A 59-second creator video (vertical 720x1280, handheld phone shot of a curved monitor) where the creator says, in essence:

- Most people use Claude with CapCut or Premiere. He instead **built his own CapCut-style editor** ("ARK VIDEO").
- He can **take any reel from the internet and analyze it**: exact cut structure, every single cut, shot types, pacing.
- That analysis becomes a **format** he can turn into a **teleprompter** script and **film himself**, or **use HeyGen to generate** the video.
- Claude then **does the full edit** inside the same app.
- The app has a **full OBS-style recorder** (multi-camera, mixer, ATEM program feed).
- It **connects to the publishing platforms**, so he can push straight out ("do that immediately, instantly, straight from the platform").
- Multi-brand: a brand switcher (Hustle System, MVKBIZ, SWIM, WHITE CODA), each with its own brand voice.

Pipeline: **Swipe (find reel) → Analyze (shot map) → Script (adapt to brand voice) → Teleprompter/Film (or HeyGen) → Auto-edit on timeline → Deliver/publish.**

## 1. Reference images (in ./refs/)

| File | What it shows | What to copy |
|---|---|---|
| `01_swipe_analyzer_shot_timeline.jpg` | "Swipe Reference" card: embedded video player + stats line (`42 s · 21 shots · 1.99 s a shot · 28.7 cuts a minute · 2.6 words a second`), "Shot 4 of 21: talking head, setup, 0.6 s", a segmented colour bar (Hook=orange, Setup=blue, Payoff=green, Call to action=red) with thin cut ticks, Previous/Next Shot buttons, "Open Original" | The analyzer card, bar, stats, per-shot labels |
| `02_script_editor_film_this_reel.jpg` | Script editor: red "IG REEL" badge + title "5 prompt habits for Claude (kit a9e3)", big gold **Film This Reel** button ("Makes a session named after this script. Takes you to its Main timeline."), tag chips (ai prompts, claude, text on screen, screen recording), "+music +talking head +b-roll +batch" quick tags, Save For Later, Folder "Reels / Reel Kits", Video Type "Instagram Reel", Words Per Minute 184, Hook Bank dropdown, "66 words · 0:22 read time at 184 wpm · 0 sections" | Script editor layout and metadata row |
| `03_timeline_editor_lanes.jpg` | Editor: timelines list (name, duration, red REC badge, "Newest" sort, + button), mode tabs **Make Reel / Live / PiP**, 9:16 preview with transport controls, toolbar (select, ripple, razor, etc.), `1080x1920 · 30p`, lanes **G1 Graphics, T2 Titles, T1 Captions, V2 B-roll, V1 Camera, A1 Voice, A2 Music, A3 SFX** with waveform and clips | Timeline lane structure and look |
| `04_multiview_recorder_mixer.jpg` | **Multiview** recorder: camera tabs + layout buttons (1/2/4 up), CAM 1 tile with source "Blackmagic Design (ATEM program)", "Auto Chart", look preset "Golden hour", Color profile, Preview / Prompter / Slate buttons, red preflight badge "2 To Fix Before You Film, 1 To Check", Setup preset "Last setup" + Load, record timer `02:35:06`, **Mixer** with MIC 1 level meter, Low cut, Noise (Medium), EQ (Flat), Limiter, Ceiling −1 dB, "Enhance new takes (studio sound)" with Strength | OBS-style recorder and audio mixer |
| `05_brand_switcher_sidebar.jpg` | Top bar: app name **ARK VIDEO**, **brand dropdown** (All brands/none, "NEXUS ARK VIDEO" group: Hustle System, MVKBIZ, SWIM, WHITE CODA; "Manage Brands", "Add Connection"), project dropdown "Swipe IG 2026-11-12", token meter "0% 345 / 400k". Sidebar groups listed below | Brand switching + connections |
| `06_script_library_list_3pane.jpg` | **3-pane workspace**: each pane (Left / Middle / Right) has its own module dropdown (Scripts, Timeline, Studio). Middle = script library: search "Title or @creator", filter, "+", rows with thumbnail, rank number, title + kit id, score (e.g. `43K c`), stats (`12K I · 861K v`), bookmark, "…" menu; selected row has gold outline | Pane system and list-row design |
| `07_layout_wireframe_concept.png` | My consolidated wireframe of the whole app | Overall layout target |

**Sidebar groups (from 05/06):** Studio (Create): ATEM, Scripts, Teleprompter, Film Queue, Intake · Timeline (Edit): AutoCut, Library · Templates (Design): Thumbnail, Brand · Swipe (Grow): Viral Studio · Release: Deliver · AI Tools: Avatar, Whiteboard. A "Collapse" control sits at the top.

**Visual style (all refs):** dark charcoal/slate UI (`#1b1f24` bg, `#2a3038` panels, `#3a424c` borders), **gold/amber accent** (`#f5a623`, gradient-gold primary buttons with a brushed-metal texture), rounded 8 px corners, white text, small uppercase-ish labels, colour-coded phases (Hook orange / Setup blue `#4fb3d9` / Payoff green `#3ddc57` / CTA red), timeline clips colour-coded per lane (graphics orange-red, captions purple, voice green).

## 2. Goal

Build a **local desktop-grade web app** (I'll run it on Windows) called **ARK VIDEO**: a one-person video studio where Claude acts as the director/editor. Match the reference layout and flow. Build in vertical slices; each slice must run before the next starts.

## 3. Recommended stack (change only with a good reason, and tell me)

- **Electron + React + TypeScript + Vite**, Tailwind for styling (tokens from §1 style).
- **Node backend (Fastify)** inside the Electron main process; **SQLite (better-sqlite3)** for projects/scripts/swipes/brands.
- **FFmpeg** (bundled via `ffmpeg-static`) for analysis, rendering, proxies, waveforms. **PySceneDetect or ffmpeg `select='gt(scene,0.3)'`** for cut detection.
- **Whisper (faster-whisper local, or OpenAI Whisper API)** for transcripts + word timestamps.
- **Anthropic API (Claude)** for shot classification, script adaptation, edit decisions. Key from `.env` (`ANTHROPIC_API_KEY`); never hard-code.
- **HeyGen API** (optional, key in `.env`) for generated avatar videos.
- Timeline engine: own lightweight data model (JSON EDL) rendered to preview via `<video>` + canvas overlays, final export via ffmpeg filtergraph.

## 4. Features, in build order

### Slice 1 — Shell + 3-pane workspace + brands
- Top bar: app name, **brand dropdown** (list, "All brands / none", Manage Brands, Add Connection), **project dropdown**, token/usage meter (read from API usage; show `used / budget`).
- Left sidebar with the groups in §1; collapsible.
- **Three panes (Left / Middle / Right)**, each with a gold tab label and a module dropdown; modules = Scripts, Timeline, Studio, Library, Swipe, Teleprompter, etc. Persist pane layout per project.
- Brand model: `name, slug, logo, voice_profile (markdown), colors, fonts, connections[]`. Brand voice editor with **Check Against Voice** (Claude scores a script vs. voice and suggests rewrites) and Show/Open Brand.

### Slice 2 — Swipe Analyzer (the star feature)
- Input: paste a reel/short URL or drop a video file. (Use `yt-dlp` for URL download; only for personal reference/analysis; don't re-publish others' content.)
- Pipeline: download → ffprobe → scene-cut detection → per-shot keyframe → Whisper transcript with word timing → Claude vision/text classification per shot.
- Per shot output: `index, start, end, duration, type (talking head | screen recording | b-roll | text card | product | other), role (hook | setup | payoff | cta), words, on-screen text, notes`.
- Stats line exactly like ref 01: `{dur}s · {n} shots · {avg} s a shot · {cuts/min} cuts a minute · {words/s} words a second`.
- UI card exactly like ref 01: video player, "Shot X of N: type, role, Ys", **segmented phase bar** with cut ticks (click to seek/select shot), Previous/Next Shot, Open Original, creator handle.
- Save to **Swipe library** with tags, folder (e.g. "Reels / Reel Kits"), bookmark, creator, views/likes if available, "kit id" (4-char hash).

### Slice 3 — Scripts + Format transfer
- Script library (ref 06) + editor (ref 02): title, kit id, type badge (IG REEL), tags/quick tags, folder, Save For Later, Video Type, **WPM** (default 184), live word count + read time, section count, **Hook Bank** dropdown (insert saved hooks).
- **"Adapt to my topic"**: given a Swipe Reference + a topic/brand, Claude writes a new script that **keeps the exact shot structure and pacing** (same shot count, durations, hook/setup/payoff/CTA proportions, same b-roll/screen-recording slots) in the chosen **brand voice**. Output = script + **shot list** (`Shot list: 21 shots, Camera on you, Screen recording, B-roll`) with per-shot target duration and word budget.

### Slice 4 — Teleprompter + Recorder (OBS-style)
- **Teleprompter**: mirrored full-screen scroller, speed from WPM, shot-aware (highlights current shot, shows "next: screen recording 3.2 s"), keyboard/foot-pedal controls.
- **Multiview recorder** (ref 04): enumerate cameras via `getUserMedia` / DirectShow (ATEM appears as a webcam source); 1/2/4-up layouts; per-camera look preset (e.g. "Golden hour"), color profile, Auto Chart; **Preview / Prompter / Slate** buttons; record with `MediaRecorder` or ffmpeg capture to disk, per-camera ISO files + synced scratch audio; **timecode**.
- **Preflight check** badge ("2 To Fix Before You Film, 1 To Check"): mic present, levels not clipping, disk space, camera connected, resolution/fps match project, prompter ready.
- **Mixer**: MIC 1 meter, mute, low cut, noise reduction (Low/Med/High), EQ preset, limiter + ceiling dB, "Enhance new takes (studio sound)" with strength (ffmpeg `afftdn`, `highpass`, `alimiter`, `loudnorm`).
- **Setup presets**: "Last setup", save/load.
- **Film Queue**: each script's "Film This Reel" creates a **session named after the script** and jumps to its Main timeline.

### Slice 5 — Timeline editor + AutoCut (Claude as editor)
- Look like ref 03: timelines list (name, duration, REC badge, sort Newest, +), tabs **Make Reel / Live / PiP**, 9:16 preview at `1080x1920 · 30p`, transport, toolbar (select, razor, ripple, slip, zoom), lanes **G1 Graphics, T2 Titles, T1 Captions, V2 B-roll, V1 Camera, A1 Voice, A2 Music, A3 SFX**, waveform on audio, clip colours per lane.
- **AutoCut** (one button): from raw takes + script + shot list → (a) transcribe, (b) remove silences/filler/retakes (keep best take per line), (c) cut to the **swipe's pacing**, (d) place screen recordings/b-roll in the matching shot slots, (e) generate **animated word-highlight captions** on T1, (f) add titles/graphics, SFX hits at cuts, music ducking under voice, (g) loudness normalise to −14 LUFS.
- Claude returns an **EDL JSON** (strict schema); the app applies it, so every AI edit is **undoable** and visible as clips. Keep a "Claude's decisions" log panel.
- Export: ffmpeg render, H.264 MP4 1080x1920, "Last export" chip. Also export captions `.srt`.
- **Live / PiP modes**: PiP = screen recording with face-cam overlay; Live = record while editing markers.

### Slice 6 — HeyGen path
- In Film Queue, a toggle: **Film myself** vs **Generate with HeyGen**. For HeyGen: send script + chosen avatar/voice, poll job, pull the finished clip onto V1 of the timeline, then AutoCut as normal. Avatar module lists avatars.

### Slice 7 — Deliver / publish ("Release")
- Connections (Add Connection): Instagram, TikTok, YouTube Shorts, Facebook via their official APIs/OAuth. Per-brand connections.
- Deliver pane: caption, hashtags, cover frame/thumbnail picker, schedule or **Publish now**. Always show a **confirmation dialog** before posting. Log every post.

### Slice 8 — Extras (after the above works)
- Thumbnail / Templates (Design) module, Viral Studio (rank saved swipes by views/engagement, as in the list ref), Whiteboard, Intake (drop folder watcher that auto-ingests new clips).

## 5. Data model (SQLite)

`brands(id, name, slug, logo, voice_md, colors_json)` · `connections(id, brand_id, platform, token_enc)` · `projects(id, name, brand_id, layout_json)` · `swipes(id, url, creator, folder, tags, stats_json, shots_json, transcript_json, bookmarked)` · `scripts(id, title, kit_id, type, body, wpm, tags, folder, swipe_id, brand_id, shot_list_json)` · `sessions(id, script_id, status)` · `timelines(id, project_id, name, edl_json, duration, rec)` · `assets(id, path, kind, meta_json)` · `exports(id, timeline_id, path, created_at)` · `posts(id, brand_id, platform, status, url, ts)`.

## 6. Claude prompts to implement (keep in `/prompts/*.md`)

1. **shot-classifier** — input: keyframe + transcript chunk + duration → strict JSON `{type, role, onscreen_text, notes}`.
2. **format-transfer** — input: swipe shots JSON + topic + brand voice → script segments aligned 1:1 to shots with word budgets (`words ≈ duration × 2.6` unless the swipe says otherwise).
3. **voice-check** — script + brand voice → score 0–100 + line-level rewrites.
4. **autocut-director** — transcript with word timings + shot list + asset list → EDL JSON (schema in `/schemas/edl.json`), chooses best takes, B-roll placements, caption styling, SFX.
Always validate model JSON against the schema; retry once on failure.

## 7. Non-negotiables

- Windows-first (paths, ffmpeg binaries, DirectShow cameras); runs fully local except API calls.
- API keys in `.env` / OS keychain only. Platform tokens encrypted.
- Never post without explicit user confirmation.
- Every AI edit is non-destructive and undoable; originals untouched.
- Downloaded third-party reels are for analysis/reference only.
- UI must match §1 style; reuse the reference screenshots for layout fidelity.

## 8. How to proceed

1. Read every image in `./refs/`.
2. Output a short plan (folder structure, dependencies, risks), then scaffold the repo.
3. Build **Slice 1 → 2 first** and show me them running (screenshots) before continuing. Commit after each slice.
4. Ask me only about decisions that block you (e.g., which platforms' API access I already have).
