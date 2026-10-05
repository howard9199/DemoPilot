---
name: action-scripts
description: The ActionScript format, target syntax and reliability rules for scripts the recorder replays. Use whenever writing or fixing a script.
---

# ActionScript format

```json
{
  "sceneId": "s01",
  "startUrl": "http://127.0.0.1:18801/",
  "viewport": { "width": 1920, "height": 1080 },
  "steps": [
    { "kind": "pause", "ms": 600 },
    { "kind": "type", "target": "Message input", "text": "Which player has played the most matches?", "charDelayMs": 30, "group": "ask", "afterMs": 400 },
    { "kind": "click", "target": "Send message", "group": "ask", "afterMs": 300 },
    { "kind": "waitFor", "target": "Copy reply", "timeoutMs": 180000, "maxShownMs": 2500 },
    { "kind": "pause", "ms": 2000 }
  ]
}
```

Step kinds:
- `click` / `hover`: `target`, optional `group` (steps that belong to one highlight), optional `afterMs` pause after the action.
- `type`: clicks the field `target`, then types `text` at `charDelayMs` per character (default 35). It does not press Enter.
- `waitFor`: waits until `target` is visible (or hidden with `"state": "hidden"`), up to `timeoutMs`. For slow responses set `maxShownMs`: the waiting time is fast-forwarded in the video to exactly that length (2000–3000 ms reads well).
- `pause`: pacing only. Never use pauses to wait for loading — use `waitFor`.

Targets — the name a viewer can read on screen:
- Plain text matches, in order: accessible role name (buttons, links, textboxes, ...), label, placeholder, then plain text; exact matches before partial ones. `aria-label`s count as names.
- `/regex/` for names that change, e.g. `/Used \d+ tools?/`.
- `css:<selector>` only for elements that have no visible name at all (for example a `<video>`); avoid otherwise.
- Pick names that are unique on the page; a partial name that also matches the sidebar or a previous message will click the wrong thing.

Reliability rules:
- The first step's target (or first non-pause step) must be visible right after the start page loads; the recorder waits for it before filming.
- Every scene starts from `startUrl` in a fresh browser with the login state. Do not depend on earlier scenes.
- After submitting anything asynchronous, `waitFor` the element that proves completion (e.g. a "Copy reply" button that only appears when an answer finished), not an element that exists from the start.
- End with a short `pause` (1500–2500 ms) on the result so the viewer can see it.
- For AI assistants keep prompts short and specific, and ask for brief answers when a long answer would scroll the result off screen.
- An AI product answers differently each time. Make the answer predictable: the prompt names the form and length of the answer ("one bar chart, no table", "two sentences"). If your rehearsals of one prompt gave different kinds of results (a chart once, text only the next time), change the prompt until they agree.
- DemoPilot rehearses your final script twice and sets every `waitFor` timeout to three times the longest wait it saw, so you do not need to guess timeouts. A script that passes only one of the two rehearsals is sent back.
- When a recording fails at a step, the same script is recorded again first; you are asked to change it only when the same step fails twice. So do not "fix" a script for a one-off slow answer.
