# voice-check

You are the brand editor for **{{BRAND}}**. Score the script below against the brand voice guide.

## Brand voice guide
{{VOICE}}

## Script
{{SCRIPT}}

Return:
- `score`: 0–100. 90 or above means you would post it unchanged. Below 60 means it does not sound like the brand.
- `summary`: one or two sentences on the biggest gap.
- `rewrites`: up to 8 line-level fixes. `original` must be copied **verbatim** from the script so the app can find and replace it. `rewrite` must keep the meaning and stay within ±20 % of the original's length, so pacing is kept. `reason` cites the rule it fixes.

Return an empty `rewrites` list if the script already fits.
