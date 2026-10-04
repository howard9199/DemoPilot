---
name: reading-a-codebase
description: How to read an unfamiliar project quickly and find its purpose, web UI, startup commands and features. Use at the start of every analysis.
---

# Reading a codebase quickly

Read in this order and stop going deeper once you can answer the brief's questions:

1. `git_summary` — top-level layout and recent commits show what is active.
2. README, then `docs/` (DEPLOY, DESIGN, TASK files are gold). CLAUDE.md / AGENTS.md often summarize architecture and commands.
3. Startup files: `docker-compose.yml`, `Dockerfile`, `package.json` (scripts), `pyproject.toml`, `Makefile`, `Procfile`, `.env.example`.
4. The web UI entry point and routes/pages, to confirm which features a user can actually reach.

Tips:
- Use Grep for words like `route`, `path=`, `<Route`, `app.get(`, `@app.`, `title`, `placeholder` to find screens.
- Vendored or generated folders (`vendor/`, `dist/`, `node_modules/`) describe dependencies, not the product. Skim only if the README points at them.
- Example questions or prompts in README/docs are the best demo material for AI assistants: they are what the authors want to show.
- Prefer what docs say the product does over guessing from code, but confirm a feature exists in the UI before rating it high.
