# Checks to run on your Windows PC

These depend on real hardware, so they could not be tested in the build container. There, Chromium's fake camera and mic were used. Run `npm run dev:electron`, then tick each box.

## Slice 4: Studio, teleprompter, recorder

**First run**
- [ ] On first launch, Windows asks for camera and microphone access. If no camera shows up, open Settings → Privacy & security → Camera / Microphone and turn on "Let desktop apps access…".

**Cameras**
- [ ] Studio → camera source list. It should list your webcams by name. With the ATEM Mini connected by USB, "Blackmagic Design" should also appear.
- [ ] Pick the ATEM as CAM 1. The tile should show the program feed and its resolution and fps (the label top right). Expect 1920×1080 at 30p (or 25/50/60, depending on the ATEM's video standard).
- [ ] Add a second camera, then switch between the 1, 2, 4 and main + strip layouts. Unplug a camera: preflight should show a red "To Fix" item. Plug it back in: the camera should return without restarting the app.
- [ ] Hold a grey card or white sheet in the centre of the frame and press Auto chart. The colour cast should go, and the button turns gold. The gear menu's "Reset Auto chart" should undo it.

**Microphone**
- [ ] Pick your mic in the Mixer. Speak and check that the meter moves. Clap close to the mic: CLIP should light, and preflight should show "Mic is clipping".
- [ ] Turn on Listen with headphones: you should hear yourself with low cut, EQ and the limiter applied. Use headphones, or the speakers will feed back.

**Recording**
- [ ] Press Film on a Film Queue session, then Prompter. The prompter window opens: drag it to the prompter monitor and press F for full screen. Press M if it sits behind beam-splitter glass.
- [ ] Press Record (or R). The prompter should count 3-2-1 and scroll. Check that your foot pedal moves between shots (most pedals send PageUp/PageDown or arrow keys). If yours sends a different key, tell me which.
- [ ] Press S to slate. You should see a white flash and hear a beep.
- [ ] Stop. The take should show PROCESSING, then READY. Press Play to check sync and sound, then open Timeline: the session's timeline should show a red REC badge.
- [ ] Check the files in `%APPDATA%\ark-video\media\sessions\…\take_001\`. `camN.raw.webm` (or `.mp4`) is the untouched original. `camN.mp4` is the processed copy.
- [ ] Preflight should not list "No GPU encoder found". On an NVIDIA card the app uses NVENC; if that line still shows, tell me. The bundled ffmpeg may lack NVENC, and you can point `FFMPEG_PATH` at a full build instead (e.g. gyan.dev "full").

**Endurance**
- [ ] Record a 10-minute take with every camera you have. There should be no dropped chunks: the recording strip shows chunk failures in red if there are any.

## Slice 5: Timeline, AutoCut, export

**AutoCut**
- [ ] Set up whisper.cpp first: the cuBLAS build plus `WHISPER_CPP_PATH` and `WHISPER_MODEL_PATH` in `.env`. Without it, AutoCut cuts from the prompter's shot markers, which is fine for a rough cut but not word-accurate.
- [ ] Film a short script with a few deliberate retakes ("Seven reels… no wait. Seven reels. One afternoon."). Leave an "um" and a long pause in one line.
- [ ] Open the timeline and press **AutoCut**. Expect:
  - the latest clean delivery of each line is used;
  - the um and the pause are cut out as jump cuts;
  - the report bar counts the dropped deliveries, fillers and seconds of pauses removed;
  - Claude's decisions explain the choices.
- [ ] Press Ctrl+Z: the whole AutoCut should undo in one step.

**Media**
- [ ] Import a real screen recording, named by what it shows. Re-run AutoCut: it should land on the shot whose direction matches, instead of a placeholder.
- [ ] Import a music track. It should sit on A2 and duck under the voice. Listen in the preview, then in the export.

**Export**
- [ ] Press **Export**. Preflight should already have shown that the GPU encoder is available, and the export should use NVENC. The Last export chip shows the duration and LUFS: aim for about −14 on real speech.
- [ ] Open the MP4. Check that captions use the Inter font with the gold active word, and that the titles, badges and placeholders look the same as in the preview.

**Editing**
- [ ] Try each tool: V select (drag to move, drag edges to trim), B razor, R ripple delete, Y slip, H hand, Z zoom, T text. Then C (cut at playhead), Delete (or Shift+Delete for ripple), Space, the arrow keys, and Ctrl+wheel to zoom.
- [ ] PiP tab: with b-roll on V2, the face cam should appear in the chosen corner, both in the preview and in the export.

## Slice 6: HeyGen

The API paths come from HeyGen's long-standing v2 API, because docs.heygen.com was blocked from the build container. The first real call on your PC confirms them; any HeyGen error is shown word for word.

**Connect**
- [ ] On the HeyGen website: Settings → API → copy your API key.
- [ ] In ARK VIDEO: brand menu → Add Connection → HeyGen → paste the key → Connect. It should show "Connected · N credits". You have about 174 credits this cycle; if the number looks 60× off, tell me.

**Avatar page** (AI Tools → Avatar)
- [ ] Your photo avatar "XScreenEye Presenter" should appear under Mine. Your voice "Polished Expert" (Turkish) should appear when the language filter is set to Turkish.
- [ ] Press ▶ to preview a voice. Pick a default avatar and voice for the brand, then Save.

**First generation**
- [ ] Film Queue → switch a session to "Generate with HeyGen" → Generate → tick the credit confirmation. Use a short script first: the cost is small but real.
- [ ] Expect "HeyGen is rendering…", then "Ready: take N". It keeps polling even if you close and reopen the app.
- [ ] Open the timeline, press AutoCut, then Export.
- [ ] Check the framing: your photo avatar is a landscape image (1280×768), so in 9:16 it will be cropped or letterboxed. A digital twin filmed vertically gives the best reels, and your plan includes 5.
