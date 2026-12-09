<!-- Header designed on the Claude Design canvas "DemoPilot README header", exported at 2x. -->
<p align="center">
  <img src="docs/assets/header.png" alt="DemoPilot: from project folder to finished demo video. Seven AI agents read your repo, run the app, rehearse and record the walkthrough, then cut it with voice-over and subtitles." width="100%">
</p>

<p align="center">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/node-%E2%89%A520-141A26?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-2347C7?logo=typescript&logoColor=white">
  <img alt="Claude Agent SDK" src="https://img.shields.io/badge/agents-Claude%20Agent%20SDK-D97757">
  <img alt="Remotion" src="https://img.shields.io/badge/render-Remotion%204-0B84F3">
  <img alt="Playwright" src="https://img.shields.io/badge/record-Playwright-2EAD33?logo=playwright&logoColor=white">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#review-points">Review points</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#command-line">Command line</a> ·
  <a href="#development">Development</a>
</p>

DemoPilot turns a web project into a narrated, subtitled demo video. Point it at
a local folder or a repository URL. A crew of AI agents reads the code, starts
the app on your machine, writes the storyboard, then rehearses and records each
scene in a real browser and cuts the result with voice-over, subtitles and title
cards. You stay in charge at five review points, and you can ask for changes in
plain words.

## Demo

<video src="https://github.com/user-attachments/assets/dfe137f0-16e4-40ca-a913-c0d936b7d6f2" controls width="100%"></video>

<p align="center"><sub>54 s, 1080p, with voice-over and subtitles. DemoPilot made this video of itself, from this repository. <a href="docs/assets/demo.mp4">Download the mp4</a>.</sub></p>

## Features

- **Reads the project.** The Analyst lists the features worth showing and finds the brand: logo, colors and images.
- **Runs it in place.** The Deployer starts the app on this machine without changing the project's files. Every agent step is checked against a snapshot of the folder.
- **Plans and rehearses.** The Director writes a storyboard with narration for each scene. The Operator turns each screen scene into an action script and rehearses it in a real browser, timed against the voiced narration.
- **Records and edits.** The narration voice comes with word timestamps. Each screen recording is synced to the voice-over by a click log, the camera zooms automatically from the clicks, and the subtitles follow the words. The Motion Designer adds title, transition and image cards. Remotion renders the result.
- **Checks its own work.** Programmatic checks plus a Reviewer agent at the rehearsal, scene and rough-cut levels. Anything that fails is sent back to the agent that made it.
- **You stay in charge.** A local website pauses at five review points. Write feedback in any language: the Orchestrator turns it into concrete changes, and only the affected scenes are redone.
- **Your choice of model.** Claude by default, and any agent can run on OpenAI instead, set per agent from the Settings page.

## Quick start

### Requirements

| | |
| --- | --- |
| Node.js 20+ and pnpm | runs DemoPilot |
| ffmpeg and ffprobe on `PATH` | audio and video processing |
| Docker | Remotion renders in a small container, because its compositor needs glibc ≥ 2.35 |
| API keys | Anthropic (or OpenAI) for the agents, Fish Audio for the narration voice |

### Install

```bash
git clone https://github.com/howard9199/DemoPilot.git
cd DemoPilot
pnpm install
pnpm exec playwright install chromium   # skip if a matching Chromium is already installed
docker build -t demopilot-render:1 -f docker/render.Dockerfile docker
./bin/demopilot.mjs preflight           # checks the environment and says how to fix what is missing
```

### Make a video

```bash
./bin/demopilot.mjs serve               # http://127.0.0.1:4317/
```

1. Open **Settings** (the sliders button at the top right) and enter your API keys. Each key is checked with its provider before it is saved to `.env`.
2. Enter a local project folder, or a repository URL to clone, and choose a length of 30–60 seconds.
3. Press **Start** (or **Clone and start** for a URL), and review the work at each of the five points.

To run without the website, use `./bin/demopilot.mjs auto ~/path/to/project --duration 45 --export out/`. Every review point is then approved automatically.

## How it works

| Stage | Who does it | Then you review |
| --- | --- | --- |
| Read the project | Analyst | 1 · Brief |
| Start the app, plan the scenes, design the look | Deployer, Director, Motion Designer | 2 · Storyboard |
| Rehearse each screen scene in a browser | Operator, checked by the Reviewer | 3 · Rehearsal |
| Voice the narration, record the scenes, build the cards, subtitle and cut | TTS, Playwright, Motion Designer, Remotion, checked by the Reviewer | 4 · Rough cut |
| Render the final video | Remotion | 5 · Final |

Each run is a resumable state machine (`state.json`): preflight, source snapshot, analyze, deploy, direct, style, rehearse, narration, record, scenes, subtitles, draft, measure and final, with a review point after each stage. Stop it at any time, and it picks up at the step where it stopped.

### The crew

Each agent is a Claude Agent SDK session (or an OpenAI Agents SDK session), started by the state machine at its step (`src/agents/runAgent.ts`). Prompts and skills live in `agents/<name>/`. The tools are in-process MCP servers (`src/mcp/`).

| Agent | Does | Built-in tools | DemoPilot tools | Writes |
| --- | --- | --- | --- | --- |
| Analyst | reads the project and writes the brief | Read, Glob, Grep | `project` (images, git summary, env names) | `brief.json`, `assets.json` |
| Deployer | starts the app on this machine | Read, Glob, Grep | `shell` (guarded), `browser` | `deployment.json`, login state |
| Director | plans the scenes, narration and steps | Read | `browser` | `storyboard.json` |
| Operator | rehearses and records the screen scenes | Read | `browser`, `rehearse` | `scenes/<id>/action-script.json` |
| Motion Designer | designs the look and builds the cards | Read | `motion` (preview stills) | `style.json`, `scenes/<id>/motion.json` |
| Reviewer | checks every result against the scene's criteria | Read | `review` (extracts frames) | `review-*.json` |
| Orchestrator | turns your messages into changes and picks what to redo | – | – | changes for the pipeline |

### Safety

- Agents cannot read `.env` files or keys (a PreToolUse hook), and shell output is masked with the values from `.env` files.
- The shell guard blocks git writes, public tunnels, and Docker operations outside `demopilot-*` projects and containers.
- Every agent step is bracketed by a snapshot of the project folder. Any change stops the run and is restored; the changed files are kept in `.demopilot/<run>/source-changes/`.
- Edits you make while a run is stopped or waiting for you are yours: when the run resumes, it takes the folder as it is then.

## Review points

`demopilot serve` starts the local website. The run pauses at five review points, one page each:

| Page | You can |
| --- | --- |
| 1 · Brief | choose the features to show, the audience and the length |
| 2 · Storyboard | edit narration, on-screen text and steps; reorder or remove scenes; upload or replace images; ask for a different style |
| 3 · Rehearsal | check the contact sheet and each scene's screenshots; give feedback per scene |
| 4 · Rough cut | play the draft scene by scene; give feedback per scene |
| 5 · Final | confirm, or send it back with feedback |

Text feedback goes to the Orchestrator agent, which turns it into concrete changes (`src/pipeline/changes.ts`). Only the affected scenes are redone: narration, recordings and clips are tracked per scene, and clips are cached by spec hash. Pages talk to the pipeline only through the JSON API in `src/server/api.ts`.

## Configuration

Keys and models are set on the **Settings** page, or in a `.env` file in the repository root. The server picks up changes from the next agent step, without a restart.

```ini
ANTHROPIC_API_KEY=...
FISH_SPEECH_API_KEY=...
```

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude agents (the default) |
| `FISH_SPEECH_API_KEY` | the narration voice (Fish Audio) |
| `OPENAI_API_KEY` | agents you move to OpenAI |
| `DEMOPILOT_MODEL` | the model for every agent; the default is `claude-opus-5-5` |
| `DEMOPILOT_MODEL_<AGENT>` | the model for one agent, for example `DEMOPILOT_MODEL_REVIEWER=openai:gpt-6-luna` |

Each run logs the models it used. To compare models on past runs, `pnpm tsx scripts/replay-reviewer.ts --model <model> [run-id ...]` replays the Reviewer's decisions with another model (see [`docs/RELIABILITY-AND-OPENAI.md`](docs/RELIABILITY-AND-OPENAI.md)).

## Command line

```bash
demopilot serve [--port 4317]                     # the website with the five review points
demopilot auto <project-dir> [--duration <s>]     # every step, review points approved automatically
       [--run-id <id>] [--stop-after <step>[:<scene>]] [--export <dir>]
demopilot run <fixture-dir> [--run-id <id>]       # render from a hand-written storyboard and action scripts
       [--stop-after <step>[:<scene>]] [--export <dir>]
demopilot preflight                               # environment checks, with fixes
demopilot verify <run-id>...                      # click-log vs. pixel timing, scene-length spread across runs
```

Run the same command with the same `--run-id` to resume an interrupted run. From a clone, call `./bin/demopilot.mjs` in place of `demopilot`.

Each run writes to `.demopilot/<run-id>/`:

```
state.json               pipeline and per-scene state
feedback.json            your messages to the Orchestrator, with its replies
brief.json, assets.json, storyboard.json, style.json
scenes/<scene-id>/
  action-script.json     the Operator's rehearsed steps
  narration.mp3, timestamps.json
  recording.webm         raw Playwright recording
  recording.mp4          trimmed at the sync marker, 30 fps
  clicks.json            click log
subtitles.vtt, subtitles.json
measure.json, measure-final.json
out/draft.mp4, out/final.mp4
```

## Development

```bash
pnpm serve:dev        # restarts on save (and stops a running pipeline, which you resume from the page)
pnpm test             # unit tests (vitest)
pnpm typecheck
npx tsx scripts/verify-m3.ts <run-id>            # acceptance checks for an auto run
npx tsx scripts/test-render-cache.ts <run-id>    # the per-scene render cache
npx tsx scripts/test-recorder-navigation.ts      # recording across page loads
```

The footer of every page shows the commit the server runs.

**Test targets.** `test-apps/notes-app` ("Jotter") is a dependency-free note app whose features sit behind sign-up and sign-in; it tests the login flow. `fixtures/badmintongpt` targets a local BadmintonGPT instance, started from its own folder (never copied or modified) with a compose override kept in this repository:

```bash
docker compose -p demopilot-bgpt --project-directory ~/ssd1/badmintonGPT \
  -f ~/ssd1/badmintonGPT/docker-compose.yml -f fixtures/badmintongpt/compose.override.yml \
  up -d --no-build gateway badminton-db
```

Its web UI is then at http://127.0.0.1:18771/.

### Project layout

```
src/
  cli.ts              command line
  agents/runAgent.ts  agent sessions (Claude Agent SDK or OpenAI), one per agent call
  mcp/                in-process MCP servers exposing tools to agents
  server/             local website: HTTP server, the API layer (api.ts), settings and the crew thread
  pipeline/           state machine (state.json): run.ts (fixtures), auto.ts (agents), produce*.ts (shared)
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
    compose/          Remotion render (in Docker), per-scene clips and render cache
    measure/          duration and subtitle checks, click-sync verification
  remotion/           Remotion compositions (SceneClip + Assembly, and DemoVideo for fixtures)
agents/<name>/        prompts and skills for the seven agents
web/                  the website's pages (plain HTML + JS modules, no build step); fonts/ holds the bundled OFL fonts
docs/                 design, specs and reports; assets/ holds the README's header and demo video
fixtures/badmintongpt/
test-apps/notes-app/
scripts/              verification scripts
tests/                unit tests (vitest)
```

## Status and documentation

DemoPilot is pre-release (0.1.0). All four milestones are built:

| Milestone | Scope |
| --- | --- |
| M1 · Minimal pipeline | hand-written storyboard and action scripts → TTS with word timestamps, screen recording with click log and sync marker, subtitles, Remotion compose, quality checks, resumable state |
| M2 · Content automation | Analyst, Deployer, Director and Operator agents; deploy in place; source snapshots |
| M3 · Visuals and quality | automatic camera, vector cursor and window background; Motion Designer cards; programmatic checks and the Reviewer; per-scene render cache |
| M4 · Human in the loop | the local website with five review points, direct edits, image uploads, and feedback through the Orchestrator |

- [`docs/DESIGN.md`](docs/DESIGN.md): the full design (in Chinese)
- `docs/M2-spec.md`, `docs/M3-spec.md`, `docs/M4-spec.md`: per-milestone specs
- [`docs/RELIABILITY-AND-OPENAI.md`](docs/RELIABILITY-AND-OPENAI.md): reliability work and running agents on OpenAI
- [`DECISIONS.md`](DECISIONS.md): design decisions; [`REPORT.md`](REPORT.md): the implementation report
