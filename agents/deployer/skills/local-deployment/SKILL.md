---
name: local-deployment
description: Patterns for starting a project's web UI locally and in isolation (docker compose overrides, background processes, ports). Use when deploying.
---

# Local, isolated deployment

## Docker Compose projects

Run the project's own compose file from its folder, plus an override kept in the DemoPilot workspace:

```bash
docker compose -p demopilot-<name> \
  --project-directory <project> \
  -f <project>/docker-compose.yml \
  -f <workspace>/compose.override.yml \
  up -d --no-build <web-service> <its-dependencies>
```

- `-p demopilot-<name>` is mandatory for state-changing compose commands (DemoPilot blocks others). It keeps networks and volumes separate from any production instance of the same project.
- Name only the services the UI needs. Leave out tunnels (cloudflared), monitoring, one-shot jobs behind profiles.
- Override every fixed `container_name` with `demopilot-<name>-<service>`; otherwise compose would try to reuse the production container's name.
- Publish the web port on loopback only, in the override:

```yaml
services:
  web:
    container_name: demopilot-myapp-web
    ports:
      - "127.0.0.1:18801:8080"
```

- Check `docker image ls` first; if the image already exists use `--no-build`. Build only when it does not.
- Environment: compose reads the project's `.env` automatically when `--project-directory` points at the project. `${VAR:?message}` interpolations fail if a variable is missing; if a required variable belongs only to a service you are not starting (e.g. a tunnel token), it still must be set for interpolation — provide a harmless placeholder through an extra env file in the workspace (`--env-file <project>/.env --env-file <workspace>/demo.env`) rather than editing the project.
- Health: `docker compose -p ... ps` shows health status; wait for `healthy` before opening the UI. Containers may take 30–60 s.
- Stop command to report: `docker compose -p demopilot-<name> --project-directory <project> -f ... -f ... down` (without `-v`, keep volumes).

## Process-based projects (node, python)

- Start with `start_background` using the documented command; set the port through the documented env var or flag (`PORT=18801 npm start`).
- Installing dependencies writes into the project (node_modules, .venv). Only do it if those folders are git-ignored and missing; never change lock files (`npm ci`, not `npm install`; `uv sync --frozen`).
- Poll with `http_check` until it answers.

## Before you return

- `http_check` the URL and open it with `browser_open`; view the screenshot. Wait and re-check if you see a loading screen.
- Report `url` exactly as a browser should open it, e.g. `http://127.0.0.1:18801/`.
