// Container-side renderer: bundles the Remotion project once and renders every
// item of a job (videos or stills). Invoked by renderInContainer();
// usage: tsx render.ts <job.json>
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import type { RenderJob } from "./index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

async function main() {
  const job = JSON.parse(await fs.readFile(process.argv[2], "utf8")) as RenderJob;
  const bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), "dp-bundle-"));
  const serveUrl = await bundle({
    entryPoint: path.join(root, "src", "remotion", "index.ts"),
    publicDir: job.publicDir,
    // Outside publicDir, otherwise the bundler copies the bundle into itself.
    outDir: bundleDir,
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { ".js": [".tsx", ".ts", ".js"] } },
    }),
  });
  for (const item of job.renders) {
    const inputProps = item.props as Record<string, unknown>;
    const composition = await selectComposition({ serveUrl, id: item.compositionId, inputProps });
    await fs.mkdir(path.dirname(item.outPath), { recursive: true });
    if (item.still) {
      await renderStill({ serveUrl, composition, output: item.outPath, inputProps, frame: Math.min(item.still.frame, composition.durationInFrames - 1), imageFormat: "png" });
      continue;
    }
    const draft = item.quality === "draft";
    await renderMedia({
      serveUrl,
      composition,
      codec: "h264",
      outputLocation: item.outPath,
      inputProps,
      scale: draft ? 0.5 : 1,
      crf: draft ? 28 : 16,
      jpegQuality: draft ? 70 : 95,
      imageFormat: "jpeg",
      audioCodec: "aac",
      muted: item.muted ?? false,
      concurrency: 12,
      logLevel: "warn",
    });
  }
  await fs.rm(bundleDir, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e?.stack ?? String(e));
  process.exit(1);
});
