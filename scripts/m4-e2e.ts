// M4 acceptance: drive the website like a user on a fresh run, change something
// at each of the five review points, and record which scenes were redone after
// each change (artifact mtimes and approved clip hashes).
// Usage: tsx scripts/m4-e2e.ts <project-dir> [--base http://127.0.0.1:4317] [--export out/m4]
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright";
import { REPO_ROOT } from "../src/util/env.js";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { base: { type: "string" }, export: { type: "string" }, duration: { type: "string" } } });
const BASE = values.base ?? "http://127.0.0.1:4317";
const projectDir = await fs.realpath(positionals[0]);

const api = async (p: string) => (await fetch(`${BASE}/api${p}`)).json();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

async function waitFor(runId: string, point: string, timeoutMin = 90) {
  const deadline = Date.now() + timeoutMin * 60000;
  for (;;) {
    const run = await api(`/runs/${runId}`);
    if (run.waiting === point && run.runner?.status !== "running") return run;
    if (run.runner?.status === "failed") throw new Error(`run failed: ${run.runner.error}`);
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${point}`);
    await sleep(5000);
  }
}

// Per-scene fingerprint of everything a redo would touch.
async function fingerprint(runId: string) {
  const dir = path.join(REPO_ROOT, ".demopilot", runId);
  const state = JSON.parse(await fs.readFile(path.join(dir, "state.json"), "utf8"));
  const out: Record<string, Record<string, string | null>> = {};
  const scenesDir = path.join(dir, "scenes");
  for (const id of (await fs.readdir(scenesDir).catch(() => [] as string[])).sort()) {
    const f: Record<string, string | null> = {};
    for (const name of ["narration.mp3", "recording.mp4", "action-script.json", "motion.json", "clip-draft.mp4", "rehearsal.json"]) {
      const st = await fs.stat(path.join(scenesDir, id, name)).catch(() => null);
      f[name] = st ? String(st.mtimeMs) : null;
    }
    f.approvedClip = state.scenes[id]?.approvedClip ?? null;
    out[id] = f;
  }
  return out;
}

function diff(before: Awaited<ReturnType<typeof fingerprint>>, after: Awaited<ReturnType<typeof fingerprint>>) {
  const changed: Record<string, string[]> = {};
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const keys = Object.keys({ ...before[id], ...after[id] }).filter((k) => (before[id]?.[k] ?? null) !== (after[id]?.[k] ?? null));
    if (keys.length) changed[id] = keys;
  }
  return changed;
}

async function sendFeedback(page: Page, sceneId: string, text: string) {
  const form = page.locator("section.feedback");
  await form.locator("select").selectOption(sceneId);
  await form.locator("textarea").fill(text);
  await form.getByRole("button", { name: "Send feedback" }).click();
  await form.locator(".note").filter({ hasNotText: /reading your feedback/ }).filter({ hasText: /\S/ }).waitFor({ timeout: 180000 });
  return (await form.locator(".note").textContent()) ?? "";
}

const report: { point: string; action: string; result: string; redone: Record<string, string[]>; expected: string[] }[] = [];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
page.on("pageerror", (e) => log(`page error: ${e}`));

// 1. Choose the project on the website.
await page.goto(`${BASE}/index.html`);
await page.locator("#project-dir").fill(projectDir);
await page.locator("#duration").fill(values.duration ?? "45");
await page.locator("#start-folder").click();
await page.waitForURL(/run\.html\?id=/, { timeout: 120000 });
const runId = new URL(page.url()).searchParams.get("id")!;
log(`run ${runId}`);

// Review 1 (brief): choose features and audience.
await waitFor(runId, "review-brief");
await page.goto(`${BASE}/brief.html?id=${runId}`);
await page.locator("#audience").waitFor();
await page.locator("#audience").fill("badminton coaches and analysts");
const features = page.locator("input.feature");
const n = await features.count();
const checked: string[] = [];
for (let i = 0; i < n; i++) if (await features.nth(i).isChecked()) checked.push((await features.nth(i).getAttribute("value"))!);
await page.getByRole("button", { name: "Approve and continue" }).click();
await page.getByText(/Approved/).waitFor();
report.push({ point: "review-brief", action: `chose ${checked.length} features (${checked.join(", ")}), audience "badminton coaches and analysts"`, result: "approved", redone: {}, expected: [] });
log("review-brief approved");

// Review 2 (storyboard): edit the opening title card's on-screen text directly.
await waitFor(runId, "review-storyboard");
await page.goto(`${BASE}/storyboard.html?id=${runId}`);
const firstOnscreen = page.locator("input.onscreen").first();
await firstOnscreen.waitFor();
const titleScene = (await firstOnscreen.getAttribute("data-scene"))!;
await firstOnscreen.fill("BadmintonGPT: match insights on demand");
await page.getByRole("button", { name: /Approve \(with my edits\)/ }).click();
await page.getByText(/Approved with 1 edit/).waitFor({ timeout: 60000 });
report.push({ point: "review-storyboard", action: `edited ${titleScene} on-screen text`, result: "approved with edits", redone: {}, expected: [titleScene] });
log(`review-storyboard approved with an edit to ${titleScene}`);

// Review 3 (rehearsal): feedback on one screen scene.
await waitFor(runId, "review-rehearsal");
let run = await api(`/runs/${runId}`);
const review3 = await api(`/runs/${runId}/review/review-rehearsal`);
const screenScene = review3.scenes.find((s: { type: string }) => s.type === "screen").id as string;
let before = await fingerprint(runId);
await page.goto(`${BASE}/rehearsal.html?id=${runId}`);
let summary = await sendFeedback(page, screenScene, "At the end of this scene, keep the finished answer on screen a little longer before the scene ends.");
await waitFor(runId, "review-rehearsal");
let after = await fingerprint(runId);
report.push({ point: "review-rehearsal", action: `feedback on ${screenScene}`, result: summary, redone: diff(before, after), expected: [screenScene] });
log(`review-rehearsal feedback: ${summary}`);
await page.goto(`${BASE}/rehearsal.html?id=${runId}`);
await page.getByRole("button", { name: "Approve and continue" }).click();
await page.getByText(/Approved/).waitFor();

// Review 4 (rough cut): feedback on a transition card.
await waitFor(runId, "review-roughcut");
const review4 = await api(`/runs/${runId}/review/review-roughcut`);
const transition = (review4.scenes.find((s: { type: string }) => s.type === "transition") ?? review4.scenes[0]).id as string;
before = await fingerprint(runId);
await page.goto(`${BASE}/roughcut.html?id=${runId}`);
summary = await sendFeedback(page, transition, "這張過場卡片的字改短一點，兩三個字就好。");
await waitFor(runId, "review-roughcut");
after = await fingerprint(runId);
report.push({ point: "review-roughcut", action: `feedback on ${transition} (in Chinese)`, result: summary, redone: diff(before, after), expected: [transition] });
log(`review-roughcut feedback: ${summary}`);
await page.goto(`${BASE}/roughcut.html?id=${runId}`);
await page.getByRole("button", { name: "Approve and render the final video" }).click();
await page.getByText(/Approved/).waitFor();

// Review 5 (final): send the closing card back with feedback, then confirm.
await waitFor(runId, "review-final");
run = await api(`/runs/${runId}`);
const lastScene = run.scenes.map((s: { sceneId: string }) => s.sceneId).sort().pop() as string;
before = await fingerprint(runId);
await page.goto(`${BASE}/final.html?id=${runId}`);
summary = await sendFeedback(page, lastScene, "On the closing card, change the subtitle line to: Try it with your own matches.");
// A change after the rough cut sends the run back through the rough-cut review.
await waitFor(runId, "review-roughcut");
after = await fingerprint(runId);
report.push({ point: "review-final", action: `feedback on ${lastScene}`, result: summary, redone: diff(before, after), expected: [lastScene] });
log(`review-final feedback: ${summary}`);
await page.goto(`${BASE}/roughcut.html?id=${runId}`);
await page.getByRole("button", { name: "Approve and render the final video" }).click();
await page.getByText(/Approved/).waitFor();
await waitFor(runId, "review-final");
await page.goto(`${BASE}/final.html?id=${runId}`);
await page.getByRole("button", { name: "Confirm the final video" }).click();
await page.getByText(/Approved/).waitFor();
for (let i = 0; i < 60 && (await api(`/runs/${runId}`)).runner?.status === "running"; i++) await sleep(2000);
await browser.close();

// Only the expected scenes may have been redone (clip, narration or recording).
const verdicts = report.map((r) => {
  const redoneScenes = Object.keys(r.redone);
  return { ...r, redoneScenes, onlyExpected: redoneScenes.every((s) => r.expected.includes(s)) };
});
const out = { runId, pass: verdicts.every((v) => v.onlyExpected), steps: verdicts };
const runDir = path.join(REPO_ROOT, ".demopilot", runId);
await fs.writeFile(path.join(runDir, "m4-e2e-report.json"), JSON.stringify(out, null, 2));
if (values.export) {
  await fs.mkdir(values.export, { recursive: true });
  await fs.copyFile(path.join(runDir, "out", "final.mp4"), path.join(values.export, `${runId}.mp4`));
}
console.log(JSON.stringify(out, null, 2));
process.exit(out.pass ? 0 : 1);
