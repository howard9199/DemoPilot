// Runs one pre-defined agent as an independent session (DESIGN.md §4
// "Implementing with the Claude Agent SDK"). The state machine decides when an
// agent runs; agents never call each other.
//
// Each agent lives in agents/<name>/:
//   prompt.md                     system prompt
//   .claude-plugin/plugin.json    makes the folder a local plugin (Claude)
//   skills/<skill>/SKILL.md       the agent's skills
//
// The provider is chosen per agent (docs/RELIABILITY-AND-OPENAI.md part 2):
//   DEMOPILOT_MODEL=claude-opus-5-5               every agent (default)
//   DEMOPILOT_MODEL_REVIEWER=openai:gpt-6-luna    one agent
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ToolServer } from "../mcp/define.js";
import { loadEnv, REPO_ROOT } from "../util/env.js";
import { claudeSession } from "./claude.js";
import { openaiSession } from "./openai.js";
import { AgentError, type AgentName, type Effort, type ProviderSession } from "./types.js";

export { AgentError, type AgentName };
export { isInterruption } from "./claude.js";
export { GREP_EXCLUDE_SECRETS, isSecretPath, secretAccessReason } from "./secrets.js";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const AGENT_NAMES: AgentName[] = ["analyst", "deployer", "director", "operator", "motion-designer", "reviewer", "orchestrator"];

export type ModelChoice = { provider: "claude" | "openai"; model: string };

// "openai:gpt-6-luna", "claude:claude-opus-5-5" or a bare model id.
export function parseModel(spec: string): ModelChoice {
  const m = spec.trim().match(/^(claude|anthropic|openai):(.+)$/i);
  if (m) return { provider: m[1].toLowerCase() === "openai" ? "openai" : "claude", model: m[2].trim() };
  return { provider: /^(gpt-|o\d)/i.test(spec.trim()) ? "openai" : "claude", model: spec.trim() };
}

export const modelEnvName = (name: AgentName) => `DEMOPILOT_MODEL_${name.toUpperCase().replace(/-/g, "_")}`;

export function modelFor(name: AgentName, env: NodeJS.ProcessEnv = process.env): ModelChoice {
  return parseModel(env[modelEnvName(name)] || env.DEMOPILOT_MODEL || DEFAULT_MODEL);
}

// The model of every agent, as "provider:model" (recorded in state.json and run.log).
export function agentModels(env: NodeJS.ProcessEnv = process.env): Record<AgentName, string> {
  return Object.fromEntries(AGENT_NAMES.map((n) => [n, `${modelFor(n, env).provider}:${modelFor(n, env).model}`])) as Record<AgentName, string>;
}

export type RunAgentOptions<T> = {
  name: AgentName;
  task: string; // the user-turn prompt for this invocation
  outputSchema: z.ZodType<T>;
  builtinTools: string[]; // e.g. ["Read", "Glob", "Grep"]
  mcpServers: Record<string, ToolServer>;
  cwd: string; // agent working directory (never the target project)
  logDir: string; // transcripts are written here
  maxTurns?: number;
  maxBudgetUsd?: number;
  effort?: Effort;
  additionalDirectories?: string[]; // read access for Read/Glob/Grep
};

export type AgentResult<T> = { output: T; costUsd: number; turns: number; transcriptPath: string; model: string };

const agentDir = (name: AgentName) => path.join(REPO_ROOT, "agents", name);

export async function runAgent<T>(opts: RunAgentOptions<T>): Promise<AgentResult<T>> {
  loadEnv();
  const choice = modelFor(opts.name);
  const systemPrompt = await fs.readFile(path.join(agentDir(opts.name), "prompt.md"), "utf8");
  await fs.mkdir(opts.logDir, { recursive: true });
  await fs.mkdir(opts.cwd, { recursive: true });
  const existing = (await fs.readdir(opts.logDir)).filter((f) => f.startsWith(`${opts.name}-`)).length;
  const transcriptPath = path.join(opts.logDir, `${opts.name}-${existing + 1}.jsonl`);
  const providerOptions = {
    name: opts.name,
    model: choice.model,
    agentDir: agentDir(opts.name),
    systemPrompt,
    task: opts.task,
    jsonSchema: z.toJSONSchema(opts.outputSchema, { target: "draft-7" }) as Record<string, unknown>,
    builtinTools: opts.builtinTools,
    servers: opts.mcpServers,
    cwd: opts.cwd,
    additionalDirectories: opts.additionalDirectories,
    transcriptPath,
    maxTurns: opts.maxTurns ?? 80,
    maxBudgetUsd: opts.maxBudgetUsd ?? 8,
    effort: opts.effort ?? "high",
  };
  // The task heads the transcript, so a run can be replayed with another model.
  await fs.appendFile(transcriptPath, JSON.stringify({ type: "demopilot_task", agent: opts.name, model: `${choice.provider}:${choice.model}`, task: opts.task }) + "\n");
  const session: ProviderSession = choice.provider === "openai" ? await openaiSession(providerOptions) : await claudeSession(providerOptions);

  let totalCost = 0;
  let turns = 0;
  let prompt = opts.task;
  // Structured output is validated again with zod; invalid output goes back to
  // a fresh turn of the same session with the validation errors.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await session.send(prompt);
    totalCost += r.costUsd;
    turns += r.turns;
    const parsed = opts.outputSchema.safeParse(r.output);
    if (parsed.success) return { output: parsed.data, costUsd: totalCost, turns, transcriptPath, model: `${choice.provider}:${choice.model}` };
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    prompt = `Your final structured output did not pass validation:\n${issues}\nFix the problems and return the corrected output.`;
  }
  throw new AgentError(`${opts.name}: structured output still invalid after 3 attempts`);
}

// Tool names the agent actually called, read back from a transcript. Both
// providers write tool calls as assistant tool_use blocks named mcp__<server>__<tool>.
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
