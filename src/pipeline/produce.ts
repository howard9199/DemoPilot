// Shared run plumbing and the production steps (DESIGN.md §10 "Execution order"
// steps 3–8): narration -> record -> subtitles -> draft -> measure -> final.
// Used by the M1 fixture pipeline and the M2 auto pipeline.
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
import { synthesizeNarration } from "../tools/tts/index.js";
import { recordScene } from "../tools/recorder/index.js";
import { MAX_OVERRUN_RATIO } from "../tools/recorder/timeline.js";
import { buildSubtitles } from "../tools/subtitles/index.js";
import { composeVideo, layoutScenes, type SceneAssets } from "../tools/compose/index.js";
import { measure, type SceneTiming } from "../tools/measure/index.js";
import { StateStore, type StepName } from "./state.js";

export class StopRequested extends Error {}
// Thrown when an interactive run reaches a review point the user has not approved yet.
export class WaitingForUser extends Error {
  constructor(public readonly point: string) {
    super(`waiting for the user at ${point}`);
  }
}

// Thrown when a scene cannot be finished without a decision from the user.
export class NeedsUser extends Error {}

// A failure that the same inputs always reproduce (a measurement, not an agent
// or a recording). The step is not run again until its inputs change.
export class DeterministicFailure extends Error {
  constructor(
    message: string,
    public readonly inputKey: string,
  ) {
    super(message);
  }
}

// How a step computes the key of its inputs, to skip retries that would fail the same way.
export type StepOptions = { inputKey?: () => Promise<string | null> };

export async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

export type RunContext = {
  store: StateStore;
  runDir: string;
  scenesDir: string;
  log: (msg: string) => Promise<void>;
  checkpoint: (label: string) => void;
  step: (name: StepName, fn: () => Promise<void>, opts?: StepOptions) => Promise<void>;
};

export function makeRunContext(runDir: string, store: StateStore, stopAfter?: string): RunContext {
  const logFile = path.join(runDir, "run.log");
  const log = async (msg: string) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    console.log(line);
    await fs.appendFile(logFile, line + "\n");
  };
  const checkpoint = (label: string) => {
    if (stopAfter && stopAfter === label) throw new StopRequested(`stopped after ${label}`);
  };
  const step = async (name: StepName, fn: () => Promise<void>, opts: StepOptions = {}) => {
    if (store.isDone(name)) {
      await log(`step ${name}: already done, skipping`);
      return;
    }
    const prev = store.step(name);
    if (prev.status === "failed" && prev.failedInputKey && opts.inputKey) {
      const key = await opts.inputKey().catch(() => null);
      if (key === prev.failedInputKey) {
        // Same inputs as the failure: running again would fail the same way.
        await log(`step ${name}: inputs unchanged since it failed; not run again`);
        throw new Error(`${prev.error ?? "failed"} (nothing changed since this failure, so it was not retried)`);
      }
    }
    await log(`step ${name}: start`);
    await store.begin(name);
    delete store.step(name).failedInputKey;
    try {
      await fn();
    } catch (e) {
      if (e instanceof StopRequested || e instanceof WaitingForUser) {
        // An interruption inside a step leaves the step pending (not failed).
        store.step(name).status = "pending";
        await store.save();
        throw e;
      }
      if (e instanceof DeterministicFailure) store.step(name).failedInputKey = e.inputKey;
      await store.fail(name, e);
      await log(`step ${name}: FAILED: ${e instanceof Error ? e.message : e}`);
      throw e;
    }
    await store.finish(name);
    await log(`step ${name}: done`);
    checkpoint(name);
  };
  return { store, runDir, scenesDir: path.join(runDir, "scenes"), log, checkpoint, step };
}

// Reads the run's storyboard and action scripts (written by load/direct/rehearse).
export async function loadRunInputs(ctx: RunContext): Promise<{ storyboard: Storyboard; scripts: Map<string, ActionScript> }> {
  const storyboard = parseOrThrow(StoryboardSchema, await readJson(path.join(ctx.runDir, "storyboard.json")), "storyboard.json");
  const scripts = new Map<string, ActionScript>();
  for (const s of storyboard.scenes.filter((x) => x.type === "screen")) {
    const f = path.join(ctx.scenesDir, s.id, "action-script.json");
    scripts.set(s.id, parseOrThrow(ActionScriptSchema, await readJson(f), f));
  }
  return { storyboard, scripts };
}

// Called when a scene fails to record (or overruns its narration); returns a
// fixed action script, or null to give up on that attempt.
export type RepairHook = (sceneId: string, problem: string, attempt: number, script: ActionScript) => Promise<ActionScript | null>;

export type ProduceOptions = {
  storageStatePath?: string;
  repair?: RepairHook;
  maxRecordAttempts?: number;
};

export async function produceVideo(ctx: RunContext, opts: ProduceOptions = {}): Promise<{ finalPath: string }> {
  const { store, runDir, scenesDir, log, step, checkpoint } = ctx;
  let { storyboard, scripts } = await loadRunInputs(ctx);
  const ordered = () => [...storyboard.scenes].sort((a, b) => a.order - b.order);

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
      const narrationMs = st.narration!.durationMs;
      let lastProblem = "";
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1 && opts.repair && lastProblem) {
          const fixed = await opts.repair(s.id, lastProblem, attempt - 1, scripts.get(s.id)!);
          if (fixed) {
            scripts.set(s.id, fixed);
            await fs.writeFile(path.join(scenesDir, s.id, "action-script.json"), JSON.stringify(fixed, null, 2));
            await log(`  ${s.id}: action script repaired`);
          }
        }
        try {
          await log(`  ${s.id}: recording (attempt ${attempt})`);
          const r = await recordScene({
            script: scripts.get(s.id)!,
            narrationMs,
            outDir: path.join(scenesDir, s.id),
            storageStatePath: opts.storageStatePath,
          });
          const ratio = narrationMs > 0 ? r.clickLog.durationMs / narrationMs : 0;
          if (opts.repair && ratio > MAX_OVERRUN_RATIO) {
            lastProblem = `The recording is ${r.clickLog.durationMs} ms but the narration is only ${narrationMs} ms (ratio ${ratio.toFixed(2)}, limit ${MAX_OVERRUN_RATIO}). Shorten the script to fit the narration.`;
            await log(`  ${s.id}: ${lastProblem}`);
            continue;
          }
          st.recording = { durationMs: r.clickLog.durationMs, finishedAt: new Date().toISOString(), attempts: attempt };
          st.status = "produced";
          await store.save();
          await log(`  ${s.id}: recorded ${r.clickLog.durationMs} ms, ${r.clickLog.events.length} events, sync marker at ${r.clickLog.syncMarkerMs} ms`);
          lastProblem = "";
          break;
        } catch (e) {
          lastProblem = e instanceof Error ? e.message : String(e);
          await log(`  ${s.id}: recording attempt ${attempt} failed: ${lastProblem}`);
        }
      }
      if (!st.recording) {
        st.status = "needs_user";
        await store.save();
        throw new Error(`scene ${s.id}: recording failed ${maxAttempts} times: ${lastProblem}`);
      }
      checkpoint(`record:${s.id}`);
    }
  });

  // Scene assets and timeline, derived from files on disk (works on resume).
  ({ storyboard, scripts } = await loadRunInputs(ctx));
  const assetsFor = async (): Promise<SceneAssets[]> => {
    const out: SceneAssets[] = [];
    for (const s of ordered()) {
      const dir = path.join(scenesDir, s.id);
      const clicks = parseOrThrow(ClickLogSchema, await readJson(path.join(dir, "clicks.json")), `${s.id}/clicks.json`);
      const ts = parseOrThrow(NarrationTimestampsSchema, await readJson(path.join(dir, "timestamps.json")), `${s.id}/timestamps.json`);
      out.push({
        sceneId: s.id,
        videoPath: path.join(dir, "recording.mp4"),
        audioPath: ts.durationMs > 0 ? path.join(dir, "narration.mp3") : null,
        durationMs: clicks.durationMs,
        speedSegments: clicks.speedSegments,
      });
    }
    return out;
  };
  const subtitlesPath = path.join(runDir, "subtitles.vtt");
  const cuesPath = path.join(runDir, "subtitles.json");
  const draftPath = path.join(runDir, "out", "draft.mp4");
  const finalPath = path.join(runDir, "out", "final.mp4");

  await step("subtitles", async () => {
    const layout = layoutScenes(storyboard, await assetsFor());
    const starts = Object.fromEntries(layout.map((l) => [l.scene.id, l.startMs]));
    const narrations = [];
    for (const s of ordered()) {
      narrations.push(parseOrThrow(NarrationTimestampsSchema, await readJson(path.join(scenesDir, s.id, "timestamps.json")), `${s.id}/timestamps.json`));
    }
    const r = await buildSubtitles({ narrations, sceneStartsMs: starts, outPath: subtitlesPath });
    await log(`  ${r.cueCount} cues -> ${r.vttPath}`);
  });

  await step("draft", async () => {
    const r = await composeVideo({ storyboard, assets: await assetsFor(), cuesPath, publicDir: scenesDir, quality: "draft", outPath: draftPath });
    for (const s of ordered()) store.state.scenes[s.id].status = "composed";
    store.state.outputs.draft = draftPath;
    await store.save();
    await log(`  draft ${r.durationMs} ms -> ${draftPath}`);
  });

  const timings = async (): Promise<SceneTiming[]> => {
    const layout = layoutScenes(storyboard, await assetsFor());
    return layout.map((l) => ({
      sceneId: l.scene.id,
      narrationMs: store.state.scenes[l.scene.id].narration!.durationMs,
      recordingMs: l.assets.durationMs,
      sceneMs: Math.round((l.durationInFrames / 30) * 1000),
    }));
  };

  await step("measure", async () => {
    const r = await measure({ videoPath: draftPath, storyboard, subtitlesPath, scenes: await timings(), expectFullResolution: false });
    await fs.writeFile(path.join(runDir, "measure.json"), JSON.stringify(r, null, 2));
    for (const i of r.items) await log(`  ${i.pass ? "ok  " : "FAIL"} ${i.name} = ${i.value} (${i.threshold})`);
    if (!r.pass) throw new Error(`measurement failed: ${r.items.filter((i) => !i.pass).map((i) => i.name).join(", ")}`);
  });

  await step("final", async () => {
    await composeVideo({ storyboard, assets: await assetsFor(), cuesPath, publicDir: scenesDir, quality: "final", outPath: finalPath });
    const r = await measure({ videoPath: finalPath, storyboard, subtitlesPath, scenes: await timings(), expectFullResolution: true });
    await fs.writeFile(path.join(runDir, "measure-final.json"), JSON.stringify(r, null, 2));
    if (!r.pass) throw new Error(`final measurement failed: ${r.items.filter((i) => !i.pass).map((i) => i.name).join(", ")}`);
    store.state.outputs.final = finalPath;
    await store.save();
    await log(`  final -> ${finalPath}`);
  });

  return { finalPath };
}

export async function exportFinal(ctx: RunContext, finalPath: string, exportDir: string): Promise<void> {
  await fs.mkdir(exportDir, { recursive: true });
  const dst = path.join(exportDir, `${ctx.store.state.runId}.mp4`);
  await fs.copyFile(finalPath, dst);
  await ctx.log(`exported ${dst}`);
}
