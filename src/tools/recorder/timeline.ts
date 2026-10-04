// Pure timing helpers for the recorder (unit-tested).
import type { SpeedSegment } from "../../schemas/index.js";

// A fast-forwarded span in the raw (post-marker, pre-speed-up) timeline.
export type RawSpan = { startMs: number; endMs: number; speed: number };

// Builds the raw spans to fast-forward: a wait longer than maxShownMs is shown
// for exactly maxShownMs.
export function speedSpanFor(startMs: number, endMs: number, maxShownMs: number | undefined): RawSpan | null {
  if (maxShownMs === undefined) return null;
  const dur = endMs - startMs;
  if (dur <= maxShownMs) return null;
  return { startMs, endMs, speed: dur / maxShownMs };
}

// Maps a raw time (ms after the sync marker) to the output timeline.
export function mapRawToOutput(rawMs: number, spans: RawSpan[]): number {
  let saved = 0;
  for (const s of spans) {
    if (rawMs <= s.startMs) break;
    const inside = Math.min(rawMs, s.endMs) - s.startMs;
    saved += inside - inside / s.speed;
  }
  return rawMs - saved;
}

export function outputSegments(spans: RawSpan[]): SpeedSegment[] {
  return spans.map((s) => ({
    startMs: Math.round(mapRawToOutput(s.startMs, spans)),
    endMs: Math.round(mapRawToOutput(s.endMs, spans)),
    speed: Math.round(s.speed * 100) / 100,
  }));
}

// Scene length rule (DESIGN.md §10): the scene lasts as long as the narration
// plus 0.5 s, or as long as the recording if that is longer.
export const NARRATION_TAIL_MS = 500;
export function sceneDurationMs(narrationMs: number, recordingMs: number): number {
  return Math.max(narrationMs + NARRATION_TAIL_MS, recordingMs);
}

// How long the recorder should keep holding after the last action so the
// recording covers the narration.
export function holdMsAfterLastAction(outputElapsedMs: number, narrationMs: number): number {
  return Math.max(0, narrationMs + NARRATION_TAIL_MS - outputElapsedMs);
}

// Recording longer than narration by more than 20% fails measurement.
export const MAX_OVERRUN_RATIO = 1.2;
export function recordingOverrun(narrationMs: number, recordingMs: number): { ratio: number; pass: boolean } {
  if (narrationMs <= 0) return { ratio: 0, pass: true };
  const ratio = recordingMs / narrationMs;
  return { ratio, pass: ratio <= MAX_OVERRUN_RATIO };
}

// Index of the first frame after the sync marker, given per-frame "is marker" flags.
// Returns -1 when no marker run is found.
export function firstFrameAfterMarker(isMarker: boolean[]): number {
  const start = isMarker.indexOf(true);
  if (start < 0) return -1;
  let i = start;
  while (i < isMarker.length && isMarker[i]) i++;
  return i < isMarker.length ? i : -1;
}
