// Programmatic quality checks for M1: durations and subtitles (DESIGN.md §10).
import fs from "node:fs/promises";
import type { Storyboard } from "../../schemas/index.js";
import { run, probeVideo } from "../../util/proc.js";
import { MAX_LINE_CHARS, MAX_LINES, parseVtt } from "../subtitles/index.js";
import { MAX_OVERRUN_RATIO } from "../recorder/timeline.js";

export type MeasureItem = { name: string; value: number | string; threshold: string; pass: boolean };

// recordingMs is only set for screen-recording scenes.
export type SceneTiming = { sceneId: string; narrationMs: number; recordingMs?: number; sceneMs: number };

export type MeasureInput = {
  videoPath: string;
  storyboard: Storyboard;
  subtitlesPath: string; // .vtt
  scenes: SceneTiming[];
  expectFullResolution: boolean; // false for draft renders (scaled down)
  minDurationS?: number;
  maxDurationS?: number;
};

export async function measure(input: MeasureInput): Promise<{ pass: boolean; items: MeasureItem[] }> {
  const items: MeasureItem[] = [];
  const v = await probeVideo(input.videoPath);
  const { width, height } = input.storyboard.resolution;

  if (input.expectFullResolution) {
    items.push({ name: "resolution", value: `${v.width}x${v.height}`, threshold: `${width}x${height}`, pass: v.width === width && v.height === height });
  } else {
    const ok = Math.abs(v.width / v.height - width / height) < 0.01;
    items.push({ name: "aspect_ratio", value: (v.width / v.height).toFixed(3), threshold: (width / height).toFixed(3), pass: ok });
  }

  const minS = input.minDurationS ?? 30;
  const maxS = input.maxDurationS ?? 60;
  const durS = v.durationMs / 1000;
  items.push({ name: "total_duration_s", value: round(durS), threshold: `${minS}..${maxS}`, pass: durS >= minS && durS <= maxS });

  const audio = await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", input.videoPath]);
  items.push({ name: "has_audio", value: audio.stdout.trim() ? "yes" : "no", threshold: "yes", pass: !!audio.stdout.trim() });

  for (const s of input.scenes) {
    if (s.narrationMs > 0 && s.recordingMs !== undefined) {
      const ratio = s.recordingMs / s.narrationMs;
      items.push({
        name: `${s.sceneId}.recording_vs_narration`,
        value: round(ratio),
        threshold: `<= ${MAX_OVERRUN_RATIO}`,
        pass: ratio <= MAX_OVERRUN_RATIO,
      });
    }
    items.push({
      name: `${s.sceneId}.narration_fits_scene`,
      value: s.sceneMs - s.narrationMs,
      threshold: ">= 0 ms",
      pass: s.sceneMs >= s.narrationMs,
    });
  }

  const cues = parseVtt(await fs.readFile(input.subtitlesPath, "utf8"));
  let overlaps = 0;
  for (let i = 0; i + 1 < cues.length; i++) if (cues[i].endMs > cues[i + 1].startMs) overlaps++;
  items.push({ name: "subtitle_overlaps", value: overlaps, threshold: "0", pass: overlaps === 0 });
  const longest = Math.max(0, ...cues.flatMap((c) => c.lines.map((l) => l.length)));
  items.push({ name: "subtitle_max_line_chars", value: longest, threshold: `<= ${MAX_LINE_CHARS}`, pass: longest <= MAX_LINE_CHARS });
  const maxLines = Math.max(0, ...cues.map((c) => c.lines.length));
  items.push({ name: "subtitle_max_lines", value: maxLines, threshold: `<= ${MAX_LINES}`, pass: maxLines <= MAX_LINES });
  const lastEnd = Math.max(0, ...cues.map((c) => c.endMs));
  items.push({ name: "subtitles_within_video", value: lastEnd, threshold: `<= ${v.durationMs} ms`, pass: lastEnd <= v.durationMs + 50 });
  items.push({ name: "subtitle_cues", value: cues.length, threshold: "> 0", pass: cues.length > 0 });

  return { pass: items.every((i) => i.pass), items };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
