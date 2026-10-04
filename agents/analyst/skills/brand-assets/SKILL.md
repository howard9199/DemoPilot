---
name: brand-assets
description: How to recognize logos and brand images among a project's image files. Use when building the asset list.
---

# Recognizing brand assets

- Logos usually live in `images/logo`, `public/`, `assets/brand`, `static/`, or are referenced from the README header (`<img src=...>` at the top).
- Names containing `logo`, `lockup`, `mark`, `icon`, `brand` are candidates. A "lockup" combines the mark and the product name; prefer it as the primary logo for title cards, and the square mark for small placements.
- Prefer SVG over PNG for logos; among PNGs prefer the largest.
- Diagrams referenced from README sections like "Architecture" are useful explanatory images.
- Do not include screenshots of other products, vendor logos, or images under `vendor/` or `node_modules/`.

# Brand colors and fonts

- Logos: `extract_colors` on the SVG shows its fill colors; the most saturated one is usually the primary brand color.
- Themes: look for CSS custom properties (`--primary`, `--brand`, `--accent`), Tailwind `theme.extend.colors`, design token files, or the `theme-color` meta tag.
- Fonts: grep for `font-family`, `@font-face`, Google Fonts links, or `fontFamily` in Tailwind config.
- Prefer colors that appear both in the logo and in the UI.
