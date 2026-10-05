// M3 rendering: every scene becomes its own clip, cached by a hash of its spec
// (DESIGN.md §5 "Render cache"); the clips are then assembled with narration
// and subtitles. Previews (stills) let the Motion Designer and Reviewer look at
// a frame cheaply.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ClickLog, MotionSpec, Scene, VisualStyle } from "../../schemas/index.js";
import { REPO_ROOT } from "../../util/env.js";
import { cameraKeyframes, cursorPath } from "../camera/index.js";
import type { AssemblyProps, ClipStyle, ComposeCue, SceneClipProps } from "../../remotion/types.js";
import { FPS, renderInContainer, type RenderItem, type RenderJob } from "./index.js";

export const CACHE_DIR = path.join(REPO_ROOT, ".demopilot", "cache", "scenes");
const VIEW = { w: 1920, h: 1080 };

export type Quality = "draft" | "final";

export type SceneInput = {
  scene: Scene;
  motion: MotionSpec;
  durationMs: number; // final scene length on the timeline
  // screen scenes
  recordingPath?: string; // absolute
  clickLog?: ClickLog;
  // title / image scenes: absolute paths of referenced images, by asset id
  images?: Record<string, string>;
};

export function clipStyle(s: VisualStyle): ClipStyle {
  return { palette: s.palette, fonts: s.fonts, background: s.background, window: s.window, motion: s.motion, titleLayout: s.titleLayout };
}

const sha = async (file: string) => crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex");

// Files referenced by a clip are hard-linked (or copied) into the render's
// public dir under a content-addressed name, so props stay stable across runs.
async function publish(publicDir: string, file: string): Promise<{ rel: string; hash: string }> {
  const hash = await sha(file);
  const rel = `media/${hash.slice(0, 20)}${path.extname(file).toLowerCase()}`;
  const dst = path.join(publicDir, rel);
  if (!(await exists(dst))) {
    await fs.mkdir(path.dirname(dst), { recursive: true });
    // Hard-link only DemoPilot's own files; anything else (e.g. a logo from the
    // user's project) is copied, so the project's files are never linked to.
    const own = path.resolve(file).startsWith(path.join(REPO_ROOT, ".demopilot") + path.sep);
    if (own) await fs.link(file, dst).catch(() => fs.copyFile(file, dst));
    else await fs.copyFile(file, dst);
  }
  return { rel, hash };
}
const exists = (p: string) => fs.stat(p).then(() => true, () => false);

// Builds the SceneClip props and the cache key for one scene.
export async function sceneClipSpec(input: SceneInput, style: VisualStyle, publicDir: string): Promise<{ props: SceneClipProps; hash: string }> {
  const durationInFrames = Math.ceil((input.durationMs / 1000) * FPS);
  const base = { fps: FPS, width: VIEW.w, height: VIEW.h, durationInFrames, style: clipStyle(style) };
  const m = input.motion;
  const fileHashes: string[] = [];
  let scene: SceneClipProps["scene"];
  if (m.template === "screen") {
    if (!input.recordingPath || !input.clickLog) throw new Error(`scene ${input.scene.id}: screen scene needs a recording and click log`);
    const rec = await publish(publicDir, input.recordingPath);
    fileHashes.push(rec.hash);
    const log = input.clickLog;
    const keyframes = cameraKeyframes(log.events, input.durationMs, VIEW, log.speedSegments);
    scene = {
      kind: "screen",
      videoSrc: rec.rel,
      viewport: VIEW,
      keyframes,
      cursor: cursorPath(log.events, log.cursorStart ?? { x: VIEW.w * 0.62, y: VIEW.h * 0.62 }),
      clicks: log.events.filter((e) => e.kind !== "hover").map((e) => ({ tMs: e.tMs, x: e.x, y: e.y })),
      speedSegments: log.speedSegments,
      superText: m.super,
    };
  } else if (m.template === "title") {
    let logoSrc: string | undefined;
    if (m.logo) {
      const f = input.images?.[m.logo];
      if (!f) throw new Error(`scene ${input.scene.id}: unknown logo asset ${m.logo}`);
      const pub = await publish(publicDir, f);
      fileHashes.push(pub.hash);
      logoSrc = pub.rel;
    }
    scene = { kind: "title", title: m.title?.trim() || undefined, subtitle: m.subtitle?.trim() || undefined, logoSrc };
    if (m.logoPlate && m.logoPlate !== "none") scene.logoPlate = m.logoPlate;
  } else if (m.template === "transition") {
    scene = { kind: "transition", text: m.text };
  } else {
    const f = input.images?.[m.image];
    if (!f) throw new Error(`scene ${input.scene.id}: unknown image asset ${m.image}`);
    const pub = await publish(publicDir, f);
    fileHashes.push(pub.hash);
    scene = { kind: "image", imageSrc: pub.rel, caption: m.caption };
  }
  const props: SceneClipProps = { ...base, scene };
  return { props, hash: specHash({ props, fileHashes }) };
}

// Stable hash of a JSON value (object keys sorted).
export function specHash(value: unknown): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v;
  return crypto.createHash("sha256").update(JSON.stringify(stable(value))).digest("hex").slice(0, 32);
}

export type ClipResult = { sceneId: string; clipPath: string; hash: string; cached: boolean };

// Renders scene clips, reusing cached ones. Clips land at scenes/<id>/clip-<quality>.mp4.
export async function renderSceneClips(
  inputs: SceneInput[],
  style: VisualStyle,
  quality: Quality,
  runDir: string,
): Promise<ClipResult[]> {
  const publicDir = path.join(runDir, "public");
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const results: ClipResult[] = [];
  const renders: RenderItem[] = [];
  const pending: { sceneId: string; hash: string; tmp: string }[] = [];
  for (const input of inputs) {
    const { props, hash } = await sceneClipSpec(input, style, publicDir);
    const key = `${hash}-${quality}`;
    const cached = path.join(CACHE_DIR, `${key}.mp4`);
    const clipPath = path.join(runDir, "scenes", input.scene.id, `clip-${quality}.mp4`);
    if (await exists(cached)) {
      await place(cached, clipPath);
      results.push({ sceneId: input.scene.id, clipPath, hash: key, cached: true });
      continue;
    }
    const tmp = path.join(runDir, "render-tmp", `${key}.mp4`);
    renders.push({ compositionId: "SceneClip", props, outPath: tmp, quality, muted: true });
    pending.push({ sceneId: input.scene.id, hash: key, tmp });
    results.push({ sceneId: input.scene.id, clipPath, hash: key, cached: false });
  }
  if (renders.length) {
    await runJob(runDir, publicDir, renders, `clips-${quality}`);
    for (const p of pending) {
      const cached = path.join(CACHE_DIR, `${p.hash}.mp4`);
      await fs.rename(p.tmp, cached).catch(async () => {
        await fs.copyFile(p.tmp, cached);
        await fs.rm(p.tmp, { force: true });
      });
      await place(cached, path.join(runDir, "scenes", p.sceneId, `clip-${quality}.mp4`));
    }
  }
  return results;
}

async function place(src: string, dst: string) {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.rm(dst, { force: true });
  await fs.link(src, dst).catch(() => fs.copyFile(src, dst));
}

// One preview frame of a scene (for the Motion Designer and the Reviewer).
export async function renderSceneStills(
  items: { input: SceneInput; frames: number[]; outPrefix: string }[],
  style: VisualStyle,
  runDir: string,
): Promise<string[]> {
  const publicDir = path.join(runDir, "public");
  const renders: RenderItem[] = [];
  const outs: string[] = [];
  for (const it of items) {
    const { props } = await sceneClipSpec(it.input, style, publicDir);
    for (const f of it.frames) {
      const out = `${it.outPrefix}-f${String(f).padStart(4, "0")}.png`;
      renders.push({ compositionId: "SceneClip", props, outPath: out, quality: "final", still: { frame: f } });
      outs.push(out);
    }
  }
  if (renders.length) await runJob(runDir, publicDir, renders, "stills");
  return outs;
}

export type AssemblyInput = { sceneId: string; clipPath: string; audioPath: string | null; durationMs: number };

export function assemblyLayout(items: AssemblyInput[]) {
  let frame = 0;
  return items.map((it) => {
    const durationInFrames = Math.ceil((it.durationMs / 1000) * FPS);
    const r = { ...it, startFrame: frame, startMs: Math.round((frame / FPS) * 1000), durationInFrames };
    frame += durationInFrames;
    return r;
  });
}

export async function assembleVideo(
  items: AssemblyInput[],
  cues: ComposeCue[],
  style: VisualStyle,
  quality: Quality,
  runDir: string,
  outPath: string,
): Promise<{ videoPath: string; durationMs: number }> {
  const publicDir = path.join(runDir, "public");
  const layout = assemblyLayout(items);
  const clips: AssemblyProps["clips"] = [];
  for (const l of layout) {
    const clip = await publish(publicDir, l.clipPath);
    const audio = l.audioPath ? await publish(publicDir, l.audioPath) : null;
    clips.push({ id: l.sceneId, clipSrc: clip.rel, audioSrc: audio?.rel ?? null, startFrame: l.startFrame, durationInFrames: l.durationInFrames });
  }
  const props: AssemblyProps = { fps: FPS, width: VIEW.w, height: VIEW.h, style: clipStyle(style), clips, cues };
  await runJob(runDir, publicDir, [{ compositionId: "Assembly", props, outPath, quality }], `assembly-${quality}`);
  const total = layout.reduce((a, l) => a + l.durationInFrames, 0);
  return { videoPath: outPath, durationMs: Math.round((total / FPS) * 1000) };
}

async function runJob(runDir: string, publicDir: string, renders: RenderItem[], name: string) {
  const job: RenderJob = { publicDir, renders };
  const jobPath = path.join(runDir, "render-jobs", `${name}-${Date.now()}.json`);
  await fs.mkdir(path.dirname(jobPath), { recursive: true });
  await fs.writeFile(jobPath, JSON.stringify(job, null, 2));
  await renderInContainer(jobPath, [runDir, CACHE_DIR]);
}
