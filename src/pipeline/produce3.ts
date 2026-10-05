// M3 production (docs/M3-spec.md): narration -> record (DPR 2, no in-page
// cursor) -> scenes (one cached clip per scene, programmatic checks, Reviewer,
// fixes by the producing agent) -> subtitles -> draft assembly + rough-cut
// checks -> final.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  ActionScriptSchema,
  ClickLogSchema,
  MotionSpecSchema,
  NarrationTimestampsSchema,
  parseOrThrow,
  type ActionScript,
  type AssetList,
  type CheckResult,
  specText,
  withSpecText,
  type MotionSpec,
  type ReviewResult,
  type Scene,
  type Storyboard,
  type VisualStyle,
} from "../schemas/index.js";
import { synthesizeNarration } from "../tools/tts/index.js";
import { recordScene } from "../tools/recorder/index.js";
import { MAX_OVERRUN_RATIO, NARRATION_TAIL_MS } from "../tools/recorder/timeline.js";
import { buildSubtitles, type Cue } from "../tools/subtitles/index.js";
import { assembleVideo, assemblyLayout, renderSceneClips, type AssemblyInput, type SceneInput } from "../tools/compose/scenes.js";
import { measure, type SceneTiming } from "../tools/measure/index.js";
import { checkMotionScene, checkScreenScene } from "../tools/measure/sceneChecks.js";
import { contactSheet, extractFrames, sampleTimes } from "../tools/review/frames.js";
import { DeterministicFailure, NeedsUser, readJson, type RunContext } from "./produce.js";
import { changesForCurrentPlan, needsRerecord } from "./changes.js";
import { fitDuration, floorMs, tooLongMessage, type FitScene } from "./fit.js";
import { addAttempt, attemptContext, historyNote, loadAttempts, rejectedAttempt, type AttemptLog } from "./attempts.js";

// 1: Playwright's recorder (and CDP screencast) capture at CSS-pixel size even
// with a higher device scale factor; a higher DPR only pads the video.
export const RECORD_DPR = 1;
export const MAX_SCENE_ATTEMPTS = 3;
const MAX_VIDEO_S = 60;
// A take can fail because the product did not answer as usual this time, so a
// failed step is first retried with the same script; one more take is allowed for that.
export const MAX_RECORD_ATTEMPTS = 4;

// Decides what a failed take means. The same step failing twice in a row with
// the same script is the script's problem; a single failure is retried as is.
export function takeVerdict(problem: string, previousFailedStep: number | null): { failedStep: number | null; scriptProblem: boolean } {
  const m = problem.match(/^step (\d+)/);
  const failedStep = m ? Number(m[1]) : null;
  return { failedStep, scriptProblem: failedStep !== null && failedStep === previousFailedStep };
}
export const ROUGHCUT_ROUNDS = 2;

export type ReviewRequest = {
  stage: "rehearsal" | "scene" | "roughcut";
  scene?: Scene;
  images: { path: string; label: string }[];
  checks?: CheckResult;
  videos?: Record<string, string>;
  notes?: string;
};

export type M3Hooks = {
  // Fix a screen scene's action script given a problem description.
  // `history` describes versions that were already rejected. Both fix hooks
  // throw NeedsUser when the producer reports that no fix is possible.
  repairScript: (scene: Scene, problem: string, script: ActionScript, history?: string) => Promise<ActionScript>;
  // Revise one non-screen scene's motion spec given reviewer issues.
  reviseMotion: (scene: Scene, issues: string[], current: MotionSpec, history?: string) => Promise<MotionSpec>;
  review: (req: ReviewRequest) => Promise<ReviewResult>;
  // M4: a user review point (pauses interactive runs until approved).
  gate: (point: "review-roughcut" | "review-final") => Promise<void>;
  // Throws when the deployed app is not answering (not the scene's fault).
  ensureApp: () => Promise<void>;
};

export type M3Context = {
  storyboard: Storyboard;
  assets: AssetList;
  style: VisualStyle;
  images: Record<string, string>; // asset id -> absolute path
  storageStatePath?: string;
};

const ordered = (sb: Storyboard) => [...sb.scenes].sort((a, b) => a.order - b.order);

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

export async function produceVideoM3(ctx: RunContext, m: M3Context, hooks: M3Hooks): Promise<{ finalPath: string }> {
  const { store, runDir, scenesDir, log, step, checkpoint } = ctx;
  const scenes = ordered(m.storyboard);
  const sceneDir = (id: string) => path.join(scenesDir, id);
  const motionOf = async (s: Scene) => parseOrThrow(MotionSpecSchema, await readJson(path.join(sceneDir(s.id), "motion.json")), `${s.id}/motion.json`);
  const scriptOf = async (s: Scene) => parseOrThrow(ActionScriptSchema, await readJson(path.join(sceneDir(s.id), "action-script.json")), `${s.id}/action-script.json`);

  await step("narration", async () => {
    for (const s of scenes) {
      const st = store.state.scenes[s.id];
      if (st.narration) continue;
      const r = await synthesizeNarration({ sceneId: s.id, text: s.narration, outDir: sceneDir(s.id) });
      st.narration = { durationMs: r.durationMs, finishedAt: new Date().toISOString() };
      // After a narration edit, re-record a screen scene only if it no longer fits.
      if (s.type === "screen" && st.recording && needsRerecord(st.prevNarrationMs, r.durationMs, st.recording.durationMs)) {
        await log(`  ${s.id}: narration changed from ${st.prevNarrationMs} to ${r.durationMs} ms; the recording will be redone`);
        delete st.recording;
        delete st.approvedClip;
      }
      delete st.prevNarrationMs;
      await store.save();
      await log(`  ${s.id}: narration ${r.durationMs} ms, ${r.words.length} words`);
      checkpoint(`narration:${s.id}`);
    }
    // The narration alone fixes most of the length: stop now, before anything is
    // recorded or rendered, if the video cannot fit even with every hold shortened.
    const est: FitScene[] = [];
    for (const s of scenes) {
      const n = store.state.scenes[s.id].narration!.durationMs;
      const min = s.type === "screen" ? floorMs("screen", n) : floorMs(s.type, n);
      est.push({ id: s.id, type: s.type, lengthMs: min, minMs: min });
    }
    const fit = fitDuration(est);
    if (!fit.fits) throw new Error(tooLongMessage(fit, scenes.map((s) => ({ id: s.id, narrationMs: store.state.scenes[s.id].narration!.durationMs }))));
  });

  const recordOne = async (s: Scene): Promise<void> => {
    const st = store.state.scenes[s.id];
    const narrationMs = st.narration!.durationMs;
    let problem = "";
    // Only problems the script can fix go to the Operator; recorder or
    // environment errors are simply retried.
    let scriptProblem = false;
    // The step that failed in the last take with the current script.
    let failedStep: number | null = null;
    if (st.operatorRequest) {
      // A user change asked for a different take of this scene.
      const fixed = await hooks.repairScript(s, `The user asked for this change: ${st.operatorRequest}`, await scriptOf(s));
      await writeJson(path.join(sceneDir(s.id), "action-script.json"), fixed);
      delete st.operatorRequest;
      await store.save();
      await log(`  ${s.id}: action script updated for the user's request`);
    }
    for (let attempt = 1; attempt <= MAX_RECORD_ATTEMPTS; attempt++) {
      // A stopped app stops the run here, without using up this scene's attempts.
      await hooks.ensureApp();
      if (problem && scriptProblem) {
        const fixed = await hooks.repairScript(s, problem, await scriptOf(s));
        await writeJson(path.join(sceneDir(s.id), "action-script.json"), fixed);
        await log(`  ${s.id}: action script repaired by the Operator`);
        failedStep = null;
        scriptProblem = false;
      }
      try {
        await log(`  ${s.id}: recording (attempt ${attempt})`);
        const r = await recordScene({
          script: await scriptOf(s),
          narrationMs,
          outDir: sceneDir(s.id),
          storageStatePath: m.storageStatePath,
          deviceScaleFactor: RECORD_DPR,
          cursor: "none",
        });
        const ratio = narrationMs > 0 ? r.clickLog.durationMs / narrationMs : 0;
        if (ratio > MAX_OVERRUN_RATIO) {
          problem = `The recording is ${r.clickLog.durationMs} ms but the narration is only ${narrationMs} ms (ratio ${ratio.toFixed(2)}, limit ${MAX_OVERRUN_RATIO}). Shorten the script.`;
          scriptProblem = true;
          await log(`  ${s.id}: ${problem}`);
          continue;
        }
        st.recording = { durationMs: r.clickLog.durationMs, finishedAt: new Date().toISOString(), attempts: attempt };
        delete st.approvedClip;
        delete st.trimMs;
        await store.save();
        await log(`  ${s.id}: recorded ${r.clickLog.durationMs} ms, ${r.clickLog.events.length} events`);
        return;
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
        // A step that failed because the app went away is not a script problem.
        await hooks.ensureApp();
        // The recorder prefixes failures of individual action steps with "step N".
        // The first failure of a step is taken as the product not answering as
        // usual (a slow or different reply): the same script is recorded again.
        const v = takeVerdict(problem, failedStep);
        failedStep = v.failedStep;
        scriptProblem = v.scriptProblem;
        await log(`  ${s.id}: recording attempt ${attempt} failed: ${problem}${v.failedStep !== null && !v.scriptProblem ? " (recording the same script again)" : ""}`);
      }
    }
    st.status = "needs_user";
    await store.save();
    throw new Error(`scene ${s.id}: recording failed ${MAX_RECORD_ATTEMPTS} times: ${problem}`);
  };

  await step("record", async () => {
    for (const s of scenes.filter((x) => x.type === "screen")) {
      if (store.state.scenes[s.id].recording) continue;
      await recordOne(s);
      checkpoint(`record:${s.id}`);
    }
  });

  // Scene length on the timeline.
  const durationOf = async (s: Scene): Promise<number> => {
    const narrationMs = store.state.scenes[s.id].narration!.durationMs;
    if (s.type === "screen") {
      const clicks = parseOrThrow(ClickLogSchema, await readJson(path.join(sceneDir(s.id), "clicks.json")), `${s.id}/clicks.json`);
      return clicks.durationMs - (store.state.scenes[s.id].trimMs ?? 0);
    }
    const motion = await motionOf(s);
    const base = "durationS" in motion ? motion.durationS * 1000 : 0;
    return Math.max(base, narrationMs > 0 ? narrationMs + NARRATION_TAIL_MS : 0);
  };

  const inputOf = async (s: Scene): Promise<SceneInput> => {
    const motion = await motionOf(s);
    const input: SceneInput = { scene: s, motion, durationMs: await durationOf(s), images: m.images };
    if (s.type === "screen") {
      input.recordingPath = path.join(sceneDir(s.id), "recording.mp4");
      input.clickLog = parseOrThrow(ClickLogSchema, await readJson(path.join(sceneDir(s.id), "clicks.json")), `${s.id}/clicks.json`);
    }
    return input;
  };

  // The latest on-screen text the user typed for this scene, if any.
  const userTextOf = (s: Scene): string | undefined => {
    const c = changesForCurrentPlan(store.state.changeLog, s.id)
      .map((e) => e.change)
      .filter((x) => x.type === "onScreenText" && x.sceneId === s.id)
      .at(-1);
    return c && c.type === "onScreenText" ? c.text.trim() : undefined;
  };

  const checkOne = async (s: Scene, input: SceneInput): Promise<CheckResult> => {
    const narrationMs = store.state.scenes[s.id].narration!.durationMs;
    if (s.type === "screen") {
      const r = await checkScreenScene({ sceneId: s.id, recordingPath: input.recordingPath!, clickLog: input.clickLog!, narrationMs, sceneMs: input.durationMs });
      const expected = userTextOf(s);
      if (expected === undefined) return r;
      const actual = specText(input.motion);
      const items = [...r.items, { name: "on_screen_text_is_users", value: JSON.stringify(actual), threshold: `= ${JSON.stringify(expected)}`, pass: actual.trim() === expected }];
      return { ...r, items, pass: items.every((i) => i.pass) };
    }
    const motion = input.motion;
    const ids = motion.template === "title" && motion.logo ? [motion.logo] : motion.template === "image" ? [motion.image] : [];
    const userText = userTextOf(s);
    return checkMotionScene({
      sceneId: s.id,
      narrationMs,
      sceneMs: input.durationMs,
      missingAssets: ids.filter((id) => !m.images[id]),
      userText: userText === undefined ? undefined : { expected: userText, actual: specText(motion) },
    });
  };

  // Frames the Reviewer looks at for one scene clip: evenly spaced, plus the
  // moment of every click for screen scenes.
  const reviewImages = async (s: Scene, clipPath: string, input: SceneInput) => {
    const outDir = path.join(sceneDir(s.id), "review");
    await fs.rm(outDir, { recursive: true, force: true });
    const times = await sampleTimes(clipPath, s.type === "transition" ? 3 : 6);
    for (const e of input.clickLog?.events ?? []) times.push(Math.min(input.durationMs - 50, e.tMs + 150));
    times.sort((a, b) => a - b);
    const frames = await extractFrames(clipPath, times, outDir, s.id);
    const sheet = await contactSheet(frames.map((f, i) => ({ path: f, label: `${(times[i] / 1000).toFixed(1)} s` })), path.join(outDir, "contact-sheet.png"), 4);
    return [
      { path: sheet, label: `contact sheet, tiles left-to-right at ${times.map((t) => (t / 1000).toFixed(1) + " s").join(", ")}` },
      ...frames.map((f, i) => ({ path: f, label: `frame at ${(times[i] / 1000).toFixed(1)} s` })),
    ];
  };

  // Back to whoever produced the scene: the Operator re-scripts and re-records a
  // screen scene; the Motion Designer revises any other scene's spec.
  // Rejected versions of a scene, kept across retries (see attempts.ts).
  const attemptsFile = (s: Scene) => path.join(sceneDir(s.id), "attempts.json");
  const attemptsOf = (s: Scene): Promise<AttemptLog> =>
    loadAttempts(attemptsFile(s), attemptContext(s, changesForCurrentPlan(store.state.changeLog, s.id).map((c) => c.change)));
  const needsUser = async (s: Scene, message: string): Promise<never> => {
    store.state.scenes[s.id].status = "needs_user";
    await store.save();
    throw new NeedsUser(`scene ${s.id}: ${message}`);
  };

  const sendBack = async (s: Scene, issues: string[]) => {
    const st = store.state.scenes[s.id];
    delete st.approvedClip;
    delete st.acceptedClip;
    const history = historyNote(await attemptsOf(s));
    try {
      await sendBackTo(s, issues, history);
    } catch (e) {
      // The producer says no fix is possible: the user decides.
      if (e instanceof NeedsUser) await needsUser(s, e.message);
      throw e;
    }
  };
  const sendBackTo = async (s: Scene, issues: string[], history: string) => {
    const st = store.state.scenes[s.id];
    if (s.type === "screen") {
      const fixed = await hooks.repairScript(s, `The rendered scene did not pass review:\n- ${issues.join("\n- ")}`, await scriptOf(s), history);
      await writeJson(path.join(sceneDir(s.id), "action-script.json"), fixed);
      delete st.recording;
      await store.save();
      await recordOne(s);
    } else {
      const revised = await hooks.reviseMotion(s, issues, await motionOf(s), history);
      await writeJson(path.join(sceneDir(s.id), "motion.json"), revised);
      await store.save();
      await log(`  ${s.id}: motion spec revised by the Motion Designer`);
    }
  };

  // Renders one scene clip and runs both check layers until it passes
  // (at most MAX_SCENE_ATTEMPTS producer rounds).
  const processScene = async (s: Scene) => {
    const st = store.state.scenes[s.id];
    if (st.userText !== undefined) {
      // The user's own words go on screen as they are.
      const patched = withSpecText(await motionOf(s), st.userText);
      if (patched) {
        await writeJson(path.join(sceneDir(s.id), "motion.json"), patched);
        await log(`  ${s.id}: on-screen text set to the user's text`);
      } else {
        st.motionRequest = [st.motionRequest, `Use exactly this on-screen text: "${st.userText}" (it does not fit the current spec as is).`].filter(Boolean).join("\n");
      }
      delete st.userText;
      await store.save();
    }
    if (st.motionRequest) {
      // A user change asked for different on-screen content or motion.
      const revised = await hooks.reviseMotion(s, [`User request: ${st.motionRequest}`], await motionOf(s));
      await writeJson(path.join(sceneDir(s.id), "motion.json"), revised);
      delete st.motionRequest;
      await store.save();
      await log(`  ${s.id}: motion spec updated for the user's request`);
    }
    for (let attempt = 1; ; attempt++) {
      const input = await inputOf(s);
      const [clip] = await renderSceneClips([input], m.style, "draft", runDir);
      if (st.approvedClip === clip.hash) {
        await log(`  ${s.id}: clip ${clip.hash.slice(0, 8)} already ${st.acceptedClip === clip.hash ? "accepted by the user" : "approved"}${clip.cached ? " (cache hit)" : ""}`);
        return;
      }
      await log(`  ${s.id}: clip ${clip.hash.slice(0, 8)} ${clip.cached ? "from cache" : "rendered"}`);
      let attempts = await attemptsOf(s);
      const before = rejectedAttempt(attempts, clip.hash);
      let issues: string[] = [];
      if (before) {
        // Same version as one that was rejected: the verdict stands, no new review.
        issues = before.issues;
        await log(`  ${s.id}: clip ${clip.hash.slice(0, 8)} was already rejected; not reviewed again`);
        // A fix that only brings back a rejected version is no progress.
        if (attempt > 1) await needsUser(s, `no version passes the checks, and the last fix only repeated a version that was already rejected. Open issues: ${issues.join("; ")}`);
      } else {
        const checks = await checkOne(s, input);
        await writeJson(path.join(sceneDir(s.id), "checks.json"), checks);
        let sheet: string | undefined;
        if (!checks.pass) {
          issues = checks.items.filter((i) => !i.pass).map((i) => `Programmatic check failed: ${i.name} = ${i.value} (required ${i.threshold})`);
          await log(`  ${s.id}: checks FAILED: ${issues.join("; ")}`);
        } else {
          const images = await reviewImages(s, clip.clipPath, input);
          const review = await hooks.review({ stage: "scene", scene: s, images, checks, videos: { [`${s.id}-clip`]: clip.clipPath } });
          await writeJson(path.join(sceneDir(s.id), "review-scene.json"), review);
          await log(`  ${s.id}: review ${review.pass ? "passed" : "FAILED: " + review.issues.join("; ")}`);
          if (review.pass) {
            st.approvedClip = clip.hash;
            delete st.acceptedClip;
            st.status = "produced";
            st.attempts = attempt;
            await store.save();
            return;
          }
          issues = review.issues;
          // Keep the contact sheet of this version for the user.
          sheet = path.join("scenes", s.id, "attempts", `${clip.hash}.png`);
          await fs.mkdir(path.dirname(path.join(runDir, sheet)), { recursive: true });
          await fs.copyFile(images[0].path, path.join(runDir, sheet));
        }
        attempts = addAttempt(attempts, {
          clipHash: clip.hash,
          at: new Date().toISOString(),
          issues,
          ...(s.type === "screen" ? { script: await scriptOf(s) } : { motion: input.motion }),
          sheet,
        });
        await writeJson(attemptsFile(s), attempts);
      }
      if (attempt >= MAX_SCENE_ATTEMPTS) await needsUser(s, `did not pass the checks after ${MAX_SCENE_ATTEMPTS} attempts: ${issues.join("; ")}`);
      await sendBack(s, issues);
    }
  };

  // With every recording made, shorten holds if the video would be too long.
  const fitToLimit = async () => {
    const items: FitScene[] = [];
    for (const s of scenes) {
      const st = store.state.scenes[s.id];
      const n = st.narration!.durationMs;
      if (s.type === "screen") {
        const clicks = parseOrThrow(ClickLogSchema, await readJson(path.join(sceneDir(s.id), "clicks.json")), `${s.id}/clicks.json`);
        const lastEnd = Math.max(0, ...clicks.events.map((e) => e.typingEndMs ?? e.tMs));
        items.push({ id: s.id, type: "screen", lengthMs: clicks.durationMs, minMs: Math.min(clicks.durationMs, floorMs("screen", n, lastEnd)) });
      } else {
        const len = await durationOf(s);
        items.push({ id: s.id, type: s.type, lengthMs: len, minMs: Math.min(len, floorMs(s.type, n)) });
      }
    }
    const fit = fitDuration(items);
    if (!fit.fits) throw new Error(tooLongMessage(fit, scenes.map((s) => ({ id: s.id, narrationMs: store.state.scenes[s.id].narration!.durationMs }))));
    for (const it of items) {
      const st = store.state.scenes[it.id];
      const want = fit.lengthsMs[it.id];
      if (it.type === "screen") {
        const trim = it.lengthMs - want;
        if ((st.trimMs ?? 0) !== trim) {
          if (trim > 0) st.trimMs = trim;
          else delete st.trimMs;
          await log(`  ${it.id}: ${trim > 0 ? `the last ${(trim / 1000).toFixed(1)} s of the recording are cut` : "the full recording is used"} to keep the video within ${MAX_VIDEO_S} s`);
        }
      } else if (want < it.lengthMs) {
        const s = scenes.find((x) => x.id === it.id)!;
        const motion = await motionOf(s);
        if ("durationS" in motion) {
          await writeJson(path.join(sceneDir(s.id), "motion.json"), { ...motion, durationS: Math.max(0.6, Math.floor(want / 100) / 10) });
          await log(`  ${it.id}: shortened to ${(want / 1000).toFixed(1)} s to keep the video within ${MAX_VIDEO_S} s`);
        }
      }
    }
    await store.save();
  };

  await step("scenes", async () => {
    await fitToLimit();
    for (const s of scenes) {
      await processScene(s);
      checkpoint(`scenes:${s.id}`);
    }
  });

  const subtitlesPath = path.join(runDir, "subtitles.vtt");
  const cuesPath = path.join(runDir, "subtitles.json");
  const draftPath = path.join(runDir, "out", "draft.mp4");
  const finalPath = path.join(runDir, "out", "final.mp4");

  const assemblyInputs = async (quality: "draft" | "final"): Promise<AssemblyInput[]> => {
    const out: AssemblyInput[] = [];
    for (const s of scenes) {
      const ts = parseOrThrow(NarrationTimestampsSchema, await readJson(path.join(sceneDir(s.id), "timestamps.json")), `${s.id}/timestamps.json`);
      out.push({
        sceneId: s.id,
        clipPath: path.join(sceneDir(s.id), `clip-${quality}.mp4`),
        audioPath: ts.durationMs > 0 ? path.join(sceneDir(s.id), "narration.mp3") : null,
        durationMs: await durationOf(s),
      });
    }
    return out;
  };

  const buildSubs = async () => {
    const layout = assemblyLayout(await assemblyInputs("draft"));
    const starts = Object.fromEntries(layout.map((l) => [l.sceneId, l.startMs]));
    const narrations = [];
    for (const s of scenes) narrations.push(parseOrThrow(NarrationTimestampsSchema, await readJson(path.join(sceneDir(s.id), "timestamps.json")), `${s.id}/timestamps.json`));
    const r = await buildSubtitles({ narrations, sceneStartsMs: starts, outPath: subtitlesPath });
    await log(`  ${r.cueCount} cues -> ${r.vttPath}`);
  };
  await step("subtitles", buildSubs);

  const timings = async (): Promise<SceneTiming[]> => {
    const layout = assemblyLayout(await assemblyInputs("draft"));
    const out: SceneTiming[] = [];
    for (const l of layout) {
      const s = scenes.find((x) => x.id === l.sceneId)!;
      out.push({
        sceneId: s.id,
        narrationMs: store.state.scenes[s.id].narration!.durationMs,
        recordingMs: s.type === "screen" ? store.state.scenes[s.id].recording!.durationMs : undefined,
        sceneMs: Math.round((l.durationInFrames / 30) * 1000),
      });
    }
    return out;
  };

  const assembleDraft = async () => {
    const cues = JSON.parse(await fs.readFile(cuesPath, "utf8")) as Cue[];
    const r = await assembleVideo(await assemblyInputs("draft"), cues, m.style, "draft", runDir, draftPath);
    for (const s of scenes) store.state.scenes[s.id].status = "composed";
    store.state.outputs.draft = draftPath;
    await store.save();
    await log(`  draft ${r.durationMs} ms -> ${draftPath}`);
  };
  await step("draft", assembleDraft);

  // What the rough-cut measurement depends on: the draft and the scene timings.
  const measureKey = async () => {
    const h = crypto.createHash("sha256");
    h.update(await fs.readFile(draftPath));
    h.update(JSON.stringify({ timings: await timings(), storyboard: m.storyboard }));
    return h.digest("hex").slice(0, 32);
  };

  // Both check layers on the rough cut. Returns the Reviewer's verdict.
  const checkRoughCut = async (round: number): Promise<ReviewResult> => {
    const r = await measure({ videoPath: draftPath, storyboard: m.storyboard, subtitlesPath, scenes: await timings(), expectFullResolution: false });
    const checks: CheckResult = { stage: "roughcut", items: r.items, pass: r.pass };
    await writeJson(path.join(runDir, "measure.json"), r);
    await writeJson(path.join(runDir, "checks-roughcut.json"), checks);
    for (const i of r.items) if (!i.pass) await log(`  FAIL ${i.name} = ${i.value} (${i.threshold})`);
    if (!r.pass) {
      const failed = r.items.filter((i) => !i.pass);
      throw new DeterministicFailure(`rough cut measurement failed: ${failed.map((i) => `${i.name} = ${i.value} (required ${i.threshold})`).join(", ")}`, await measureKey());
    }
    const layout = assemblyLayout(await assemblyInputs("draft"));
    const times = layout.map((l) => Math.round(((l.startFrame + l.durationInFrames * 0.6) / 30) * 1000));
    const dir = path.join(runDir, "review-roughcut", `round-${round}`);
    await fs.rm(dir, { recursive: true, force: true });
    const frames = await extractFrames(draftPath, times, dir, "roughcut");
    const sheet = await contactSheet(frames.map((f, i) => ({ path: f, label: layout[i].sceneId })), path.join(dir, "contact-sheet.png"), 4);
    const cues = JSON.parse(await fs.readFile(cuesPath, "utf8")) as Cue[];
    const sceneTable = layout.map((l) => {
      const s = scenes.find((x) => x.id === l.sceneId)!;
      return `${s.id} (${s.type}) ${(l.startMs / 1000).toFixed(1)}–${((l.startMs + (l.durationInFrames / 30) * 1000) / 1000).toFixed(1)} s: "${s.narration}"`;
    });
    const review = await hooks.review({
      stage: "roughcut",
      images: [
        { path: sheet, label: `contact sheet: one frame per scene in order ${layout.map((l) => l.sceneId).join(", ")}` },
        ...frames.map((f, i) => ({ path: f, label: `${layout[i].sceneId} at ${(times[i] / 1000).toFixed(1)} s` })),
      ],
      checks,
      videos: { draft: draftPath },
      notes: `Scenes on the timeline:\n${sceneTable.join("\n")}\n\nSubtitle cues:\n${cues.map((c) => `${(c.startMs / 1000).toFixed(2)}–${(c.endMs / 1000).toFixed(2)} s: ${c.lines.join(" / ")}`).join("\n")}\n\nPrefix each issue with the scene id it concerns, e.g. "[s03] ...".`,
    });
    await writeJson(path.join(runDir, "review-roughcut.json"), review);
    await log(`  rough cut review ${review.pass ? "passed" : "FAILED: " + review.issues.join("; ")}`);
    return review;
  };

  await step("measure", async () => {
    // A failed rough-cut review goes back to the scenes it names, then the
    // draft is re-assembled and reviewed again.
    for (let round = 1; ; round++) {
      const review = await checkRoughCut(round);
      if (review.pass) return;
      // A version the user accepted themselves is not sent back.
      const accepted = (s: Scene) => !!store.state.scenes[s.id].acceptedClip && store.state.scenes[s.id].acceptedClip === store.state.scenes[s.id].approvedClip;
      const flagged = scenes.filter((s) => !accepted(s) && review.issues.some((i) => i.includes(`[${s.id}]`)));
      if (round > ROUGHCUT_ROUNDS || flagged.length === 0) throw new Error(`rough cut review failed: ${review.issues.join("; ")}`);
      for (const s of flagged) {
        await log(`  ${s.id}: sent back after the rough-cut review`);
        await sendBack(s, review.issues.filter((i) => i.includes(`[${s.id}]`)));
        await processScene(s);
      }
      await buildSubs();
      await assembleDraft();
    }
  }, { inputKey: measureKey });

  await hooks.gate("review-roughcut");

  await step("final", async () => {
    await renderSceneClips(await Promise.all(scenes.map(inputOf)), m.style, "final", runDir);
    const cues = JSON.parse(await fs.readFile(cuesPath, "utf8")) as Cue[];
    await assembleVideo(await assemblyInputs("final"), cues, m.style, "final", runDir, finalPath);
    const r = await measure({ videoPath: finalPath, storyboard: m.storyboard, subtitlesPath, scenes: await timings(), expectFullResolution: true });
    await writeJson(path.join(runDir, "measure-final.json"), r);
    if (!r.pass) throw new Error(`final measurement failed: ${r.items.filter((i) => !i.pass).map((i) => i.name).join(", ")}`);
    for (const s of scenes) store.state.scenes[s.id].status = "composed";
    store.state.outputs.final = finalPath;
    await store.save();
    await log(`  final -> ${finalPath}`);
  });
  await hooks.gate("review-final");
  return { finalPath };
}
