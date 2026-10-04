// M1 pipeline state machine (DESIGN.md §10 "Execution order"):
// preflight -> load -> narration -> record -> subtitles -> draft -> measure -> final.
// Each step (and each scene inside narration/record) is persisted in state.json;
// re-running the same run id continues from the last completed unit of work.
import fs from "node:fs/promises";
import path from "node:path";
import {
  ActionScriptSchema,
  ClickLogSchema,
  NarrationTimestampsSchema,
  StoryboardSchema,
  parseOrThrow,
  type ActionScript,
  type Storyboard,
} from "../schemas/index.js";
import { REPO_ROOT } from "../util/env.js";
import { preflight } from "../tools/preflight/index.js";
import { synthesizeNarration } from "../tools/tts/index.js";
import { recordScene } from "../tools/recorder/index.js";
import { buildSubtitles } from "../tools/subtitles/index.js";
import { composeVideo, layoutScenes, type SceneAssets } from "../tools/compose/index.js";
import { measure, type SceneTiming } from "../tools/measure/index.js";
import { StateStore, type StepName } from "./state.js";

export type RunOptions = {
  fixtureDir: string;
  runId?: string;
  stopAfter?: string; // "<step>" or "<step>:<sceneId>", for interruption tests
  exportDir?: string; // copy final.mp4 here when done
  maxRecordAttempts?: number;
};

export class StopRequested extends Error {}

const RUNS_DIR = path.join(REPO_ROOT, ".demopilot");

export function defaultRunId(fixtureDir: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  return `${path.basename(path.resolve(fixtureDir))}-${stamp}`;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

export async function runPipeline(opts: RunOptions): Promise<{ runDir: string; finalPath: string }> {
  const fixtureDir = path.resolve(opts.fixtureDir);
  const runId = opts.runId ?? defaultRunId(fixtureDir);
  const runDir = path.join(RUNS_DIR, runId);
  const store = await StateStore.open(runDir, () => StateStore.fresh(runId, fixtureDir));
  const scenesDir = path.join(runDir, "scenes");
  const logFile = path.join(runDir, "run.log");
  const log = async (msg: string) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    console.log(line);
    await fs.appendFile(logFile, line + "\n");
  };
  const checkpoint = (label: string) => {
    if (opts.stopAfter && opts.stopAfter === label) throw new StopRequested(`stopped after ${label}`);
  };

  await log(`run ${runId} (${runDir})`);

  const step = async (name: StepName, fn: () => Promise<void>) => {
    if (store.isDone(name)) {
      await log(`step ${name}: already done, skipping`);
      return;
    }
    await log(`step ${name}: start`);
    await store.begin(name);
    try {
      await fn();
    } catch (e) {
      if (e instanceof StopRequested) {
        // An interruption inside a step leaves the step pending (not failed).
        store.step(name).status = "pending";
        await store.save();
        throw e;
      }
      await store.fail(name, e);
      await log(`step ${name}: FAILED: ${e instanceof Error ? e.message : e}`);
      throw e;
    }
    await store.finish(name);
    await log(`step ${name}: done`);
    checkpoint(name);
  };

  // Loaded lazily (also on resume).
  let storyboard: Storyboard | null = null;
  const scripts = new Map<string, ActionScript>();
  const loadRunInputs = async () => {
    storyboard = parseOrThrow(StoryboardSchema, await readJson(path.join(runDir, "storyboard.json")), "storyboard.json");
    for (const s of storyboard.scenes.filter((x) => x.type === "screen")) {
      const f = path.join(scenesDir, s.id, "action-script.json");
      scripts.set(s.id, parseOrThrow(ActionScriptSchema, await readJson(f), f));
    }
  };
  const ordered = () => [...storyboard!.scenes].sort((a, b) => a.order - b.order);

  await step("preflight", async () => {
    const urls = new Set<string>();
    const scriptDir = path.join(fixtureDir, "action-scripts");
    for (const f of await fs.readdir(scriptDir).catch(() => [] as string[])) {
      if (!f.endsWith(".json")) continue;
      const j = (await readJson(path.join(scriptDir, f))) as { startUrl?: string };
      if (j.startUrl) urls.add(new URL(j.startUrl).origin + "/");
    }
    const r = await preflight({ urls: [...urls], requireAnthropic: true });
    for (const i of r.items) await log(`  ${i.pass ? "ok  " : "FAIL"} ${i.name}${i.detail ? ` (${i.detail})` : ""}${i.pass ? "" : `\n       fix: ${i.fix}`}`);
    await fs.writeFile(path.join(runDir, "preflight.json"), JSON.stringify(r, null, 2));
    if (!r.pass) throw new Error("preflight failed; see the fixes above");
  });

  await step("load", async () => {
    const sb = parseOrThrow(StoryboardSchema, await readJson(path.join(fixtureDir, "storyboard.json")), "storyboard.json");
    for (const s of sb.scenes) {
      if (s.type !== "screen") throw new Error(`scene ${s.id}: type "${s.type}" is not supported in M1`);
      const src = path.join(fixtureDir, "action-scripts", `${s.id}.json`);
      const script = parseOrThrow(ActionScriptSchema, await readJson(src), src);
      if (script.sceneId !== s.id) throw new Error(`${src}: sceneId ${script.sceneId} does not match ${s.id}`);
      await fs.mkdir(path.join(scenesDir, s.id), { recursive: true });
      await fs.writeFile(path.join(scenesDir, s.id, "action-script.json"), JSON.stringify(script, null, 2));
      if (!store.state.scenes[s.id]) store.state.scenes[s.id] = { status: s.status === "planned" ? "approved" : s.status };
    }
    await fs.writeFile(path.join(runDir, "storyboard.json"), JSON.stringify(sb, null, 2));
    await store.save();
  });
  await loadRunInputs();

  await step("narration", async () => {
    for (const s of ordered()) {
      const st = store.state.scenes[s.id];
      if (st.narration) {
        await log(`  ${s.id}: narration cached (${st.narration.durationMs} ms)`);
        continue;
      }
      const r = await synthesizeNarration({ sceneId: s.id, text: s.narration, outDir: path.join(scenesDir, s.id) });
      st.narration = { durationMs: r.durationMs, finishedAt: new Date().toISOString() };
      await store.save();
      await log(`  ${s.id}: narration ${r.durationMs} ms, ${r.words.length} words`);
      checkpoint(`narration:${s.id}`);
    }
  });

  await step("record", async () => {
    const maxAttempts = opts.maxRecordAttempts ?? 3;
    for (const s of ordered()) {
      const st = store.state.scenes[s.id];
      if (st.recording) {
        await log(`  ${s.id}: recording cached (${st.recording.durationMs} ms)`);
        continue;
      }
      let lastErr: unknown;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          await log(`  ${s.id}: recording (attempt ${attempt})`);
          const r = await recordScene({
            script: scripts.get(s.id)!,
            narrationMs: st.narration!.durationMs,
            outDir: path.join(scenesDir, s.id),
          });
          st.recording = { durationMs: r.clickLog.durationMs, finishedAt: new Date().toISOString(), attempts: attempt };
          st.status = "produced";
          await store.save();
          await log(`  ${s.id}: recorded ${r.clickLog.durationMs} ms, ${r.clickLog.events.length} events, sync marker at ${r.clickLog.syncMarkerMs} ms`);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          await log(`  ${s.id}: recording attempt ${attempt} failed: ${e instanceof Error ? e.message : e}`);
        }
      }
      if (lastErr) {
        st.status = "needs_user";
        await store.save();
        throw new Error(`scene ${s.id}: recording failed ${maxAttempts} times`);
      }
      checkpoint(`record:${s.id}`);
    }
  });

  // Scene assets and timeline, derived from files on disk (works on resume).
  const assetsFor = async (): Promise<SceneAssets[]> => {
    const out: SceneAssets[] = [];
    for (const s of ordered()) {
      const dir = path.join(scenesDir, s.id);
      const log = parseOrThrow(ClickLogSchema, await readJson(path.join(dir, "clicks.json")), `${s.id}/clicks.json`);
      const ts = parseOrThrow(NarrationTimestampsSchema, await readJson(path.join(dir, "timestamps.json")), `${s.id}/timestamps.json`);
      out.push({
        sceneId: s.id,
        videoPath: path.join(dir, "recording.mp4"),
        audioPath: ts.durationMs > 0 ? path.join(dir, "narration.mp3") : null,
        durationMs: log.durationMs,
        speedSegments: log.speedSegments,
      });
    }
    return out;
  };
  const subtitlesPath = path.join(runDir, "subtitles.vtt");
  const cuesPath = path.join(runDir, "subtitles.json");
  const draftPath = path.join(runDir, "out", "draft.mp4");
  const finalPath = path.join(runDir, "out", "final.mp4");

  await step("subtitles", async () => {
    const assets = await assetsFor();
    const layout = layoutScenes(storyboard!, assets);
    const starts = Object.fromEntries(layout.map((l) => [l.scene.id, l.startMs]));
    const narrations = [];
    for (const s of ordered()) {
      narrations.push(
        parseOrThrow(NarrationTimestampsSchema, await readJson(path.join(scenesDir, s.id, "timestamps.json")), `${s.id}/timestamps.json`),
      );
    }
    const r = await buildSubtitles({ narrations, sceneStartsMs: starts, outPath: subtitlesPath });
    await log(`  ${r.cueCount} cues -> ${r.vttPath}`);
  });

  await step("draft", async () => {
    const r = await composeVideo({
      storyboard: storyboard!,
      assets: await assetsFor(),
      cuesPath,
      publicDir: scenesDir,
      quality: "draft",
      outPath: draftPath,
    });
    for (const s of ordered()) store.state.scenes[s.id].status = "composed";
    store.state.outputs.draft = draftPath;
    await store.save();
    await log(`  draft ${r.durationMs} ms -> ${draftPath}`);
  });

  const timings = async (): Promise<SceneTiming[]> => {
    const assets = await assetsFor();
    const layout = layoutScenes(storyboard!, assets);
    return layout.map((l) => ({
      sceneId: l.scene.id,
      narrationMs: store.state.scenes[l.scene.id].narration!.durationMs,
      recordingMs: l.assets.durationMs,
      sceneMs: Math.round((l.durationInFrames / 30) * 1000),
    }));
  };

  await step("measure", async () => {
    const r = await measure({
      videoPath: draftPath,
      storyboard: storyboard!,
      subtitlesPath,
      scenes: await timings(),
      expectFullResolution: false,
    });
    await fs.writeFile(path.join(runDir, "measure.json"), JSON.stringify(r, null, 2));
    for (const i of r.items) await log(`  ${i.pass ? "ok  " : "FAIL"} ${i.name} = ${i.value} (${i.threshold})`);
    if (!r.pass) throw new Error(`measurement failed: ${r.items.filter((i) => !i.pass).map((i) => i.name).join(", ")}`);
  });

  await step("final", async () => {
    await composeVideo({
      storyboard: storyboard!,
      assets: await assetsFor(),
      cuesPath,
      publicDir: scenesDir,
      quality: "final",
      outPath: finalPath,
    });
    const r = await measure({ videoPath: finalPath, storyboard: storyboard!, subtitlesPath, scenes: await timings(), expectFullResolution: true });
    await fs.writeFile(path.join(runDir, "measure-final.json"), JSON.stringify(r, null, 2));
    if (!r.pass) throw new Error(`final measurement failed: ${r.items.filter((i) => !i.pass).map((i) => i.name).join(", ")}`);
    store.state.outputs.final = finalPath;
    await store.save();
    await log(`  final -> ${finalPath}`);
  });

  if (opts.exportDir) {
    await fs.mkdir(opts.exportDir, { recursive: true });
    const dst = path.join(opts.exportDir, `${runId}.mp4`);
    await fs.copyFile(finalPath, dst);
    await log(`exported ${dst}`);
  }
  return { runDir, finalPath };
}
