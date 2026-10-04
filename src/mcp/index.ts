// In-process MCP servers that expose DemoPilot's tools to agents
// (DESIGN.md §6). Tools return file paths and small JSON, never large content.
import fs from "node:fs/promises";
import path from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { run } from "../util/proc.js";
import { BrowserSession } from "../tools/browser/session.js";
import { rehearseActionScript } from "../tools/rehearse/index.js";
import {
  findFreePort,
  httpCheck,
  readLog,
  runCommand,
  startBackground,
  stopBackground,
  type ShellContext,
} from "../tools/shell/index.js";

type ToolText = { content: { type: "text"; text: string }[]; isError?: boolean };
const ok = (data: unknown): ToolText => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (msg: string): ToolText => ({ content: [{ type: "text", text: msg }], isError: true });
const guarded = async (fn: () => Promise<unknown>): Promise<ToolText> => {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
};

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif", ".ico"]);
const SKIP = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", ".next", "__pycache__", "site-packages"]);

async function listImages(root: string, limit = 300) {
  const out: { path: string; bytes: number; width?: number; height?: number }[] = [];
  async function walk(rel: string, depth: number) {
    if (out.length >= limit || depth > 8) return;
    for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith(".")) await walk(path.join(rel, e.name), depth + 1);
      } else if (IMAGE_EXT.has(path.extname(e.name).toLowerCase())) {
        const p = path.join(rel, e.name);
        const st = await fs.stat(path.join(root, p));
        out.push({ path: p, bytes: st.size });
      }
    }
  }
  await walk("", 0);
  for (const img of out) {
    if (img.path.endsWith(".svg")) {
      const head = (await fs.readFile(path.join(root, img.path), "utf8")).slice(0, 2000);
      const vb = head.match(/viewBox="[\d.\s-]*?([\d.]+)\s+([\d.]+)"/);
      if (vb) Object.assign(img, { width: Math.round(+vb[1]), height: Math.round(+vb[2]) });
      continue;
    }
    const r = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", path.join(root, img.path)]);
    const [w, h] = r.stdout.trim().split(",").map(Number);
    if (w && h) Object.assign(img, { width: w, height: h });
  }
  return out;
}

// #rgb, #rrggbb and rgb()/rgba() colors, normalized to lowercase #rrggbb.
export function extractColors(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)) {
    const h = m[1].toLowerCase();
    out.push("#" + (h.length === 3 ? h.split("").map((c) => c + c).join("") : h));
  }
  for (const m of text.matchAll(/rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/g)) {
    out.push("#" + [m[1], m[2], m[3]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join(""));
  }
  return out;
}

// Analyst: read-only helpers on top of the built-in Read/Glob/Grep.
export function projectServer(projectDir: string) {
  return createSdkMcpServer({
    name: "project",
    version: "0.2.0",
    tools: [
      tool("list_images", "List image files in the project (path, size, pixel dimensions). Skips node_modules, .git and build folders.", {}, () =>
        guarded(() => listImages(projectDir)),
      ),
      tool("env_names", "Names of the variables set in the project's .env file and whether each has a non-empty value. Values are never returned.", {}, () =>
        guarded(async () => {
          const text = await fs.readFile(path.join(projectDir, ".env"), "utf8").catch(() => null);
          if (text === null) return { exists: false, variables: [] };
          const variables = text
            .split("\n")
            .map((l) => l.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/))
            .filter((m): m is RegExpMatchArray => !!m)
            .map((m) => ({ name: m[1], hasValue: m[2].trim().replace(/^["']|["']$/g, "").length > 0 }));
          return { exists: true, variables };
        }),
      ),
      tool(
        "extract_colors",
        "Most frequent colors (#rrggbb) in the given project files (CSS, SCSS, SVG, TS/JS theme files, HTML). Paths are relative to the project folder.",
        { paths: z.array(z.string()).min(1).max(20) },
        (a) =>
          guarded(async () => {
            const counts = new Map<string, number>();
            const perFile: Record<string, string[]> = {};
            for (const rel of a.paths) {
              const abs = path.resolve(projectDir, rel);
              if (!abs.startsWith(path.resolve(projectDir) + path.sep)) throw new Error(`${rel} is outside the project`);
              if (/\.env/.test(path.basename(abs))) throw new Error("secret files are not allowed");
              const text = await fs.readFile(abs, "utf8").catch(() => "");
              const found = extractColors(text);
              perFile[rel] = [...new Set(found)].slice(0, 12);
              for (const c of found) counts.set(c, (counts.get(c) ?? 0) + 1);
            }
            const top = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 20).map(([color, count]) => ({ color, count }));
            return { top, perFile };
          }),
      ),
      tool("git_summary", "Recent commits, top-level layout and file counts of the project.", {}, () =>
        guarded(async () => {
          const log = await run("git", ["-C", projectDir, "log", "--oneline", "-15"]);
          const files = await run("git", ["-C", projectDir, "ls-files"]);
          const counts: Record<string, number> = {};
          for (const f of files.stdout.split("\n").filter(Boolean)) {
            const top = f.includes("/") ? f.split("/")[0] + "/" : "(root files)";
            counts[top] = (counts[top] ?? 0) + 1;
          }
          return { recentCommits: log.stdout.trim().split("\n"), trackedFiles: files.stdout.split("\n").filter(Boolean).length, filesByTopLevel: counts };
        }),
      ),
    ],
  });
}

// Browser tools, shared by Deployer, Director and Operator.
export function browserTools(session: BrowserSession, opts: { allowSaveLogin?: string } = {}) {
  const tools = [
    tool("browser_open", "Open a local URL (localhost / 127.0.0.1 only). Returns a screenshot path (view it with Read) and the accessibility tree.", { url: z.string() }, (a) =>
      guarded(() => session.open(a.url)),
    ),
    tool("browser_snapshot", "Screenshot and accessibility tree of the current page.", {}, () => guarded(() => session.snapshot())),
    tool(
      "browser_click",
      "Click an element by the name visible on screen (button text, link text, label, placeholder or plain text). Use /regex/ for patterns, css:<selector> only when an element has no visible name.",
      { target: z.string() },
      (a) => guarded(() => session.click(a.target)),
    ),
    tool(
      "browser_type",
      "Click a text field by its visible name and type text. Set pressEnter to submit.",
      { target: z.string(), text: z.string(), pressEnter: z.boolean().optional() },
      (a) => guarded(() => session.type(a.target, a.text, a.pressEnter ?? false)),
    ),
    tool("browser_press", "Press a keyboard key, e.g. Enter, Escape, Tab.", { key: z.string() }, (a) => guarded(() => session.press(a.key))),
    tool(
      "browser_wait",
      "Wait until an element (by visible name) is visible or hidden. Returns how long it took — use this to measure slow responses.",
      { target: z.string(), state: z.enum(["visible", "hidden"]).optional(), timeoutMs: z.number().int().positive().max(300000).optional() },
      (a) => guarded(() => session.wait(a.target, a.state ?? "visible", a.timeoutMs ?? 60000)),
    ),
    tool("browser_scroll", "Scroll the page up or down.", { direction: z.enum(["up", "down"]), pixels: z.number().int().positive().optional() }, (a) =>
      guarded(() => session.scroll(a.direction, a.pixels)),
    ),
  ];
  if (opts.allowSaveLogin) {
    const target = opts.allowSaveLogin;
    tools.push(
      tool("browser_save_login", "Save the current browser login state (cookies, local storage) so later rehearsal and recording reuse it.", {}, () =>
        guarded(() => session.saveLogin(target)),
      ),
    );
  }
  return tools;
}

export function browserServer(session: BrowserSession, opts: { allowSaveLogin?: string } = {}) {
  return createSdkMcpServer({ name: "browser", version: "0.2.0", tools: browserTools(session, opts) });
}

// Deployer: shell, process control, and a DemoPilot-owned workspace for files.
export function shellServer(ctx: ShellContext) {
  return createSdkMcpServer({
    name: "shell",
    version: "0.2.0",
    tools: [
      tool(
        "run_command",
        "Run a shell command (bash) and wait for it. Default working directory is the project folder. The project folder is read-only: never write files there. Output is masked for secrets.",
        { command: z.string(), cwd: z.string().optional(), timeoutS: z.number().int().positive().max(1800).optional() },
        (a) =>
          guarded(async () => {
            const r = await runCommand(ctx, a.command, a.cwd, a.timeoutS ?? 300);
            if (r.blocked) throw new Error(`Blocked by DemoPilot: ${r.blocked}`);
            return r;
          }),
      ),
      tool(
        "start_background",
        "Start a long-running command (e.g. a dev server) in the background. Its output goes to a log file in the DemoPilot workspace.",
        { name: z.string(), command: z.string(), cwd: z.string().optional() },
        (a) =>
          guarded(async () => {
            const r = await startBackground(ctx, a.name, a.command, a.cwd);
            if (!r.started) throw new Error(`Blocked by DemoPilot: ${r.blocked}`);
            return r;
          }),
      ),
      tool("read_log", "Read the tail of a background process's log (masked for secrets).", { name: z.string() }, (a) => guarded(() => readLog(ctx, a.name))),
      tool("stop_background", "Stop a background process started with start_background.", { name: z.string() }, (a) =>
        guarded(async () => stopBackground(a.name)),
      ),
      tool("http_check", "Request a URL and report status code and page title.", { url: z.string() }, (a) => guarded(() => httpCheck(a.url))),
      tool("find_free_port", "Find a free TCP port on 127.0.0.1, starting at the given port.", { start: z.number().int().optional() }, (a) =>
        guarded(async () => ({ port: await findFreePort(a.start ?? 18800, (a.start ?? 18800) + 200) })),
      ),
      tool(
        "write_workspace_file",
        "Write a file inside the DemoPilot deployment workspace (for example a docker compose override or an env file for the demo). Returns the absolute path.",
        { relativePath: z.string(), content: z.string() },
        (a) =>
          guarded(async () => {
            const abs = path.resolve(ctx.workDir, a.relativePath);
            if (!abs.startsWith(path.resolve(ctx.workDir) + path.sep)) throw new Error("path must stay inside the workspace");
            await fs.mkdir(path.dirname(abs), { recursive: true });
            await fs.writeFile(abs, a.content);
            return { path: abs };
          }),
      ),
    ],
  });
}

// Operator: rehearsal of whole action scripts, plus the browser for exploring.
export function rehearseServer(outRoot: string, storageStatePath?: string) {
  let n = 0;
  return createSdkMcpServer({
    name: "rehearse",
    version: "0.2.0",
    tools: [
      tool(
        "rehearse_action_script",
        "Run a complete ActionScript (JSON object) in a fresh browser without recording. Returns per-step results, which locator strategy matched, a screenshot after each step, and the projected on-screen duration after fast-forwarding long waits.",
        { script: z.record(z.string(), z.unknown()) },
        (a) =>
          guarded(async () => {
            const dir = path.join(outRoot, `rehearsal-${String(++n).padStart(2, "0")}`);
            return rehearseActionScript(a.script, dir, storageStatePath);
          }),
      ),
    ],
  });
}

// Motion Designer: renders preview frames of a proposed style and motion specs.
export function motionServer(preview: (style: unknown, motions: unknown) => Promise<unknown>) {
  return createSdkMcpServer({
    name: "motion",
    version: "0.3.0",
    tools: [
      tool(
        "preview",
        "Render still frames of title, transition and image scenes (and screen scenes once recordings exist) with the given visual style and motion specs. Returns PNG paths — view them with Read — or validation errors.",
        { style: z.record(z.string(), z.unknown()), motions: z.record(z.string(), z.unknown()) },
        (a) => guarded(() => preview(a.style, a.motions)),
      ),
    ],
  });
}

// Reviewer: extra frames and contact sheets from the videos under review.
export function reviewServer(videos: Record<string, string>, outDir: string) {
  return createSdkMcpServer({
    name: "review",
    version: "0.3.0",
    tools: [
      tool(
        "extract_frames",
        `Extract frames (PNG) from one of the videos under review at the given times in seconds. Videos: ${Object.keys(videos).join(", ")}.`,
        { video: z.string(), timesS: z.array(z.number().nonnegative()).min(1).max(12) },
        (a) =>
          guarded(async () => {
            const v = videos[a.video];
            if (!v) throw new Error(`unknown video ${a.video}; use one of ${Object.keys(videos).join(", ")}`);
            const { extractFrames } = await import("../tools/review/frames.js");
            return { frames: await extractFrames(v, a.timesS.map((t) => t * 1000), outDir, a.video.replace(/[^a-z0-9]+/gi, "_")) };
          }),
      ),
    ],
  });
}
