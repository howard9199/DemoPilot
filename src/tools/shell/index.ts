// Shell access for the Deployer (DESIGN.md §6 "Shell and container").
// Commands are screened before they run, and every output is masked so values
// from .env files never reach an agent's context.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";

export type GuardResult = { allowed: true } | { allowed: false; reason: string };

const DOCKER_COMPOSE_MUTATING = /\b(up|down|stop|restart|rm|kill|run|create|start|pause|unpause)\b/;

// Screens a shell command. Conservative on purpose: the Deployer has to work
// with the project in place, next to whatever else runs on the machine.
export function guardCommand(cmd: string): GuardResult {
  const c = cmd.replace(/\s+/g, " ");
  if (/\bgit\b[^|;&]*\b(commit|push|checkout|reset|clean|stash|add|rm|merge|rebase|restore|switch|apply|am|cherry-pick|revert|tag|branch -[dDmM])\b/.test(c)) {
    return { allowed: false, reason: "git write operations are not allowed; the project folder is read-only for DemoPilot" };
  }
  if (/\b(cloudflared|ngrok|localtunnel|lt --port|tailscale funnel|ssh -R)\b/.test(c) || /\btunnel\b/.test(c)) {
    return { allowed: false, reason: "exposing services publicly (tunnels) is not allowed; deploy on localhost only" };
  }
  if (/\bsudo\b/.test(c)) return { allowed: false, reason: "sudo is not allowed" };
  if (/\b(shutdown|reboot|mkfs|dd if=)/.test(c)) return { allowed: false, reason: "system-level commands are not allowed" };

  // docker compose / docker-compose: state-changing subcommands need a demopilot-* project name.
  const composeRe = /\bdocker[ -]compose\b([^|;&]*)/g;
  for (const m of c.matchAll(composeRe)) {
    const rest = m[1];
    if (DOCKER_COMPOSE_MUTATING.test(rest)) {
      const p = rest.match(/(?:^|\s)(?:-p|--project-name)(?:\s+|=)(\S+)/);
      if (!p || !/^demopilot-[a-z0-9_-]+$/.test(p[1])) {
        return {
          allowed: false,
          reason: "docker compose commands that change state must use an isolated project name: -p demopilot-<name>",
        };
      }
    }
  }
  // Plain docker container operations only on demopilot-* containers.
  const dockerRe = /\bdocker\s+(?:container\s+)?(stop|rm|kill|restart|pause|unpause|rename|update)\b([^|;&]*)/g;
  for (const m of c.matchAll(dockerRe)) {
    const targets = m[2].split(" ").filter((t) => t && !t.startsWith("-"));
    if (targets.length === 0 || targets.some((t) => !t.startsWith("demopilot-"))) {
      return { allowed: false, reason: `docker ${m[1]} is only allowed on containers named demopilot-*` };
    }
  }
  if (/\bdocker\s+(system|volume|network|image)\s+(prune|rm)\b/.test(c) || /\bdocker\s+rmi\b/.test(c)) {
    return { allowed: false, reason: "removing docker images, volumes or networks is not allowed" };
  }
  return { allowed: true };
}

// Collects secret values from .env-style files (values of 6+ characters).
export function readSecrets(envFiles: string[]): string[] {
  const out = new Set<string>();
  for (const f of envFiles) {
    let text = "";
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[1].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      v = v.replace(/\s+#.*$/, "");
      if (v.length >= 6 && !/^(true|false|https?:\/\/[^/]*\/?)$/i.test(v)) out.add(v);
    }
  }
  // Longest first so overlapping values are fully masked.
  return [...out].sort((a, b) => b.length - a.length);
}

export function maskSecrets(text: string, secrets: string[]): string {
  let t = text;
  for (const s of secrets) t = t.split(s).join("«secret»");
  return t;
}

export type ShellContext = {
  projectDir: string;
  workDir: string; // DemoPilot-owned directory for logs and override files
  secrets: string[];
};

const MAX_OUTPUT = 12000;

function tail(text: string, max = MAX_OUTPUT) {
  return text.length > max ? `…(${text.length - max} earlier characters omitted)…\n` + text.slice(-max) : text;
}

export async function runCommand(
  ctx: ShellContext,
  command: string,
  cwd: string | undefined,
  timeoutS = 300,
): Promise<{ exitCode: number | null; output: string; blocked?: string; timedOut?: boolean }> {
  const g = guardCommand(command);
  if (!g.allowed) return { exitCode: null, output: "", blocked: g.reason };
  return new Promise((resolve) => {
    const p = spawn("bash", ["-lc", command], { cwd: cwd ?? ctx.projectDir, env: process.env });
    let out = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, timeoutS * 1000);
    p.stdout.on("data", (d) => (out += d.toString()));
    p.stderr.on("data", (d) => (out += d.toString()));
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, output: tail(maskSecrets(out, ctx.secrets)), timedOut: timedOut || undefined });
    });
  });
}

type Bg = { name: string; proc: ChildProcess; logPath: string; command: string };
const background = new Map<string, Bg>();

export async function startBackground(ctx: ShellContext, name: string, command: string, cwd?: string) {
  const g = guardCommand(command);
  if (!g.allowed) return { started: false, blocked: g.reason };
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) return { started: false, blocked: "name must be a simple slug" };
  if (background.has(name)) return { started: false, blocked: `a background process named ${name} is already running` };
  await fsp.mkdir(path.join(ctx.workDir, "logs"), { recursive: true });
  const logPath = path.join(ctx.workDir, "logs", `${name}.log`);
  const fd = fs.openSync(logPath, "a");
  const proc = spawn("bash", ["-lc", command], { cwd: cwd ?? ctx.projectDir, stdio: ["ignore", fd, fd], detached: true });
  proc.unref();
  background.set(name, { name, proc, logPath, command });
  return { started: true, pid: proc.pid, logPath };
}

export async function readLog(ctx: ShellContext, name: string, maxChars = 6000) {
  const bg = background.get(name);
  const logPath = bg?.logPath ?? path.join(ctx.workDir, "logs", `${name}.log`);
  const text = await fsp.readFile(logPath, "utf8").catch(() => "");
  return { running: bg ? bg.proc.exitCode === null : false, exitCode: bg?.proc.exitCode ?? null, log: tail(maskSecrets(text, ctx.secrets), maxChars) };
}

export function stopBackground(name: string) {
  const bg = background.get(name);
  if (!bg) return { stopped: false };
  try {
    if (bg.proc.pid) process.kill(-bg.proc.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  background.delete(name);
  return { stopped: true };
}

// Background processes started in this DemoPilot process (for deployment.json).
export function listBackground() {
  return [...background.values()].map((b) => ({ name: b.name, pid: b.proc.pid, command: b.command, logPath: b.logPath }));
}

export async function httpCheck(url: string, timeoutMs = 8000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    const body = await r.text();
    const title = body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
    return { ok: r.status < 500, status: r.status, finalUrl: r.url, title, bytes: body.length };
  } catch (e) {
    return { ok: false, status: 0, error: String(e) };
  }
}

export async function findFreePort(start = 18800, end = 18999): Promise<number> {
  for (let p = start; p <= end; p++) {
    const free = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once("error", () => resolve(false));
      s.once("listening", () => s.close(() => resolve(true)));
      s.listen(p, "127.0.0.1");
    });
    if (free) return p;
  }
  throw new Error(`no free port in ${start}-${end}`);
}
