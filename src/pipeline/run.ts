// M1 pipeline (DESIGN.md §10 "Execution order"): a hand-written fixture
// (storyboard.json + action-scripts/<scene>.json) -> preflight -> load -> the
// shared production steps. Re-running the same run id resumes.
import fs from "node:fs/promises";
import path from "node:path";
import { ActionScriptSchema, StoryboardSchema, parseOrThrow } from "../schemas/index.js";
import { REPO_ROOT } from "../util/env.js";
import { preflight } from "../tools/preflight/index.js";
import { StateStore } from "./state.js";
import { exportFinal, makeRunContext, produceVideo, readJson, StopRequested } from "./produce.js";

export { StopRequested };

export type RunOptions = {
  fixtureDir: string;
  runId?: string;
  stopAfter?: string; // "<step>" or "<step>:<sceneId>", for interruption tests
  exportDir?: string; // copy final.mp4 here when done
};

export const RUNS_DIR = path.join(REPO_ROOT, ".demopilot");

export function defaultRunId(sourceDir: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  return `${path.basename(path.resolve(sourceDir)).toLowerCase()}-${stamp}`;
}

export async function runPipeline(opts: RunOptions): Promise<{ runDir: string; finalPath: string }> {
  const fixtureDir = path.resolve(opts.fixtureDir);
  const runId = opts.runId ?? defaultRunId(fixtureDir);
  const runDir = path.join(RUNS_DIR, runId);
  const store = await StateStore.open(runDir, () => StateStore.fresh(runId, fixtureDir));
  const ctx = makeRunContext(runDir, store, opts.stopAfter);
  const { step, log, scenesDir } = ctx;
  await log(`run ${runId} (${runDir})`);

  await step("preflight", async () => {
    const urls = new Set<string>();
    const scriptDir = path.join(fixtureDir, "action-scripts");
    for (const f of await fs.readdir(scriptDir).catch(() => [] as string[])) {
      if (!f.endsWith(".json")) continue;
      const j = (await readJson(path.join(scriptDir, f))) as { startUrl?: string };
      if (j.startUrl) urls.add(new URL(j.startUrl).origin + "/");
    }
    await runPreflight(ctx, [...urls]);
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

  const { finalPath } = await produceVideo(ctx);
  if (opts.exportDir) await exportFinal(ctx, finalPath, opts.exportDir);
  return { runDir, finalPath };
}

export async function runPreflight(ctx: ReturnType<typeof makeRunContext>, urls: string[]): Promise<void> {
  const r = await preflight({ urls, requireAnthropic: true });
  for (const i of r.items) {
    await ctx.log(`  ${i.pass ? "ok  " : "FAIL"} ${i.name}${i.detail ? ` (${i.detail})` : ""}${i.pass ? "" : `\n       fix: ${i.fix}`}`);
  }
  await fs.writeFile(path.join(ctx.runDir, "preflight.json"), JSON.stringify(r, null, 2));
  if (!r.pass) throw new Error("preflight failed; see the fixes above");
}
