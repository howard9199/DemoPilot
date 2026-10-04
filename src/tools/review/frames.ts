// Frame extraction and contact sheets for review (DESIGN.md §6 "Frame
// extraction and contact sheet"). Returns file paths, never image data.
import fs from "node:fs/promises";
import path from "node:path";
import { probeVideo, runOk } from "../../util/proc.js";

export async function extractFrames(videoPath: string, timesMs: number[], outDir: string, prefix = "frame"): Promise<string[]> {
  await fs.mkdir(outDir, { recursive: true });
  const out: string[] = [];
  for (const t of timesMs) {
    const file = path.join(outDir, `${prefix}-${String(Math.round(t)).padStart(6, "0")}ms.png`);
    await runOk("ffmpeg", ["-v", "error", "-y", "-ss", (t / 1000).toFixed(3), "-i", videoPath, "-frames:v", "1", "-vf", "scale=1280:-2", file]);
    out.push(file);
  }
  return out;
}

// Evenly spaced frames of a video (avoiding the very first and last frame).
export async function sampleTimes(videoPath: string, count: number): Promise<number[]> {
  const { durationMs } = await probeVideo(videoPath);
  return Array.from({ length: count }, (_, i) => Math.round(((i + 0.5) / count) * durationMs));
}

// Tiles images into one sheet, left to right and top to bottom. Labels are not
// drawn (the bundled ffmpeg has no drawtext); callers report the tile order.
export async function contactSheet(images: { path: string; label: string }[], outPath: string, columns = 4): Promise<string> {
  if (images.length === 0) throw new Error("no images for the contact sheet");
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const rows = Math.ceil(images.length / columns);
  const args = ["-v", "error", "-y"];
  for (const im of images) args.push("-i", im.path);
  const tiles = images.map((_, i) => `[${i}:v]scale=640:360:force_original_aspect_ratio=decrease,pad=648:368:(ow-iw)/2:(oh-ih)/2:color=white[t${i}]`);
  const pads = Array.from({ length: rows * columns - images.length }, (_, k) => `color=white:s=648x368:d=1[p${k}]`);
  const inputs = [...images.map((_, i) => `[t${i}]`), ...pads.map((_, k) => `[p${k}]`)].join("");
  const layout = Array.from({ length: rows * columns }, (_, i) => `${(i % columns) * 648}_${Math.floor(i / columns) * 368}`).join("|");
  const filter = [...tiles, ...pads, `${inputs}xstack=inputs=${rows * columns}:layout=${layout}:fill=white[out]`].join(";");
  await runOk("ffmpeg", [...args, "-filter_complex", filter, "-map", "[out]", "-frames:v", "1", outPath]);
  return outPath;
}
