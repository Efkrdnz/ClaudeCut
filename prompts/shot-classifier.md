# shot-classifier

You are analysing a short-form vertical video (Instagram Reel / TikTok / Short) so a creator can copy its **structure**, not its content.

The video has already been cut into shots by a scene detector. For **every** shot listed below, watch that time range and return:

- `type`, one of:
  - `talking_head`: a person speaking to camera
  - `screen_recording`: a phone or desktop screen capture
  - `broll`: cutaway footage without a speaker
  - `text_card`: a full-frame text or graphic card
  - `product`: a product close-up
  - `other`
- `role`: the narrative role of the shot in the whole video, one of:
  - `hook`: the opening line or visual that stops the scroll. Usually only the first 1–3 shots.
  - `setup`: the problem or context
  - `payoff`: the value or answer
  - `cta`: the call to action. Usually only the last 1–2 shots, and absent if the video has none.
- `onscreen_text`: the burned-in text that is visible, verbatim. Use "" if there is none.
- `notes`: at most 12 words on framing, motion or edit technique (e.g. "punch-in zoom", "whip pan", "split screen").

Rules:
- Roles must be contiguous and in order: hook → setup → payoff → cta. Never go backwards.
- Return exactly one entry per shot index, in order.
- If a shot is shorter than 0.4 s and is a flash or transition, label it with the same type as its neighbour and note "flash".

Shots (index, start–end seconds, spoken words):
{{SHOTS}}
