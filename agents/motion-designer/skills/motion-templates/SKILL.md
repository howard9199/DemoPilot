---
name: motion-templates
description: The scene templates (title, transition, image, screen super) and how to fill them well. Use when writing motion specs.
---

# Motion templates

One spec per storyboard scene, keyed by scene id; the template must match the scene type.

- **title** — `{ "template": "title", "title": "...", "subtitle": "...", "logo": "<asset id>", "logoPlate": "none", "durationS": 3.5 }`
  - `title`, `subtitle` and `logo` are each optional, but a card shows at least one. A card with only a logo shows it larger.
  - `logoPlate` (`"none"`, `"light"` or `"dark"`) draws a rounded white or near-black plate behind the logo. Use it when the logo is not readable on the background — for example a logo with dark lettering on a dark card. DemoPilot measures the logo's contrast against the background (or plate) and rejects a spec where more than 20% of the logo is below 2:1; the error says what to change.
  - Opening card: product name or a short promise as `title` (≤ 40 characters), the value proposition as `subtitle` (≤ 70 characters).
  - If the logo already contains the product name (a "lockup" or wordmark), do not repeat the name as `title`; use the promise instead ("Your badminton match analyst").
  - Closing card: a call to action or the product name with its URL-free tagline.
  - `durationS` 3–5. The scene lasts at least as long as its narration anyway.
- **transition** — `{ "template": "transition", "text": "...", "durationS": 1.4 }` — a full-screen color panel that sweeps in and out. `text` (≤ 30 characters) names the next idea ("Charts on demand"). Keep 1.2–2 s.
- **image** — `{ "template": "image", "image": "<asset id>", "caption": "...", "durationS": 6 }` — a diagram or picture on a card with a slow push-in. Only for images from the asset list.
- **screen** — `{ "template": "screen", "super": { "text": "...", "fromS": 0.5, "toS": 3.5 } }` — optional lower-left label over the product window during the first seconds. ≤ 32 characters, 2–4 s long, at most one per scene. Omit `super` when the narration already says it all.

Text rules: sentence case, no trailing period, English, no claims the storyboard does not make.
