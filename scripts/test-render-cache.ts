// M3 acceptance: change the on-screen text of one scene in a finished run and
// re-render every scene clip; only that scene may miss the render cache.
// Usage: tsx scripts/test-render-cache.ts <run-id> [scene-id]
import fs from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT } from "../src/util/env.js";
import { ClickLogSchema, MotionSpecSchema, StoryboardSchema, VisualStyleSchema, AssetListSchema, type MotionSpec } from "../src/schemas/index.js";
import { renderSceneClips, type SceneInput } from "../src/tools/compose/scenes.js";

async function main() {
  const runId = process.argv[2];
  if (!runId) throw new Error("usage: test-render-cache.ts <run-id> [scene-id]");
  const runDir = path.join(REPO_ROOT, ".demopilot", runId);
  const read = async (f: string) => JSON.parse(await fs.readFile(path.join(runDir, f), "utf8"));
  const sb = StoryboardSchema.parse(await read("storyboard.json"));
  const style = VisualStyleSchema.parse(await read("style.json"));
  const assets = AssetListSchema.parse(await read("assets.json"));
  const state = await read("state.json");
  const images: Record<string, string> = {};
  for (const im of assets.images) images[im.id] = path.resolve(state.fixtureDir, im.path);

  const scenes = [...sb.scenes].sort((a, b) => a.order - b.order);
  const target = process.argv[3] ?? scenes.find((s) => s.type === "title" || s.type === "transition")!.id;
  const inputs: SceneInput[] = [];
  for (const s of scenes) {
    let motion: MotionSpec = MotionSpecSchema.parse(await read(`scenes/${s.id}/motion.json`));
    if (s.id === target) {
      if (motion.template === "title") motion = { ...motion, title: motion.title + " (edited)" };
      else if (motion.template === "transition") motion = { ...motion, text: (motion.text ?? "") + " (edited)" };
      else if (motion.template === "image") motion = { ...motion, caption: (motion.caption ?? "") + " (edited)" };
      else motion = { ...motion, super: { text: "Edited super", fromS: 0.5, toS: 3 } };
    }
    const sceneDir = path.join(runDir, "scenes", s.id);
    let durationMs: number;
    const input: SceneInput = { scene: s, motion, durationMs: 0, images };
    if (s.type === "screen") {
      input.clickLog = ClickLogSchema.parse(JSON.parse(await fs.readFile(path.join(sceneDir, "clicks.json"), "utf8")));
      input.recordingPath = path.join(sceneDir, "recording.mp4");
      durationMs = input.clickLog.durationMs;
    } else {
      const narrationMs = state.scenes[s.id].narration.durationMs as number;
      durationMs = Math.max("durationS" in motion ? motion.durationS * 1000 : 0, narrationMs > 0 ? narrationMs + 500 : 0);
    }
    input.durationMs = durationMs;
    inputs.push(input);
  }
  // Render into a scratch copy of the run so the real clips stay untouched.
  const scratch = path.join(REPO_ROOT, ".demopilot", "scratch", `cache-test-${runId}`);
  await fs.rm(scratch, { recursive: true, force: true });
  const t0 = Date.now();
  const results = await renderSceneClips(inputs, style, "draft", scratch);
  const report = {
    runId,
    editedScene: target,
    seconds: (Date.now() - t0) / 1000,
    scenes: results.map((r) => ({ sceneId: r.sceneId, cached: r.cached, hash: r.hash })),
    pass: results.every((r) => (r.sceneId === target ? !r.cached : r.cached)),
  };
  await fs.writeFile(path.join(runDir, "render-cache-test.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
