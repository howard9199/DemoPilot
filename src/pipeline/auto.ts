// Auto pipeline (docs/M2-spec.md, docs/M3-spec.md): a local project folder ->
// Analyst -> Deployer -> Director -> Motion Designer -> Operator (+ Reviewer)
// -> M3 production. Every agent step is bracketed by a source snapshot
// comparison; the project folder must not change.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  ActionScriptSchema,
  AssetListSchema,
  DeploymentSchema,
  MotionSpecSchema,
  ProjectBriefSchema,
  ReviewResultSchema,
  StoryboardSchema,
  VisualStyleSchema,
  parseOrThrow,
  wordLimitFor,
  type ActionScript,
  type AssetList,
  type Deployment,
  type MotionSpec,
  type ProjectBrief,
  type ReviewResult,
  type Scene,
  type Storyboard,
  type VisualStyle,
} from "../schemas/index.js";
import { loadEnv, REPO_ROOT } from "../util/env.js";
import { agentModels, runAgent, toolsUsed } from "../agents/runAgent.js";
import { browserServer, motionServer, projectServer, rehearseServer, reviewServer, shellServer } from "../mcp/index.js";
import { BrowserSession } from "../tools/browser/session.js";
import { rehearseActionScript } from "../tools/rehearse/index.js";
import { httpCheck, readSecrets, runCommand, startBackground } from "../tools/shell/index.js";
import { diffSource, restoreSource, snapshotSource, type SourceSnapshot } from "../tools/guard/source.js";
import { StateStore } from "./state.js";
import { exportFinal, makeRunContext, NeedsUser, readJson, StopRequested, WaitingForUser, type RunContext } from "./produce.js";
import { produceVideoM3, type ReviewRequest } from "./produce3.js";
import { changesForCurrentPlan, DEFAULT_TARGET_DURATION_S } from "./changes.js";
import { renderSceneStills, type SceneInput } from "../tools/compose/scenes.js";
import { imageColors, lowContrastShare, parseHex, type ColorShare } from "../tools/review/contrast.js";
import { LOGO_PLATE } from "../remotion/types.js";
import { defaultRunId, RUNS_DIR, runPreflight } from "./run.js";

export { StopRequested, WaitingForUser };

export type AutoOptions = {
  // true when driven by the website: review points pause the run until approved.
  interactive?: boolean;
  projectDir: string;
  runId?: string;
  stopAfter?: string;
  exportDir?: string;
  targetDurationS?: number;
};

// ---- agent output schemas ----

export const AnalystOutputSchema = z.object({ brief: ProjectBriefSchema, assets: AssetListSchema });

export const DeployerOutputSchema = z.object({
  status: z.enum(["deployed", "failed"]),
  failureReason: z.string().optional(),
  deployment: DeploymentSchema.omit({ healthy: true }),
});

// The Director's storyboard, with the planning rules enforced (M3: title,
// transition and image scenes alongside screen recordings).
export const SCENE_DURATION_S: Record<Scene["type"], [number, number]> = {
  screen: [8, 16],
  title: [3, 6],
  transition: [1, 2],
  image: [4, 8],
};

// Every scene runs about this much longer than planned (the hold after its
// narration, rounding to whole frames), so plans keep that much headroom.
export const SCENE_OVERHEAD_S = 0.6;
export const MAX_VIDEO_S = 60;

export const DirectorStoryboardSchema = StoryboardSchema.superRefine((sb, ctx) => {
  const total = sb.scenes.reduce((a, s) => a + s.estimatedDurationS, 0);
  const maxPlanned = Math.floor((MAX_VIDEO_S - SCENE_OVERHEAD_S * sb.scenes.length) * 10) / 10;
  if (total < 30 || total > maxPlanned) {
    ctx.addIssue({ code: "custom", path: ["scenes"], message: `scene durations add up to ${total} s; must be 30–${maxPlanned} s (each scene adds about ${SCENE_OVERHEAD_S} s after its narration, and the video may not exceed ${MAX_VIDEO_S} s)` });
  }
  if (sb.scenes.length < 5 || sb.scenes.length > 8) ctx.addIssue({ code: "custom", path: ["scenes"], message: "use 5 to 8 scenes" });
  const count = (t: Scene["type"]) => sb.scenes.filter((s) => s.type === t).length;
  if (count("screen") < 2 || count("screen") > 4) ctx.addIssue({ code: "custom", path: ["scenes"], message: "use 2 to 4 screen scenes" });
  if (sb.scenes[0]?.type !== "title") ctx.addIssue({ code: "custom", path: ["scenes", 0, "type"], message: "the video must open with a title scene" });
  if (count("transition") < 1) ctx.addIssue({ code: "custom", path: ["scenes"], message: "add at least one transition scene" });
  sb.scenes.forEach((s, i) => {
    const id = `s${String(i + 1).padStart(2, "0")}`;
    if (s.id !== id || s.order !== i + 1) ctx.addIssue({ code: "custom", path: ["scenes", i, "id"], message: `scene ${i + 1} must have id "${id}" and order ${i + 1}` });
    if (s.narrationWordLimit !== wordLimitFor(s.estimatedDurationS)) {
      ctx.addIssue({ code: "custom", path: ["scenes", i, "narrationWordLimit"], message: `must be floor(${s.estimatedDurationS} × 2.4) = ${wordLimitFor(s.estimatedDurationS)}` });
    }
    const [lo, hi] = SCENE_DURATION_S[s.type];
    if (s.estimatedDurationS < lo || s.estimatedDurationS > hi) {
      ctx.addIssue({ code: "custom", path: ["scenes", i, "estimatedDurationS"], message: `${s.type} scenes last ${lo}–${hi} s` });
    }
    if (s.type === "screen" && (!s.steps || s.steps.length === 0)) ctx.addIssue({ code: "custom", path: ["scenes", i, "steps"], message: "screen scenes need steps" });
    if (s.acceptance.length === 0) ctx.addIssue({ code: "custom", path: ["scenes", i, "acceptance"], message: "add acceptance criteria" });
  });
});

// Motion Designer output, checked against the storyboard and asset list.
// `blocker`: on a fix, the agent's message to the user when no fix is possible.
export const MotionDesignerOutputSchema = z.object({ style: VisualStyleSchema, motions: z.record(z.string(), MotionSpecSchema), blocker: z.string().optional() });
// A logo is unreadable when more than this share of it has a contrast below 2:1
// against what is behind it (the dark wordmark of a two-color logo on a dark card).
export const MAX_LOW_CONTRAST_SHARE = 0.2;

export function motionOutputIssues(
  out: z.infer<typeof MotionDesignerOutputSchema>,
  sb: Storyboard,
  imageIds: Set<string>,
  logoColors: Map<string, ColorShare[]> = new Map(),
): string[] {
  const issues: string[] = [];
  for (const s of sb.scenes) {
    const m = out.motions[s.id];
    if (!m) {
      issues.push(`missing motion spec for scene ${s.id}`);
      continue;
    }
    if (m.template !== s.type) issues.push(`scene ${s.id} is a ${s.type} scene but its spec uses the ${m.template} template`);
    if (m.template === "title" && m.logo && !imageIds.has(m.logo)) issues.push(`scene ${s.id}: logo "${m.logo}" is not an asset id`);
    if (m.template === "title" && !m.title?.trim() && !m.subtitle?.trim() && !m.logo) issues.push(`scene ${s.id}: a title card needs a title, a subtitle or a logo`);
    const colors = m.template === "title" && m.logo ? logoColors.get(m.logo) : undefined;
    if (m.template === "title" && m.logo && colors) {
      // What is behind the logo: its plate, or the card background (both ends of a gradient).
      const plate = m.logoPlate && m.logoPlate !== "none" ? LOGO_PLATE[m.logoPlate] : null;
      const behind = plate ? [plate] : out.style.background.kind === "gradient" ? [out.style.palette.background, out.style.palette.backgroundAlt] : [out.style.palette.background];
      for (const b of behind) {
        const rgb = parseHex(b);
        const share = rgb ? lowContrastShare(colors, rgb) : 0;
        if (share > MAX_LOW_CONTRAST_SHARE) {
          issues.push(
            `scene ${s.id}: ${Math.round(share * 100)}% of logo "${m.logo}" has too little contrast against ${plate ? `its ${m.logoPlate} plate` : `the background ${b}`} (below 2:1), so it cannot be read. ` +
              `Use logoPlate ${plate ? `"${m.logoPlate === "light" ? "dark" : "light"}"` : '"light" or "dark"'}, or a version of the logo made for this background.`,
          );
          break;
        }
      }
    }
    if (m.template === "image" && !imageIds.has(m.image)) issues.push(`scene ${s.id}: image "${m.image}" is not an asset id`);
  }
  for (const id of Object.keys(out.motions)) if (!sb.scenes.some((s) => s.id === id)) issues.push(`unknown scene id ${id}`);
  if (out.style.logoAssetId && !imageIds.has(out.style.logoAssetId)) issues.push(`logoAssetId "${out.style.logoAssetId}" is not an asset id`);
  return issues;
}

// The storyboard must also match the length the user chose (within 15%).
export function directorSchemaFor(targetS: number) {
  return DirectorStoryboardSchema.superRefine((sb, ctx) => {
    // Compare what the video will really last (planned + overhead) with the target.
    const total = sb.scenes.reduce((a, s) => a + s.estimatedDurationS, 0) + SCENE_OVERHEAD_S * sb.scenes.length;
    if (Math.abs(total - targetS) / targetS > 0.15) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message: `the scenes will last about ${total.toFixed(1)} s (planned durations plus ${SCENE_OVERHEAD_S} s per scene), but the user asked for about ${targetS} s (within 15%)` });
    }
  });
}

// The Reviewer cites the rule each issue breaks: an acceptance criterion (A1,
// A2, ...) or a checklist item (C1 ... C15). Only blockers that cite a rule fail
// a review, so a review cannot invent a new standard each time.
export const ReviewerOutputSchema = z.object({
  issues: z.array(z.object({ rule: z.string(), severity: z.enum(["blocker", "minor"]), text: z.string().min(1) })),
  checked: z.array(z.string()),
});
export const CHECKLIST_ITEMS = 15;

// What the Reviewer is told about the user's own changes to a scene (or the video).
export function userChangesNoteFor(changeLog: Parameters<typeof changesForCurrentPlan>[0], sceneId?: string): string {
  const changes = changesForCurrentPlan(changeLog, sceneId);
  if (!changes.length) return "";
  return `The user changed this ${sceneId ? "scene" : "video"} on purpose:\n${changes.map((c) => `- ${JSON.stringify(c.change)}`).join("\n")}\nWhere an acceptance criterion quotes the old text or content, judge it against the user's change instead.`;
}

// The Reviewer's task for one review request.
export function reviewTask(req: ReviewRequest, changesNote = ""): string {
  const acceptance = req.scene?.acceptance ?? [];
  const sceneText = req.scene ? { narration: req.scene.narration, onScreenText: req.scene.onScreenText, steps: req.scene.steps } : null;
  return [
    `Review stage: ${req.stage}${req.scene ? ` — scene ${req.scene.id} (${req.scene.type})` : " — the whole rough cut"}.`,
    sceneText ? `Scene:\n${JSON.stringify(sceneText, null, 2)}` : "",
    acceptance.length ? `Acceptance criteria (cite them as A1, A2, ...):\n${acceptance.map((a, i) => `A${i + 1}. ${a}`).join("\n")}` : "",
    req.checks ? `Programmatic checks (already passed):\n${req.checks.items.map((i) => `- ${i.name} = ${i.value} (${i.threshold})`).join("\n")}` : "",
    `Images to look at (open each with Read):\n${req.images.map((i) => `- ${i.path} — ${i.label}`).join("\n")}`,
    req.notes ?? "",
    changesNote,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function reviewVerdict(out: z.infer<typeof ReviewerOutputSchema>, acceptanceCount: number): { pass: boolean; issues: string[]; minor: string[]; checked: string[] } {
  const valid = (rule: string) => {
    const m = rule.trim().toUpperCase().match(/^([AC])(\d+)$/);
    if (!m) return false;
    const n = Number(m[2]);
    return n >= 1 && n <= (m[1] === "A" ? acceptanceCount : CHECKLIST_ITEMS);
  };
  const issues: string[] = [];
  const minor: string[] = [];
  for (const i of out.issues) {
    if (i.severity === "blocker" && valid(i.rule)) issues.push(`${i.text} (${i.rule.trim().toUpperCase()})`);
    else minor.push(valid(i.rule) ? `${i.text} (${i.rule.trim().toUpperCase()})` : i.text);
  }
  return { pass: issues.length === 0, issues, minor, checked: out.checked };
}

export const OperatorOutputSchema = z.object({
  script: ActionScriptSchema,
  projectedDurationMs: z.number(),
  notes: z.string(),
  blocker: z.string().optional(),
});

// ---- helpers ----

const BROWSER_TOOL_NAMES = /^mcp__browser__browser_/;

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

export async function runAuto(opts: AutoOptions): Promise<{ runDir: string; finalPath: string }> {
  const projectDir = await fs.realpath(path.resolve(opts.projectDir)).catch(() => path.resolve(opts.projectDir));
  const runId = opts.runId ?? defaultRunId(projectDir);
  const runDir = path.join(RUNS_DIR, runId);
  const store = await StateStore.open(runDir, () => StateStore.fresh(runId, projectDir, "auto"));
  const ctx = makeRunContext(runDir, store, opts.stopAfter);
  const { step, log, scenesDir } = ctx;
  const agentLogs = path.join(runDir, "agents");
  const storageStatePath = path.join(runDir, "auth", "storage-state.json");
  if (opts.interactive !== undefined && store.state.interactive !== opts.interactive) {
    store.state.interactive = opts.interactive;
    await store.save();
  }
  if (opts.targetDurationS && !store.state.preferences.targetDurationS) {
    store.state.preferences.targetDurationS = opts.targetDurationS;
    await store.save();
  }
  const targetDurationS = () => store.state.preferences.targetDurationS ?? DEFAULT_TARGET_DURATION_S;

  // A user review point: auto-approved outside the website; otherwise the run
  // pauses here (after preparing what the page shows) until the user approves.
  const gate = (point: string, prepare?: () => Promise<void>) =>
    step(point as never, async () => {
      if (!store.state.interactive) {
        store.state.reviews[point] = { status: "approved", at: new Date().toISOString() };
        await store.save();
        return;
      }
      if (store.state.reviews[point]?.status === "approved") {
        delete store.state.waiting;
        await store.save();
        return;
      }
      if (prepare) await prepare();
      store.state.reviews[point] = { status: "pending" };
      store.state.waiting = point;
      await store.save();
      await log(`  waiting for the user at ${point}`);
      throw new WaitingForUser(point);
    });
  await log(`auto run ${runId} for ${projectDir}`);
  // Which model each agent uses, so runs can be compared.
  loadEnv();
  const models = agentModels();
  const distinct = [...new Set(Object.values(models))];
  await log(`  models: ${distinct.length === 1 ? `${distinct[0]} for every agent` : Object.entries(models).map(([a, m]) => `${a} ${m}`).join(", ")}`);
  if (JSON.stringify(store.state.models) !== JSON.stringify(models)) {
    store.state.models = models;
    await store.save();
  }

  await step("preflight", async () => {
    const st = await fs.stat(projectDir).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`project folder not found: ${projectDir}`);
    await runPreflight(ctx, []);
  });

  await step("snapshot", async () => {
    const snap = await snapshotSource(projectDir, path.join(runDir, "source-backup"));
    await writeJson(path.join(runDir, "source-snapshot.json"), snap);
    await log(`  ${snap.kind} snapshot: ${Object.keys(snap.files).length} tracked dirty/untracked files backed up`);
  });
  const snapshot = (await readJson(path.join(runDir, "source-snapshot.json"))) as SourceSnapshot;

  // Runs fn, then verifies the project folder is unchanged; restores and stops otherwise.
  const guarded = async (label: string, fn: () => Promise<void>) => {
    await checkSource(ctx, snapshot, `before ${label}`);
    try {
      await fn();
    } finally {
      await checkSource(ctx, snapshot, `after ${label}`);
    }
  };

  await step("analyze", () =>
    guarded("analyze", async () => {
      const r = await runAgent({
        name: "analyst",
        task: `Analyze the project in this folder: ${projectDir}\n\nProduce the project brief and asset list for a ${targetDurationS()}-second English demo video of its web UI.`,
        outputSchema: AnalystOutputSchema,
        builtinTools: ["Read", "Glob", "Grep"],
        mcpServers: { project: projectServer(projectDir) },
        cwd: path.join(runDir, "work", "analyst"),
        additionalDirectories: [projectDir],
        logDir: agentLogs,
        maxBudgetUsd: 6,
      });
      await writeJson(path.join(runDir, "brief.json"), r.output.brief);
      await writeJson(path.join(runDir, "assets.json"), r.output.assets);
      await log(`  analyst: ${r.output.brief.features.length} features, login ${r.output.brief.requiresLogin}, $${r.costUsd.toFixed(2)}, ${r.turns} turns`);
      if (!r.output.brief.hasWebUi) throw new Error("the project has no web UI; DemoPilot only supports projects with a web UI");
    }),
  );
  const brief = parseOrThrow(ProjectBriefSchema, await readJson(path.join(runDir, "brief.json")), "brief.json") as ProjectBrief;
  await gate("review-brief");
  const assets = parseOrThrow(AssetListSchema, await readJson(path.join(runDir, "assets.json")), "assets.json") as AssetList;

  // The deployed app may have stopped since the deploy step (reboot, container
  // stopped from outside). Deploy again instead of failing every later step.
  let previousDeployment: Deployment | null = null;
  if (store.isDone("deploy") && !store.isDone("final")) {
    const prev = parseOrThrow(DeploymentSchema, await readJson(path.join(runDir, "deployment.json")), "deployment.json");
    if (!(await waitHealthy(prev.url, 15000)).ok) {
      await log(`  the deployed app at ${prev.url} is not reachable; deploying it again`);
      previousDeployment = prev;
      store.state.steps.deploy = { status: "pending", attempts: 0 };
      await store.save();
    }
  }

  await step("deploy", () =>
    guarded("deploy", async () => {
      const workDir = path.join(runDir, "deploy");
      await fs.mkdir(workDir, { recursive: true });
      const secrets = readSecrets([path.join(projectDir, ".env"), path.join(REPO_ROOT, ".env")]);
      const session = new BrowserSession(path.join(runDir, "work", "deployer", "shots"));
      try {
        const r = await runAgent({
          name: "deployer",
          task: [
            `Deploy the web UI of the project in ${projectDir} on this machine for a demo recording.`,
            `DemoPilot workspace for your files and logs: ${workDir}`,
            `Suggested isolated compose project name: demopilot-${slug(brief.name)}`,
            `If a login is needed, save the login state with browser_save_login (it is stored at ${storageStatePath}).`,
            previousDeployment
              ? `This app was deployed before but is no longer reachable. Bring it back, at the same URL (${previousDeployment.url}) if at all possible: recorded action scripts use that URL. Previous deployment record:\n${JSON.stringify(previousDeployment, null, 2)}`
              : "",
            `Project brief (from the Analyst):\n${JSON.stringify(brief, null, 2)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          outputSchema: DeployerOutputSchema,
          builtinTools: ["Read", "Glob", "Grep"],
          mcpServers: {
            shell: shellServer({ projectDir, workDir, secrets }),
            browser: browserServer(session, { allowSaveLogin: storageStatePath }),
          },
          cwd: path.join(runDir, "work", "deployer"),
          additionalDirectories: [projectDir, workDir],
          logDir: agentLogs,
          maxTurns: 120,
          maxBudgetUsd: 10,
        });
        await log(`  deployer: ${r.output.status}, ${r.output.deployment.url}, $${r.costUsd.toFixed(2)}, ${r.turns} turns`);
        if (r.output.status !== "deployed") throw new Error(`deployment failed: ${r.output.failureReason ?? "no reason given"}`);
        const health = await waitHealthy(r.output.deployment.url, 60000);
        const deployment: Deployment = { ...r.output.deployment, healthy: health.ok };
        if (deployment.login.required) {
          const hasState = await fs.stat(storageStatePath).then(() => true, () => false);
          if (!hasState) throw new Error("the app needs a login but no login state was saved; a human login is needed");
          deployment.login.storageStatePath = storageStatePath;
        }
        await writeJson(path.join(runDir, "deployment.json"), deployment);
        await log(`  health check ${deployment.url}: ${health.ok ? "ok" : "FAILED"} (HTTP ${health.status})`);
        if (!health.ok) throw new Error(`health check failed for ${deployment.url}`);
      } finally {
        await session.close();
      }
    }),
  );
  const deployment = parseOrThrow(DeploymentSchema, await readJson(path.join(runDir, "deployment.json")), "deployment.json");
  const loginState = deployment.login.required ? deployment.login.storageStatePath : undefined;
  // A redeploy on another address: point the recorded action scripts at it.
  if (previousDeployment && new URL(previousDeployment.url).origin !== new URL(deployment.url).origin) {
    const moved = await moveScriptOrigins(scenesDir, new URL(previousDeployment.url).origin, new URL(deployment.url).origin);
    await log(`  the app moved from ${previousDeployment.url} to ${deployment.url}; updated ${moved} action script(s)`);
  }
  // Checked before each recording and rehearsal: a stopped app is not the
  // script's fault, so the scene keeps its attempts and the Operator is not asked.
  // A stopped app is started again with the deployment's own start commands
  // (twice at most per run of the pipeline); if that fails the run stops.
  let restarts = 0;
  const ensureApp = async () => {
    if ((await waitHealthy(deployment.url, 30000)).ok) return;
    const commands = startCommands(deployment);
    if (restarts < 2 && commands.length) {
      restarts++;
      await log(`  the deployed app at ${deployment.url} stopped answering; starting it again`);
      const shell = { projectDir, workDir: path.join(runDir, "deploy"), secrets: readSecrets([path.join(projectDir, ".env"), path.join(REPO_ROOT, ".env")]) };
      for (const c of commands) {
        const r = c.background ? await startBackground(shell, `restart-${restarts}-${c.name}`, c.command) : await runCommand(shell, c.command, projectDir, 300);
        const ok = "started" in r ? r.started : r.exitCode === 0;
        await log(`  ${ok ? "ran" : "FAILED"}: ${c.command}${"blocked" in r && r.blocked ? ` (blocked: ${r.blocked})` : ""}`);
      }
      const h = await waitHealthy(deployment.url, 120000);
      await log(`  health check ${deployment.url}: ${h.ok ? "ok" : "FAILED"}`);
      if (h.ok) return;
    }
    throw new AppUnavailableError(deployment.url);
  };

  // The user's choices from the brief review point, and a re-plan request.
  const preferenceText = () => {
    const p = store.state.preferences;
    const parts: string[] = [];
    const names = brief.features.filter((f) => p.featureIds?.includes(f.id)).map((f) => `${f.id} (${f.title})`);
    const custom = p.customFeatures ?? [];
    if (names.length || custom.length) {
      const all = [...names, ...custom.map((c) => `"${c}" (added by the user)`)];
      parts.push(`The user chose these features to demo, show them and only them in the screen scenes: ${all.join(", ")}.`);
      if (custom.length) parts.push("Features added by the user are described in their own words; find them in the running app. If one does not exist or cannot be shown, leave it out and say so in a scene's acceptance criteria rather than inventing it.");
    }
    if (p.audience) parts.push(`Target audience: ${p.audience}. Write for them.`);
    if (p.notes) parts.push(`User notes: ${p.notes}`);
    if (store.state.replanRequest) parts.push(`The user asked for a new plan: ${store.state.replanRequest}`);
    return parts.join("\n");
  };

  await step("direct", () =>
    guarded("direct", async () => {
      const session = new BrowserSession(path.join(runDir, "work", "director", "shots"), { storageStatePath: loginState });
      try {
        const r = await runAgent({
          name: "director",
          task: [
            `Plan a ${targetDurationS()}-second English demo video (targetDurationS = ${targetDurationS()}).`,
            preferenceText(),
            `The app is running at ${deployment.url}${loginState ? " and the browser is already logged in" : ""}. Explore it with the browser tools before you plan.`,
            `Project brief:\n${JSON.stringify(brief, null, 2)}`,
            `Asset list:\n${JSON.stringify(assets, null, 2)}`,
          ].join("\n\n"),
          outputSchema: directorSchemaFor(targetDurationS()),
          builtinTools: ["Read"],
          mcpServers: { browser: browserServer(session) },
          cwd: path.join(runDir, "work", "director"),
          logDir: agentLogs,
          maxTurns: 100,
          maxBudgetUsd: 10,
        });
        const used = (await toolsUsed(r.transcriptPath)).filter((t) => BROWSER_TOOL_NAMES.test(t));
        await log(`  director: ${r.output.scenes.length} scenes, ${used.length} browser actions while exploring, $${r.costUsd.toFixed(2)}, ${r.turns} turns`);
        if (used.length === 0) throw new Error("the Director did not explore the product before writing the storyboard");
        delete store.state.replanRequest;
        // The storyboard now matches these choices (the brief review compares against them).
        store.state.plannedPreferences = { ...store.state.preferences };
        // M2 has no review UI: the plan is approved automatically.
        const sb: Storyboard = { ...r.output, scenes: r.output.scenes.map((s) => ({ ...s, status: "approved" as const })) };
        // A re-plan: move the previous plan's scene files away only now that a new
        // storyboard exists, so a failed Director leaves the old plan intact.
        if (await fs.stat(scenesDir).then(() => true, () => false)) await fs.rename(scenesDir, path.join(runDir, `scenes-replaced-${Date.now()}`));
        await writeJson(path.join(runDir, "storyboard.json"), sb);
        for (const s of sb.scenes) {
          store.state.scenes[s.id] = { status: "approved" };
          await fs.mkdir(path.join(scenesDir, s.id), { recursive: true });
        }
        await store.save();
      }
      finally {
        await session.close();
      }
    }),
  );
  const storyboard = parseOrThrow(StoryboardSchema, await readJson(path.join(runDir, "storyboard.json")), "storyboard.json");
  const ordered = [...storyboard.scenes].sort((a, b) => a.order - b.order);
  // Asset id -> absolute image path inside the project (read only).
  const images: Record<string, string> = {};
  for (const im of assets.images) {
    // Project images are relative to the project; user uploads live in the run's uploads/.
    const abs = im.source === "user" ? path.resolve(runDir, im.path) : path.resolve(projectDir, im.path);
    const allowed = im.source === "user" ? abs.startsWith(path.join(runDir, "uploads") + path.sep) : abs.startsWith(projectDir + path.sep);
    if (allowed && (await fs.stat(abs).then((x) => x.isFile(), () => false))) images[im.id] = abs;
  }

  // User edits win over the Director's acceptance criteria that quote old content.
  const userChangesNote = (sceneId?: string) => userChangesNoteFor(store.state.changeLog, sceneId);

  // ---- Reviewer (second check layer) ----
  let reviewCount = 0;
  // Verdicts are cached by everything the Reviewer sees: the same clip with the
  // same criteria is never reviewed twice (on a retry or after re-assembly).
  const reviewerDefinition = await hashTree(path.join(REPO_ROOT, "agents", "reviewer"));
  const review = async (req: ReviewRequest): Promise<ReviewResult> => {
    const acceptance = req.scene?.acceptance ?? [];
    const sceneText = req.scene ? { narration: req.scene.narration, onScreenText: req.scene.onScreenText, steps: req.scene.steps } : null;
    const changesNote = userChangesNote(req.scene?.id);
    const key = crypto
      .createHash("sha256")
      .update(JSON.stringify({ stage: req.stage, sceneText, acceptance, checks: req.checks?.items, notes: req.notes, changesNote, reviewerDefinition }))
      .update(JSON.stringify(await Promise.all(req.images.map(async (i) => [i.label, await hashFile(i.path)]))))
      .update(JSON.stringify(await Promise.all(Object.entries(req.videos ?? {}).map(async ([k, f]) => [k, await hashFile(f)]))))
      .digest("hex")
      .slice(0, 32);
    const cacheFile = path.join(runDir, "review-cache", `${key}.json`);
    const cached = (await readJson(cacheFile).catch(() => null)) as ReviewResult | null;
    if (cached) {
      await log(`  reviewer (${req.stage}${req.scene ? " " + req.scene.id : ""}): ${cached.pass ? "pass" : "fail"} (same as an earlier review of the same input)`);
      return { ...cached, stage: req.stage, sceneId: req.scene?.id };
    }
    const dirs = [...new Set(req.images.map((i) => path.dirname(i.path)))];
    const outDir = path.join(runDir, "review-frames", `${req.stage}-${req.scene?.id ?? "all"}-${++reviewCount}`);
    const r = await runAgent({
      name: "reviewer",
      task: reviewTask(req, changesNote),
      outputSchema: ReviewerOutputSchema,
      builtinTools: ["Read"],
      mcpServers: { review: reviewServer(req.videos ?? {}, outDir) },
      cwd: path.join(runDir, "work", "reviewer"),
      additionalDirectories: [...dirs, outDir],
      logDir: agentLogs,
      maxTurns: 40,
      maxBudgetUsd: 3,
      effort: "medium",
    });
    const verdict = reviewVerdict(r.output, acceptance.length);
    await log(`  reviewer (${req.stage}${req.scene ? " " + req.scene.id : ""}): ${verdict.pass ? "pass" : "fail"}${verdict.minor.length ? `, ${verdict.minor.length} minor note(s)` : ""}, $${r.costUsd.toFixed(2)}`);
    const result: ReviewResult = { stage: req.stage, sceneId: req.scene?.id, ...verdict };
    await writeJson(cacheFile, result);
    return result;
  };

  // ---- Motion Designer ----
  const imageIds = new Set(Object.keys(images));
  // Colors of every image asset, for the logo contrast check (computed once).
  let logoColorsP: Promise<Map<string, ColorShare[]>> | null = null;
  const logoColors = () =>
    (logoColorsP ??= (async () => {
      const map = new Map<string, ColorShare[]>();
      for (const [id, file] of Object.entries(images)) {
        const c = await imageColors(file).catch(() => null);
        if (c) map.set(id, c);
      }
      return map;
    })());
  const preview = async (styleIn: unknown, motionsIn: unknown) => {
    const parsed = MotionDesignerOutputSchema.safeParse({ style: styleIn, motions: motionsIn });
    if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
    const issues = motionOutputIssues(parsed.data, storyboard, imageIds, await logoColors());
    if (issues.length) return { ok: false, errors: issues };
    const dir = path.join(runDir, "work", "motion-designer", "previews", String(Date.now()));
    const items = ordered
      .filter((s) => s.type !== "screen")
      .map((s) => {
        const m = parsed.data.motions[s.id];
        const durationMs = ("durationS" in m ? m.durationS : 3) * 1000;
        const input: SceneInput = { scene: s, motion: m, durationMs, images };
        const fps = 30;
        const frames = s.type === "transition" ? [Math.round((durationMs / 1000) * fps * 0.5)] : [Math.round((durationMs / 1000) * fps * 0.7)];
        return { input, frames, outPrefix: path.join(dir, s.id) };
      });
    const stills = await renderSceneStills(items, parsed.data.style, runDir);
    return { ok: true, previews: stills, note: "Screen scenes are previewed after recording; supers appear over the product window bottom-left." };
  };

  const designMotion = async (task: string) => {
    const colors = await logoColors();
    const r = await runAgent({
      name: "motion-designer",
      task,
      // Problems found by the program go back to the agent as validation errors.
      // An agent that reports a blocker is not held to the contrast rule (the user decides).
      outputSchema: MotionDesignerOutputSchema.superRefine((o, c) => {
        for (const issue of motionOutputIssues(o, storyboard, imageIds, o.blocker ? new Map() : colors)) c.addIssue({ code: "custom", message: issue });
      }),
      builtinTools: ["Read"],
      mcpServers: { motion: motionServer(preview) },
      cwd: path.join(runDir, "work", "motion-designer"),
      additionalDirectories: [projectDir, scenesDir, path.join(runDir, "work", "motion-designer")],
      logDir: agentLogs,
      maxTurns: 60,
      maxBudgetUsd: 6,
    });
    const issues = motionOutputIssues(r.output, storyboard, imageIds, r.output.blocker ? new Map() : colors);
    if (issues.length) throw new Error(`Motion Designer output is inconsistent: ${issues.join("; ")}`);
    const previews = (await toolsUsed(r.transcriptPath)).filter((t) => t === "mcp__motion__preview").length;
    await log(`  motion designer: ${previews} previews, $${r.costUsd.toFixed(2)}, ${r.turns} turns`);
    return r.output;
  };

  await step("style", () =>
    guarded("style", async () => {
      const shots = (await fs.readdir(path.join(runDir, "work", "director", "shots")).catch(() => [] as string[])).sort().slice(-4);
      const previous = await readJson(path.join(runDir, "style.json")).catch(() => null);
      const out = await designMotion(
        [
          "Design the visual style and the motion spec of every scene for this demo video.",
          store.state.styleRequest
            ? `The user asked for this change to the visual style: ${store.state.styleRequest}\nPrevious style:\n${JSON.stringify(previous, null, 2)}\nKeep what the user did not ask to change.`
            : "",
          `Storyboard:\n${JSON.stringify(storyboard, null, 2)}`,
          `Asset list (brand colors, fonts, images; image files are under ${projectDir}):\n${JSON.stringify(assets, null, 2)}`,
          `Product screenshots: ${shots.map((f) => path.join(runDir, "work", "director", "shots", f)).join(", ") || "none"}`,
        ].join("\n\n"),
      );
      await writeJson(path.join(runDir, "style.json"), out.style);
      for (const s of ordered) await writeJson(path.join(scenesDir, s.id, "motion.json"), out.motions[s.id]);
      delete store.state.styleRequest;
      await store.save();
    }),
  );

  // Previews of the non-screen scenes (style samples for the storyboard page,
  // tiles for the rehearsal contact sheet).
  const renderPreviews = async (dir: string) => {
    const st = parseOrThrow(VisualStyleSchema, await readJson(path.join(runDir, "style.json")), "style.json") as VisualStyle;
    const items = [];
    for (const s of ordered.filter((x) => x.type !== "screen")) {
      const m = parseOrThrow(MotionSpecSchema, await readJson(path.join(scenesDir, s.id, "motion.json")), `${s.id}/motion.json`);
      const durationMs = ("durationS" in m ? m.durationS : 3) * 1000;
      items.push({ input: { scene: s, motion: m, durationMs, images } as SceneInput, frames: [Math.round(durationMs * 0.03 * (s.type === "transition" ? 0.5 : 0.7))], outPrefix: path.join(dir, s.id) });
    }
    await fs.rm(dir, { recursive: true, force: true });
    const files = await renderSceneStills(items, st, runDir);
    await writeJson(path.join(dir, "previews.json"), Object.fromEntries(items.map((it, i) => [it.input.scene.id, files[i]])));
  };
  await gate("review-storyboard", () => renderPreviews(path.join(runDir, "review", "storyboard")));
  const style = parseOrThrow(VisualStyleSchema, await readJson(path.join(runDir, "style.json")), "style.json") as VisualStyle;

  const reviseMotion = async (scene: Scene, issues: string[], current: MotionSpec, history = ""): Promise<MotionSpec> => {
    const out = await designMotion(
      [
        `Revise the motion spec of scene ${scene.id} only; the Reviewer rejected the rendered scene.`,
        `Issues:\n- ${issues.join("\n- ")}`,
        `Current spec for ${scene.id}:\n${JSON.stringify(current, null, 2)}`,
        history,
        "Keep the visual style exactly as it is (return it unchanged) and keep every other scene's spec unchanged.",
        `Current style:\n${JSON.stringify(style, null, 2)}`,
        `All current specs:\n${JSON.stringify(Object.fromEntries(await Promise.all(ordered.map(async (s) => [s.id, await readJson(path.join(scenesDir, s.id, "motion.json"))]))), null, 2)}`,
        `Storyboard:\n${JSON.stringify(storyboard, null, 2)}`,
        `Asset list:\n${JSON.stringify(assets, null, 2)}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
    if (history && out.blocker) throw new NeedsUser(out.blocker);
    return out.motions[scene.id];
  };

  // ---- Operator ----
  const operate = async (scene: Scene, extra: string, history = ""): Promise<ActionScript> => {
    const session = new BrowserSession(path.join(runDir, "work", `operator-${scene.id}`, "shots"), { storageStatePath: loginState });
    try {
      const r = await runAgent({
        name: "operator",
        task: [
          `Write and rehearse the action script for scene ${scene.id}.`,
          `App URL (use it as startUrl): ${deployment.url}`,
          loginState ? "The browser and rehearsals start already logged in." : "The app needs no login.",
          `Scene:\n${JSON.stringify(scene, null, 2)}`,
          `Estimated duration: ${scene.estimatedDurationS} s. The narration has ${scene.narration.split(/\s+/).length} words.`,
          "The video zooms in on the elements you act on, so act on the elements the viewer should look at.",
          extra,
          history,
        ]
          .filter(Boolean)
          .join("\n\n"),
        outputSchema: OperatorOutputSchema,
        builtinTools: ["Read"],
        mcpServers: { browser: browserServer(session), rehearse: rehearseServer(path.join(scenesDir, scene.id, "operator"), loginState) },
        cwd: path.join(runDir, "work", `operator-${scene.id}`),
        additionalDirectories: [path.join(scenesDir, scene.id)],
        logDir: agentLogs,
        maxTurns: 80,
        maxBudgetUsd: 6,
      });
      await log(`  operator ${scene.id}: projected ${r.output.projectedDurationMs} ms, $${r.costUsd.toFixed(2)}, ${r.turns} turns`);
      if (history && r.output.blocker) throw new NeedsUser(r.output.blocker);
      return { ...r.output.script, sceneId: scene.id };
    } finally {
      await session.close();
    }
  };

  await step("rehearse", () =>
    guarded("rehearse", async () => {
      for (const scene of ordered.filter((s) => s.type === "screen")) {
        const st = store.state.scenes[scene.id];
        if (st.status !== "approved") {
          await log(`  ${scene.id}: already rehearsed`);
          continue;
        }
        // A user change to this scene's steps may come with a note for the Operator.
        let extra = st.operatorRequest ? `The user asked for this: ${st.operatorRequest}` : "";
        let accepted: ActionScript | null = null;
        for (let attempt = 1; attempt <= 3 && !accepted; attempt++) {
          await ensureApp();
          const script = await operate(scene, extra);
          // Layer 1: the program re-runs the final script itself, twice: the
          // product's answers vary, and a script that works once may not work again.
          const dir = path.join(scenesDir, scene.id, "rehearsal");
          let check = await rehearseActionScript(script, dir, loginState);
          let unstable = false;
          if (check.ok) {
            const again = await rehearseActionScript(script, path.join(scenesDir, scene.id, "rehearsal-2"), loginState);
            if (!again.ok) {
              check = again;
              unstable = true;
            } else {
              // Waits get time for the slowest answer seen, three times over.
              const tuned = tuneWaits(script, [check, again]);
              if (tuned.changed.length) await log(`  ${scene.id}: wait timeouts set from rehearsals: ${tuned.changed.join(", ")}`);
              script.steps = tuned.script.steps;
              check = again.projectedDurationMs > check.projectedDurationMs ? again : check;
            }
          }
          const tooLong = check.projectedDurationMs > scene.estimatedDurationS * 1000 * 1.15;
          const checks = {
            stage: "rehearsal" as const,
            sceneId: scene.id,
            items: [
              { name: "all_steps_succeeded", value: check.steps.filter((x) => x.ok).length + "/" + script.steps.length, threshold: "all", pass: check.ok },
              { name: "projected_duration_ms", value: check.projectedDurationMs, threshold: `<= ${Math.round(scene.estimatedDurationS * 1150)}`, pass: !tooLong },
            ],
            pass: check.ok && !tooLong,
          };
          await writeJson(path.join(scenesDir, scene.id, "checks-rehearsal.json"), checks);
          if (!checks.pass) {
            const failed = check.steps.find((x) => !x.ok);
            extra = [
              "Your previous script did not pass DemoPilot's own rehearsal:",
              JSON.stringify(script, null, 2),
              unstable ? "It passed one rehearsal but failed the next one: the product's answer varies. Make the script robust to that (a prompt that asks for a definite kind and length of answer, waits for an element every answer has)." : "",
              failed ? `Step ${failed.index} (${failed.kind} ${failed.target ?? ""}) failed: ${failed.error}. Screenshot: ${failed.screenshot}` : "",
              tooLong ? `Projected duration ${check.projectedDurationMs} ms is longer than 1.15 × ${scene.estimatedDurationS} s.` : "",
              "Fix it.",
            ].join("\n");
            await log(`  ${scene.id}: rehearsal attempt ${attempt} failed${unstable ? " on the second run" : ""}${failed ? `: ${failed.error}` : ""}${tooLong ? " (too long)" : ""}`);
            continue;
          }
          // Layer 2: the Reviewer checks the screenshots against the acceptance criteria.
          const shots = check.steps.filter((x) => x.screenshot).map((x) => ({ path: x.screenshot!, label: `after step ${x.index} (${x.kind}${x.target ? " " + x.target : ""})` }));
          const verdict = await review({ stage: "rehearsal", scene, images: shots, checks });
          await writeJson(path.join(scenesDir, scene.id, "review-rehearsal.json"), verdict);
          if (verdict.pass) {
            accepted = script;
            await writeJson(path.join(scenesDir, scene.id, "action-script.json"), script);
            await writeJson(path.join(scenesDir, scene.id, "rehearsal.json"), check);
            await log(`  ${scene.id}: rehearsal ok (${check.steps.length} steps, projected ${check.projectedDurationMs} ms), review passed`);
          } else {
            extra = `Your previous script ran, but the Reviewer rejected the result:\n- ${verdict.issues.join("\n- ")}\n\nPrevious script:\n${JSON.stringify(script, null, 2)}\n\nFix it.`;
            await log(`  ${scene.id}: rehearsal attempt ${attempt} rejected by the Reviewer`);
          }
        }
        if (!accepted) {
          st.status = "needs_user";
          await store.save();
          throw new Error(`scene ${scene.id}: no accepted action script after 3 Operator attempts`);
        }
        st.status = "rehearsed";
        delete st.operatorRequest;
        await store.save();
        ctx.checkpoint(`rehearse:${scene.id}`);
      }
    }),
  );

  await gate("review-rehearsal", async () => {
    // One contact sheet for every scene: the final rehearsal screenshot of screen
    // scenes, a preview frame of the others.
    const dir = path.join(runDir, "review", "rehearsal");
    await renderPreviews(dir);
    const previews = (await readJson(path.join(dir, "previews.json"))) as Record<string, string>;
    const tiles: { path: string; label: string }[] = [];
    for (const s of ordered) {
      if (s.type === "screen") {
        const reh = (await readJson(path.join(scenesDir, s.id, "rehearsal.json")).catch(() => null)) as { finalScreenshot?: string } | null;
        if (reh?.finalScreenshot) tiles.push({ path: reh.finalScreenshot, label: s.id });
      } else if (previews[s.id]) tiles.push({ path: previews[s.id], label: s.id });
    }
    const { contactSheet } = await import("../tools/review/frames.js");
    await contactSheet(tiles, path.join(dir, "contact-sheet.png"), 4);
    await writeJson(path.join(dir, "contact-sheet.json"), tiles.map((t) => t.label));
  });

  const { finalPath } = await produceVideoM3(
    ctx,
    { storyboard, assets, style, images, storageStatePath: loginState },
    {
      repairScript: async (scene, problem, script, history) => {
        await log(`  ${scene.id}: asking the Operator to fix the script`);
        return operate(scene, `The previous script for this scene has a problem:\n${JSON.stringify(script, null, 2)}\n\nProblem: ${problem}\n\nFix the script and rehearse it again.`, history);
      },
      reviseMotion,
      review,
      gate: (point) => gate(point),
      ensureApp,
    },
  );
  await checkSource(ctx, snapshot, "end of run");
  if (opts.exportDir) await exportFinal(ctx, finalPath, opts.exportDir);
  return { runDir, finalPath };
}

// Sets each waitFor's timeout to three times the longest wait seen in the
// rehearsals (at least 10 s, at most 5 min).
export function tuneWaits(script: ActionScript, runs: { steps: { index: number; kind: string; elapsedMs: number }[] }[]): { script: ActionScript; changed: string[] } {
  const changed: string[] = [];
  const steps = script.steps.map((st, i) => {
    if (st.kind !== "waitFor") return st;
    const seen = Math.max(0, ...runs.map((r) => r.steps.find((x) => x.index === i + 1)?.elapsedMs ?? 0));
    const timeoutMs = Math.min(300000, Math.max(10000, Math.ceil((seen * 3) / 1000) * 1000));
    if (timeoutMs === st.timeoutMs) return st;
    changed.push(`step ${i + 1} ${(seen / 1000).toFixed(1)} s seen -> ${timeoutMs / 1000} s`);
    return { ...st, timeoutMs };
  });
  return { script: { ...script, steps }, changed };
}

// Commands that bring a stopped deployment back: each service's `start`, or for
// compose services without one, their stop command turned into `up -d --no-build`.
export function startCommands(d: Deployment): { name: string; command: string; background: boolean }[] {
  const out: { name: string; command: string; background: boolean }[] = [];
  for (const s of d.services) {
    let command = s.start;
    if (!command && s.kind === "compose" && s.stop && /\bdocker[ -]compose\b.*\s(down|stop)(\s[^|;&]*)?$/.test(s.stop)) {
      command = s.stop.replace(/\s(down|stop)(\s[^|;&]*)?$/, " up -d --no-build");
    }
    if (command && !out.some((o) => o.command === command)) out.push({ name: slug(s.name), command, background: s.kind === "process" });
  }
  return out;
}

// The deployed app stopped answering; raised instead of blaming the scene.
export class AppUnavailableError extends Error {
  constructor(public readonly url: string) {
    super(`the deployed app at ${url} stopped answering and could not be started again; resume the run to deploy it again`);
  }
}

// Rewrites the startUrl origin of every scene's action script.
export async function moveScriptOrigins(scenesDir: string, from: string, to: string): Promise<number> {
  let n = 0;
  for (const id of await fs.readdir(scenesDir).catch(() => [] as string[])) {
    const f = path.join(scenesDir, id, "action-script.json");
    const script = await readJson(f).catch(() => null) as { startUrl?: string } | null;
    if (!script?.startUrl || !script.startUrl.startsWith(from)) continue;
    script.startUrl = to + script.startUrl.slice(from.length);
    await writeJson(f, script);
    n++;
  }
  return n;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "app";

const hashFile = async (f: string) => crypto.createHash("sha256").update(await fs.readFile(f)).digest("hex");

// Hash of every file under a directory (an agent's prompt and skills).
async function hashTree(dir: string): Promise<string> {
  const h = crypto.createHash("sha256");
  const walk = async (d: string) => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else h.update(path.relative(dir, p)).update(await fs.readFile(p));
    }
  };
  await walk(dir);
  return h.digest("hex").slice(0, 16);
}

async function waitHealthy(url: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let last = await httpCheck(url);
  while (!last.ok && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    last = await httpCheck(url);
  }
  return last;
}

async function checkSource(ctx: RunContext, snapshot: SourceSnapshot, label: string) {
  const diff = await diffSource(snapshot);
  await fs.appendFile(path.join(ctx.runDir, "source-checks.log"), `${new Date().toISOString()} ${label}: ${diff.length === 0 ? "unchanged" : JSON.stringify(diff)}\n`);
  if (diff.length === 0) return;
  const r = await restoreSource(snapshot, diff);
  await ctx.log(`  SOURCE CHANGED ${label}: ${diff.map((d) => `${d.change} ${d.path}`).join(", ")}; restored ${r.restored.length}, failed ${r.failed.length}`);
  throw new Error(`the project folder changed (${label}); DemoPilot stopped and ${r.failed.length ? "could not fully restore it" : "restored it"}`);
}
