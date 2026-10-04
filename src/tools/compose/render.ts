// Container-side renderer: bundles the Remotion project and renders one job.
// Invoked by renderInContainer(); usage: tsx render.ts <job.json>
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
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
  const inputProps = job.props as unknown as Record<string, unknown>;
  const composition = await selectComposition({ serveUrl, id: "DemoVideo", inputProps });
  const draft = job.quality === "draft";
  await renderMedia({
    serveUrl,
    composition,
    codec: "h264",
    outputLocation: job.outPath,
    inputProps,
    scale: draft ? 0.5 : 1,
    crf: draft ? 28 : 16,
    jpegQuality: draft ? 70 : 95,
    imageFormat: "jpeg",
    audioCodec: "aac",
    concurrency: 12,
    logLevel: "warn",
  });
  await fs.rm(bundleDir, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e?.stack ?? String(e));
  process.exit(1);
});
