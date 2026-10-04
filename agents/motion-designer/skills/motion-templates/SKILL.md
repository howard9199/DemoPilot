---
name: motion-templates
description: The scene templates (title, transition, image, screen super) and how to fill them well. Use when writing motion specs.
---

# Motion templates

One spec per storyboard scene, keyed by scene id; the template must match the scene type.

- **title** — `{ "template": "title", "title": "...", "subtitle": "...", "logo": "<asset id>", "durationS": 3.5 }`
  - Opening card: product name or a short promise as `title` (≤ 40 characters), the value proposition as `subtitle` (≤ 70 characters).
  - If the logo already contains the product name (a "lockup" or wordmark), do not repeat the name as `title`; use the promise instead ("Your badminton match analyst").
  - Closing card: a call to action or the product name with its URL-free tagline.
  - `durationS` 3–5. The scene lasts at least as long as its narration anyway.
- **transition** — `{ "template": "transition", "text": "...", "durationS": 1.4 }` — a full-screen color panel that sweeps in and out. `text` (≤ 30 characters) names the next idea ("Charts on demand"). Keep 1.2–2 s.
- **image** — `{ "template": "image", "image": "<asset id>", "caption": "...", "durationS": 6 }` — a diagram or picture on a card with a slow push-in. Only for images from the asset list.
- **screen** — `{ "template": "screen", "super": { "text": "...", "fromS": 0.5, "toS": 3.5 } }` — optional lower-left label over the product window during the first seconds. ≤ 32 characters, 2–4 s long, at most one per scene. Omit `super` when the narration already says it all.

Text rules: sentence case, no trailing period, English, no claims the storyboard does not make.
