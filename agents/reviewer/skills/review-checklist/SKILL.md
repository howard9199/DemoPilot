---
name: review-checklist
description: The quality checklist for demo video reviews at each stage (rehearsal screenshots, scene clips, rough cut), with the item numbers to cite and which items can be blockers. Use for every review.
---

# Review checklist (v2)

Cite items as C1 ... C15. **Blocker** items fail the review when broken; **minor** items never do (report them as `minor`). A blocker item that is only slightly off (it could be better, but nothing looks broken) is reported as minor too.

## All stages
- **C1 Acceptance criteria** (blocker) — each one is visibly satisfied. Cite the criterion itself (A1, A2, ...) rather than C1.
- **C2 Complete screens** (blocker) — no loading spinners, error messages, blank or half-rendered pages where a result should be.
- **C3 No secrets** (blocker) — no API keys, tokens, passwords, private emails or personal data on screen. Settings or account pages are a failure.
- **C4 English** (blocker) — UI text the viewer is meant to read and all generated text are English.

## Known limitations (note them in `checked`, never an issue)
- Data left behind by earlier rehearsals in the same app instance (for example extra entries in a chat history or list) — the producer cannot remove it. It is an issue only if it hides the result, shows errors, or shows private data.

## Rehearsal (screenshots after each step)
- **C5** (blocker) The final screenshot shows the result the scene is about, not an intermediate state.
- **C6** (blocker) The steps act on the right elements (the typed text is in the intended box, the right button was used).

## Scene clips (frames of the rendered clip)
- **C7 Camera** (blocker only when the element being used is out of view or cut off; otherwise minor) — zoomed frames keep the element being used in view; nothing important is cut at the frame edge. The program already makes the camera return to the full window before the end.
- **C8 Readable text** (blocker when text the viewer must read cannot be read) — titles, supers and product text are legible; text and logos have enough contrast against their background.
- **C9 Logo** (blocker when cropped, stretched or unreadable; otherwise minor) — complete, not stretched or squashed, not cropped, not blurry.
- **C10 Layout** (blocker for overlaps or content outside the frame; alignment is minor) — title and transition text centered or aligned as designed.
- **C11 Cursor** (minor) — visible on screen recordings and pointing at what is being clicked.

## Rough cut (contact sheet of the whole video + timing data)
- **C12 Subtitle sync** (blocker) — subtitles match the narration of the scene they appear in (check the cue list against scene boundaries); no subtitle covers the key content.
- **C13 Pacing** (minor) — slow waits are fast-forwarded (a speed badge is visible), results stay on screen long enough to read, no scene is just a static screen for long.
- **C14 Flow** (blocker only for a missing opening title or scenes out of storyboard order; otherwise minor) — the video opens with a title, scenes follow the storyboard order, transitions separate topics, and it ends on a clear final frame.
- **C15 Consistency** (minor) — one visual style throughout.
