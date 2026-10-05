// The one layer between the website and the pipeline (docs/M4-spec.md "API").
// Pages only call these functions through HTTP; nothing in web/ touches run
// files directly. Keeping all of it here lets the UI be replaced later.
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  AssetListSchema,
  ChangeSchema,
  PreferencesSchema,
  REVIEW_POINTS,
  StoryboardSchema,
  type Change,
  type ReviewPoint,
  type Storyboard,
} from "../schemas/index.js";
import { REPO_ROOT } from "../util/env.js";
import { runOk } from "../util/proc.js";
import { runAgent } from "../agents/runAgent.js";
import { runAuto, StopRequested, WaitingForUser } from "../pipeline/auto.js";
import {
  applyChange,
  canApprove,
  ChangeError,
  currentStep,
  pointStatus,
  reopenReview,
  replanForBrief,
  resetForAssetChange,
  runStatus,
  type RunnerStatus,
} from "../pipeline/changes.js";
import { guardCommand, runCommand, readSecrets } from "../tools/shell/index.js";
import { DeploymentSchema, type Preferences } from "../schemas/index.js";
import { RunStateSchema, StateStore, type RunState } from "../pipeline/state.js";
import { RUNS_DIR, defaultRunId } from "../pipeline/run.js";
import type { AttemptLog } from "../pipeline/attempts.js";
import { assemblyLayout } from "../tools/compose/scenes.js";

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

// ---- runner: one pipeline execution per run, in this process ----

type Runner = { status: "running" | "waiting" | "failed" | "done"; error?: string; startedAt: string; promise?: Promise<void> };
const runners = new Map<string, Runner>();

const runDirOf = (id: string) => {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw new ApiError(400, "bad run id");
  return path.join(RUNS_DIR, id);
};

async function readState(id: string): Promise<RunState> {
  try {
    return RunStateSchema.parse(JSON.parse(await fs.readFile(path.join(runDirOf(id), "state.json"), "utf8")));
  } catch {
    throw new ApiError(404, `run ${id} not found`);
  }
}

function start(id: string, projectDir: string): void {
  const r: Runner = { status: "running", startedAt: new Date().toISOString() };
  runners.set(id, r);
  r.promise = runAuto({ projectDir, runId: id, interactive: true })
    .then(() => {
      r.status = "done";
    })
    .catch((e) => {
      if (e instanceof WaitingForUser) r.status = "waiting";
      // Interrupted (an agent process was stopped): the run is stopped, not failed.
      else if (e instanceof StopRequested) runners.delete(id);
      else {
        r.status = "failed";
        r.error = e instanceof Error ? e.message : String(e);
      }
    });
}

// One request at a time per run, and none while its pipeline runs. The lock is
// taken synchronously, before the first await, so two requests can never both
// pass the check (for example an Approve while the Orchestrator is thinking).
const busy = new Set<string>();
export async function exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
  if (busy.has(id) || runners.get(id)?.status === "running") {
    throw new ApiError(409, "DemoPilot is working on this run; wait until it stops at a review point");
  }
  busy.add(id);
  try {
    return await fn();
  } finally {
    busy.delete(id);
  }
}

function runnerStatus(id: string): RunnerStatus {
  const r = runners.get(id);
  if (r?.status === "running") return "running";
  if (busy.has(id)) return "thinking";
  return r?.status ?? null;
}

// When this server process started and which commit it runs (shown in the page
// footer, so a server older than the code is visible).
const SERVER = {
  startedAt: new Date().toISOString(),
  commit: (() => {
    try {
      return execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short", "HEAD"]).toString().trim();
    } catch {
      return "unknown";
    }
  })(),
};

// ---- runs ----

export async function listRuns() {
  const out = [];
  for (const d of (await fs.readdir(RUNS_DIR, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory())) {
    const st = await readState(d.name).catch(() => null);
    if (!st || st.kind !== "auto") continue;
    out.push({ runId: st.runId, project: st.fixtureDir, updatedAt: st.updatedAt, waiting: st.waiting ?? null, status: runStatus(st, runnerStatus(st.runId)), hasFinal: !!st.outputs.final });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const CreateRunSchema = z
  .object({ projectDir: z.string().optional(), repoUrl: z.string().optional(), targetDurationS: z.number().min(30).max(60).optional() })
  .refine((b) => !!b.projectDir !== !!b.repoUrl, "give either projectDir or repoUrl");

export async function createRun(body: unknown) {
  const b = CreateRunSchema.parse(body);
  let projectDir: string;
  if (b.repoUrl) {
    if (!/^(https:\/\/|git@)[\w.@:/~-]+$/.test(b.repoUrl)) throw new ApiError(400, "unsupported repository URL");
    const name = b.repoUrl.replace(/\.git$/, "").split(/[/:]/).pop() || "repo";
    projectDir = path.join(REPO_ROOT, ".demopilot", "imports", `${name}-${Date.now()}`);
    await fs.mkdir(path.dirname(projectDir), { recursive: true });
    await runOk("git", ["clone", "--depth", "1", b.repoUrl, projectDir]);
  } else {
    projectDir = path.resolve(b.projectDir!);
    const st = await fs.stat(projectDir).catch(() => null);
    if (!st?.isDirectory()) throw new ApiError(400, `folder not found: ${projectDir}`);
  }
  const runId = defaultRunId(projectDir);
  const store = await StateStore.open(path.join(RUNS_DIR, runId), () => StateStore.fresh(runId, projectDir, "auto"));
  store.state.interactive = true;
  if (b.targetDurationS) store.state.preferences.targetDurationS = b.targetDurationS;
  await store.save();
  start(runId, projectDir);
  return { runId };
}

export async function getRun(id: string) {
  const st = await readState(id);
  const runner = runners.get(id);
  const scenes = [];
  for (const [sceneId, s] of Object.entries(st.scenes)) {
    // A scene that needs a decision comes with the versions that were rejected.
    const log = s.status === "needs_user" ? await readJsonOr<AttemptLog | null>(path.join(runDirOf(id), "scenes", sceneId, "attempts.json"), null) : null;
    scenes.push({
      sceneId,
      status: s.status,
      narrationMs: s.narration?.durationMs ?? null,
      recordingMs: s.recording?.durationMs ?? null,
      attempts: (log?.attempts ?? []).map((a, i, all) => ({
        clipHash: a.clipHash,
        issues: a.issues,
        sheet: a.sheet ? mediaUrl(id, a.sheet) : null,
        // Only the latest recording of a screen scene is still on disk.
        canAccept: !!a.motion || i === all.length - 1,
      })),
    });
  }
  const status = runStatus(st, runnerStatus(id));
  return {
    runId: st.runId,
    project: st.fixtureDir,
    status,
    currentStep: currentStep(st),
    points: Object.fromEntries(REVIEW_POINTS.map((p) => [p, pointStatus(st, p, status)])),
    steps: (st.stepOrder ?? Object.keys(st.steps)).map((n) => ({ name: n, ...st.steps[n] })),
    reviews: st.reviews,
    waiting: st.waiting ?? null,
    runner: runner ? { status: runnerStatus(id), error: runner.error ?? null } : null,
    deployment: await readJsonOr(path.join(runDirOf(id), "deployment.json"), null).then((d) => (d ? { url: (d as { url: string }).url } : null)),
    server: SERVER,
    scenes,
    preferences: st.preferences,
    changeLog: st.changeLog,
    outputs: { draft: st.outputs.draft ? mediaUrl(id, "out/draft.mp4") : null, final: st.outputs.final ? mediaUrl(id, "out/final.mp4") : null },
  };
}

export async function getLog(id: string, lines = 60) {
  const text = await fs.readFile(path.join(runDirOf(id), "run.log"), "utf8").catch(() => "");
  return { lines: text.trimEnd().split("\n").slice(-lines) };
}

export async function resume(id: string) {
  return exclusive(id, async () => {
    const st = await readState(id);
    start(id, st.fixtureDir);
    return { ok: true };
  });
}

// ---- review pages ----

const mediaUrl = (id: string, rel: string) => `/media/${id}/${rel.split(path.sep).join("/")}`;
const relToRun = (id: string, abs: string) => path.relative(runDirOf(id), abs);
const readJsonOr = async <T>(file: string, fallback: T): Promise<T> => JSON.parse(await fs.readFile(file, "utf8").catch(() => JSON.stringify(fallback)));

export async function getReview(id: string, point: string) {
  if (!(REVIEW_POINTS as readonly string[]).includes(point)) throw new ApiError(404, `unknown review point ${point}`);
  const dir = runDirOf(id);
  const st = await readState(id);
  const run = runStatus(st, runnerStatus(id));
  const base = { point, status: pointStatus(st, point, run), runStatus: run, currentStep: currentStep(st), waiting: st.waiting === point };
  const storyboard = await readJsonOr<Storyboard | null>(path.join(dir, "storyboard.json"), null);
  const sceneList = storyboard ? [...storyboard.scenes].sort((a, b) => a.order - b.order) : [];
  switch (point as ReviewPoint) {
    case "review-brief": {
      const brief = await readJsonOr(path.join(dir, "brief.json"), null);
      const assets = await readJsonOr<{ images: { id: string; path: string; source: string }[] } | null>(path.join(dir, "assets.json"), null);
      return { ...base, brief, assets, preferences: st.preferences, plannedPreferences: st.plannedPreferences ?? {}, planned: await isPlanned(id) };
    }
    case "review-storyboard": {
      const style = await readJsonOr(path.join(dir, "style.json"), null);
      const previews = await readJsonOr<Record<string, string>>(path.join(dir, "review", "storyboard", "previews.json"), {});
      const assets = await readJsonOr(path.join(dir, "assets.json"), null);
      const scenes = [];
      for (const s of sceneList) {
        scenes.push({
          ...s,
          motion: await readJsonOr(path.join(dir, "scenes", s.id, "motion.json"), null),
          preview: previews[s.id] ? mediaUrl(id, relToRun(id, previews[s.id])) : null,
        });
      }
      return { ...base, scenes, style, assets };
    }
    case "review-rehearsal": {
      const scenes = [];
      for (const s of sceneList) {
        const reh = await readJsonOr<{ steps?: { index: number; kind: string; target?: string; screenshot?: string }[] } | null>(path.join(dir, "scenes", s.id, "rehearsal.json"), null);
        const review = await readJsonOr(path.join(dir, "scenes", s.id, "review-rehearsal.json"), null);
        scenes.push({
          id: s.id,
          type: s.type,
          narration: s.narration,
          steps: s.steps ?? [],
          status: st.scenes[s.id]?.status ?? null,
          screenshots: (reh?.steps ?? []).filter((x) => x.screenshot).map((x) => ({ label: `${x.index}. ${x.kind}${x.target ? " " + x.target : ""}`, url: mediaUrl(id, relToRun(id, x.screenshot!)) })),
          review,
        });
      }
      const sheet = path.join(dir, "review", "rehearsal", "contact-sheet.png");
      const order = await readJsonOr<string[]>(path.join(dir, "review", "rehearsal", "contact-sheet.json"), []);
      return { ...base, contactSheet: (await exists(sheet)) ? mediaUrl(id, relToRun(id, sheet)) : null, contactSheetOrder: order, scenes };
    }
    case "review-roughcut": {
      const scenes = [];
      const items = [];
      for (const s of sceneList) {
        const clip = path.join(dir, "scenes", s.id, "clip-draft.mp4");
        items.push({ sceneId: s.id, clipPath: clip, audioPath: null, durationMs: 0 });
        scenes.push({ id: s.id, type: s.type, narration: s.narration, onScreenText: s.onScreenText ?? null, clip: (await exists(clip)) ? mediaUrl(id, relToRun(id, clip)) : null, review: await readJsonOr(path.join(dir, "scenes", s.id, "review-scene.json"), null), status: st.scenes[s.id]?.status ?? null });
      }
      // Scene start times in the draft, from the clip lengths.
      const { probeVideo } = await import("../util/proc.js");
      for (const it of items) it.durationMs = (await exists(it.clipPath)) ? (await probeVideo(it.clipPath)).durationMs : 0;
      const layout = assemblyLayout(items);
      return {
        ...base,
        draft: st.outputs.draft ? mediaUrl(id, "out/draft.mp4") : null,
        scenes: scenes.map((s, i) => ({ ...s, startS: layout[i].startMs / 1000, endS: (layout[i].startMs + (layout[i].durationInFrames / 30) * 1000) / 1000 })),
        roughcutReview: await readJsonOr(path.join(dir, "review-roughcut.json"), null),
        measure: await readJsonOr(path.join(dir, "measure.json"), null),
      };
    }
    case "review-final":
      return { ...base, final: st.outputs.final ? mediaUrl(id, "out/final.mp4") : null, measure: await readJsonOr(path.join(dir, "measure-final.json"), null) };
  }
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

// ---- changes ----

// Applies changes and the review decision in one state write.
// "approve": the user approves this review point (with these edits).
// "reopen": the user changed something on this page without approving; the
// run comes back to this review point with fresh data.
async function applyChanges(id: string, point: string, changes: Change[], mode: "approve" | "reopen" | "keep", preferences?: Preferences) {
  const dir = runDirOf(id);
  const store = await StateStore.open(dir, () => {
    throw new ApiError(404, "run not found");
  });
  let storyboard = changes.length ? StoryboardSchema.parse(JSON.parse(await fs.readFile(path.join(dir, "storyboard.json"), "utf8"))) : null;
  const applied = [];
  const deleteFiles: string[] = [];
  const writeFiles: [string, unknown][] = [];
  for (const change of changes) {
    if (change.type === "accept") {
      // The accepted version must be one that was produced; its spec is put back.
      const log = await readJsonOr<AttemptLog | null>(path.join(dir, "scenes", change.sceneId, "attempts.json"), null);
      const i = log?.attempts.findIndex((a) => a.clipHash === change.clipHash) ?? -1;
      if (!log || i < 0) throw new ApiError(400, `scene ${change.sceneId} has no version ${change.clipHash}`);
      const attempt = log.attempts[i];
      if (attempt.motion) writeFiles.push([path.join("scenes", change.sceneId, "motion.json"), attempt.motion]);
      else if (i !== log.attempts.length - 1) throw new ApiError(400, "only the latest recording of a screen scene can be accepted");
    }
    let r;
    try {
      r = applyChange(store.state, storyboard!, change);
    } catch (e) {
      if (e instanceof ChangeError) throw new ApiError(400, e.message);
      throw e;
    }
    store.state = r.state;
    storyboard = r.storyboard;
    deleteFiles.push(...r.deleteFiles);
    const entry = { point, change, at: new Date().toISOString(), affectedScenes: r.affectedScenes, resetSteps: r.resetSteps };
    store.state.changeLog.push(entry);
    applied.push(entry);
  }
  if (preferences) store.state.preferences = { ...store.state.preferences, ...preferences };
  // Decided after the changes, which may have reset this review point too.
  if (mode === "approve") {
    store.state.reviews[point] = { status: "approved", at: new Date().toISOString() };
    if (store.state.waiting === point) delete store.state.waiting;
  } else if (mode === "reopen") {
    store.state = reopenReview(store.state, point);
  }
  // Nothing is written until every change was valid.
  if (storyboard) await fs.writeFile(path.join(dir, "storyboard.json"), JSON.stringify(storyboard, null, 2));
  for (const f of deleteFiles) await fs.rm(path.join(dir, f), { force: true });
  for (const [f, data] of writeFiles) await fs.writeFile(path.join(dir, f), JSON.stringify(data, null, 2));
  await store.save();
  return { applied, resetSteps: [...new Set(applied.flatMap((a) => a.resetSteps))] };
}

export const ApproveSchema = z.object({
  preferences: PreferencesSchema.optional(),
  changes: z.array(ChangeSchema).default([]),
});

// Approve a review point, optionally with direct edits, and continue the run.
export async function approve(id: string, point: string, body: unknown) {
  if (!(REVIEW_POINTS as readonly string[]).includes(point)) throw new ApiError(404, `unknown review point ${point}`);
  const b = ApproveSchema.parse(body ?? {});
  return exclusive(id, async () => {
    const before = await readState(id);
    assertReached(before, point);
    const changes = [...b.changes];
    if (b.preferences && point === "review-brief") {
      // Compare with the choices the current storyboard was planned with, not
      // with the last saved choices: saved choices may never have been planned.
      const next = { ...before.preferences, ...b.preferences };
      const replan = replanForBrief(before.plannedPreferences ?? {}, next, await isPlanned(id));
      if (replan) changes.unshift(replan);
    }
    const r = await applyChanges(id, point, changes, "approve", b.preferences);
    // Anything to do? Approving the point the run waits at always continues it.
    const continues = before.waiting === point || r.resetSteps.length > 0;
    if (continues) start(id, before.fixtureDir);
    return { ...r, continues };
  });
}

function assertReached(st: RunState, point: string) {
  if (!canApprove(st, point)) {
    throw new ApiError(409, `the run has not reached ${point} yet; it is ${st.waiting ? `waiting at ${st.waiting}` : "still working"}`);
  }
}

// The Director has written a storyboard for this run.
async function isPlanned(id: string): Promise<boolean> {
  const st = await readState(id);
  return st.steps.direct?.status === "done" || (await exists(path.join(runDirOf(id), "storyboard.json")));
}

// Direct edits without approving: the run redoes what changed and comes back
// to this review point with fresh data.
export async function edit(id: string, point: string, body: unknown) {
  if (!(REVIEW_POINTS as readonly string[]).includes(point)) throw new ApiError(404, `unknown review point ${point}`);
  const b = ApproveSchema.parse(body ?? {});
  return exclusive(id, async () => {
    const st = await readState(id);
    // Accepting a version of a stuck scene is a decision about the run, not an
    // edit on a review page: no review point has to be reached or shown again.
    const acceptOnly = b.changes.length > 0 && b.changes.every((c) => c.type === "accept");
    if (!acceptOnly) assertReached(st, point);
    const r = await applyChanges(id, point, b.changes, acceptOnly ? "keep" : "reopen");
    start(id, st.fixtureDir);
    return { ...r, continues: true };
  });
}

export const OrchestratorOutputSchema = z.object({ summary: z.string(), changes: z.array(ChangeSchema) });
export const FeedbackSchema = z.object({ point: z.enum(REVIEW_POINTS), sceneId: z.string().optional(), text: z.string().min(1).max(4000) });

// Text feedback -> Orchestrator -> changes -> redo.
export async function feedback(id: string, body: unknown) {
  const b = FeedbackSchema.parse(body);
  return exclusive(id, () => feedbackLocked(id, b));
}

async function feedbackLocked(id: string, b: z.infer<typeof FeedbackSchema>) {
  const dir = runDirOf(id);
  const st = await readState(id);
  assertReached(st, b.point);
  const storyboard = await readJsonOr<Storyboard | null>(path.join(dir, "storyboard.json"), null);
  const issues: Record<string, unknown> = {};
  for (const s of storyboard?.scenes ?? []) {
    for (const f of ["checks.json", "review-scene.json", "review-rehearsal.json"]) {
      const j = await readJsonOr<{ pass?: boolean; issues?: string[]; items?: { pass: boolean }[] } | null>(path.join(dir, "scenes", s.id, f), null);
      if (j && j.pass === false) issues[`${s.id}/${f}`] = j.issues ?? j.items?.filter((i) => !i.pass);
    }
  }
  const r = await runAgent({
    name: "orchestrator",
    task: [
      `Review point: ${b.point}${b.sceneId ? `, about scene ${b.sceneId}` : ""}.`,
      `User feedback:\n"""${b.text}"""`,
      `Storyboard:\n${JSON.stringify(storyboard, null, 2)}`,
      `Scene status:\n${JSON.stringify(Object.fromEntries(Object.entries(st.scenes).map(([k, v]) => [k, v.status])), null, 2)}`,
      `Open problems from checks and reviews:\n${JSON.stringify(issues, null, 2)}`,
      `Visual style:\n${JSON.stringify(await readJsonOr(path.join(dir, "style.json"), null), null, 2)}`,
    ].join("\n\n"),
    outputSchema: OrchestratorOutputSchema,
    builtinTools: [],
    mcpServers: {},
    cwd: path.join(dir, "work", "orchestrator"),
    logDir: path.join(dir, "agents"),
    maxTurns: 6,
    maxBudgetUsd: 2,
    effort: "medium",
  });
  const applied = await applyChanges(id, b.point, r.output.changes, "reopen");
  start(id, st.fixtureDir);
  return { summary: r.output.summary, ...applied, continues: true, costUsd: r.costUsd };
}

export const UploadSchema = z.object({
  name: z.string().regex(/^[\w.-]+\.(png|jpe?g|svg|webp)$/i, "png, jpg, svg or webp"),
  dataBase64: z.string().min(1),
  replaceAssetId: z.string().optional(),
  purpose: z.string().optional(),
  // The review page the user is on; the run comes back to it after re-rendering.
  point: z.enum(REVIEW_POINTS).default("review-storyboard"),
});

// Upload a new image or replace one in the asset list. Scenes that use the
// image get a new clip (the image's content is part of the clip's hash).
export async function uploadAsset(id: string, body: unknown) {
  const b = UploadSchema.parse(body);
  return exclusive(id, async () => {
    const dir = runDirOf(id);
    const st = await readState(id);
    assertReached(st, b.point);
    const data = Buffer.from(b.dataBase64, "base64");
    if (data.length > 20 * 1024 * 1024) throw new ApiError(413, "image too large (20 MB max)");
    const assets = AssetListSchema.parse(JSON.parse(await fs.readFile(path.join(dir, "assets.json"), "utf8")));
    const target = b.replaceAssetId ? assets.images.find((i) => i.id === b.replaceAssetId) : null;
    if (b.replaceAssetId && !target) throw new ApiError(404, `unknown asset ${b.replaceAssetId}`);
    const rel = path.join("uploads", `${Date.now()}-${b.name}`);
    await fs.mkdir(path.join(dir, "uploads"), { recursive: true });
    await fs.writeFile(path.join(dir, rel), data);
    let assetId: string;
    if (target) {
      target.path = rel;
      target.source = "user";
      assetId = target.id;
    } else {
      assetId = `user-${path.basename(b.name, path.extname(b.name)).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now() % 100000}`;
      assets.images.push({ id: assetId, path: rel, source: "user", purpose: b.purpose ?? "uploaded by the user" });
    }
    await fs.writeFile(path.join(dir, "assets.json"), JSON.stringify(assets, null, 2));
    // Same path as other edits: re-render (untouched clips hit the cache) and
    // come back to the page the user is on.
    const store = await StateStore.open(dir, () => StateStore.fresh(id, "", "auto"));
    const reset = resetForAssetChange(store.state);
    store.state = reopenReview(reset.state, b.point);
    await store.save();
    start(id, st.fixtureDir);
    return { assetId, url: mediaUrl(id, rel), resetSteps: reset.resetSteps, continues: true };
  });
}

// Stops the app the Deployer started, with the stop commands it recorded.
// Commands go through the same guard as the Deployer's own shell.
export async function stopDeployment(id: string) {
  return exclusive(id, async () => {
    const dir = runDirOf(id);
    const st = await readState(id);
    const d = DeploymentSchema.parse(await readJsonOr(path.join(dir, "deployment.json"), null).then((x) => {
      if (!x) throw new ApiError(404, "this run has no deployment");
      return x;
    }));
    const commands = [...new Set(d.services.map((s) => s.stop).filter((c): c is string => !!c))];
    if (!commands.length) throw new ApiError(400, "the deployment has no stop commands");
    const ctx = { projectDir: st.fixtureDir, workDir: path.join(dir, "deploy"), secrets: readSecrets([path.join(st.fixtureDir, ".env"), path.join(REPO_ROOT, ".env")]) };
    const results = [];
    for (const c of commands) {
      const g = guardCommand(c);
      if (!g.allowed) {
        results.push({ command: c, ok: false, output: `blocked: ${g.reason}` });
        continue;
      }
      const r = await runCommand(ctx, c, st.fixtureDir, 300);
      results.push({ command: c, ok: r.exitCode === 0, output: r.output.slice(-2000) });
    }
    return { results };
  });
}

// Absolute path of a media file inside a run directory (for the HTTP layer).
export function mediaPath(id: string, rel: string): string {
  const dir = runDirOf(id);
  const abs = path.resolve(dir, rel);
  if (!abs.startsWith(dir + path.sep)) throw new ApiError(403, "outside the run directory");
  // Login state, deployment files and source backups are never needed by a page.
  const top = path.relative(dir, abs).split(path.sep)[0];
  if (["auth", "deploy", "source-backup", "work", "agents"].includes(top)) throw new ApiError(403, "not available");
  return abs;
}
