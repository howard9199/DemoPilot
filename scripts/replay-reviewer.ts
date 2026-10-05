// Replays Reviewer decisions with other models (docs/RELIABILITY-AND-OPENAI.md 2.4,
// stage 1). Cases are rebuilt from finished runs: the latest scene and rehearsal
// review of every scene (frames, checks, criteria and the verdict on file), plus
// synthetic failures: a screen scene's frames judged against the acceptance
// criteria of another screen scene of the same run, which they cannot meet.
//
// Usage: tsx scripts/replay-reviewer.ts --model openai:gpt-6-luna [--model claude-opus-5-5] [run-id ...]
// Writes .demopilot/replay/<time>/report.json and report.md.
import fs from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT } from "../src/util/env.js";
import { runAgent } from "../src/agents/runAgent.js";
import { reviewServer } from "../src/mcp/index.js";
import { ReviewerOutputSchema, reviewTask, reviewVerdict, userChangesNoteFor } from "../src/pipeline/auto.js";
import type { ReviewRequest } from "../src/pipeline/produce3.js";
import { RunStateSchema } from "../src/pipeline/state.js";
import { StoryboardSchema, type CheckResult, type Scene } from "../src/schemas/index.js";

type Case = { id: string; runId: string; req: ReviewRequest; note: string; expected: "pass" | "fail"; source: "recorded" | "swapped-criteria"; recorded?: string[] };

const RUNS = path.join(REPO_ROOT, ".demopilot");
const readJson = async <T>(f: string): Promise<T | null> => JSON.parse(await fs.readFile(f, "utf8").catch(() => "null")) as T | null;

async function casesFor(runId: string): Promise<Case[]> {
  const dir = path.join(RUNS, runId);
  const sb = StoryboardSchema.safeParse(await readJson(path.join(dir, "storyboard.json")));
  const st = RunStateSchema.safeParse(await readJson(path.join(dir, "state.json")));
  if (!sb.success || !st.success) return [];
  const out: Case[] = [];
  const screens = sb.data.scenes.filter((s) => s.type === "screen");
  for (const s of sb.data.scenes) {
    const sd = path.join(dir, "scenes", s.id);
    const note = userChangesNoteFor(st.data.changeLog, s.id);
    // Scene clip review: frames in review/, verdict in review-scene.json.
    const verdict = await readJson<{ pass: boolean; issues: string[] }>(path.join(sd, "review-scene.json"));
    const frames = (await fs.readdir(path.join(sd, "review")).catch(() => [] as string[])).filter((f) => f.endsWith(".png")).sort();
    if (verdict && frames.length) {
      const images = frames.map((f) => ({
        path: path.join(sd, "review", f),
        label: f === "contact-sheet.png" ? "contact sheet of the clip, tiles left to right in time order" : `frame at ${(parseInt(f.split("-").pop()!) / 1000).toFixed(1)} s`,
      }));
      const checks = (await readJson<CheckResult>(path.join(sd, "checks.json"))) ?? undefined;
      const req: ReviewRequest = { stage: "scene", scene: s, images, checks, videos: { [`${s.id}-clip`]: path.join(sd, "clip-draft.mp4") } };
      out.push({ id: `${runId}/${s.id}/scene`, runId, req, note, expected: verdict.pass ? "pass" : "fail", source: "recorded", recorded: verdict.issues });
      // The same frames against another screen scene's criteria must fail.
      const other = s.type === "screen" ? screens.find((x) => x.id !== s.id && x.acceptance.join() !== s.acceptance.join()) : undefined;
      if (other && verdict.pass) {
        const swapped: Scene = { ...s, narration: other.narration, onScreenText: other.onScreenText, steps: other.steps, acceptance: other.acceptance };
        out.push({ id: `${runId}/${s.id}/scene-with-${other.id}-criteria`, runId, req: { ...req, scene: swapped }, note: "", expected: "fail", source: "swapped-criteria" });
      }
    }
    // Rehearsal review: screenshots after each step, verdict in review-rehearsal.json.
    const rv = await readJson<{ pass: boolean; issues: string[] }>(path.join(sd, "review-rehearsal.json"));
    const reh = await readJson<{ steps: { index: number; kind: string; target?: string; screenshot?: string }[] }>(path.join(sd, "rehearsal.json"));
    if (rv && reh) {
      const images = reh.steps.filter((x) => x.screenshot).map((x) => ({ path: x.screenshot!, label: `after step ${x.index} (${x.kind}${x.target ? " " + x.target : ""})` }));
      const checks = (await readJson<CheckResult>(path.join(sd, "checks-rehearsal.json"))) ?? undefined;
      if (images.length && (await Promise.all(images.map((i) => fs.stat(i.path).then(() => true, () => false)))).every(Boolean)) {
        out.push({ id: `${runId}/${s.id}/rehearsal`, runId, req: { stage: "rehearsal", scene: s, images, checks }, note, expected: rv.pass ? "pass" : "fail", source: "recorded", recorded: rv.issues });
      }
    }
  }
  return out;
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const models: string[] = [];
  const runs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--model") models.push(args[++i]);
    else runs.push(args[i]);
  }
  if (!models.length) throw new Error("give at least one --model");
  const runIds = runs.length ? runs : (await fs.readdir(RUNS)).filter((d) => !["cache", "scratch", "replay"].includes(d));
  const cases = (await Promise.all(runIds.map(casesFor))).flat();
  const outDir = path.join(RUNS, "replay", new Date().toISOString().replace(/[:.]/g, "-"));
  await fs.mkdir(outDir, { recursive: true });
  console.log(`${cases.length} cases (${cases.filter((c) => c.expected === "fail").length} expected to fail) from ${new Set(cases.map((c) => c.runId)).size} runs`);

  const results: Record<string, { id: string; expected: string; source: string; pass: boolean | null; issues: string[]; minor: string[]; costUsd: number; turns: number; error?: string }[]> = {};
  for (const model of models) {
    // Every Reviewer in this process uses this model.
    process.env.DEMOPILOT_MODEL_REVIEWER = model;
    results[model] = await pool(cases, 4, async (c) => {
      const work = path.join(outDir, model.replace(/[^a-z0-9.-]+/gi, "_"), c.id.replace(/\//g, "__"));
      const dirs = [...new Set(c.req.images.map((i) => path.dirname(i.path)))];
      try {
        const r = await runAgent({
          name: "reviewer",
          task: reviewTask(c.req, c.note),
          outputSchema: ReviewerOutputSchema,
          builtinTools: ["Read"],
          mcpServers: { review: reviewServer(c.req.videos ?? {}, work) },
          cwd: work,
          additionalDirectories: [...dirs, work],
          logDir: work,
          maxTurns: 40,
          maxBudgetUsd: 3,
          effort: "medium",
        });
        const v = reviewVerdict(r.output, c.req.scene?.acceptance.length ?? 0);
        console.log(`${model} ${c.id}: ${v.pass ? "pass" : "fail"} (expected ${c.expected}) $${r.costUsd.toFixed(3)}`);
        return { id: c.id, expected: c.expected, source: c.source, pass: v.pass, issues: v.issues, minor: v.minor, costUsd: r.costUsd, turns: r.turns };
      } catch (e) {
        console.log(`${model} ${c.id}: ERROR ${e instanceof Error ? e.message : e}`);
        return { id: c.id, expected: c.expected, source: c.source, pass: null, issues: [], minor: [], costUsd: 0, turns: 0, error: String(e) };
      }
    });
  }

  const lines = ["| model | cases | agree | missed failures | false failures | errors | cost | mean turns |", "|---|---|---|---|---|---|---|---|"];
  for (const [model, rs] of Object.entries(results)) {
    const done = rs.filter((r) => r.pass !== null);
    const agree = done.filter((r) => (r.pass ? "pass" : "fail") === r.expected).length;
    const missed = done.filter((r) => r.expected === "fail" && r.pass).length;
    const falseFail = done.filter((r) => r.expected === "pass" && !r.pass).length;
    const cost = rs.reduce((a, r) => a + r.costUsd, 0);
    const turns = done.reduce((a, r) => a + r.turns, 0) / Math.max(1, done.length);
    lines.push(`| ${model} | ${rs.length} | ${agree} | ${missed} / ${rs.filter((r) => r.expected === "fail").length} | ${falseFail} / ${rs.filter((r) => r.expected === "pass").length} | ${rs.length - done.length} | $${cost.toFixed(2)} | ${turns.toFixed(1)} |`);
  }
  await fs.writeFile(path.join(outDir, "report.json"), JSON.stringify({ cases: cases.map((c) => ({ id: c.id, expected: c.expected, source: c.source, recorded: c.recorded })), results }, null, 2));
  await fs.writeFile(path.join(outDir, "report.md"), lines.join("\n") + "\n");
  console.log("\n" + lines.join("\n"));
  console.log(`\nreport: ${outDir}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
