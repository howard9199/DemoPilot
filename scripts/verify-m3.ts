// M3 acceptance checks for a finished auto run (docs/M3-spec.md "Completion").
// Usage: tsx scripts/verify-m3.ts <run-id>
import fs from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT } from "../src/util/env.js";
import {
  AssetListSchema,
  CheckResultSchema,
  ClickLogSchema,
  MotionSpecSchema,
  ReviewResultSchema,
  StoryboardSchema,
  VisualStyleSchema,
} from "../src/schemas/index.js";
import { cameraKeyframes } from "../src/tools/camera/index.js";
import { probeVideo } from "../src/util/proc.js";

const hexToRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function hue(h: string): number {
  const [r, g, b] = hexToRgb(h).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return -1;
  const d = max - min;
  const raw = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (raw * 60 + 360) % 360;
}

async function main() {
  const runId = process.argv[2];
  const runDir = path.join(REPO_ROOT, ".demopilot", runId);
  const read = async (f: string) => JSON.parse(await fs.readFile(path.join(runDir, f), "utf8"));
  const exists = (f: string) => fs.stat(path.join(runDir, f)).then(() => true, () => false);
  const sb = StoryboardSchema.parse(await read("storyboard.json"));
  const style = VisualStyleSchema.parse(await read("style.json"));
  const assets = AssetListSchema.parse(await read("assets.json"));
  const scenes = [...sb.scenes].sort((a, b) => a.order - b.order);
  const results: { name: string; pass: boolean; detail: string }[] = [];
  const add = (name: string, pass: boolean, detail: string) => results.push({ name, pass, detail });

  const final = await probeVideo(path.join(runDir, "out", "final.mp4"));
  add("final video 1920x1080, 30-60 s", final.width === 1920 && final.height === 1080 && final.durationMs >= 30000 && final.durationMs <= 60000, `${final.width}x${final.height}, ${final.durationMs} ms`);

  const motions = new Map<string, ReturnType<typeof MotionSpecSchema.parse>>();
  for (const s of scenes) motions.set(s.id, MotionSpecSchema.parse(await read(`scenes/${s.id}/motion.json`)));
  const titles = scenes.filter((s) => s.type === "title");
  const transitions = scenes.filter((s) => s.type === "transition");
  add("has a title card", titles.length >= 1 && scenes[0].type === "title", titles.map((s) => s.id).join(", "));
  add("has a transition", transitions.length >= 1, transitions.map((s) => s.id).join(", "));
  const logoScenes = scenes.filter((s) => {
    const m = motions.get(s.id)!;
    return m.template === "title" && !!m.logo && assets.images.some((i) => i.id === m.logo);
  });
  add("shows the project's logo", logoScenes.length >= 1, `logo in ${logoScenes.map((s) => s.id).join(", ")}`);

  for (const s of scenes.filter((x) => x.type === "screen")) {
    const log = ClickLogSchema.parse(await read(`scenes/${s.id}/clicks.json`));
    const kfs = cameraKeyframes(log.events, log.durationMs, { w: 1920, h: 1080 }, log.speedSegments);
    const maxScale = Math.max(...kfs.map((k) => k.scale));
    const backToOne = kfs[kfs.length - 1].scale === 1;
    add(`${s.id} camera zooms in and back out`, maxScale > 1.01 && backToOne, `max scale ${maxScale.toFixed(2)}, ends at ${kfs[kfs.length - 1].scale}`);
  }

  for (const s of scenes) {
    const checks = (await exists(`scenes/${s.id}/checks.json`)) ? CheckResultSchema.parse(await read(`scenes/${s.id}/checks.json`)) : null;
    const review = (await exists(`scenes/${s.id}/review-scene.json`)) ? ReviewResultSchema.parse(await read(`scenes/${s.id}/review-scene.json`)) : null;
    add(`${s.id} passed programmatic checks and Reviewer`, !!checks?.pass && !!review?.pass, `checks ${checks?.pass}, review ${review?.pass}`);
  }
  const rcChecks = (await exists("checks-roughcut.json")) ? CheckResultSchema.parse(await read("checks-roughcut.json")) : null;
  const rcReview = (await exists("review-roughcut.json")) ? ReviewResultSchema.parse(await read("review-roughcut.json")) : null;
  add("rough cut passed both layers", !!rcChecks?.pass && !!rcReview?.pass, `checks ${rcChecks?.pass}, review ${rcReview?.pass}`);

  const brandHues = assets.brand.colors.map(hue).filter((h) => h >= 0);
  const ph = hue(style.palette.primary);
  const nearest = Math.min(...brandHues.map((h) => Math.min(Math.abs(h - ph), 360 - Math.abs(h - ph))));
  add("primary color comes from the brand colors", brandHues.length > 0 && nearest <= 15, `primary ${style.palette.primary} (hue ${ph.toFixed(0)}), brand ${assets.brand.colors.join(" ")}, nearest hue difference ${nearest.toFixed(1)}°`);

  const report = { runId, pass: results.every((r) => r.pass), results };
  await fs.writeFile(path.join(runDir, "m3-verification.json"), JSON.stringify(report, null, 2));
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.name} — ${r.detail}`);
  process.exit(report.pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
