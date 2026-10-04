---
name: visual-style
description: How to derive the video's visual style (palette, fonts, background, window, motion) from a product's brand. Use when choosing the style.
---

# Visual style

Fields (all colors `#rrggbb`):

- `palette.primary` — the brand's main color (logo or main buttons). Transition panels and supers use it with white text, so it must be dark or saturated enough for white text (contrast ≥ 4.5:1). Darken it if needed.
- `palette.accent` — a lighter or complementary brand color; used for the title underline and click ripples.
- `palette.background` / `backgroundAlt` — the canvas behind the product window and behind title cards. Title text is drawn in `palette.text`, so pair a dark background with light text or the reverse. A deep, slightly desaturated version of the brand color works well; a gradient from `background` to `backgroundAlt` at `background.angle` degrees (e.g. 135) adds depth.
- `palette.surface` — card color behind images (usually white).
- `palette.text` / `mutedText` — title and subtitle colors on the background.
- `fonts.heading` / `fonts.body` — only these are installed: Inter, Roboto, Lato, Open Sans, Noto Sans, Noto Serif, DejaVu Sans. Pick the closest match to the brand's font; Inter is a safe default.
- `window.scale` 0.84–0.88 (product window width / frame width), `window.radius` 12–20, `window.shadow` 0.5–0.9.
- `motion.titleIn` rise | fade | scale; `motion.transition` wipe | fade | slide; `motion.speed` calm (enterprise, analytical) or brisk (consumer, playful).
- `titleLayout` center (default) or left.
- `logoAssetId` — the asset id of the primary logo.

Check in previews: title text readable on the background, logo not tiny (it is drawn 150 px tall), colors consistent with the product screenshots.
