// M1 acceptance checks across runs: click-log vs. pixel timing in final.mp4,
// and scene-length consistency between runs.
import fs from "node:fs/promises";
import path from "node:path";
import { ClickLogSchema, StoryboardSchema, parseOrThrow } from "../../schemas/index.js";
import { REPO_ROOT } from "../../util/env.js";
import { probeVideo } from "../../util/proc.js";
import { layoutScenes, FPS } from "../compose/index.js";
import { measureClickSync } from "./clickSync.js";

export type RunVerification = {
  runId: string;
  final: { width: number; height: number; durationMs: number };
  sceneMs: Record<string, number>;
  clicks: { sceneId: string; tMs: number; detectedMs: number | null; deltaFrames: number | null }[];
  maxAbsDeltaFrames: number | null;
};

export async function verifyRun(runId: string): Promise<RunVerification> {
  const runDir = path.join(REPO_ROOT, ".demopilot", runId);
  const sb = parseOrThrow(StoryboardSchema, JSON.parse(await fs.readFile(path.join(runDir, "storyboard.json"), "utf8")), "storyboard");
  const logs = new Map<string, ReturnType<typeof ClickLogSchema.parse>>();
  for (const s of sb.scenes) {
    const f = path.join(runDir, "scenes", s.id, "clicks.json");
    logs.set(s.id, parseOrThrow(ClickLogSchema, JSON.parse(await fs.readFile(f, "utf8")), f));
  }
  const layout = layoutScenes(
    sb,
    sb.scenes.map((s) => ({ sceneId: s.id, videoPath: null, audioPath: null, durationMs: logs.get(s.id)!.durationMs, speedSegments: [] })),
  );
  const finalPath = path.join(runDir, "out", "final.mp4");
  const info = await probeVideo(finalPath);
  const clicks: RunVerification["clicks"] = [];
  for (const l of layout) {
    const offsetMs = (l.startFrame / FPS) * 1000;
    const r = await measureClickSync(finalPath, logs.get(l.scene.id)!.events, FPS, offsetMs);
    for (const c of r) clicks.push({ sceneId: l.scene.id, ...c });
  }
  const deltas = clicks.map((c) => c.deltaFrames).filter((d): d is number => d !== null);
  return {
    runId,
    final: { width: info.width, height: info.height, durationMs: info.durationMs },
    sceneMs: Object.fromEntries(layout.map((l) => [l.scene.id, Math.round((l.durationInFrames / FPS) * 1000)])),
    clicks,
    maxAbsDeltaFrames: clicks.some((c) => c.deltaFrames === null) ? null : Math.max(...deltas.map(Math.abs)),
  };
}

// Largest relative spread (max-min)/min of each scene's length across runs.
export function sceneSpread(runs: RunVerification[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of Object.keys(runs[0]?.sceneMs ?? {})) {
    const v = runs.map((r) => r.sceneMs[id]);
    out[id] = Math.round(((Math.max(...v) - Math.min(...v)) / Math.min(...v)) * 1000) / 1000;
  }
  return out;
}
