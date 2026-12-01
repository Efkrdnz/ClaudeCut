# caption-writer

Write the post copy for a short vertical video.

## Brand
{{BRAND}}

## Brand voice
{{VOICE}}

## The video's script
{{SCRIPT}}

## Platforms it will go to
{{PLATFORMS}}

Return:
- `caption`: the body text shared by every platform.
  - The first line is a hook that works without sound and isn't the same as the video's first line.
  - Then 1–3 short lines of value or context.
  - Then one call to action that matches the script's CTA. If the script says "comment X", keep that exact keyword.
  - At most 400 characters. No hashtags in the caption itself.
- `hashtags`: 3–6 specific hashtags, without the `#`. Use a mix of niche and broad. Never use #fyp, #viral or #foryou.
- `youtube_title`: at most 60 characters, curiosity-driven, no clickbait the video doesn't pay off, no hashtags.

Follow the brand voice. Make no claims the script doesn't make.
