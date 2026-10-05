---
name: redo-scope
description: Which change type to use for a piece of user feedback, and what each one redoes. Use for every feedback.
---

# Change types and what they redo

| Feedback is about | Change | Redone | Untouched |
| --- | --- | --- | --- |
| What a scene says (narration wording, tone, length) | `narration` {sceneId, text} | that scene's voice-over and subtitles; a screen recording only if the new narration no longer fits it | everything else |
| Text shown on a title/transition card or a super | `onScreenText` {sceneId, text} | that scene's animation | recordings, narration |
| How a card looks or moves, a different image, logo size | `motion` {sceneId, instructions} | that scene's animation | recordings, narration |
| Colors, fonts, background, overall look | `style` {instructions} | all animations and clip composites (no re-recording) | recordings, narration |
| What happens on screen in a recording (different question, different button, show another feature in this scene) | `steps` {sceneId, steps, note?} | that scene's rehearsal and recording | other scenes, narration |
| A recording looks wrong but the steps are right (too fast, something covers the result, wait longer, scroll differently) | `rerecord` {sceneId, instructions} | that scene's rehearsal or recording | other scenes, narration |
| Scene order | `order` {sceneIds: every scene id in the new order} | assembly only | all assets |
| Remove a scene | `remove` {sceneId} | assembly only | all assets |
| What the video is about overall (other features, other audience) | `replan` {instructions} | everything from the storyboard on | deployment |

Guidance:
- "This part is too fast" on a screen recording → `rerecord` with instructions to add pauses or slow typing; on narration → `narration` with fewer words.
- "Start with the login feature" → `order` if a scene already shows it, otherwise `replan`.
- Several requests in one feedback → several changes, each with the smallest type.
- `steps` replaces the scene's whole step list: copy the unchanged steps and edit only what the user asked.
