// M2 pipeline (docs/M2-spec.md): a local project folder -> Analyst -> Deployer
// -> Director -> Operator -> the shared production steps. Every agent step is
// bracketed by a source snapshot comparison; the project folder must not change.
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  ActionScriptSchema,
  AssetListSchema,
  DeploymentSchema,
  ProjectBriefSchema,
  StoryboardSchema,
  parseOrThrow,
  wordLimitFor,
  type ActionScript,
  type AssetList,
  type Deployment,
  type ProjectBrief,
  type Scene,
  type Storyboard,
} from "../schemas/index.js";
import { REPO_ROOT } from "../util/env.js";
import { runAgent, toolsUsed } from "../agents/runAgent.js";
import { browserServer, projectServer, rehearseServer, shellServer } from "../mcp/index.js";
import { BrowserSession } from "../tools/browser/session.js";
import { rehearseActionScript } from "../tools/rehearse/index.js";
import { httpCheck, readSecrets } from "../tools/shell/index.js";
import { diffSource, restoreSource, snapshotSource, type SourceSnapshot } from "../tools/guard/source.js";
import { StateStore } from "./state.js";
import { exportFinal, makeRunContext, produceVideo, readJson, StopRequested, type RunContext } from "./produce.js";
import { defaultRunId, RUNS_DIR, runPreflight } from "./run.js";

export { StopRequested };

export type AutoOptions = {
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

// The Director's storyboard, with the M2 planning rules enforced.
export const DirectorStoryboardSchema = StoryboardSchema.superRefine((sb, ctx) => {
  const total = sb.scenes.reduce((a, s) => a + s.estimatedDurationS, 0);
  if (total < 30 || total > 60) ctx.addIssue({ code: "custom", path: ["scenes"], message: `scene durations add up to ${total} s; must be 30–60 s` });
  if (sb.scenes.length < 3 || sb.scenes.length > 4) ctx.addIssue({ code: "custom", path: ["scenes"], message: "use 3 or 4 scenes" });
  sb.scenes.forEach((s, i) => {
    if (s.type !== "screen") ctx.addIssue({ code: "custom", path: ["scenes", i, "type"], message: "only screen scenes are supported" });
    const id = `s${String(i + 1).padStart(2, "0")}`;
    if (s.id !== id || s.order !== i + 1) ctx.addIssue({ code: "custom", path: ["scenes", i, "id"], message: `scene ${i + 1} must have id "${id}" and order ${i + 1}` });
    if (s.narrationWordLimit !== wordLimitFor(s.estimatedDurationS)) {
      ctx.addIssue({ code: "custom", path: ["scenes", i, "narrationWordLimit"], message: `must be floor(${s.estimatedDurationS} × 2.4) = ${wordLimitFor(s.estimatedDurationS)}` });
    }
    if (!s.steps || s.steps.length === 0) ctx.addIssue({ code: "custom", path: ["scenes", i, "steps"], message: "screen scenes need steps" });
    if (s.acceptance.length === 0) ctx.addIssue({ code: "custom", path: ["scenes", i, "acceptance"], message: "add acceptance criteria" });
  });
});

export const OperatorOutputSchema = z.object({
  script: ActionScriptSchema,
  projectedDurationMs: z.number(),
  notes: z.string(),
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
  const targetDurationS = opts.targetDurationS ?? 45;
  await log(`auto run ${runId} for ${projectDir}`);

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
        task: `Analyze the project in this folder: ${projectDir}\n\nProduce the project brief and asset list for a ${targetDurationS}-second English demo video of its web UI.`,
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
  const assets = parseOrThrow(AssetListSchema, await readJson(path.join(runDir, "assets.json")), "assets.json") as AssetList;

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
            `Project brief (from the Analyst):\n${JSON.stringify(brief, null, 2)}`,
          ].join("\n\n"),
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
  // Services may have stopped since the deploy step (e.g. on resume after a reboot).
  if (!store.isDone("final")) {
    const h = await httpCheck(deployment.url);
    if (!h.ok) throw new Error(`the deployed app at ${deployment.url} is not reachable; re-run the deploy step (delete it from state.json) or start it again`);
  }

  await step("direct", () =>
    guarded("direct", async () => {
      const session = new BrowserSession(path.join(runDir, "work", "director", "shots"), { storageStatePath: loginState });
      try {
        const r = await runAgent({
          name: "director",
          task: [
            `Plan a ${targetDurationS}-second English demo video (targetDurationS = ${targetDurationS}).`,
            `The app is running at ${deployment.url}${loginState ? " and the browser is already logged in" : ""}. Explore it with the browser tools before you plan.`,
            `Project brief:\n${JSON.stringify(brief, null, 2)}`,
            `Asset list:\n${JSON.stringify(assets, null, 2)}`,
          ].join("\n\n"),
          outputSchema: DirectorStoryboardSchema,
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
        // M2 has no review UI: the plan is approved automatically.
        const sb: Storyboard = { ...r.output, scenes: r.output.scenes.map((s) => ({ ...s, status: "approved" as const })) };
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

  const operate = async (scene: Scene, extra: string): Promise<ActionScript> => {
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
          extra,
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
      return { ...r.output.script, sceneId: scene.id };
    } finally {
      await session.close();
    }
  };

  await step("rehearse", () =>
    guarded("rehearse", async () => {
      for (const scene of [...storyboard.scenes].sort((a, b) => a.order - b.order)) {
        const st = store.state.scenes[scene.id];
        if (st.status === "rehearsed" || st.status === "produced" || st.status === "composed") {
          await log(`  ${scene.id}: already rehearsed`);
          continue;
        }
        let extra = "";
        let accepted: ActionScript | null = null;
        for (let attempt = 1; attempt <= 3 && !accepted; attempt++) {
          const script = await operate(scene, extra);
          // The program re-runs the final script itself; the agent's word is not enough.
          const check = await rehearseActionScript(script, path.join(scenesDir, scene.id, "rehearsal"), loginState);
          const tooLong = check.projectedDurationMs > scene.estimatedDurationS * 1000 * 1.15;
          if (check.ok && !tooLong) {
            accepted = script;
            await writeJson(path.join(scenesDir, scene.id, "action-script.json"), script);
            await writeJson(path.join(scenesDir, scene.id, "rehearsal.json"), check);
            await log(`  ${scene.id}: rehearsal ok (${check.steps.length} steps, projected ${check.projectedDurationMs} ms)`);
          } else {
            const failed = check.steps.find((s) => !s.ok);
            extra = [
              "Your previous script did not pass DemoPilot's own rehearsal:",
              JSON.stringify(script, null, 2),
              failed ? `Step ${failed.index} (${failed.kind} ${failed.target ?? ""}) failed: ${failed.error}. Screenshot: ${failed.screenshot}` : "",
              tooLong ? `Projected duration ${check.projectedDurationMs} ms is longer than 1.15 × ${scene.estimatedDurationS} s.` : "",
              "Fix it.",
            ].join("\n");
            await log(`  ${scene.id}: rehearsal attempt ${attempt} failed${failed ? `: ${failed.error}` : ""}${tooLong ? " (too long)" : ""}`);
          }
        }
        if (!accepted) {
          st.status = "needs_user";
          await store.save();
          throw new Error(`scene ${scene.id}: no working action script after 3 Operator attempts`);
        }
        st.status = "rehearsed";
        await store.save();
        ctx.checkpoint(`rehearse:${scene.id}`);
      }
    }),
  );

  const { finalPath } = await produceVideo(ctx, {
    storageStatePath: loginState,
    repair: async (sceneId, problem, attempt, script) => {
      const scene = storyboard.scenes.find((s) => s.id === sceneId)!;
      await log(`  ${sceneId}: asking the Operator to repair the script (attempt ${attempt})`);
      const fixed = await operate(
        scene,
        `The recorder could not use your script:\n${JSON.stringify(script, null, 2)}\n\nProblem: ${problem}\n\nFix the script and rehearse it again.`,
      );
      return fixed;
    },
  });
  await checkSource(ctx, snapshot, "end of run");
  if (opts.exportDir) await exportFinal(ctx, finalPath, opts.exportDir);
  return { runDir, finalPath };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "app";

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
