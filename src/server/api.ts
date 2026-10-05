// The one layer between the website and the pipeline (docs/M4-spec.md "API").
// Pages only call these functions through HTTP; nothing in web/ touches run
// files directly. Keeping all of it here lets the UI be replaced later.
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
import { runAuto, WaitingForUser } from "../pipeline/auto.js";
import { applyChange, canApprove, ChangeError, reopenReview, replanForBrief } from "../pipeline/changes.js";
import { RunStateSchema, StateStore, type RunState } from "../pipeline/state.js";
import { RUNS_DIR, defaultRunId } from "../pipeline/run.js";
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
      else {
        r.status = "failed";
        r.error = e instanceof Error ? e.message : String(e);
      }
    });
}

function assertIdle(id: string) {
  if (runners.get(id)?.status === "running") throw new ApiError(409, "the pipeline is running; wait until it stops at a review point");
}

// ---- runs ----

export async function listRuns() {
  const out = [];
  for (const d of (await fs.readdir(RUNS_DIR, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory())) {
    const st = await readState(d.name).catch(() => null);
    if (!st || st.kind !== "auto") continue;
    out.push({ runId: st.runId, project: st.fixtureDir, updatedAt: st.updatedAt, waiting: st.waiting ?? null, runner: runners.get(st.runId)?.status ?? null, hasFinal: !!st.outputs.final });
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
  const scenes = Object.entries(st.scenes).map(([sceneId, s]) => ({
    sceneId,
    status: s.status,
    narrationMs: s.narration?.durationMs ?? null,
    recordingMs: s.recording?.durationMs ?? null,
  }));
  return {
    runId: st.runId,
    project: st.fixtureDir,
    steps: (st.stepOrder ?? Object.keys(st.steps)).map((n) => ({ name: n, ...st.steps[n] })),
    reviews: st.reviews,
    waiting: st.waiting ?? null,
    runner: runner ? { status: runner.status, error: runner.error ?? null } : null,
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
  assertIdle(id);
  const st = await readState(id);
  start(id, st.fixtureDir);
  return { ok: true };
}

// ---- review pages ----

const mediaUrl = (id: string, rel: string) => `/media/${id}/${rel.split(path.sep).join("/")}`;
const relToRun = (id: string, abs: string) => path.relative(runDirOf(id), abs);
const readJsonOr = async <T>(file: string, fallback: T): Promise<T> => JSON.parse(await fs.readFile(file, "utf8").catch(() => JSON.stringify(fallback)));

export async function getReview(id: string, point: string) {
  if (!(REVIEW_POINTS as readonly string[]).includes(point)) throw new ApiError(404, `unknown review point ${point}`);
  const dir = runDirOf(id);
  const st = await readState(id);
  const base = { point, status: st.reviews[point]?.status ?? "not reached", waiting: st.waiting === point };
  const storyboard = await readJsonOr<Storyboard | null>(path.join(dir, "storyboard.json"), null);
  const sceneList = storyboard ? [...storyboard.scenes].sort((a, b) => a.order - b.order) : [];
  switch (point as ReviewPoint) {
    case "review-brief": {
      const brief = await readJsonOr(path.join(dir, "brief.json"), null);
      const assets = await readJsonOr<{ images: { id: string; path: string; source: string }[] } | null>(path.join(dir, "assets.json"), null);
      return { ...base, brief, assets, preferences: st.preferences, planned: await isPlanned(id) };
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

// "approve": the user approves this review point (with these edits).
// "reopen": the user changed something on this page without approving; the
// run comes back to this review point with fresh data.
async function applyChanges(id: string, point: string, changes: Change[], mode: "approve" | "reopen") {
  const dir = runDirOf(id);
  const store = await StateStore.open(dir, () => {
    throw new ApiError(404, "run not found");
  });
  let storyboard = changes.length ? StoryboardSchema.parse(JSON.parse(await fs.readFile(path.join(dir, "storyboard.json"), "utf8"))) : null;
  const applied = [];
  for (const change of changes) {
    let r;
    try {
      r = applyChange(store.state, storyboard!, change);
    } catch (e) {
      if (e instanceof ChangeError) throw new ApiError(400, e.message);
      throw e;
    }
    store.state = r.state;
    storyboard = r.storyboard;
    for (const f of r.deleteFiles) await fs.rm(path.join(dir, f), { force: true });
    if (change.type === "replan") {
      // Keep the old scene files out of the way of the new plan.
      await fs.rename(path.join(dir, "scenes"), path.join(dir, `scenes-replaced-${Date.now()}`)).catch(() => {});
    }
    const entry = { point, change, at: new Date().toISOString(), affectedScenes: r.affectedScenes, resetSteps: r.resetSteps };
    store.state.changeLog.push(entry);
    applied.push(entry);
  }
  if (storyboard) await fs.writeFile(path.join(dir, "storyboard.json"), JSON.stringify(storyboard, null, 2));
  // Decided after the changes, which may have reset this review point too.
  if (mode === "approve") {
    store.state.reviews[point] = { status: "approved", at: new Date().toISOString() };
    if (store.state.waiting === point) delete store.state.waiting;
  } else {
    store.state = reopenReview(store.state, point);
  }
  await store.save();
  return applied;
}

export const ApproveSchema = z.object({
  preferences: PreferencesSchema.optional(),
  changes: z.array(ChangeSchema).default([]),
});

// Approve a review point, optionally with direct edits, and continue the run.
export async function approve(id: string, point: string, body: unknown) {
  if (!(REVIEW_POINTS as readonly string[]).includes(point)) throw new ApiError(404, `unknown review point ${point}`);
  assertIdle(id);
  const b = ApproveSchema.parse(body ?? {});
  const before = await readState(id);
  if (!canApprove(before, point)) {
    throw new ApiError(409, `the run has not reached ${point} yet; it is ${before.waiting ? `waiting at ${before.waiting}` : "still working"}`);
  }
  const changes = [...b.changes];
  if (b.preferences) {
    // New brief choices after the storyboard exists mean planning again.
    const replan = point === "review-brief" ? replanForBrief(before.preferences, b.preferences, await isPlanned(id)) : null;
    if (replan) changes.unshift(replan);
    const store = await StateStore.open(runDirOf(id), () => StateStore.fresh(id, "", "auto"));
    store.state.preferences = { ...store.state.preferences, ...b.preferences };
    await store.save();
  }
  const applied = await applyChanges(id, point, changes, "approve");
  start(id, before.fixtureDir);
  return { applied };
}

// The Director has written a storyboard for this run.
async function isPlanned(id: string): Promise<boolean> {
  const st = await readState(id);
  return st.steps.direct?.status === "done" || (await exists(path.join(runDirOf(id), "storyboard.json")));
}

// Direct edits (or an image upload) without approving: the run redoes what
// changed and comes back to this review point with fresh data.
export async function edit(id: string, point: string, body: unknown) {
  assertIdle(id);
  const b = ApproveSchema.parse(body ?? {});
  const applied = await applyChanges(id, point, b.changes, "reopen");
  const st = await readState(id);
  start(id, st.fixtureDir);
  return { applied };
}

export const OrchestratorOutputSchema = z.object({ summary: z.string(), changes: z.array(ChangeSchema) });
export const FeedbackSchema = z.object({ point: z.enum(REVIEW_POINTS), sceneId: z.string().optional(), text: z.string().min(1).max(4000) });

// Text feedback -> Orchestrator -> changes -> redo.
export async function feedback(id: string, body: unknown) {
  assertIdle(id);
  const b = FeedbackSchema.parse(body);
  const dir = runDirOf(id);
  const st = await readState(id);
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
  return { summary: r.output.summary, applied, costUsd: r.costUsd };
}

export const UploadSchema = z.object({
  name: z.string().regex(/^[\w.-]+\.(png|jpe?g|svg|webp)$/i, "png, jpg, svg or webp"),
  dataBase64: z.string().min(1),
  replaceAssetId: z.string().optional(),
  purpose: z.string().optional(),
});

// Upload a new image or replace one in the asset list. Scenes that use the
// image get a new clip (the image's content is part of the clip's hash).
export async function uploadAsset(id: string, body: unknown) {
  assertIdle(id);
  const b = UploadSchema.parse(body);
  const dir = runDirOf(id);
  const data = Buffer.from(b.dataBase64, "base64");
  if (data.length > 20 * 1024 * 1024) throw new ApiError(413, "image too large (20 MB max)");
  const rel = path.join("uploads", `${Date.now()}-${b.name}`);
  await fs.mkdir(path.join(dir, "uploads"), { recursive: true });
  await fs.writeFile(path.join(dir, rel), data);
  const assets = AssetListSchema.parse(JSON.parse(await fs.readFile(path.join(dir, "assets.json"), "utf8")));
  let assetId: string;
  if (b.replaceAssetId) {
    const a = assets.images.find((i) => i.id === b.replaceAssetId);
    if (!a) throw new ApiError(404, `unknown asset ${b.replaceAssetId}`);
    a.path = rel;
    a.source = "user";
    assetId = a.id;
  } else {
    assetId = `user-${path.basename(b.name, path.extname(b.name)).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now() % 100000}`;
    assets.images.push({ id: assetId, path: rel, source: "user", purpose: b.purpose ?? "uploaded by the user" });
  }
  await fs.writeFile(path.join(dir, "assets.json"), JSON.stringify(assets, null, 2));
  // Re-render what uses images (clips are cached, so only affected scenes change).
  const store = await StateStore.open(dir, () => StateStore.fresh(id, "", "auto"));
  for (const n of (store.state.stepOrder ?? []).slice((store.state.stepOrder ?? []).indexOf("scenes"))) {
    if (store.state.steps[n]?.status === "done") store.state.steps[n] = { status: "pending", attempts: 0 };
    if (n.startsWith("review-") && store.state.reviews[n]?.status === "approved" && n !== "review-storyboard") store.state.reviews[n] = { status: "pending" };
  }
  await store.save();
  return { assetId, url: mediaUrl(id, rel) };
}

// Absolute path of a media file inside a run directory (for the HTTP layer).
export function mediaPath(id: string, rel: string): string {
  const dir = runDirOf(id);
  const abs = path.resolve(dir, rel);
  if (!abs.startsWith(dir + path.sep)) throw new ApiError(403, "outside the run directory");
  return abs;
}
