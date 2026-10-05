// Environment checks before a run (DESIGN.md §8 "Environment incomplete").
// Every failed item carries a platform-specific fix.
import { agentModels } from "../../agents/runAgent.js";
import { chromium } from "playwright";
import { loadEnv } from "../../util/env.js";
import { run } from "../../util/proc.js";
import { RENDER_IMAGE } from "../compose/index.js";

export type PreflightItem = { name: string; pass: boolean; detail?: string; fix?: string };

const isMac = process.platform === "darwin";

async function has(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await run(cmd, args);
    return { ok: r.code === 0, out: (r.stdout || r.stderr).trim().split("\n")[0] ?? "" };
  } catch {
    return { ok: false, out: "" };
  }
}

export async function preflight(opts: { urls?: string[]; requireAnthropic?: boolean } = {}): Promise<{ pass: boolean; items: PreflightItem[] }> {
  loadEnv();
  const items: PreflightItem[] = [];

  const major = Number(process.versions.node.split(".")[0]);
  items.push({
    name: "node>=20",
    pass: major >= 20,
    detail: process.versions.node,
    fix: isMac ? "brew install node@20" : "Install Node 20+ (e.g. via nvm: nvm install 20)",
  });

  for (const bin of ["ffmpeg", "ffprobe"]) {
    const r = await has(bin, ["-version"]);
    items.push({
      name: bin,
      pass: r.ok,
      detail: r.out,
      fix: isMac ? "brew install ffmpeg" : "sudo apt-get install ffmpeg (or a static build from johnvansickle.com/ffmpeg)",
    });
  }

  let browserOk = false;
  let browserDetail = "";
  try {
    const b = await chromium.launch({ headless: true });
    browserDetail = b.version();
    await b.close();
    browserOk = true;
  } catch (e) {
    browserDetail = String(e).split("\n")[0];
  }
  items.push({ name: "chromium (playwright)", pass: browserOk, detail: browserDetail, fix: "pnpm exec playwright install chromium" });

  const docker = await has("docker", ["version", "--format", "{{.Server.Version}}"]);
  items.push({
    name: "docker",
    pass: docker.ok,
    detail: docker.out,
    fix: isMac ? "Install Docker Desktop and start it" : "Install Docker Engine and add your user to the docker group",
  });
  const img = await has("docker", ["image", "inspect", RENDER_IMAGE, "--format", "{{.Id}}"]);
  items.push({
    name: `render image ${RENDER_IMAGE}`,
    pass: img.ok,
    detail: img.ok ? img.out.slice(0, 19) : "missing",
    fix: `docker build -t ${RENDER_IMAGE} -f docker/render.Dockerfile docker`,
  });

  // The model keys of the providers the agents use (see src/agents/runAgent.ts).
  const providers = new Set(Object.values(agentModels()).map((m) => m.split(":")[0]));
  const keys = [
    "FISH_SPEECH_API_KEY",
    ...(opts.requireAnthropic !== false && providers.has("claude") ? ["ANTHROPIC_API_KEY"] : []),
    ...(opts.requireAnthropic !== false && providers.has("openai") ? ["OPENAI_API_KEY"] : []),
  ];
  for (const k of keys) {
    const v = process.env[k];
    items.push({ name: `env ${k}`, pass: !!v && v.trim().length > 0, fix: `Add ${k}=... to the .env file in the DemoPilot repo root` });
  }

  for (const url of opts.urls ?? []) {
    let ok = false;
    let detail = "";
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      ok = r.status < 500;
      detail = `HTTP ${r.status}`;
    } catch (e) {
      detail = String(e);
    }
    items.push({ name: `reachable ${url}`, pass: ok, detail, fix: "Start the target app and check the URL in the fixture's action scripts" });
  }

  return { pass: items.every((i) => i.pass), items };
}
