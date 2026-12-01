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
