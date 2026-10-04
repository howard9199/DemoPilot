// Verifies click-log timing against the pixels: for each click, find the first
// frame where the click pulse dot appears at the logged position and compare
// that frame's time with the logged tMs.
// The 4x4 sample patch spans (x-6..x-3, y-6..y-3): inside the dot (radius 11)
// and clear of the drawn cursor, whose tip sits at (x, y) and extends right/down.
import { spawn } from "node:child_process";
import type { ClickEvent } from "../../schemas/index.js";
import { PULSE_COLOR } from "../recorder/overlay.js";

export type ClickSyncResult = {
  tMs: number; // logged (in the measured video's timeline)
  detectedMs: number | null; // time of first frame showing the pulse
  deltaFrames: number | null;
};

const isPulse = (r: number, g: number, b: number) =>
  r > 180 && g < 140 && b < 140 && r - g > 80 && Math.abs(r - PULSE_COLOR.r) < 70;

// offsetMs: where the recording starts inside `videoPath` (0 for recording.mp4).
export async function measureClickSync(
  videoPath: string,
  events: ClickEvent[],
  fps: number,
  offsetMs = 0,
): Promise<ClickSyncResult[]> {
  const out: ClickSyncResult[] = [];
  for (const e of events.filter((ev) => ev.kind === "click" || ev.kind === "type")) {
    const t = e.tMs + offsetMs;
    const from = Math.max(0, t - 600);
    const frames = await cropFrames(videoPath, from, 1400, Math.max(0, e.x - 6), Math.max(0, e.y - 6));
    const hit = frames.find((f) => isPulse(f.r, f.g, f.b));
    const detectedMs = hit ? Math.round(hit.timeMs) : null;
    out.push({
      tMs: t,
      detectedMs,
      deltaFrames: detectedMs === null ? null : Math.round(((detectedMs - t) / (1000 / fps)) * 100) / 100,
    });
  }
  return out;
}

function cropFrames(
  videoPath: string,
  fromMs: number,
  durMs: number,
  x: number,
  y: number,
): Promise<{ timeMs: number; r: number; g: number; b: number }[]> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", [
      "-v", "info", "-i", videoPath,
      "-vf", `trim=start=${(fromMs / 1000).toFixed(3)}:duration=${(durMs / 1000).toFixed(3)},crop=4:4:${x}:${y},showinfo`,
      "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]);
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d) => chunks.push(d));
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg crop failed: ${err.slice(-800)}`));
      const buf = Buffer.concat(chunks);
      const times = [...err.matchAll(/pts_time:([\d.]+)/g)].map((m) => parseFloat(m[1]) * 1000);
      const per = 4 * 4 * 3;
      const res: { timeMs: number; r: number; g: number; b: number }[] = [];
      for (let i = 0, k = 0; i + per <= buf.length && k < times.length; i += per, k++) {
        let r = 0, g = 0, b = 0;
        for (let j = i; j < i + per; j += 3) {
          r += buf[j];
          g += buf[j + 1];
          b += buf[j + 2];
        }
        res.push({ timeMs: times[k], r: r / 16, g: g / 16, b: b / 16 });
      }
      resolve(res);
    });
  });
}
