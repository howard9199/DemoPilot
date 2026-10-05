// First layer of checks per scene (DESIGN.md §3 "Reviewer loop", docs/M3-spec.md):
// measurable problems are caught by code before the Reviewer looks at anything.
import type { CheckResult, ClickLog } from "../../schemas/index.js";
import { spawn } from "node:child_process";
import { run } from "../../util/proc.js";
import { cameraChecks, cameraKeyframes } from "../camera/index.js";
import { MAX_OVERRUN_RATIO } from "../recorder/timeline.js";

// Calibrated on the M2 BadmintonGPT recordings: healthy scenes hold still for
// 59–62% of their length (reading results), so the ratio limit is 0.75.
export const FREEZE = { minFreezeS: 2, maxRatio: 0.75, maxLongestS: 8, noise: 0.003 };

export type Freeze = { startS: number; endS: number };

export function parseFreezes(ffmpegLog: string, durationS: number): Freeze[] {
  const starts = [...ffmpegLog.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => parseFloat(m[1]));
  const ends = [...ffmpegLog.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => parseFloat(m[1]));
  return starts.map((s, i) => ({ startS: s, endS: ends[i] ?? durationS }));
}

export function freezeStats(freezes: Freeze[], durationS: number) {
  const total = freezes.reduce((a, f) => a + (f.endS - f.startS), 0);
  const longest = Math.max(0, ...freezes.map((f) => f.endS - f.startS));
  return { ratio: durationS > 0 ? total / durationS : 0, longestS: longest };
}

export async function detectFreezes(videoPath: string, durationS: number): Promise<Freeze[]> {
  const r = await run("ffmpeg", [
    "-v", "info", "-i", videoPath,
    "-vf", `scale=480:-2,freezedetect=n=${FREEZE.noise}:d=${FREEZE.minFreezeS}`,
    "-an", "-f", "null", "-",
  ]);
  return parseFreezes(r.stderr, durationS);
}

// A frame is blank when nearly all of it is one color (a page that went white
// after a submit, an empty panel). Short blank spans (page transitions) are fine.
export const BLANK = { dominantShare: 0.97, maxSpanS: 0.4, fps: 10 };

// Share of the most common (coarsely quantized) color in each frame of a small RGB stream.
export function dominantShares(rgb: Buffer, w: number, h: number): number[] {
  const size = w * h * 3;
  const out: number[] = [];
  for (let off = 0; off + size <= rgb.length; off += size) {
    const counts = new Map<number, number>();
    let best = 0;
    for (let i = off; i < off + size; i += 3) {
      const k = ((rgb[i] >> 3) << 10) | ((rgb[i + 1] >> 3) << 5) | (rgb[i + 2] >> 3);
      const n = (counts.get(k) ?? 0) + 1;
      counts.set(k, n);
      if (n > best) best = n;
    }
    out.push(best / (w * h));
  }
  return out;
}

// Longest run of blank frames, in seconds.
export function longestBlankS(shares: number[], fps = BLANK.fps): number {
  let run = 0;
  let best = 0;
  for (const s of shares) {
    run = s >= BLANK.dominantShare ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best / fps;
}

export async function detectBlank(videoPath: string): Promise<number> {
  const w = 64;
  const h = 36;
  const rgb = await new Promise<Buffer>((resolve, reject) => {
    const p = spawn("ffmpeg", ["-v", "error", "-i", videoPath, "-vf", `fps=${BLANK.fps},scale=${w}:${h}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", reject);
    p.on("close", () => resolve(Buffer.concat(chunks)));
  });
  return longestBlankS(dominantShares(rgb, w, h));
}

const item = (name: string, value: number | string, threshold: string, pass: boolean) => ({ name, value, threshold, pass });
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export async function checkScreenScene(args: {
  sceneId: string;
  recordingPath: string;
  clickLog: ClickLog;
  narrationMs: number;
  sceneMs: number;
}): Promise<CheckResult> {
  const { clickLog, narrationMs, sceneMs } = args;
  const durS = clickLog.durationMs / 1000;
  const freezes = await detectFreezes(args.recordingPath, durS);
  const fz = freezeStats(freezes, durS);
  const blankS = await detectBlank(args.recordingPath);
  const view = { w: 1920, h: 1080 };
  const kfs = cameraKeyframes(clickLog.events, sceneMs, view, clickLog.speedSegments);
  const cam = cameraChecks(kfs, clickLog.events, view);
  const items = [
    item("blank_screen_s", r3(blankS), `<= ${BLANK.maxSpanS} (frames >= ${BLANK.dominantShare * 100}% one color)`, blankS <= BLANK.maxSpanS),
    item("freeze_ratio", r3(fz.ratio), `<= ${FREEZE.maxRatio} (still spans >= ${FREEZE.minFreezeS} s)`, fz.ratio <= FREEZE.maxRatio),
    item("longest_freeze_s", r3(fz.longestS), `<= ${FREEZE.maxLongestS}`, fz.longestS <= FREEZE.maxLongestS),
    item("camera_out_of_frame", cam.outOfFrame, "0 keyframes", cam.outOfFrame === 0),
    item("targets_outside_camera", cam.clippedTargets, "0 events", cam.clippedTargets === 0),
    item("camera_max_scale", r3(cam.maxScale), "> 1 when the scene has actions", clickLog.events.length === 0 || cam.maxScale > 1.01),
    item("narration_fits_scene_ms", sceneMs - narrationMs, ">= 0", sceneMs >= narrationMs),
    item("recording_vs_narration", narrationMs > 0 ? r3(clickLog.durationMs / narrationMs) : 0, `<= ${MAX_OVERRUN_RATIO}`, narrationMs <= 0 || clickLog.durationMs / narrationMs <= MAX_OVERRUN_RATIO),
  ];
  return { stage: "scene", sceneId: args.sceneId, items, pass: items.every((i) => i.pass) };
}

export function checkMotionScene(args: { sceneId: string; narrationMs: number; sceneMs: number; missingAssets: string[]; userText?: { expected: string; actual: string } }): CheckResult {
  const items = [
    ...(args.userText ? [item("on_screen_text_is_users", JSON.stringify(args.userText.actual), `= ${JSON.stringify(args.userText.expected)}`, args.userText.actual.trim() === args.userText.expected.trim())] : []),
    item("narration_fits_scene_ms", args.sceneMs - args.narrationMs, ">= 0", args.sceneMs >= args.narrationMs),
    item("missing_assets", args.missingAssets.join(", ") || "none", "none", args.missingAssets.length === 0),
  ];
  return { stage: "scene", sceneId: args.sceneId, items, pass: items.every((i) => i.pass) };
}
