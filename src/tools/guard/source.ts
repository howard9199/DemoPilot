// Protects the user's project folder (DESIGN.md §2 "Protecting the original
// folder"): DemoPilot runs the project in place, so every agent step is
// bracketed by a source snapshot and a comparison. On a difference the run stops
// and the change is undone.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { run, runOk } from "../../util/proc.js";

export type SourceSnapshot = {
  root: string;
  kind: "git" | "plain";
  takenAt: string;
  gitRoot?: string; // repository top level (the project may be a subfolder)
  head?: string; // git HEAD commit
  status?: string[]; // `git status --porcelain -uall` lines (sorted)
  files: Record<string, string>; // path -> sha256; git: relative to gitRoot, dirty + untracked only; plain: relative to root, all files
  backupDir: string; // copies of the hashed files (git only), for restore
};

export type SourceDiff = { path: string; change: "modified" | "added" | "deleted" }[];

const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".cache", "target"]);

const sha = async (file: string) => crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex");

async function isGitRepo(root: string): Promise<boolean> {
  const r = await run("git", ["-C", root, "rev-parse", "--is-inside-work-tree"]);
  return r.code === 0 && r.stdout.trim() === "true";
}

// Paths from porcelain lines ("XY path" or "XY old -> new").
export function porcelainPaths(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const p = l.slice(3);
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) {
      out.push(unquote(p.slice(0, arrow)), unquote(p.slice(arrow + 4)));
    } else out.push(unquote(p));
  }
  return [...new Set(out)];
}
const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? JSON.parse(p) : p);

// Porcelain status limited to the project folder; paths are relative to gitRoot.
async function gitStatus(gitRoot: string, root: string): Promise<string[]> {
  const spec = path.relative(gitRoot, root) || ".";
  const out = await runOk("git", ["-C", gitRoot, "status", "--porcelain=v1", "-uall", "--no-renames", "--", spec]);
  return out.split("\n").filter(Boolean).sort();
}

async function walk(root: string, rel = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...(await walk(root, path.join(rel, e.name))));
    } else if (e.isFile()) out.push(path.join(rel, e.name));
  }
  return out;
}

export async function snapshotSource(root: string, backupDir: string): Promise<SourceSnapshot> {
  root = await fs.realpath(path.resolve(root));
  await fs.mkdir(backupDir, { recursive: true });
  const takenAt = new Date().toISOString();
  if (await isGitRepo(root)) {
    const gitRoot = (await runOk("git", ["-C", root, "rev-parse", "--show-toplevel"])).trim();
    const head = (await runOk("git", ["-C", gitRoot, "rev-parse", "HEAD"])).trim();
    const status = await gitStatus(gitRoot, root);
    const files: Record<string, string> = {};
    for (const p of porcelainPaths(status)) {
      const abs = path.join(gitRoot, p);
      const st = await fs.stat(abs).catch(() => null);
      if (!st?.isFile()) continue;
      files[p] = await sha(abs);
      const dst = path.join(backupDir, p);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(abs, dst);
    }
    return { root, kind: "git", gitRoot, takenAt, head, status, files, backupDir };
  }
  const files: Record<string, string> = {};
  for (const p of await walk(root)) files[p] = await sha(path.join(root, p));
  return { root, kind: "plain", takenAt, files, backupDir };
}

export async function diffSource(snap: SourceSnapshot): Promise<SourceDiff> {
  const diff: SourceDiff = [];
  if (snap.kind === "git") {
    const gitRoot = snap.gitRoot ?? snap.root;
    const head = (await runOk("git", ["-C", gitRoot, "rev-parse", "HEAD"])).trim();
    if (head !== snap.head) diff.push({ path: "(git HEAD)", change: "modified" });
    const now = porcelainPaths(await gitStatus(gitRoot, snap.root));
    const before = new Set(porcelainPaths(snap.status ?? []));
    for (const p of now) {
      const abs = path.join(gitRoot, p);
      const exists = await fs.stat(abs).then((s) => s.isFile()).catch(() => false);
      if (!before.has(p)) {
        // Newly dirty: either a clean tracked file changed/deleted, or a new file.
        const tracked = (await run("git", ["-C", gitRoot, "ls-files", "--error-unmatch", "--", p])).code === 0;
        diff.push({ path: p, change: !exists ? "deleted" : tracked ? "modified" : "added" });
      } else if (snap.files[p] !== undefined) {
        if (!exists) diff.push({ path: p, change: "deleted" });
        else if ((await sha(abs)) !== snap.files[p]) diff.push({ path: p, change: "modified" });
      } else if (exists) {
        // Was dirty as a deletion before, now exists again.
        diff.push({ path: p, change: "added" });
      }
    }
    // Previously dirty files that are now clean were reverted to HEAD: a change too.
    // (or, for untracked files, deleted).
    for (const p of before) {
      if (now.includes(p) || snap.files[p] === undefined) continue;
      const exists = await fs.stat(path.join(gitRoot, p)).then((st) => st.isFile()).catch(() => false);
      diff.push({ path: p, change: exists ? "modified" : "deleted" });
    }
    return diff;
  }
  const nowFiles = await walk(snap.root);
  const nowSet = new Set(nowFiles);
  for (const p of nowFiles) {
    if (snap.files[p] === undefined) diff.push({ path: p, change: "added" });
    else if ((await sha(path.join(snap.root, p))) !== snap.files[p]) diff.push({ path: p, change: "modified" });
  }
  for (const p of Object.keys(snap.files)) if (!nowSet.has(p)) diff.push({ path: p, change: "deleted" });
  return diff;
}

// Undoes a diff. Git repos only: clean tracked files come back from HEAD, files
// that were already dirty come back from the snapshot backup, new files go away.
export async function restoreSource(snap: SourceSnapshot, diff: SourceDiff): Promise<{ restored: string[]; failed: string[] }> {
  const restored: string[] = [];
  const failed: string[] = [];
  if (snap.kind !== "git") return { restored, failed: diff.map((d) => d.path) };
  const gitRoot = snap.gitRoot ?? snap.root;
  for (const d of diff) {
    if (d.path === "(git HEAD)") {
      failed.push(d.path);
      continue;
    }
    const abs = path.join(gitRoot, d.path);
    try {
      if (snap.files[d.path] !== undefined) {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.copyFile(path.join(snap.backupDir, d.path), abs);
      } else if (d.change === "added") {
        await fs.rm(abs, { force: true });
      } else {
        const content = await new Promise<Buffer>((resolve, reject) => {
          import("node:child_process").then(({ execFile }) =>
            execFile("git", ["-C", gitRoot, "show", `HEAD:${d.path}`], { encoding: "buffer", maxBuffer: 1 << 30 }, (err, out) =>
              err ? reject(err) : resolve(out),
            ),
          );
        });
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content);
      }
      restored.push(d.path);
    } catch {
      failed.push(d.path);
    }
  }
  return { restored, failed };
}
