// Runs one pre-defined agent as an independent Claude Agent SDK session
// (DESIGN.md §4 "Implementing with the Claude Agent SDK"). The state machine
// decides when an agent runs; agents never call each other.
//
// Each agent lives in agents/<name>/:
//   prompt.md                     system prompt
//   .claude-plugin/plugin.json    makes the folder a local plugin
//   skills/<skill>/SKILL.md       the agent's skills
import fs from "node:fs/promises";
import path from "node:path";
import { query, type McpServerConfig, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { loadEnv, REPO_ROOT } from "../util/env.js";
import { StopRequested } from "../pipeline/produce.js";

export const DEFAULT_MODEL = "claude-opus-5-5";

export type AgentName = "analyst" | "deployer" | "director" | "operator" | "motion-designer" | "reviewer" | "orchestrator";

export type RunAgentOptions<T> = {
  name: AgentName;
  task: string; // the user-turn prompt for this invocation
  outputSchema: z.ZodType<T>;
  builtinTools: string[]; // e.g. ["Read", "Glob", "Grep"]
  mcpServers: Record<string, McpServerConfig>;
  cwd: string; // agent working directory (never the target project)
  logDir: string; // transcripts are written here
  maxTurns?: number;
  maxBudgetUsd?: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  additionalDirectories?: string[]; // read access for Read/Glob/Grep
};

export type AgentResult<T> = { output: T; costUsd: number; turns: number; transcriptPath: string };

export class AgentError extends Error {}

// The agent process was ended by a signal (a server restart or Ctrl-C), not by a
// problem with the task: the step is interrupted, not failed.
export function isInterruption(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /exited with code (130|137|143)\b|\b(SIGTERM|SIGINT|SIGKILL)\b/.test(msg);
}

// Secret files are never readable by agents, whatever directory they sit in.
// Enforced with a PreToolUse hook on the file-reading tools.
const SECRET_NAME = /^(\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|credentials(\.json)?)$/i;

export function isSecretPath(p: string | undefined): boolean {
  if (!p) return false;
  return SECRET_NAME.test(path.basename(p.replace(/[\\/]+$/, "")));
}

// ripgrep glob that excludes secret files from directory-wide searches.
export const GREP_EXCLUDE_SECRETS = "!{.env,.env.*,*.pem,*.key,id_rsa*}";

// Decides whether a Read/Grep/Glob call could expose a secret file.
export function secretAccessReason(toolName: string, input: Record<string, unknown>): string | null {
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : undefined);
  if (toolName === "Read" && isSecretPath(str("file_path"))) return "Reading secret files (.env, keys) is not allowed. Use the env_names tool to see variable names.";
  if (toolName === "Grep") {
    if (isSecretPath(str("path"))) return "Searching secret files is not allowed.";
    const glob = str("glob") ?? "";
    if (/(^|[/{,])\.env/.test(glob) || /\.(pem|key)\b/.test(glob)) return "Searching secret files is not allowed.";
  }
  if (toolName === "Glob" && /(^|\/)\.env/.test(str("pattern") ?? "")) return null; // listing names is harmless
  return null;
}

const agentDir = (name: AgentName) => path.join(REPO_ROOT, "agents", name);

export async function runAgent<T>(opts: RunAgentOptions<T>): Promise<AgentResult<T>> {
  loadEnv();
  const systemPrompt = await fs.readFile(path.join(agentDir(opts.name), "prompt.md"), "utf8");
  await fs.mkdir(opts.logDir, { recursive: true });
  await fs.mkdir(opts.cwd, { recursive: true });
  const existing = (await fs.readdir(opts.logDir)).filter((f) => f.startsWith(`${opts.name}-`)).length;
  const transcriptPath = path.join(opts.logDir, `${opts.name}-${existing + 1}.jsonl`);

  // Only this agent's own skills are visible (plugin-qualified names).
  const skillDir = path.join(agentDir(opts.name), "skills");
  const skills = (await fs.readdir(skillDir).catch(() => [] as string[])).map((d) => `demopilot-${opts.name}:${d}`);
  const mcpToolPatterns = Object.keys(opts.mcpServers).map((s) => `mcp__${s}__*`);
  const jsonSchema = z.toJSONSchema(opts.outputSchema, { target: "draft-7" }) as Record<string, unknown>;

  let totalCost = 0;
  let turns = 0;
  let prompt = opts.task;
  // Structured output is validated again with zod; invalid output goes back to
  // a fresh turn of the same session with the validation errors.
  let resume: string | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const q = query({
      prompt,
      options: {
        model: process.env.DEMOPILOT_MODEL || DEFAULT_MODEL,
        systemPrompt,
        cwd: opts.cwd,
        additionalDirectories: opts.additionalDirectories,
        tools: [...opts.builtinTools, "Skill"],
        allowedTools: [...opts.builtinTools, ...mcpToolPatterns, "Skill"],
        hooks: {
          PreToolUse: [
            {
              matcher: "Read|Grep|Glob",
              hooks: [
                async (input) => {
                  if (input.hook_event_name !== "PreToolUse") return {};
                  const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
                  const reason = secretAccessReason(input.tool_name, toolInput);
                  if (!reason && input.tool_name === "Grep" && !toolInput.glob) {
                    // A directory-wide search would also read .env files: exclude them.
                    return { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...toolInput, glob: GREP_EXCLUDE_SECRETS } } };
                  }
                  if (!reason) return {};
                  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
                },
              ],
            },
          ],
        },
        mcpServers: opts.mcpServers,
        plugins: [{ type: "local", path: agentDir(opts.name) }],
        skills,
        settingSources: [],
        permissionMode: "dontAsk",
        maxTurns: opts.maxTurns ?? 80,
        maxBudgetUsd: opts.maxBudgetUsd ?? 8,
        effort: opts.effort ?? "high",
        outputFormat: { type: "json_schema", schema: jsonSchema },
        persistSession: true,
        resume,
        env: {
          ...process.env,
          CLAUDE_AGENT_SDK_CLIENT_APP: "demopilot/0.2",
          // Agents see only their own prompt and skills: no Claude Code auto-memory
          // from the developer's machine, no bundled skills.
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
        },
      },
    });

    let result: Extract<SDKMessage, { type: "result" }> | null = null;
    try {
      for await (const msg of q) {
        await fs.appendFile(transcriptPath, JSON.stringify(msg) + "\n");
        if (msg.type === "system" && msg.subtype === "init") resume = msg.session_id;
        if (msg.type === "result") result = msg;
      }
    } catch (e) {
      if (isInterruption(e)) throw new StopRequested(`${opts.name} was interrupted (${e instanceof Error ? e.message : e})`);
      throw e;
    }
    if (!result) throw new AgentError(`${opts.name}: no result message`);
    totalCost += result.total_cost_usd;
    turns += result.num_turns;
    if (result.subtype !== "success") {
      throw new AgentError(`${opts.name} failed (${result.subtype}): ${(result as { errors?: string[] }).errors?.join("; ") ?? ""}`);
    }
    const parsed = opts.outputSchema.safeParse(result.structured_output);
    if (parsed.success) return { output: parsed.data, costUsd: totalCost, turns, transcriptPath };
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    prompt = `Your final structured output did not pass validation:\n${issues}\nFix the problems and return the corrected output.`;
  }
  throw new AgentError(`${opts.name}: structured output still invalid after 3 attempts`);
}

// Tool names the agent actually called, read back from a transcript.
export async function toolsUsed(transcriptPath: string): Promise<string[]> {
  const lines = (await fs.readFile(transcriptPath, "utf8")).split("\n").filter(Boolean);
  const names: string[] = [];
  for (const l of lines) {
    const m = JSON.parse(l);
    if (m.type !== "assistant") continue;
    for (const b of m.message?.content ?? []) if (b.type === "tool_use") names.push(b.name);
  }
  return names;
}
