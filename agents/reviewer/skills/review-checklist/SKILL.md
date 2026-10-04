---
name: review-checklist
description: The first-version quality checklist for demo video reviews at each stage (rehearsal screenshots, scene clips, rough cut). Use for every review.
---

# Review checklist (v1)

## All stages
1. **Acceptance criteria** — each one is visibly satisfied.
2. **Complete screens** — no loading spinners, error messages, blank or half-rendered pages where a result should be.
3. **No secrets** — no API keys, tokens, passwords, private emails or personal data on screen. Settings or account pages are a failure.
4. **English** — UI text the viewer is meant to read and all generated text are English.

## Known limitations (note them in `checked`, do not fail for them)
- Data left behind by earlier rehearsals in the same app instance (for example extra entries in a chat history or list) — the producer cannot remove it. Fail only if it hides the result, shows errors, or shows private data.

## Rehearsal (screenshots after each step)
5. The final screenshot shows the result the scene is about, not an intermediate state.
6. The steps act on the right elements (the typed text is in the intended box, the right button was used).

## Scene clips (frames of the rendered clip)
7. **Camera** — zoomed frames keep the element being used in view; nothing important is cut at the frame edge; the zoom returns to the full window by the end.
8. **Readable text** — titles, supers and product text are legible; text has enough contrast against its background.
9. **Logo** — complete, not stretched or squashed, not cropped, not blurry.
10. **Layout** — title and transition text centered or aligned as designed, no overlaps, nothing outside the frame.
11. **Cursor** — visible on screen recordings and pointing at what is being clicked.

## Rough cut (contact sheet of the whole video + timing data)
12. **Subtitle sync** — subtitles match the narration of the scene they appear in (check the cue list against scene boundaries); no subtitle covers the key content.
13. **Pacing** — slow waits are fast-forwarded (a speed badge is visible), results stay on screen long enough to read, no scene is just a static screen for long.
14. **Flow** — the video opens with a title, scenes follow the storyboard order, transitions separate topics, and it ends on a clear final frame.
15. **Consistency** — one visual style throughout.
