---
name: pacing
description: How to fit a script's on-screen duration to the scene's narration. Use when checking rehearsal results.
---

# Pacing

- The scene lasts as long as its narration (plus 0.5 s). The recorder holds the final frame after your last step until the narration ends, so a script may be shorter than the narration, but it must not be longer than about 1.15 × the estimated duration — recordings more than 20% longer than the narration fail quality checks.
- Target a projected duration (from `rehearse_action_script`) between 0.6× and 1.0× of the scene's estimated duration.
- Too long: shorten typed text, lower `charDelayMs` (not below 20), reduce `afterMs` and pauses, lower `maxShownMs` (not below 1500).
- Too short: lengthen the final pause or `afterMs` on key moments so the viewer sees the result while the narration explains it.
- Typing speed: 30 ms per character reads naturally; a 60-character question takes about 2 s.
