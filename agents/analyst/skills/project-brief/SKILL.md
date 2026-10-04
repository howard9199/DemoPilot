---
name: project-brief
description: Field-by-field guidance for the project brief and asset list output, including how to rate demo value. Use when writing the final output.
---

# Writing the project brief

- `name`: the product name as users see it (brand casing).
- `purpose`: one or two plain sentences: who uses it and what they get.
- `techStack`: main languages, frameworks and services.
- `hasWebUi`: true only if a browser UI exists that a viewer could see.
- `features`: 4–8 user-facing features. `id` is a short slug. `description` says what the user does and sees. `demoValue`:
  - high — visible result, fast (< 20 s), deterministic enough that a scripted replay looks the same each time.
  - medium — useful but slower, wordy, or partly invisible.
  - low — admin/settings, external services that may be down, long-running jobs, anything showing secrets.
  `reason` explains the rating; `evidence` lists files (README sections, components, routes).
- `startup`: `summary` in one or two sentences, `commands` copied verbatim from docs/scripts, `docs` = files you read, `defaultUrl` if documented.
- `envVars`: required ones first. `present` = the name has a non-empty value in the project's `.env` (do not output values).
- `requiresLogin`: "yes" if the main UI needs an account; "no" if it opens directly; "unknown" if you cannot tell.
- `risks`: concrete, e.g. "docker-compose.yml starts a cloudflared tunnel to the public hostname", "containers use fixed container_name values that clash with a running instance", "feature X calls a paid API".

# Asset list

- `images`: logos, product screenshots, diagrams that could appear in a video. Skip favicons smaller than 64 px, test fixtures and vendor assets. `id` is a slug, `source` is "project", `purpose` e.g. "primary logo", "horizontal lockup", "architecture diagram".
- `brand`: `colors` — 3 to 6 `#rrggbb` values, most important first (primary brand color, secondary, background, text); take them from the logo and the theme, not from screenshots of third-party content. `fonts` — the UI font family names as written in CSS (first family of the main `font-family`). `notes` — where you found them.
