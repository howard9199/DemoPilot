// Records one screen scene: replays an ActionScript in headless Chromium with
// Playwright's video recording, writes a click log, and trims the video at the
// sync marker (DESIGN.md §3 "Recording and camera", §10 "Alignment rules").
import fs from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import type { ActionScript, ClickEvent, ClickLog } from "../../schemas/index.js";
import { probeVideo, runOk } from "../../util/proc.js";
import { waitForTarget } from "../browser/locate.js";
import { OVERLAY_INIT_SCRIPT, SYNC_COLOR } from "./overlay.js";
import {
  firstFrameAfterMarker,
  holdMsAfterLastAction,
  mapRawToOutput,
  outputSegments,
  sceneDurationMs,
  speedSpanFor,
  type RawSpan,
} from "./timeline.js";

export const OUTPUT_FPS = 30;

export type RecordSceneInput = {
  script: ActionScript;
  narrationMs: number;
  outDir: string; // scene directory
  storageStatePath?: string; // saved login state to reuse
  deviceScaleFactor?: number;
  // "page": draw a cursor and click pulse inside the page (M1).
  // "none": draw nothing; post-production renders a vector cursor (M3).
  cursor?: "page" | "none";
};

export type RecordSceneResult = { videoPath: string; rawVideoPath: string; clickLogPath: string; clickLog: ClickLog };

type RawEvent = Omit<ClickEvent, "tMs" | "typingEndMs" | "moveStartMs"> & { tRaw: number; typingEndRaw?: number; moveStartRaw?: number };

export async function recordScene(input: RecordSceneInput): Promise<RecordSceneResult> {
  const { script, outDir } = input;
  await fs.mkdir(outDir, { recursive: true });
  const tmpVideoDir = path.join(outDir, ".video-tmp");
  await fs.rm(tmpVideoDir, { recursive: true, force: true });

  let browser: Browser | null = null;
  const rawVideoPath = path.join(outDir, "recording.webm");
  const rawEvents: RawEvent[] = [];
  const spans: RawSpan[] = [];
  let markerEndPage = 0;
  let actionsEndRaw = 0;
  let cursorStart = { x: 0, y: 0 };
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: script.viewport,
      deviceScaleFactor: input.deviceScaleFactor ?? 1,
      locale: "en-US",
      colorScheme: "light",
      storageState: input.storageStatePath,
      recordVideo: {
        dir: tmpVideoDir,
        size: { width: script.viewport.width * (input.deviceScaleFactor ?? 1), height: script.viewport.height * (input.deviceScaleFactor ?? 1) },
      },
    });
    if (input.cursor === "none") await context.addInitScript("window.__dpHideCursor = true;");
    await context.addInitScript(OVERLAY_INIT_SCRIPT);
    const page = await context.newPage();
    await page.goto(script.startUrl, { waitUntil: "load" });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    // Make sure the first actionable element is on screen before the marker,
    // so the trimmed video starts on a settled page.
    const first = script.steps.find((s) => s.kind !== "pause");
    if (first && "target" in first) await waitForTarget(page, first.target, { timeoutMs: 30000 });
    // Apps often re-render once more after first paint (session bootstrap,
    // websocket connect). Wait for the DOM to go quiet, then re-check.
    await waitForDomQuiet(page, 800, 10000);
    // CSS fades (e.g. a loading overlay) do not mutate the DOM; also wait
    // until the pixels stop changing.
    await waitForVisualQuiet(page, 3, 250, 10000);
    if (first && "target" in first) await waitForTarget(page, first.target, { timeoutMs: 30000 });
    await page.waitForTimeout(300);

    const cursor = { x: script.viewport.width * 0.62, y: script.viewport.height * 0.62 };
    cursorStart = { ...cursor };
    await page.mouse.move(cursor.x, cursor.y);
    markerEndPage = await page.evaluate(() => (window as any).__dp.mark());
    const nowRaw = async () => (await page.evaluate(() => performance.now())) - markerEndPage;

    for (const [stepIndex, step] of script.steps.entries()) {
      try {
      switch (step.kind) {
        case "pause":
          await page.waitForTimeout(step.ms);
          break;
        case "waitFor": {
          const t0 = await nowRaw();
          await waitForTarget(page, step.target, { timeoutMs: step.timeoutMs ?? 120000, state: step.state });
          const t1 = await nowRaw();
          const span = speedSpanFor(t0, t1, step.maxShownMs);
          if (span) spans.push(span);
          break;
        }
        case "hover": {
          const found = await locateBox(page, step.target);
          const moveStartRaw = await nowRaw();
          const box = await glideTo(page, cursor, found.locator, found.box);
          const matchedBy = found.matchedBy;
          rawEvents.push({ kind: "hover", tRaw: await nowRaw(), moveStartRaw, x: cursor.x, y: cursor.y, rect: rect(box), matchedBy });
          if (step.afterMs) await page.waitForTimeout(step.afterMs);
          break;
        }
        case "click":
        case "type": {
          const found = await locateBox(page, step.target);
          const moveStartRaw = await nowRaw();
          const box = await glideTo(page, cursor, found.locator, found.box);
          const matchedBy = found.matchedBy;
          const before = await page.evaluate(() => (window as any).__dp.events.length);
          await page.mouse.down();
          await page.mouse.up();
          const t = await page.evaluate(
            (i) => (window as any).__dp.events[i]?.t ?? performance.now(),
            before,
          );
          const ev: RawEvent = {
            kind: step.kind,
            tRaw: t - markerEndPage,
            x: Math.round(cursor.x),
            y: Math.round(cursor.y),
            rect: rect(box),
            group: step.group,
            matchedBy,
            moveStartRaw,
          };
          if (step.kind === "type") {
            await page.waitForTimeout(150);
            await page.keyboard.type(step.text, { delay: step.charDelayMs ?? 35 });
            ev.typingEndRaw = await nowRaw();
          }
          rawEvents.push(ev);
          if (step.afterMs) await page.waitForTimeout(step.afterMs);
          break;
        }
      }
      } catch (e) {
        // Keep evidence of what the page looked like when the step failed.
        await page.screenshot({ path: path.join(outDir, "error.png") }).catch(() => {});
        throw new Error(`step ${stepIndex + 1} (${step.kind}${"target" in step ? ` "${step.target}"` : ""}): ${e instanceof Error ? e.message : e}`);
      }
    }

    // A tooltip or hover state left behind by the last action would stay on screen
    // during the final hold: park the (invisible) mouse where nothing reacts to it,
    // unless the scene ends on a hover on purpose.
    if (script.steps.filter((x) => x.kind !== "pause" && x.kind !== "waitFor").at(-1)?.kind !== "hover") await parkMouse(page);

    // Hold on the final state until the narration (plus tail) is covered.
    actionsEndRaw = await nowRaw();
    const elapsedOut = mapRawToOutput(actionsEndRaw, spans);
    const hold = holdMsAfterLastAction(elapsedOut, input.narrationMs);
    await page.waitForTimeout(hold + 200); // small margin; trimmed below
    const video = page.video();
    await context.close();
    if (!video) throw new Error("Playwright produced no video");
    await fs.copyFile(await video.path(), rawVideoPath);
  } finally {
    await browser?.close().catch(() => {});
    await fs.rm(tmpVideoDir, { recursive: true, force: true }).catch(() => {});
  }

  const syncMarkerMs = await detectSyncMarker(rawVideoPath);
  // Scene length rule: narration + tail, unless the actions themselves run longer.
  const targetMs = sceneDurationMs(input.narrationMs, Math.round(mapRawToOutput(actionsEndRaw, spans)));
  const videoPath = path.join(outDir, "recording.mp4");
  const durationMs = await trimAndRetime(rawVideoPath, videoPath, syncMarkerMs, spans, targetMs);

  const clickLog: ClickLog = {
    sceneId: script.sceneId,
    syncMarkerMs,
    durationMs,
    events: rawEvents.map((e) => {
      const { tRaw, typingEndRaw, moveStartRaw, ...rest } = e;
      const out: ClickEvent = { ...rest, tMs: Math.round(mapRawToOutput(tRaw, spans)) };
      if (typingEndRaw !== undefined) out.typingEndMs = Math.round(mapRawToOutput(typingEndRaw, spans));
      if (moveStartRaw !== undefined) out.moveStartMs = Math.max(0, Math.round(mapRawToOutput(moveStartRaw, spans)));
      return out;
    }),
    speedSegments: outputSegments(spans),
    deviceScaleFactor: input.deviceScaleFactor ?? 1,
    cursorStart,
  };
  const clickLogPath = path.join(outDir, "clicks.json");
  await fs.writeFile(clickLogPath, JSON.stringify(clickLog, null, 2));
  return { videoPath, rawVideoPath, clickLogPath, clickLog };
}

// Resolves once no DOM mutation happened for quietMs (or after maxMs).
// Moves the mouse to a point over the page background (no link, button, input or
// title tooltip), so hover effects end. The drawn cursor does not move.
export async function parkMouse(page: Page): Promise<void> {
  const point = await page.evaluate(`(() => {
    const w = innerWidth, h = innerHeight;
    const candidates = [[w - 3, h - 3], [3, h - 3], [w - 3, Math.round(h / 2)], [3, Math.round(h / 2)], [Math.round(w / 2), h - 3], [w - 3, 3]];
    const reacts = (el) => { for (let e = el; e; e = e.parentElement) { if (e.matches("a,button,input,textarea,select,label,[title],[role=button],[role=link],[role=tooltip],[tabindex]")) return true; if (getComputedStyle(e).cursor === "pointer") return true; } return false; };
    for (const [x, y] of candidates) { const el = document.elementFromPoint(x, y); if (!el || !reacts(el)) return { x, y }; }
    return { x: w - 3, y: h - 3 };
  })()`) as { x: number; y: number };
  await page.mouse.move(point.x, point.y, { steps: 1 });
  await page.waitForTimeout(250);
}

export async function waitForDomQuiet(page: Page, quietMs: number, maxMs: number): Promise<void> {
  // Passed as a string: tsx/esbuild helpers (e.g. __name) do not exist in the page.
  await page.evaluate(`new Promise((resolve) => {
    let timer = null, cap = null, obs = null;
    const done = () => { obs.disconnect(); clearTimeout(timer); clearTimeout(cap); resolve(); };
    obs = new MutationObserver((records) => {
      // Ignore DemoPilot's own overlay (cursor moves, click pulses).
      if (records.every((r) => r.target && r.target.id === "__dp_cursor")) return;
      clearTimeout(timer);
      timer = setTimeout(done, ${quietMs});
    });
    obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    timer = setTimeout(done, ${quietMs});
    cap = setTimeout(done, ${maxMs});
  })`);
}

// Resolves once `count` consecutive screenshots are identical (or after maxMs).
export async function waitForVisualQuiet(page: Page, count: number, intervalMs: number, maxMs: number): Promise<void> {
  const deadline = Date.now() + maxMs;
  let prev: Buffer | null = null;
  let same = 0;
  while (Date.now() < deadline) {
    const shot = await page.screenshot({ type: "jpeg", quality: 40, animations: "allow" });
    same = prev && shot.equals(prev) ? same + 1 : 0;
    if (same >= count - 1) return;
    prev = shot;
    await page.waitForTimeout(intervalMs);
  }
}

const rect = (b: { x: number; y: number; width: number; height: number }) => ({
  x: Math.round(b.x),
  y: Math.round(b.y),
  w: Math.round(b.width),
  h: Math.round(b.height),
});

async function locateBox(page: Page, target: string) {
  const found = await waitForTarget(page, target, { timeoutMs: 30000 });
  if (!found) throw new Error(`target not found: ${target}`);
  await found.locator.scrollIntoViewIfNeeded().catch(() => {});
  const box = await stableBox(found.locator);
  return { box, matchedBy: found.matchedBy, locator: found.locator };
}

type Box = { x: number; y: number; width: number; height: number };

// Waits until the element's box stops moving (layout settles after streaming
// replies or late images), so the cursor heads for where the element will be.
async function stableBox(locator: Locator, timeoutMs = 4000): Promise<Box> {
  const deadline = Date.now() + timeoutMs;
  let prev = await locator.boundingBox();
  for (;;) {
    await new Promise((r) => setTimeout(r, 120));
    const cur = await locator.boundingBox();
    if (!cur) throw new Error("target has no box");
    if (prev && sameBox(prev, cur)) return cur;
    if (Date.now() > deadline) return cur;
    prev = cur;
  }
}

const sameBox = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2 && Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;

// Glides to the element's center; if the element moved meanwhile, follows it.
async function glideTo(page: Page, cursor: { x: number; y: number }, locator: Locator, box: Box): Promise<Box> {
  for (let i = 0; i < 3; i++) {
    await glide(page, cursor, box.x + box.width / 2, box.y + box.height / 2);
    const now = await locator.boundingBox();
    if (!now || sameBox(now, box)) return box;
    box = await stableBox(locator);
  }
  return box;
}

// Moves the mouse along an eased path so the drawn cursor visibly travels.
async function glide(page: Page, cursor: { x: number; y: number }, x: number, y: number) {
  const dist = Math.hypot(x - cursor.x, y - cursor.y);
  const steps = Math.max(8, Math.min(30, Math.round(dist / 40)));
  const durationMs = Math.max(250, Math.min(700, dist * 0.6));
  const sx = cursor.x;
  const sy = cursor.y;
  for (let i = 1; i <= steps; i++) {
    const p = i / steps;
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    await page.mouse.move(sx + (x - sx) * e, sy + (y - sy) * e);
    await page.waitForTimeout(durationMs / steps);
  }
  cursor.x = x;
  cursor.y = y;
  await page.waitForTimeout(120);
}

// Finds the sync marker in the raw recording and returns the time (ms) of the
// first frame after it — the zero point of the trimmed video and click log.
export async function detectSyncMarker(videoPath: string, scanSeconds = 20): Promise<number> {
  const { frames, times } = await sampleFrames(videoPath, scanSeconds);
  const flags = frames.map(([r, g, b]) =>
    Math.abs(r - SYNC_COLOR.r) < 40 && Math.abs(g - SYNC_COLOR.g) < 40 && Math.abs(b - SYNC_COLOR.b) < 40,
  );
  const idx = firstFrameAfterMarker(flags);
  if (idx < 0) throw new Error(`sync marker not found in ${videoPath}`);
  return Math.round(times[idx] * 1000);
}

// Average color of each frame (downscaled), with presentation timestamps.
async function sampleFrames(videoPath: string, scanSeconds: number): Promise<{ frames: number[][]; times: number[] }> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", [
      "-v", "info", "-t", String(scanSeconds), "-i", videoPath,
      "-vf", "scale=8:8:flags=area,showinfo", "-fps_mode", "passthrough",
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]);
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg frame scan failed: ${err.slice(-1500)}`));
      const buf = Buffer.concat(out);
      const times = [...err.matchAll(/pts_time:([\d.]+)/g)].map((m) => parseFloat(m[1]));
      const per = 8 * 8 * 3;
      const frames: number[][] = [];
      for (let i = 0; i + per <= buf.length; i += per) {
        let r = 0, g = 0, b = 0;
        for (let j = i; j < i + per; j += 3) {
          r += buf[j];
          g += buf[j + 1];
          b += buf[j + 2];
        }
        frames.push([r / 64, g / 64, b / 64]);
      }
      const n = Math.min(frames.length, times.length);
      resolve({ frames: frames.slice(0, n), times: times.slice(0, n) });
    });
  });
}

// Trims at the sync marker, fast-forwards long waits, pads to targetMs by
// holding the last frame, and transcodes to constant-frame-rate H.264.
async function trimAndRetime(src: string, dst: string, syncMs: number, spans: RawSpan[], targetMs: number): Promise<number> {
  const pieces: { a: number; b: number | null; speed: number }[] = [];
  let cur = 0;
  for (const s of spans) {
    if (s.startMs > cur) pieces.push({ a: cur, b: s.startMs, speed: 1 });
    pieces.push({ a: s.startMs, b: s.endMs, speed: s.speed });
    cur = s.endMs;
  }
  pieces.push({ a: cur, b: null, speed: 1 });

  const sec = (ms: number) => ((syncMs + ms) / 1000).toFixed(3);
  const parts: string[] = [];
  const split = pieces.length > 1 ? `[0:v]split=${pieces.length}${pieces.map((_, i) => `[s${i}]`).join("")};` : "";
  pieces.forEach((p, i) => {
    const inLabel = pieces.length > 1 ? `[s${i}]` : "[0:v]";
    const end = p.b === null ? "" : `:end=${sec(p.b)}`;
    const pts = p.speed === 1 ? "PTS-STARTPTS" : `(PTS-STARTPTS)/${p.speed.toFixed(4)}`;
    parts.push(`${inLabel}trim=start=${sec(p.a)}${end},setpts=${pts}[p${i}]`);
  });
  const concat = pieces.length > 1 ? `${pieces.map((_, i) => `[p${i}]`).join("")}concat=n=${pieces.length}:v=1:a=0[cat];` : "";
  const catLabel = pieces.length > 1 ? "[cat]" : "[p0]";
  const filter =
    split + parts.join(";") + ";" + concat +
    `${catLabel}fps=${OUTPUT_FPS}:round=down,tpad=stop_mode=clone:stop_duration=30,trim=end=${(targetMs / 1000).toFixed(3)},setpts=PTS-STARTPTS[v]`;
  await runOk("ffmpeg", [
    "-y", "-v", "error", "-i", src, "-filter_complex", filter, "-map", "[v]", "-r", String(OUTPUT_FPS), "-fps_mode", "cfr",
    "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", dst,
  ]);
  return (await probeVideo(dst)).durationMs;
}
