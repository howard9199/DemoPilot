# DemoPilot

DemoPilot turns a web project into a narrated, subtitled demo video. The full
design (in Chinese) is in [`docs/DESIGN.md`](docs/DESIGN.md); per-milestone specs
are in `docs/M<n>-spec.md`, decisions in `DECISIONS.md`, and the implementation
report in `REPORT.md`.

## Status

| Milestone | What works |
| --- | --- |
| M1 minimal pipeline | Hand-written storyboard + action scripts → preflight, TTS with word timestamps, headless screen recording with click log and sync marker, subtitles, Remotion compose, quality checks, resumable state machine |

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

# Resume an interrupted run: run again with the same id
./bin/demopilot.mjs run fixtures/badmintongpt --run-id <id>

# Acceptance checks: click-log vs. pixel timing, scene-length spread across runs
./bin/demopilot.mjs verify <run-id> [<run-id> ...]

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
  pipeline/           state machine (state.json) and step definitions
  schemas/            zod schemas for every JSON format
  tools/
    preflight/        environment checks with fixes
    browser/          visible-name element locator
    recorder/         Playwright recording, click log, sync marker, retiming
    tts/              Fish Audio TTS with timestamps, word alignment
    subtitles/        cue grouping and line wrapping, WebVTT
    compose/          Remotion render (runs in Docker)
    measure/          duration/subtitle checks, click-sync verification
  remotion/           Remotion composition
fixtures/badmintongpt/
scripts/              one-off verification scripts
tests/                unit tests (vitest)
```
