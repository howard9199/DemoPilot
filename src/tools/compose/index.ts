// Composes the final video with Remotion: recordings, narration and subtitles on
// one timeline (DESIGN.md §6 "Video compose"). ffmpeg is only used for transcoding
// inside the recorder.
import fs from "node:fs/promises";
import path from "node:path";
import { run } from "../../util/proc.js";
import type { Storyboard } from "../../schemas/index.js";
import { REPO_ROOT } from "../../util/env.js";
import type { ComposeCue, DemoVideoProps } from "../../remotion/types.js";

export const FPS = 30;

export type SceneAssets = {
  sceneId: string;
  videoPath: string | null; // absolute, must be inside publicDir
  audioPath: string | null;
  durationMs: number;
  speedSegments: { startMs: number; endMs: number; speed: number }[];
};

export type ComposeInput = {
  storyboard: Storyboard;
  assets: SceneAssets[];
  cuesPath: string; // subtitles JSON written by buildSubtitles
  publicDir: string; // run directory; all asset paths must be inside it
  quality: "draft" | "final";
  outPath: string;
};

export const RENDER_IMAGE = "demopilot-render:2";

export type RenderItem = {
  compositionId: "DemoVideo" | "SceneClip" | "Assembly";
  props: unknown;
  outPath: string;
  quality: "draft" | "final";
  still?: { frame: number }; // render one PNG frame instead of a video
  muted?: boolean;
};

export type RenderJob = { publicDir: string; renders: RenderItem[] };

// Runs src/tools/compose/render.ts inside the render image. The repo and the
// given directories are mounted at their host paths, and the container runs as
// the host user so outputs keep normal ownership.
export async function renderInContainer(jobPath: string, extraDirs: string[]): Promise<void> {
  const mounts = new Set([REPO_ROOT, path.dirname(jobPath), ...extraDirs].map((d) => path.resolve(d)));
  const args = ["run", "--rm", "--init", "--shm-size=2g", "-u", `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`];
  for (const m of mounts) {
    if ([...mounts].some((o) => o !== m && m.startsWith(o + path.sep))) continue;
    args.push("-v", `${m}:${m}`);
  }
  args.push("-w", REPO_ROOT, RENDER_IMAGE, "node_modules/.bin/tsx", "src/tools/compose/render.ts", jobPath);
  const r = await run("docker", args);
  if (r.code !== 0) throw new Error(`render failed (${r.code}):\n${(r.stderr || r.stdout).slice(-3000)}`);
}

// Scene start times on the output timeline, in frames and ms.
export function layoutScenes(storyboard: Storyboard, assets: SceneAssets[]) {
  const byId = new Map(assets.map((a) => [a.sceneId, a]));
  let frame = 0;
  return [...storyboard.scenes]
    .sort((a, b) => a.order - b.order)
    .map((s) => {
      const a = byId.get(s.id);
      if (!a) throw new Error(`no assets for scene ${s.id}`);
      const durationInFrames = Math.ceil((a.durationMs / 1000) * FPS);
      const item = { scene: s, assets: a, startFrame: frame, startMs: Math.round((frame / FPS) * 1000), durationInFrames };
      frame += durationInFrames;
      return item;
    });
}

export async function composeVideo(input: ComposeInput): Promise<{ videoPath: string; durationMs: number }> {
  const layout = layoutScenes(input.storyboard, input.assets);
  const cues = JSON.parse(await fs.readFile(input.cuesPath, "utf8")) as ComposeCue[];
  const rel = (p: string | null) => {
    if (!p) return null;
    const r = path.relative(input.publicDir, p);
    if (r.startsWith("..")) throw new Error(`asset ${p} is outside ${input.publicDir}`);
    return r.split(path.sep).join("/");
  };
  const props: DemoVideoProps = {
    fps: FPS,
    width: input.storyboard.resolution.width,
    height: input.storyboard.resolution.height,
    scenes: layout.map((l) => ({
      id: l.scene.id,
      startFrame: l.startFrame,
      durationInFrames: l.durationInFrames,
      videoSrc: rel(l.assets.videoPath),
      audioSrc: rel(l.assets.audioPath),
      speedSegments: l.assets.speedSegments,
    })),
    cues,
  };

  await fs.mkdir(path.dirname(input.outPath), { recursive: true });
  const job: RenderJob = {
    publicDir: input.publicDir,
    renders: [{ compositionId: "DemoVideo", props, quality: input.quality, outPath: input.outPath }],
  };
  const jobPath = input.outPath + ".job.json";
  await fs.writeFile(jobPath, JSON.stringify(job, null, 2));
  await renderInContainer(jobPath, [input.publicDir, path.dirname(input.outPath)]);
  const total = layout.reduce((a, l) => a + l.durationInFrames, 0);
  return { videoPath: input.outPath, durationMs: Math.round((total / FPS) * 1000) };
}
