import { describe, expect, it, beforeEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { guardCommand, maskSecrets, readSecrets } from "../src/tools/shell/index.js";
import { diffSource, porcelainPaths, restoreSource, snapshotSource } from "../src/tools/guard/source.js";
import { isSecretPath, secretAccessReason, GREP_EXCLUDE_SECRETS } from "../src/agents/runAgent.js";

const allowed = (c: string) => guardCommand(c).allowed;

describe("shell command guard", () => {
  it("allows read-only and isolated commands", () => {
    expect(allowed("docker ps")).toBe(true);
    expect(allowed("git log --oneline -5")).toBe(true);
    expect(allowed("git status")).toBe(true);
    expect(allowed("docker compose -p demopilot-bgpt -f a.yml up -d --no-build gateway")).toBe(true);
    expect(allowed("docker compose --project-name=demopilot-x down")).toBe(true);
    expect(allowed("docker compose -f a.yml ps")).toBe(true);
    expect(allowed("docker compose -f a.yml logs --tail 50 web")).toBe(true);
    expect(allowed("docker stop demopilot-bgpt-gateway")).toBe(true);
    expect(allowed("PORT=3000 node server.js")).toBe(true);
  });
  it("blocks git writes", () => {
    for (const c of ["git commit -am x", "git checkout -- README.md", "git reset --hard", "git stash", "git push", "cd x && git clean -fd", "git add ."]) {
      expect(allowed(c), c).toBe(false);
    }
  });
  it("blocks public tunnels", () => {
    expect(allowed("cloudflared tunnel run --token x")).toBe(false);
    expect(allowed("ngrok http 3000")).toBe(false);
  });
  it("requires a demopilot-* project for state-changing compose commands", () => {
    expect(allowed("docker compose up -d")).toBe(false);
    expect(allowed("docker compose -p badmintongpt up -d")).toBe(false);
    expect(allowed("docker-compose down")).toBe(false);
    expect(allowed("docker compose -f docker-compose.yml restart gateway")).toBe(false);
    expect(allowed("docker compose -p demopilot-ok up -d && docker compose down")).toBe(false);
  });
  it("only touches demopilot-* containers", () => {
    expect(allowed("docker stop badmintongpt-gateway")).toBe(false);
    expect(allowed("docker rm -f demopilot-a other")).toBe(false);
    expect(allowed("docker restart demopilot-a")).toBe(true);
  });
  it("blocks destructive and privileged commands", () => {
    expect(allowed("sudo systemctl restart docker")).toBe(false);
    expect(allowed("docker system prune -af")).toBe(false);
    expect(allowed("docker rmi foo")).toBe(false);
  });
});

describe("secret masking", () => {
  it("reads values from env files and masks them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-env-"));
    fs.writeFileSync(path.join(dir, ".env"), 'API_KEY=abc123secret\nexport TOKEN="tok-987654"\nSHORT=x\nFLAG=true\n# COMMENT=nothere123\n');
    const secrets = readSecrets([path.join(dir, ".env"), path.join(dir, "missing.env")]);
    expect(secrets).toContain("abc123secret");
    expect(secrets).toContain("tok-987654");
    expect(secrets).not.toContain("x");
    expect(secrets).not.toContain("true");
    expect(maskSecrets("key=abc123secret and tok-987654", secrets)).toBe("key=«secret» and «secret»");
  });
});

describe("secret file access for agents", () => {
  it("recognizes secret files but not examples", () => {
    expect(isSecretPath("/p/.env")).toBe(true);
    expect(isSecretPath("/p/.env.local")).toBe(true);
    expect(isSecretPath("/p/certs/server.pem")).toBe(true);
    expect(isSecretPath("/p/.env.example")).toBe(false);
    expect(isSecretPath("/p/README.md")).toBe(false);
  });
  it("denies Read of .env and Grep targeting it", () => {
    expect(secretAccessReason("Read", { file_path: "/p/.env" })).toMatch(/not allowed/);
    expect(secretAccessReason("Read", { file_path: "/p/src/app.ts" })).toBeNull();
    expect(secretAccessReason("Grep", { pattern: "KEY", path: "/p/.env" })).toMatch(/not allowed/);
    expect(secretAccessReason("Grep", { pattern: "KEY", glob: ".env*" })).toMatch(/not allowed/);
    expect(secretAccessReason("Grep", { pattern: "KEY", glob: "*.ts" })).toBeNull();
    expect(GREP_EXCLUDE_SECRETS.startsWith("!")).toBe(true);
  });
});

describe("source snapshot", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "dp-src-"));
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    fs.mkdirSync(path.join(repo, "app"));
    fs.writeFileSync(path.join(repo, "app", "a.txt"), "clean\n");
    fs.writeFileSync(path.join(repo, "app", "b.txt"), "base\n");
    fs.writeFileSync(path.join(repo, ".gitignore"), "data/\n");
    git("add", ".");
    git("commit", "-qm", "init");
    // Pre-existing local work: one modified and one untracked file.
    fs.writeFileSync(path.join(repo, "app", "b.txt"), "local edit\n");
    fs.writeFileSync(path.join(repo, "app", "new.txt"), "untracked\n");
  });

  it("parses porcelain paths including renames and quotes", () => {
    expect(porcelainPaths([" M a.txt", "?? dir/b c.txt", 'R  old.txt -> "new name.txt"'])).toEqual(["a.txt", "dir/b c.txt", "old.txt", "new name.txt"]);
  });

  it("reports no difference when nothing changed, ignoring git-ignored files", async () => {
    const snap = await snapshotSource(repo, fs.mkdtempSync(path.join(os.tmpdir(), "dp-bk-")));
    fs.mkdirSync(path.join(repo, "data"));
    fs.writeFileSync(path.join(repo, "data", "db.sqlite"), "x");
    expect(await diffSource(snap)).toEqual([]);
  });

  it("detects and restores modified, added and deleted files", async () => {
    const snap = await snapshotSource(repo, fs.mkdtempSync(path.join(os.tmpdir(), "dp-bk-")));
    fs.writeFileSync(path.join(repo, "app", "a.txt"), "changed by agent\n"); // clean tracked -> modified
    fs.writeFileSync(path.join(repo, "app", "b.txt"), "edited again\n"); // already dirty -> modified
    fs.writeFileSync(path.join(repo, "app", "evil.txt"), "new\n"); // added
    fs.rmSync(path.join(repo, "app", "new.txt")); // untracked file deleted
    const diff = await diffSource(snap);
    expect(diff.map((d) => `${d.change}:${d.path}`).sort()).toEqual(["added:app/evil.txt", "deleted:app/new.txt", "modified:app/a.txt", "modified:app/b.txt"]);
    const r = await restoreSource(snap, diff);
    expect(r.failed).toEqual([]);
    expect(fs.readFileSync(path.join(repo, "app", "a.txt"), "utf8")).toBe("clean\n");
    expect(fs.readFileSync(path.join(repo, "app", "b.txt"), "utf8")).toBe("local edit\n");
    expect(fs.readFileSync(path.join(repo, "app", "new.txt"), "utf8")).toBe("untracked\n");
    expect(fs.existsSync(path.join(repo, "app", "evil.txt"))).toBe(false);
    expect(await diffSource(snap)).toEqual([]);
  });

  it("limits the check to a project that is a subfolder of a repo", async () => {
    const snap = await snapshotSource(path.join(repo, "app"), fs.mkdtempSync(path.join(os.tmpdir(), "dp-bk-")));
    fs.writeFileSync(path.join(repo, "outside.txt"), "not part of the project\n");
    expect(await diffSource(snap)).toEqual([]);
    fs.writeFileSync(path.join(repo, "app", "a.txt"), "x\n");
    expect((await diffSource(snap)).map((d) => d.path)).toEqual(["app/a.txt"]);
  });

  it("works for plain folders (no git)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-plain-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>hi</h1>");
    const snap = await snapshotSource(dir, fs.mkdtempSync(path.join(os.tmpdir(), "dp-bk-")));
    expect(snap.kind).toBe("plain");
    fs.writeFileSync(path.join(dir, "index.html"), "<h1>changed</h1>");
    expect(await diffSource(snap)).toEqual([{ path: "index.html", change: "modified" }]);
  });
});

describe("agent models and OpenAI tools", async () => {
  const { parseModel, modelFor, agentModels } = await import("../src/agents/runAgent.js");
  const { localTools, globToRegExp } = await import("../src/agents/localTools.js");
  it("chooses a provider per agent", () => {
    expect(parseModel("openai:gpt-6-luna")).toEqual({ provider: "openai", model: "gpt-6-luna" });
    expect(parseModel("claude-opus-5-5")).toEqual({ provider: "claude", model: "claude-opus-5-5" });
    expect(parseModel("gpt-6-sol")).toEqual({ provider: "openai", model: "gpt-6-sol" });
    const env = { DEMOPILOT_MODEL: "claude-opus-5-5", DEMOPILOT_MODEL_REVIEWER: "openai:gpt-6-luna", DEMOPILOT_MODEL_MOTION_DESIGNER: "openai:gpt-6-sol" };
    expect(modelFor("reviewer", env).provider).toBe("openai");
    expect(modelFor("operator", env).model).toBe("claude-opus-5-5");
    expect(agentModels(env)["motion-designer"]).toBe("openai:gpt-6-sol");
  });
  it("matches globs like Claude Code's Glob", () => {
    expect(globToRegExp("**/*.tsx").test("src/a/b.tsx")).toBe(true);
    expect(globToRegExp("**/*.tsx").test("b.tsx")).toBe(true);
    expect(globToRegExp("*.{css,scss}").test("x.scss")).toBe(true);
    expect(globToRegExp("*.css").test("a/x.css")).toBe(false);
  });
  it("keeps secrets and other directories out of the OpenAI Read and Grep tools", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-local-"));
    fs.writeFileSync(path.join(dir, ".env"), "API_KEY=sk-secret\n");
    fs.writeFileSync(path.join(dir, "app.ts"), "const key = process.env.API_KEY;\n");
    const tools = Object.fromEntries(localTools(["Read", "Glob", "Grep"], [dir], dir).map((t) => [t.name, t]));
    const read = await tools.Read.handler({ file_path: path.join(dir, ".env") });
    expect(read.isError).toBe(true);
    expect((await tools.Read.handler({ file_path: "/etc/hostname" })).isError).toBe(true);
    expect((await tools.Read.handler({ file_path: path.join(dir, "app.ts") })).content[0].text).toContain("process.env.API_KEY");
    const grep = await tools.Grep.handler({ pattern: "API_KEY", output_mode: "content" });
    expect(grep.content[0].text).toContain("app.ts");
    expect(grep.content[0].text).not.toContain("sk-secret");
    expect((await tools.Grep.handler({ pattern: "x", glob: ".env*" })).isError).toBe(true);
  });
});
