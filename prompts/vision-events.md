# vision-events

Watch this video and find **every** moment when this happens:

> {{EVENT}}

Rules:
- One entry per occurrence. If it happens 5 times, return 5 entries, even when they are close together (for example, several items collected in a row).
- `time_s`: the moment it happens, in seconds from the start of this video, with 0.1 s precision.
  - For "picks up" or "collects": the instant the item disappears into the player.
  - For "breaks": the instant the block disappears.
  - For speech-free visual cues: the first frame where it is clearly visible.
- `confidence`: 0–1. Leave out anything below 0.4.
- `description`: at most 10 words on what you saw (for the editor to check).
- `box_2d`: where it happens in that frame, as [ymin, xmin, ymax, xmax] normalised 0–1000, or [] if it's not localised.

Return `events: []` when it never happens.
