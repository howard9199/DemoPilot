// Rehearsal (DESIGN.md §3 step 5): replays an action script without recording,
// screenshotting after every step, so the Operator can confirm the script works
// and how long the scene will run before anything is recorded.
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { ActionScriptSchema, type ActionScript } from "../../schemas/index.js";
import { waitForTarget } from "../browser/locate.js";
import { mapRawToOutput, speedSpanFor, type RawSpan } from "../recorder/timeline.js";
import { waitForDomQuiet, waitForVisualQuiet } from "../recorder/index.js";

export type RehearsalStep = {
  index: number;
  kind: string;
  target?: string;
  ok: boolean;
  matchedBy?: string;
  elapsedMs: number;
  error?: string;
  screenshot?: string;
};

export type RehearsalResult = {
  ok: boolean;
  steps: RehearsalStep[];
  // Estimated on-screen length after fast-forwarding long waits (excludes the
  // final hold the recorder adds to cover the narration).
  projectedDurationMs: number;
  finalScreenshot?: string;
};

export async function rehearseActionScript(
  input: unknown,
  outDir: string,
  storageStatePath?: string,
): Promise<RehearsalResult> {
  const parsed = ActionScriptSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      steps: [{ index: 0, kind: "schema", ok: false, elapsedMs: 0, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }],
      projectedDurationMs: 0,
    };
  }
  const script: ActionScript = parsed.data;
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const storage = storageStatePath && (await fs.stat(storageStatePath).then(() => true, () => false)) ? storageStatePath : undefined;
  const browser = await chromium.launch({ headless: true });
  const steps: RehearsalStep[] = [];
  const spans: RawSpan[] = [];
  let t0 = 0;
  try {
    const context = await browser.newContext({ viewport: script.viewport, locale: "en-US", colorScheme: "light", storageState: storage });
    const page = await context.newPage();
    await page.goto(script.startUrl, { waitUntil: "load", timeout: 45000 });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    // Settle exactly like the recorder does before its sync marker.
    const first = script.steps.find((x) => x.kind !== "pause");
    if (first && "target" in first) await waitForTarget(page, first.target, { timeoutMs: 30000 }).catch(() => null);
    await waitForDomQuiet(page, 800, 10000);
    await waitForVisualQuiet(page, 3, 250, 10000);
    t0 = Date.now();
    for (const [i, step] of script.steps.entries()) {
      const start = Date.now() - t0;
      const rec: RehearsalStep = { index: i + 1, kind: step.kind, target: "target" in step ? step.target : undefined, ok: true, elapsedMs: 0 };
      try {
        switch (step.kind) {
          case "pause":
            await page.waitForTimeout(step.ms);
            break;
          case "waitFor": {
            const found = await waitForTarget(page, step.target, { timeoutMs: step.timeoutMs ?? 120000, state: step.state });
            rec.matchedBy = found?.matchedBy;
            const span = speedSpanFor(start, Date.now() - t0, step.maxShownMs);
            if (span) spans.push(span);
            break;
          }
          case "hover":
          case "click":
          case "type": {
            const found = await waitForTarget(page, step.target, { timeoutMs: 30000 });
            if (!found) throw new Error("not found");
            rec.matchedBy = found.matchedBy;
            if (step.kind === "hover") await found.locator.hover({ timeout: 10000 });
            else await found.locator.click({ timeout: 10000 });
            // Same pacing as the recorder: cursor glide (~0.5 s) before acting.
            await page.waitForTimeout(500);
            if (step.kind === "type") await page.keyboard.type(step.text, { delay: step.charDelayMs ?? 35 });
            if ("afterMs" in step && step.afterMs) await page.waitForTimeout(step.afterMs);
            break;
          }
        }
      } catch (e) {
        rec.ok = false;
        rec.error = e instanceof Error ? e.message.split("\n")[0] : String(e);
      }
      rec.elapsedMs = Date.now() - t0 - start;
      rec.screenshot = path.join(outDir, `step-${String(i + 1).padStart(2, "0")}.png`);
      await page.screenshot({ path: rec.screenshot }).catch(() => (rec.screenshot = undefined));
      steps.push(rec);
      if (!rec.ok) break;
    }
  } finally {
    await browser.close().catch(() => {});
  }
  const rawTotal = steps.reduce((a, s) => a + s.elapsedMs, 0);
  return {
    ok: steps.length === script.steps.length && steps.every((s) => s.ok),
    steps,
    projectedDurationMs: Math.round(mapRawToOutput(rawTotal, spans)),
    finalScreenshot: steps[steps.length - 1]?.screenshot,
  };
}
