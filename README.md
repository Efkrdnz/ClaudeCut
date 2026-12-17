# ARK VIDEO

A personal AI video studio. You find a reel, analyze its structure, write your own version in your brand voice, film it (or generate it), let Claude edit it, and publish. See `PLAN.md` for the roadmap and `docs/BUILD_PROMPT.md` for the full spec.

**Status:** Slices 1–7 are done: the shell, three-pane workspace, brands and voice check; the Swipe Analyzer; Scripts with format transfer; the teleprompter and recorder; the timeline editor with AutoCut and export; HeyGen generation; and publishing. Hardware checks for your PC are in `docs/WINDOWS_CHECKLIST.md`.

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

## HeyGen (Slice 6)

Connect HeyGen in **Add Connection** (or set `HEYGEN_API_KEY` in `.env`). In the app the key is stored encrypted with your OS account through Electron safeStorage (DPAPI on Windows).

**Avatar page:** browse your avatars, preview voices, and set a default avatar and voice per brand.

**Generating a reel**
1. In the **Film Queue**, switch a session to **Generate with HeyGen**, then press **Generate**.
2. The app shows the word count, the estimated length and your credits. It sends nothing until you tick the confirmation.
3. The script's spoken lines go to HeyGen, and silent b-roll shots become `<break>` pauses so the format's beats survive.
4. The app polls HeyGen (and resumes after a restart), downloads the finished video, and stores it as a normal take. Shot markers are estimated from the word counts.
5. **AutoCut**, the editor and export then work on it as on filmed footage.

**Testing without credits:** run `npx tsx scripts/fake-heygen.ts`, then start the app with `HEYGEN_API_BASE=http://127.0.0.1:5199 HEYGEN_API_KEY=test`.

## Deliver and publish (Slice 7)

**Release → Deliver**
1. Pick an export, play it, and set the cover frame.
2. Write the caption, or have Claude draft the caption, hashtags and YouTube title in the brand voice.
3. Tick destinations: the brand's connected accounts, each with its options (YouTube privacy, Instagram "also in feed", TikTok privacy limited to what TikTok allows, comments/duet/stitch).
4. **Publish now** or **Schedule**.
5. A review dialog always lists exactly what goes where before anything is sent, and the server refuses requests that skip it.
6. The **Post log** shows live progress, links, errors, retry and cancel.

**Connections** (Add Connection, per brand)
- Each platform uses your own developer app.
- Sign-in uses the system browser with a loopback redirect (`http://localhost:53682/callback/<provider>`) and PKCE where supported.
- Credentials and tokens are encrypted with your Windows account (safeStorage, DPAPI).

**Platforms**
- **YouTube Shorts:** resumable upload, the platform holds scheduled posts (`publishAt`), and a thumbnail is set from the cover frame.
- **Instagram Reels:** resumable upload, processing wait, `thumb_offset` cover.
- **Facebook Page Reels:** the platform holds scheduled posts.
- **TikTok:** Direct Post, chunked upload. Posts are private until TikTok audits your app.
- **Platforms without a connection:** copy the caption, open the upload page, and log a manual upload.

**Testing without real accounts:** run `npx tsx scripts/fake-platforms.ts`, then start the app with `ARK_PLATFORM_BASE=http://127.0.0.1:5299 ARK_DEV_PLAIN_SECRETS=1`.

## Editor mode: just edit a video

The **Editor / Studio** switch in the top bar sets the mode. Editor is the default for new installs.

- **Editor** shows only the video editor, full window.
- **Studio** brings back the whole reel workflow: swipe, scripts, filming, HeyGen and publishing.

**Projects, sequences and media** work like Premiere:
- **Project menu** (top bar): switch, **New project**, **Rename** and **Delete**. Deleting a project removes its sequences, their exports and the media imported into it. A file that another project also uses is kept.
- A new project opens straight into an empty **Sequence 1**. The left column lists the project's **sequences**: **+** adds one, double-click or ✎ renames, 🗑 deletes.
- **Media** (under the sequences) is the project's bin. **Import** or drop any number of videos, music, sounds and images; ARK tells what each one is, and you can change it under the name. Media shows only in the project it was imported into; tick **all** to see every project's.
- **Drag media onto a track** to put it there at that time; a gold line shows where it lands. Dropping a video on **Camera (V1)** brings its sound to A1, linked. A drop onto a spot that's taken, or onto the wrong kind of track, is refused or goes to the usual track. Files dropped straight from Explorer are imported and placed in one go.
- **Double-click** or **+** adds at the playhead: video on V1 if it's free there (else a 5 s cut-away on V2), music on A2, sounds on A3, overlays on the first free overlay track.
- The **first video** you add to an empty sequence sets its format from its shape: 16:9, 9:16 or 1:1.

**To edit a video:**
1. **Start the edit.** Import your files and drag the main video onto Camera (V1), or double-click it.
2. **Clean it up.** Press **Clean up**, or just type a request, e.g. "remove the silences and the ums", "only keep the talking and add captions", or "make it snappy".
   - A card shows the result before anything changes (e.g. `0:12.0 → 0:07.5 · 4 cuts · 2 pauses, 2 fillers`).
   - You can toggle **Cut dead air**, **Cut um / uh**, **Only keep talking** and **Add captions**, and set how long a pause may be before it's cut.
   - **Preview** shows the cut on the timeline so you can play it first.
   - **Apply** commits it as one undo step and logs it in Claude's decisions.
3. **Add effects** by typing them, as in the AI edit commands below.
4. **Export.**

How it works:
- **Dead air** is found from the audio waveform, so gameplay with sound is kept and only real quiet is cut.
- **Fillers, speech-only and captions** need a transcript (whisper.cpp or a Gemini key). Without one, those options are greyed out.
- The cutting itself is pure code: `src/shared/cleanup.ts`, tested in `tests/cleanup.test.ts`.
  - It splits the linked V1/A1 pair into pieces.
  - It ripples everything else (effects, B-roll, music, markers) by the removed time.
  - It rebuilds the captions on the new timing.

![Editor mode](docs/screenshots/editor-mode-new.png)
![Clean-up preview](docs/screenshots/editor-cleanup-preview.png)

### Editing like CapCut: transform, keyframes, text

Select a clip, and the **Inspector** shows its controls.
- **Transform:** Position X/Y, Scale, Rotation and Opacity, each a slider plus a number.
- **Audio:** Volume (for a video, this sets the volume of its sound).
- **Fades:** fade in and fade out.
- **Text clips:** font, size, fill, outline, background and alignment.

**Keyframes.** Press ◆ next to a property to key it at the playhead. Move the playhead, change the value, and a second keyframe is added: the clip now animates between them.
- ◀ ▶ jump between keyframes.
- **Keyframe motion** sets the easing: smooth, linear or hold.
- The toolbar ◆ (or **K**) keys every property at once.
- Keyframes show as diamonds on the clip in the timeline; click one to jump to it.

**On the video:**
- Drag the selected clip to move it. It snaps to the centre; hold Shift to move freely.
- Drag a corner to scale it.
- Drag the dot below it to rotate. It snaps to 45°; hold Shift for 15° steps.

**Toolbar:**
- **Split** (C or Ctrl+B)
- **Delete** (Del)
- **Duplicate** (Ctrl+D)
- **◆ Keyframe** (K)
- **+ Text**

Drag the bar above the toolbar to make the timeline taller or shorter.

**Speed** (Inspector → Speed):
- Presets from 0.25× to 5×, or any value from 0.1× to 16×.
- The sound keeps its pitch.
- Keyframes and captions stretch with the clip.
- Later clips on the same track move to close or open the gap.

**Transitions** (select the clip *after* a cut → Transition in):
- **Types:** dissolve, dip to black or white, slide (4 directions), push ← / →, wipe ← / →, zoom in.
- **Length:** 0.2–2 s, centred on the cut.
- **Use on every cut** applies the same transition to every cut on the track.
- **Where the footage runs out:** dissolve, slide, push, wipe and zoom need a little footage past each clip's edit points. Where there isn't any, the edge frame is held.

**Audio crossfades:**
- **With a picture transition:** a clip's linked sound crossfades over the same stretch. Dips fade the sound out and back in.
- **Between plain audio clips:** for two clips placed end to end (e.g. two music tracks), select the second and choose Audio → Crossfade from previous (0.3–2 s).

**Crop** (Inspector → Crop):
- **Crop on the video…** shows the whole picture, with the cut-off part dimmed. Drag the edges, corners or the box itself, then press Done or Esc.
- **Presets:** 16:9, 9:16, 1:1, 4:5 and 4:3 crop the middle of the picture to that shape.
- **Sliders:** one per edge.
- **Fit:** a cropped picture fits inside the frame, like CapCut; use Scale to fill it.

**Colour** (Inspector → Colour):
- **Sliders:** Exposure, Brightness, Contrast, Saturation, Hue, Temperature, Tint and Fade. Double-click a slider to reset it.
- **Looks:** Vivid, Warm, Cool, B&W, Sepia, Faded, Punchy, Dreamy, Night, Golden.
- **Matching:** every adjustment combines into one colour transform, applied the same way in the preview and the export.
- **Keyframes:** every colour slider has a ◆ button like the transform controls, so colour can change over a shot (e.g. fade to black & white, warm up). The export updates the colour 15 times a second to follow the keyframes.
- **Curves:** RGB, R, G and B curves. Click to add a point, drag to bend, double-click to remove. Presets: S-curve, Soft, Matte, Lift mids, Teal & orange. The curve is a monotone spline (no overshoot), sampled into the same 256-step table for the preview and for the export (a 1D LUT).
- **Colour wheels:** Shadows (lift), Midtones (gamma) and Highlights (gain). Drag the dot towards a colour to tint that range (Shift for fine moves), use the slider for its brightness, double-click to reset. They work channel by channel, so they fold into the same 256-step table as the curves.
- **Wheel keyframes:** each wheel has a ◆ button (it keys the colour and brightness together) and ◀ ▶ to jump between its keyframes. Dragging a wheel on an animated clip adds or updates a keyframe at the playhead. The export switches to a fresh tone table every 1/10 s.
- **Curves, HSL and vignette keyframes:**
  - Curves and HSL have a ◆ (with ◀ ▶) in their section header. It keyframes the whole setting at the playhead; change it somewhere else and the look blends between the two.
  - Curves blend through their tone tables. HSL blends its band values and is shown on a 25³ grid while animated; the export streams one table every 1/10 s through ffmpeg's `haldclut`.
  - The vignette's Amount, Size and Softness are normal keyframe rows; the export renders its mask every frame.
- **Scopes:** the **Scopes** button under the preview opens waveform (luma), RGB parade, vectorscope (75 % colour targets and a skin-tone line) and histogram. They're read from the preview picture, so they show the grade you see.
- **HSL:** eight colour bands (red, orange, yellow, green, aqua, blue, purple, magenta), each with hue, saturation and lightness. Greys are left alone.
- **LUTs:** import any `.cube` file (1D or 3D, e.g. log-to-Rec.709 or film looks) in Inspector → LUT, and set its intensity. Files are checked on import. HSL and the LUT are baked into one 33³ table: the preview applies it with WebGL (trilinear), the export with ffmpeg `lut3d` (trilinear).
- **Vignette:** amount (dark or light edges), size and softness. It's elliptical with a smooth falloff, and the export renders the same mask.
- **Adjustment layer:** **Adjust** in the toolbar adds one on X1. It colours everything underneath for as long as it's on the timeline.

**Selecting several clips:**
- Drag a box on empty timeline space, or Ctrl/Shift-click clips. Ctrl+A selects all; Esc clears.
- Drag any selected clip to move the group.
- Del deletes them all, and Colour changes apply to every selected clip.

**The AI knows your clips:**
- It sees every clip on the timeline (which recording each comes from, what's selected, what's under the playhead).
- It can **crop** and **colour-grade**.
- It applies changes to the right set of clips:
  - all of them,
  - the selected ones,
  - every clip cut from the same recording (the default for "the footage" / "the video"),
  - or the clip at each moment.

  For example, "make the game fullscreen by cutting out the taskbar and window bar" finds the static bars automatically (rows that never change, or are black), crops them off every clip of that recording, and scales the picture to fill the frame.

**Fonts:** 22 bundled, open-licence fonts: Anton, Bebas Neue, Bangers, Luckiest Guy, Press Start 2P, Pacifico, Permanent Marker and more. Each is shown in its own style in the picker, and the export uses the same files.

**The AI can keyframe too.** Examples: "slowly zoom in on this clip over 3 seconds", "slide the title in from the left", "fade the music out at the end", "add quick crossfades between all the clips".

The export renders exactly what the preview shows:
- Keyframes become per-frame ffmpeg expressions (rotate, scale, overlay position, alpha).
- Text becomes moving and transforming libass events.

![Keyframes](docs/screenshots/editor-keyframes.png)

## AI editor chat

The AI editor is a chat docked on the right of the editor. Drag its left edge to resize it; **Ctrl+J** hides and shows it, as does the **AI editor** button.
- **Talk to it like an editor.** Ask for a change, ask about the video ("what do I say at 0:30?", "how long is it?"), or follow up on the last change: "faster", "make it red instead", "do the same at the other markers".
- **Every change shows a card first.** You review the moments, tick or untick them, draw a region if needed, then **Apply** (one undo step) or **Dismiss**. Sending a new message dismisses a card you haven't applied.
- **Revisions replace, not stack.** When a follow-up changes what was just applied, the card has **Replace my previous change** ticked: the old change is taken back and the new one applied in its place.
- **Applied changes** show what they did, with an **Undo** while they're still the latest edit.
- **It asks when it's unclear.** A vague request gets a sensible default or one short question.
- **Each sequence keeps its own chat**, saved with it; the eraser clears it, and edits already made stay. **Clean up** (under the box) runs the clean-up without the AI. Saved recipes appear above the box.
- **What it knows each time:** the picture clips; everything else already on the timeline (graphics with their words, titles, stickers and effects, music, voice-overs and sounds, grouped when they repeat); the video plan the sequence was built from (each section's time, voice-over, on-screen text and shots); what's on screen at the playhead; the beats; and this project's images and overlays. A long transcript keeps the opening and the part around the playhead.

### AI cost
- **Prompt caching.** Each task's fixed instructions go in a cached system prompt, and only what changes (your message, the timeline) is sent fresh. A second chat message within a few minutes reads the ~5–6k tokens of instructions from the cache at about a tenth of the cost. A video plan's sources are cached the same way, so **Change with AI** right after planning doesn't pay for the mod's code again.
- **Retries only when they can help.** A wrong-shaped answer is retried once (from the cache); timeouts, login or quota errors are not.
- **Quick jobs think less.** Captions and shot labels run at low effort; the playhead description from Gemini skips thinking.
- **Usage** counts cache reads at a tenth against the monthly token budget, as they're billed.

## AI edit commands (phase A of `docs/AI_EDIT_PLAN.md`)

In the AI editor chat, type a request. For example:
- `every time I say "look at those obsidian towers" make the towers blink red twice`
- `at each marker add a 🍉 with +1 floating up, a bing sound, and a counter top right`

**How it works**
1. Claude turns the request into a plan: a **trigger** (a spoken phrase found in the transcript, markers you drop with **M**, explicit times, the playhead, the selected clip, or "every N s") and **actions**.
2. Actions can be stickers/icons with "+1", text pop-ups, a counter, SFX (bing, ding, coin, pop, whoosh, hit, boom, riser), flash/blink/tint, punch zoom and shake.
3. You review the moments it found (untick wrong ones, click one to jump there). If the effect targets an object, you draw a box on the preview.
4. **Apply** adds everything to the new **X1 Effects** lane (SFX go to A3) as one undo step, logged in Claude's decisions.
5. **Delete this whole AI edit** in the inspector removes the whole group.

Effects render identically in the preview and the export:
- emoji icons are rendered once to images;
- text, "+1" labels and counters go through libass;
- zoom/shake is a time-based crop;
- flashes are timed boxes.

Timelines can now be **9:16, 16:9, 1:1 or 4:5** (16:9 for gameplay). Drag any video onto Camera (V1) to add it as the main picture + sound.

**Phase B (with a Gemini key): ARK can see.**
- *"every time I pick up a melon …"* finds the pickups in the footage and snaps them to the pickup sound.
- *"… make the towers blink"* locates the towers in each moment and the blink follows them as the camera moves.
- Without a key, it falls back to markers (M) and a drawn box.

**Phase C: vision pack (Add Connection → AI vision).** Effects follow objects frame by frame, and blinks tint the object's **outline** instead of a box.
- **Lite:** CPU, OpenCV, about 60 MB.
- **GPU:** NVIDIA, SAM 2.1, about 5 GB.
- Details are in `docs/AI_EDIT_PLAN.md`.

**Highlighting things on screen.** *"highlight the cow"*, *"outline the boss while it's visible"*, *"highlight the diamond in this clip"*.
- ARK looks through the footage (coarse, then every 0.5 s wherever it sees it) and finds each stretch where it's on screen. Each stretch is one moment with a length.
- The highlight is an outline (or a see-through fill: Inspector → Look). It lasts exactly that stretch, follows the object, and stops when it leaves the screen. Every "not there" check ends it, so nothing is left behind in a corner.
- With the vision pack it follows every frame (re-locked at each sighting) and outlines the object's real **shape**; without it, a box outline.
- Boxes and shapes go through the clip's own crop, fill, position, scale and rotation, so they line up after you cut off a taskbar or zoom.

**Where you are.** Claude is told which clip and which moment of the recording the playhead is on and, with a Gemini key, what's on screen there. "Here", "this clip" and "from here" refer to it, and "me" / "my character" in gameplay means your player.

**Beats and loudness.** Every music, voice and video sound clip is analysed (cached next to the file):
- tempo and the beat grid, bars, hard sound hits, loudness per second and drops (where it suddenly gets much louder);
- Claude sees a summary of it, so *"cut the music at every beat"*, *"chop the video to the beat"*, *"put a marker on every bar"*, *"shake the screen on every drop"* or *"zoom on every hit"* work.
- New actions: **cut** (razor the music / the picture / everything / the selected clips at every moment) and **marker**.
- The review card has **every bar / every 2 beats / every beat / every ½ beat** in case the beat feels twice too fast or slow.

## Motion graphics

Toolbar → **Graphics** opens a gallery of animated templates. Hover a template to play it, and click to add it at the playhead on the Graphics track. The templates are:
- Lower third, Title punch, Kill counter, Subscribe, Callout arrow, Clutch banner, Stat card, Chapter title, Countdown 3-2-1, Achievement toast and Follow handle.

**AI graphic designer:**
- **Create** at the top of the gallery: describe a graphic ("a neon GAME OVER that glitches in letter by letter", "a kill feed line: you eliminated Bot_42"). Claude designs it from the same layers and animations as the templates, puts it at the playhead and saves it in **My graphics**. It takes 15–100 s depending on how elaborate it is.
- **Change with AI** in the Inspector edits the selected graphic ("gold instead of pink, slide in from the left", "make it last 6 seconds"). Everything you didn't mention stays, and it's one undo step.
- **Save** in the Inspector keeps any graphic, edited or not, in **My graphics**. My graphics appear at the top of the gallery (× deletes one) and in Presets, where **Add** puts one at the playhead.
- **From the AI editor chat:** "put a lower third here saying Efe, pro player" uses the template and fills in its settings; "add a big gold VICTORY banner at 6 s and save it as Victory" designs a new one and saves it. Graphics can go at moments like any effect: markers, phrases, beats.
- Claude's graphics are checked before they're used: unknown fonts become a bundled one, values are kept in range and broken layers are dropped.

**Editing a graphic** (Inspector → Motion graphic):
- **Settings:** the template's text, numbers and colours. Panels and pills resize to fit what you type, in 16:9 and 9:16.
- **Layers:** text, boxes, circles and shapes, in front-to-back order. Each layer has:
  - text, font, size, colour, position, scale, rotation and opacity;
  - how it **comes in** and **goes out**: fade, pop, slide, grow, wipe, typewriter, drop + bounce, spin or zoom, as a whole, word by word or letter by letter with a stagger;
  - what it does **while on**: pulse, float, shake, spin, blink or wiggle;
  - when it starts, and whether it leaves early.
- Add layers with **+ Text / + Box / + Circle**. Trim the clip to change how long the graphic stays on screen.
- The clip's **Transform** (and its keyframes) moves, scales or turns the whole graphic.

**Linked graphics** (Inspector → Motion graphic → Links):
- **Music:** the graphic kicks on every beat, every bar, on hits or on drops: it **pulses**, **jumps**, **shakes** or **tilts**, with a strength slider. It shows how many hits it found and the tempo. ↻ reads the music again after you move the graphic or the song.
- **Follow:** put the playhead where the graphic sits right next to the thing, click **Follow something** and drag a box around it on the preview. The vision pack (Lite is enough) tracks it through the footage under the graphic, forwards and backwards, and the graphic keeps its place next to it. Tick **also grows and shrinks with it** for things that come towards or move away from the camera. It tracks the top video under the box, through that clip's crop, fit and transform.
- **Counters** (layers with a number, like the Kill counter): instead of counting smoothly, step **+1 at each marker**, beat, bar or hit, with a pop on each step. Press **M** on the timeline to drop markers at your kills.
- **From the chat:** "add a kill counter that goes up at each of my markers and pulses on the beat", or "put a callout over the boss and follow him" (with AI vision on).
- Links are stored as timeline times, so they stay on the beat and on the footage. They're dropped when a graphic is saved to My graphics, and kept when you change a graphic with AI.

**How it's drawn:**
- A graphic is plain data: layers with animations, stored in the timeline (see `src/shared/mg.ts`).
- One drawing function renders it with the Canvas 2D API. The preview runs it in the app. The export runs the same code in Node on Skia (`@napi-rs/canvas`, the engine Chrome uses), with the same bundled fonts.
- So the preview and the export can't drift apart. Export frames are encoded to an alpha video, cached, and laid over the picture under the captions.
- Sizes are fractions of the frame height, so graphics look the same at any resolution and shape.

## Video plans: analyse a mod, plan the video

Project panel → **Video plans → New plan**. Paste one or more links (a
Modrinth page, a CurseForge page or a GitHub repository), add notes, and pick
the kind of video (showcase, trailer, tutorial, update, short), its length and
how it's narrated (AI voice, your microphone, or none).

- **Reading the sources:** Modrinth via its API (follows the source link to
  GitHub), CurseForge via `api.cfwidget.com` (curseforge.com blocks bots), and
  GitHub by downloading the repository archive. The README, mod metadata,
  English lang file and main source files are read first. Private repositories
  need a `GITHUB_TOKEN` in `.env`.
- **The plan:** Claude writes an analysis (features rated by how well they show
  on video, hooks, audience), title options, music and thumbnail ideas, and a
  script in sections. Each section has voice-over, on-screen text, a graphic
  template and a shot list with setup steps (including `/give` and other
  commands you can copy) and a target length.
- **Edit it** directly, or ask **Change with AI** ("shorter hook, more about
  the camera app"). Recorded clips and voice-overs stay with their shots.
- **Footage:** record with OBS or anything else, import, then drag a clip onto
  a shot, or click **Match clips**, which matches names like `shot 3`, `S03`
  or `take_3` (OBS date-time names are ignored).
- **Build sequence** makes a new sequence: shots on the main track stretched to
  their section, voice-overs on the Voice track, section graphics with the
  on-screen text, a marker per section, and a "To record" card for missing shots.

## Microphone and AI voice

- **Microphone:** media bin → **Voice**, or the mic button on a plan section.
  Recordings are saved as `voice` media (m4a) and can go straight onto the
  Voice track at the playhead. The dead air before the first word and after
  the last (from pressing record and stop) is cut automatically.
- **AI voice (Gemini TTS):** pick one of 30 Gemini voices and a style (hype,
  trailer, friendly, calm). Needs a Gemini API key in Connections → AI
  connections. **Voice it all** on a plan voices every section.
- **AI voice (Fish Audio):** switch the voice picker to **Fish Audio**. Needs a
  Fish Audio API key in Connections → AI connections (`FISH_API_KEY` in `.env`
  also works). **Voices** opens:
  - **My voices:** the voices on your Fish account, with a sample to play and
    a delete button.
  - **Library:** search Fish's public voices ("energetic gamer", "narrator").
    Or paste any fish.audio voice link.
  - **Clone voice:** record yourself reading the script shown (about 40 s, in a
    quiet room), or pick voice recordings from the media, name it, confirm
    it's your voice (or you have permission), and **Clone my voice**. The
    clone is private to your Fish account, is ready in seconds, and is then
    selected.
  - **Model:** *Best available* uses S3 Pro, and falls back to the free
    **S3 Pro Free** when the account has no API credit. You can also pick a
    model yourself.
  - With Fish voices the style only sets the pace; the tone comes from the
    voice. Fish voices work everywhere Gemini voices do, including plans and
    **Voice it all**.

## Overlays and blend modes

- **Importing:** import any video or image as **Overlay** (import it, then set its type to **Overlay** under its name), e.g. stock light leaks, film burns, flares, dust, scratches, bokeh or paper textures. **+** puts it at the playhead, full length, mixed in with **Screen** (black disappears). A transparent PNG is added with Normal blend.
- **Overlay tracks:** **O1–O6** sit above the b-roll, bottom to top, so overlays stack cleanly. An overlay goes on the first track that's free at that time.
  - The timeline shows the tracks in use plus one empty one.
  - **Drag a clip up or down** to move it to another track of the same kind (video ↔ B-roll ↔ overlays, audio ↔ audio). It won't drop onto a track that already has a clip at that time. Inspector → Transform → **Track** does the same.
  - The AI puts each overlay you ask for on its own track.
- **Green screen** (Inspector → Green screen, on any video clip): **Remove green**, **Remove blue** or **Auto**. Auto reads the screen colour from the edges of the frame.
  - **Similarity** sets how much disappears; raise it if bits of screen remain, lower it if the subject gets holes.
  - **Smoothness** gives soft edges; **Spill** removes the green or blue glow on hair and edges.
  - The export uses ffmpeg colorkey and despill. The preview runs the same maths in a WebGL shader; measured against ffmpeg, it's within 1/255.
  - Put the keyed clip on V2 or an overlay track, with the background underneath. *"Remove the green screen from this clip"* also works through the AI.
- **Garbage mattes** (Inspector → Matte, on any video clip): draw a **rectangle**, **ellipse** or **polygon** on the preview. For a polygon, click the points, then double-click or press Enter to finish.
  - **Keep inside:** only what's inside survives. Use it to cut off lights, stands or the edge of the green screen.
  - **Remove inside:** what's inside goes.
  - **Protect:** the green screen can't remove what's inside, e.g. green clothes or props.
  - **Feather** softens the edges.
  - Shapes are stored on the footage itself, so they stay put when you move, scale or crop the clip.
  - **Track** (per shape) makes a shape follow what's inside it. Put the playhead where the shape fits, then click Track. The vision pack's tracker (Lite is enough) follows the object forwards and backwards through the clip. The shape then moves with it in the preview and the export, using one mask per frame.
    - Tick **Tracking also follows size** for things that move towards or away from the camera. It's off by default because tracker boxes drift in size.
    - Click **Tracked ✓** to stop following and keep the shape where it is.
  - **Keyframed masks:** click **◇** on a shape to animate it, which puts a keyframe at the playhead. Turn on **Edit points**, move the playhead and drag the shape's points (or its ✥ centre to move all of it). Every change on an animated shape becomes a keyframe there, and the shape moves in straight lines between keyframes. **◀◆ / ◆▶** jump between keyframes, and **◆** removes the one at the playhead. Keyframes stay on the same frames when you trim the clip's start.
  - **Rotoscoping:**
    - *By hand:* a polygon with keyframes, adjusted every few frames with Edit points.
    - *Automatically:* draw a rough shape around the thing at the playhead and click **Roto**. The vision pack cuts it out on every frame, forwards and backwards (GrabCut on Lite, SAM 2 on the GPU pack). Each frame's outline becomes a 48-point polygon keyframe, with the points lined up from frame to frame so the in-betweens move smoothly. You can then fix any frame by dragging its points.
  - Moving masks are made per frame with a scanline rasteriser, so a rotoscoped 3-second clip exports in about 3 seconds.
  - The preview and the export build the masks with the same rasteriser and blur. The export combines them as keep × screen(protect, key alpha), using built-in blend modes.
- **Colour accuracy in exports:** videos that don't say how their colours were made are read the way the browser reads them: BT.709 for HD, BT.601 for SD. The export is written as BT.709 and tagged, so it matches the preview.
- **Blend modes:** every picture clip has **Blend** (Inspector → Transform):
  - **Screen:** light leaks, burns, flares, dust on black.
  - **Add:** brighter (fire, sparks, glow).
  - **Multiply:** white disappears (grunge, paper).
  - **Overlay:** texture.
  - **Lighten** and **Darken.**
- **Opacity** works as usual.
- **How the export does it:** the layer is placed on a background that does nothing in that mode, then ffmpeg's blend filter mixes it with the picture. The preview uses the same canvas composite mode.
- **AI:** *"put my orange flare overlay over the whole video and the dust on top at half strength"* finds your overlays by name, and short ones repeat to cover the stretch. When you ask for a film burn or light leak you haven't imported, it uses the built-in effect and says so.

## Speed: ramps and smooth slow motion

Inspector → **Speed** has two modes.
- **Normal:** a steady speed from 0.1× to 16×.
- **Curve (ramp):** the speed follows a curve, CapCut-style.
  - Presets: slow → speed up, fast → slow down, hero moment, montage, bullet time, flash in, flash out, jump cut.
  - Or edit the curve itself: drag the points, double-click to add or remove one. Speeds range from 0.1× to 10×, on a log scale.
  - The same footage plays, so the clip gets longer or shorter. Its linked sound gets the same curve and keeps its pitch, and the clips after it move along.
- **How exports follow the curve:** the export maps every frame to its exact place on the curve (an exact inverse of the ramp). Sound is cut into 0.2 s chunks, each played at its own speed with pitch kept. Splitting or trimming a ramped clip keeps the footage continuous.
- **Smooth slow-mo (optical flow)** is for clips that go below 1×.
  - Without it, slow parts repeat frames, which is choppy on 30/60 fps footage.
  - **Make smooth** invents the in-between frames from the motion, like Twixtor (ffmpeg minterpolate, motion-compensated). It renders a proxy of just that part at the frame rate the slowest speed needs (0.25× → 120 fps), once. The preview and the export both use it. It's skipped when the footage already has enough real frames (e.g. 120 fps at 0.25×).
  - Rendering takes a while on the CPU: roughly real time × 10–40 at 1080p, depending on the computer.
- **AI:**
  - *"slow motion and gradually speed up"* puts a curve on the selected clip (or the one under the playhead).
  - *"bullet time on the kill"* or *"slow-mo when he gets the hit, then ramp back up"* cuts out the stretch around each moment and ramps it.
  - Say *smooth*, *buttery* or *twixtor* to get optical-flow slow motion.
  - *"speed up the boring part 4×"* also works.

## Presets, templates and AI transitions

Everything reusable lives in **Presets** (side panel tab), saved in the app (not in a project):
- **Transitions.** Under Inspector → Transition in:
  - The basic transitions now show a little animated preview (hover to play).
  - **Styles** are 22 ready-made motion transitions: whip pan (← and ↑), push up, spin in, spin out, zoom punch, zoom out, twist zoom, camera flash, blackout punch, impact shake, drop in (bounce), fall away, swing in, blur dissolve, glitch cut, glitch slide, VHS rewind, RGB split zoom, iris open, iris punch, wipe down.
  - **My transitions** holds the ones you saved.
- **Create a transition with AI.** Describe it, e.g. *"the next clip slams down from the top with a screen shake and a red flash"*. Claude designs it, puts it on the cut and saves it in My transitions. **Change this one** edits the transition on the cut (*"faster, with a blue flash"*).
- **From the AI editor chat:**
  - *"put a transition on every cut where the next clip spins in with a white flash, and save it as Spin flash"* designs it, applies it and saves it.
  - *"use my Spin flash between all the clips"* reuses a saved one.
- **How custom transitions work.** Each one is a set of curves over the transition, for each clip (outgoing and incoming): opacity, position, scale, rotation, blur, **RGB split**, **glitch** and a moving wipe edge, plus an optional colour flash. They can overlap both clips, or cut hard behind a flash.
  - **Glitch** cuts the picture into 18 horizontal strips that jump sideways at random, 20 times a second. The "random" pattern comes from a fixed formula, so the preview (a WebGL shader) and the export (one overlay per strip) show the same strips on the same frames.
  - **RGB split** slides red left and blue right (ffmpeg's rgbashift in the export, the same shader in the preview).
  - **Iris** opens (or closes) a circle from the centre.
- **Effects** (toolbar → **Effects**, or ask the AI): glitch, RGB split, VHS, film grain, blur, pixelate, black & white, invert, strobe, mirror, **light leak**.
  - **Animation:** steady, build up, fade out, in & out, pulse (hits *n* times a second) or flicker.
    - Glitch, RGB split, blur and black & white change their actual strength.
    - Invert, grain, VHS, mirror, strobe and pixelate fade between the clean and the full effect.
    - The preview and the export use the same curves; per-frame commands drive the export.
  - **Film burn** is a generated effect: hot white-orange blooms grow in from the edges and blow out. It's added on top, and it's great short over a cut.
  - **Light leaks** are soft drifting glows of colour, screen-blended onto the picture: warm, golden, pink, blue or rainbow. They're generated (no image files) from one formula, rendered small and scaled up, the same in the preview and the export.
  - **AI:** *"light leaks on every cut"* uses the new `cuts` trigger (every cut on the main video), and each leak swells in and out over its cut. *"Pulse a glitch to the beat"* takes the tempo and the beat positions from the music, so every hit lands on a beat.
  - Each is a clip on the Effects lane (X1). While it's on the timeline it changes the picture underneath; text and stickers stay clean.
  - It's added at the playhead (2 s), or over the selected clip. Inspector → Effect changes the kind and its strength; trim it on X1 to choose when.
  - From the AI: *"glitch on every beat"*, *"black and white flashback here"*, *"make the whole thing VHS"* (one effect over the whole video, combined with per-beat ones in the same request).
  - The preview and the export use the same maths.
  - The definition is stored in the clip, so a project still plays the same if you delete the preset.
  - Blur is a real Gaussian blur, set frame by frame, and only computed during the transition.
- **Colour looks.** Colour → **Save look** saves the whole grade (adjustments, curves, wheels, HSL, vignette, LUT). One click applies it to the selected clips.
- **Text styles.** Text → **Save style**: font, colour, outline, background and alignment.
- **AI recipes.** After any AI command, **Save as recipe**. Recipes appear above the chat box and run the same plan again on the current timeline without asking Claude: beats, on-screen objects and markers are found again in the new footage.

## Performance

- **The backend runs in its own process.** Electron's main process also runs the window (input, resizing), so
  the Fastify backend (analysis, graphics rendering for export, ffmpeg, the database) now runs separately
  (`src/electron/server.ts`, started with `utilityProcess`). Heavy work there no longer freezes the window:
  while 8 minutes of music was analysed, the main process's longest stall went from 991 ms to 6 ms. If the
  backend crashes it restarts and the window reconnects; if its process can't start at all, it runs inside
  the main process as before (`ARK_BACKEND_INPROCESS=1` forces that). Its output goes to `ark.log` with a `[server]` prefix.
- **Audio analysis on a worker thread** (`audioWorker.cjs`), so the backend keeps answering the preview and
  the chat meanwhile (a small request went from up to 1 s to under 40 ms).
- **The preview only redraws when something changed** while paused (the edit, the playhead, a video frame
  arriving, an image or font loading), not 60 times a second: about 5× less CPU sitting idle. During playback
  the timeline moves just the playhead line, and the Inspector follows the playhead 4 times a second instead
  of every frame.
- **Faster start:** the window opens straight away while the backend starts; the backend keeps one port
  (47815, or a free one if taken), so Chromium reuses its cache and compiled code between launches and the
  page's saved settings stay; Studio-mode modules load when first opened.

## Updates

The installed app (**ARK-VIDEO-Setup**) updates itself from this repo's GitHub Releases.

1. **It checks for you.** It checks about 8 s after starting, then every 4 hours. Click the version number at the top right to check now.
2. **It downloads in the background.** When there's a new version, it downloads while you keep working. Only the changed parts are fetched, thanks to the blockmap.
3. **You choose when to restart.** The button turns gold: **Restart to update · v0.1.N**. Click it: your edit is saved, the new version installs silently into the same folder, and ARK opens again. If you don't click it, the update installs the next time you close the app.
4. **Your data stays put.** Your projects, media, `.env` and connections live in `%APPDATA%\ark-video` and are not touched.

The **portable** exe can't replace itself. It shows **v0.1.N available**, which opens the download page.

How releases are made: every push to the branch builds on GitHub Actions as version `0.1.<run number>`. The build publishes a release `v0.1.N` with the Setup exe, its `.blockmap` and `latest.yml`, which the updater reads. Builds from before this change (`v0.1.0-build.*`) have no updater, so download one new Setup once; after that it updates itself.

## Storage and the AI vision pack

**Connections → AI vision**
- **Status:** whether the pack is installed (Lite or GPU), whether it works, and how much space it takes.
- **Install:** shows a progress bar with MB/GB downloaded.
- **Remove:** frees the space; you can install again later.
- **Where it goes:** everything the pack needs (Python, OpenCV, PyTorch, SAM 2) goes into `%APPDATA%\ark-video\vision-pack`. The installer's download cache is deleted when it finishes. The GPU pack takes about 4–5 GB.

**Connections → Storage** shows what ARK keeps on disk:
- media
- exports
- cache
- vision pack
- tools
- any old download cache from earlier installs

Each folder has an open button. Cache, the vision pack and the old cache have Clean or Remove buttons.

**Uninstalling:** your data is kept by default, so a reinstall picks up where you left off. The uninstaller asks whether to also:
1. delete the vision pack and caches, and
2. delete everything: projects, media and settings.

Auto-updates never ask, and never delete anything.

**Before 0.1.7,** the GPU pack also left uv's download cache in `%LOCALAPPDATA%\uv\cache` and a Python copy in `%APPDATA%\uv\python`. The Storage panel shows that cache and can clean it; you can also delete both folders by hand.

## Tests

`npm test` runs the unit tests: stats, cut picking, scripts, the audio chain, EDL operations, captions, alignment and assembly.

`scripts/make-test-reel.sh` builds a synthetic reel whose cut times are known.

`scripts/apply-fixture-labels.ts <swipe_id>` adds a realistic transcript and labels to that reel. Use it to test format transfer without Gemini or whisper.
