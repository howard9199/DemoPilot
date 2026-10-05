# DemoPilot

DemoPilot turns a web project into a narrated, subtitled demo video. The full
design (in Chinese) is in [`docs/DESIGN.md`](docs/DESIGN.md); per-milestone specs
are in `docs/M<n>-spec.md`, decisions in `DECISIONS.md`, and the implementation
report in `REPORT.md`.

## Status

| Milestone | What works |
| --- | --- |
| M1 minimal pipeline | Hand-written storyboard + action scripts → preflight, TTS with word timestamps, headless screen recording with click log and sync marker, subtitles, Remotion compose, quality checks, resumable state machine |
| M4 human in the loop | Local website (`demopilot serve`) with the five review points, direct edits, image uploads, text feedback interpreted by the Orchestrator agent, and redo limited to the affected scenes |
| M3 visuals and quality | Automatic camera from the click log, vector cursor and window background; Motion Designer (brand-based style, title / transition / image scenes); programmatic checks plus a Reviewer agent at rehearsal, scene and rough-cut level with send-back to the producing agent; per-scene render cache |
| M2 content automation | `demopilot auto <project-dir>`: Analyst, Deployer, Director and Operator agents (Claude Agent SDK) read the project, deploy it in place, plan the storyboard and write rehearsed action scripts; the project folder is protected by source snapshots |

## Requirements

- Node 20+ and pnpm
- ffmpeg / ffprobe on `PATH`
- Docker (Remotion rendering runs in a small container, because the Remotion
  compositor needs glibc ≥ 2.35)
- A `.env` file in the repo root:

```
ANTHROPIC_API_KEY=...
FISH_SPEECH_API_KEY=...
```

## Setup

```bash
pnpm install
pnpm exec playwright install chromium        # skip if a matching Chromium is already installed
docker build -t demopilot-render:1 -f docker/render.Dockerfile docker
./bin/demopilot.mjs preflight
```

## Usage

```bash
# Render a video from a fixture (storyboard.json + action-scripts/<scene>.json)
./bin/demopilot.mjs run fixtures/badmintongpt [--run-id <id>] [--export out/m1]

# Let the agents do everything for a local project folder (M2)
./bin/demopilot.mjs auto ~/path/to/project [--run-id <id>] [--duration 45] [--export out/m2]

# Website with the five review points (M4): http://127.0.0.1:4317/
./bin/demopilot.mjs serve [--port 4317]
# While changing DemoPilot's code: restarts on save (and stops a running
# pipeline, which you resume from the page). The footer shows the server's commit.
pnpm serve:dev

# Resume an interrupted run: run again with the same id
./bin/demopilot.mjs run fixtures/badmintongpt --run-id <id>

# Acceptance checks: click-log vs. pixel timing, scene-length spread across runs
./bin/demopilot.mjs verify <run-id> [<run-id> ...]

# M3 acceptance checks for an auto run, and the render-cache test
npx tsx scripts/verify-m3.ts <run-id>
npx tsx scripts/test-render-cache.ts <run-id>

# Unit tests and type check
pnpm test
pnpm typecheck
```

Each run writes to `.demopilot/<run-id>/`:

```
state.json               pipeline and per-scene state
storyboard.json
scenes/<scene-id>/
  action-script.json
  narration.mp3, timestamps.json
  recording.webm         raw Playwright recording
  recording.mp4          trimmed at the sync marker, 30 fps
  clicks.json            click log
subtitles.vtt, subtitles.json
measure.json, measure-final.json
out/draft.mp4, out/final.mp4
```

## Agents (M2)

Each agent is a pre-defined Claude Agent SDK session started by the state
machine at its step (`src/agents/runAgent.ts`). Prompts and skills live in
`agents/<name>/` (`prompt.md`, `skills/<skill>/SKILL.md`, loaded as a local
plugin). Tools are in-process MCP servers (`src/mcp/`).

| Agent | Built-in tools | DemoPilot tools | Output |
| --- | --- | --- | --- |
| Analyst | Read, Glob, Grep | `project` (images, git summary, env names) | `brief.json`, `assets.json` |
| Deployer | Read, Glob, Grep | `shell` (guarded), `browser` | `deployment.json`, login state |
| Director | Read | `browser` | `storyboard.json` |
| Operator | Read | `browser`, `rehearse` | `scenes/<id>/action-script.json` |
| Motion Designer | Read | `motion` (preview stills) | `style.json`, `scenes/<id>/motion.json` |
| Reviewer | Read | `review` (extract frames) | `review-*.json` |
| Orchestrator | – | – | changes for the pipeline (website feedback) |

Safety rails: agents cannot read `.env` files or keys (a PreToolUse hook),
shell output is masked with the values from `.env` files, the shell guard blocks
git writes, public tunnels and docker operations outside `demopilot-*`
projects/containers, and every agent step is bracketed by a source snapshot of
the project folder (any change stops the run and is restored).

The model defaults to `claude-opus-5-5`. `DEMOPILOT_MODEL` changes it for every agent and `DEMOPILOT_MODEL_<AGENT>` for one agent (for example `DEMOPILOT_MODEL_REVIEWER=openai:gpt-6-luna`; OpenAI agents need `OPENAI_API_KEY` in `.env`). Each run logs the models it used. `pnpm tsx scripts/replay-reviewer.ts --model <model> [run-id ...]` replays past Reviewer decisions with another model (see `docs/RELIABILITY-AND-OPENAI.md`).

## Website (M4)

`demopilot serve` starts a local site. Pick a project folder (or a repository
URL), and the run pauses at five review points, one page each:

| Page | You can |
| --- | --- |
| 1. Brief | choose the features to show, the audience and the length |
| 2. Storyboard | edit narration, on-screen text and steps; reorder or remove scenes; upload or replace images; ask for a different style |
| 3. Rehearsal | check the contact sheet and each scene's screenshots; give feedback per scene |
| 4. Rough cut | play the draft scene by scene; give feedback per scene |
| 5. Final | confirm, or send it back with feedback |

Text feedback (any language) goes to the Orchestrator agent, which turns it
into concrete changes (`src/pipeline/changes.ts`). Only the affected scenes
are redone: narration, recordings and clips are tracked per scene and clips
are cached by spec hash. Pages talk to the pipeline only through the JSON API
in `src/server/api.ts`.

## Test apps

`test-apps/notes-app` ("Jotter") is a dependency-free note app whose features
sit behind sign-up and sign-in. It is the test target for the login flow.

## Fixture: BadmintonGPT

`fixtures/badmintongpt` targets a local BadmintonGPT instance started from its
own folder (never copied or modified) with a compose override kept in this repo:

```bash
docker compose -p demopilot-bgpt --project-directory ~/ssd1/badmintonGPT \
  -f ~/ssd1/badmintonGPT/docker-compose.yml -f fixtures/badmintongpt/compose.override.yml \
  up -d --no-build gateway badminton-db
```

The WebUI is then at http://127.0.0.1:18771/.

## Layout

```
src/
  cli.ts              command line
  agents/runAgent.ts  Claude Agent SDK wrapper (one session per agent call)
  mcp/                in-process MCP servers exposing tools to agents
  server/             local website: HTTP server and the API layer (api.ts)
  pipeline/           state machine (state.json): run.ts (M1), auto.ts (M2), produce.ts (shared)
  schemas/            zod schemas for every JSON format
  tools/
    preflight/        environment checks with fixes
    camera/           camera keyframes and cursor path from the click log
    review/           frame extraction and contact sheets
    guard/            source snapshot / diff / restore for the project folder
    shell/            guarded shell, background processes, secret masking
    rehearse/         replays an action script with screenshots, no recording
    browser/          visible-name element locator, interactive browser session for agents
    recorder/         Playwright recording, click log, sync marker, retiming
    tts/              Fish Audio TTS with timestamps, word alignment
    subtitles/        cue grouping and line wrapping, WebVTT
    compose/          Remotion render (runs in Docker), per-scene clips and render cache
    measure/          duration/subtitle checks, click-sync verification
  remotion/           Remotion compositions (DemoVideo for M1, SceneClip + Assembly for M3)
agents/<name>/        prompts and skills (analyst, deployer, director, operator, motion-designer, reviewer, orchestrator)
web/                  the website's pages (plain HTML + JS modules)
fixtures/badmintongpt/
test-apps/notes-app/
scripts/              one-off verification scripts
tests/                unit tests (vitest)
```
