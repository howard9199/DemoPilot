// Read, Glob and Grep for agents that do not run inside Claude Code (OpenAI).
// Same names and parameters as Claude Code's tools, so prompts and skills work
// unchanged. Access is limited to the agent's working directory and its
// additional directories, and secret files are refused here (no hook exists).
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { tool, type ToolDef, type ToolText } from "../mcp/define.js";
import { isSecretPath, secretAccessReason } from "./secrets.js";

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", ".next", "__pycache__", "site-packages"]);
const MAX_LINES = 2000;
const MAX_RESULTS = 200;

// An image the model should see: returned next to the text of the tool result.
export type ImageResult = { image: { data: string; mediaType: string }; text: string };
export type LocalToolText = ToolText & { images?: ImageResult["image"][] };

const text = (t: string, isError = false): LocalToolText => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

export function inside(roots: string[], p: string): boolean {
  const abs = path.resolve(p);
  return roots.some((r) => abs === path.resolve(r) || abs.startsWith(path.resolve(r) + path.sep));
}

async function* walk(dir: string, depth = 0): AsyncGenerator<string> {
  if (depth > 20) return;
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(p, depth + 1);
    } else if (e.isFile()) yield p;
  }
}

// Minimal glob: **, * and ? (path segments), {a,b} alternatives.
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      re += "(?:" + glob.slice(i + 1, end).split(",").map((x) => x.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")).join("|") + ")";
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function localTools(builtin: string[], roots: string[], cwd: string): ToolDef[] {
  const resolve = (p: string | undefined) => path.resolve(cwd, p ?? ".");
  const denied = (p: string) => (inside(roots, p) ? null : `${p} is outside the directories this agent may read`);
  const tools: ToolDef[] = [];

  if (builtin.includes("Read")) {
    tools.push(
      tool(
        "Read",
        "Read a file by absolute path. Text files come back with line numbers (use offset and limit for long files); PNG, JPEG, WebP and GIF images are shown to you as images.",
        { file_path: z.string(), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).optional() },
        async (a) => {
          const p = resolve(a.file_path);
          const why = secretAccessReason("Read", { file_path: p }) ?? denied(p);
          if (why) return text(why, true);
          const type = IMAGE_TYPES[path.extname(p).toLowerCase()];
          const data = await fs.readFile(p).catch(() => null);
          if (!data) return text(`File not found: ${p}`, true);
          if (type) return { ...text(`Image ${p} (${data.length} bytes) is attached.`), images: [{ data: data.toString("base64"), mediaType: type }] } as LocalToolText;
          const lines = data.toString("utf8").split("\n");
          const from = (a.offset ?? 1) - 1;
          const shown = lines.slice(from, from + (a.limit ?? MAX_LINES));
          const more = lines.length > from + shown.length ? `\n… ${lines.length - from - shown.length} more lines (use offset/limit)` : "";
          return text(shown.map((l, i) => `${String(from + i + 1).padStart(6)}\t${l.slice(0, 2000)}`).join("\n") + more);
        },
      ),
    );
  }
  if (builtin.includes("Glob")) {
    tools.push(
      tool("Glob", "Find files by glob pattern (for example **/*.tsx), under path (default: the working directory). Skips node_modules, .git and build folders.", { pattern: z.string(), path: z.string().optional() }, async (a) => {
        const base = resolve(a.path);
        const why = denied(base);
        if (why) return text(why, true);
        const re = globToRegExp(a.pattern.replace(/^\.\//, ""));
        const out: string[] = [];
        for await (const f of walk(base)) {
          if (re.test(path.relative(base, f))) out.push(f);
          if (out.length >= MAX_RESULTS) break;
        }
        return text(out.length ? out.join("\n") + (out.length >= MAX_RESULTS ? `\n(first ${MAX_RESULTS} results)` : "") : "No files found");
      }),
    );
  }
  if (builtin.includes("Grep")) {
    tools.push(
      tool(
        "Grep",
        "Search file contents with a regular expression under path (a file or directory; default: the working directory). glob filters file names. output_mode: files_with_matches (default), content (matching lines with numbers) or count.",
        {
          pattern: z.string(),
          path: z.string().optional(),
          glob: z.string().optional(),
          "-i": z.boolean().optional(),
          output_mode: z.enum(["content", "files_with_matches", "count"]).optional(),
          head_limit: z.number().int().positive().optional(),
        },
        async (a) => {
          const base = resolve(a.path);
          const why = secretAccessReason("Grep", { path: base, glob: a.glob }) ?? denied(base);
          if (why) return text(why, true);
          let re: RegExp;
          try {
            re = new RegExp(a.pattern, a["-i"] ? "i" : "");
          } catch (e) {
            return text(`Invalid regular expression: ${e instanceof Error ? e.message : e}`, true);
          }
          const nameRe = a.glob ? globToRegExp(a.glob.includes("/") ? a.glob : `**/${a.glob}`) : null;
          const st = await fs.stat(base).catch(() => null);
          if (!st) return text(`Path not found: ${base}`, true);
          const files: string[] = [];
          if (st.isFile()) files.push(base);
          else for await (const f of walk(base)) files.push(f);
          const mode = a.output_mode ?? "files_with_matches";
          const limit = a.head_limit ?? MAX_RESULTS;
          const out: string[] = [];
          for (const f of files) {
            if (out.length >= limit) break;
            // Secret files are never searched, whatever the pattern.
            if (isSecretPath(f) || (nameRe && !nameRe.test(path.relative(st.isFile() ? path.dirname(base) : base, f)))) continue;
            const s = await fs.stat(f).catch(() => null);
            if (!s || s.size > 2_000_000) continue;
            const body = await fs.readFile(f, "utf8").catch(() => "");
            if (body.includes("\u0000")) continue; // binary
            const lines = body.split("\n");
            const hits = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => re.test(l));
            if (!hits.length) continue;
            if (mode === "files_with_matches") out.push(f);
            else if (mode === "count") out.push(`${f}:${hits.length}`);
            else for (const [n, l] of hits) if (out.length < limit) out.push(`${f}:${n}:${l.slice(0, 500)}`);
          }
          return text(out.length ? out.join("\n") : "No matches found");
        },
      ),
    );
  }
  return tools;
}
