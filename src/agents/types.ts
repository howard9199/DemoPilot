// What a provider (Claude Agent SDK or OpenAI Agents SDK) needs to run one agent
// session, and what it returns per turn. runAgent.ts owns everything else.
import type { ToolServer } from "../mcp/define.js";

export type AgentName = "analyst" | "deployer" | "director" | "operator" | "motion-designer" | "reviewer" | "orchestrator";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type ProviderOptions = {
  name: AgentName;
  model: string;
  agentDir: string; // agents/<name>: prompt.md, skills/, .claude-plugin/
  systemPrompt: string;
  task: string;
  jsonSchema: Record<string, unknown>; // the structured output
  builtinTools: string[]; // Read, Glob, Grep
  servers: Record<string, ToolServer>;
  cwd: string;
  additionalDirectories?: string[];
  transcriptPath: string;
  maxTurns: number;
  maxBudgetUsd: number;
  effort: Effort;
};

export type TurnResult = { output: unknown; costUsd: number; turns: number };

// One agent session: the first send() carries the task, later ones continue the
// same conversation (used to return validation errors).
export type ProviderSession = { send(prompt: string): Promise<TurnResult> };

export class AgentError extends Error {}
