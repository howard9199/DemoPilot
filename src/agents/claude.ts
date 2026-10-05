// Claude provider: one Claude Agent SDK session (Claude Code) per agent run.
import fs from "node:fs/promises";
import path from "node:path";
import { createSdkMcpServer, query, tool, type McpServerConfig, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ToolServer } from "../mcp/define.js";
import { StopRequested } from "../pipeline/produce.js";
import { GREP_EXCLUDE_SECRETS, secretAccessReason } from "./secrets.js";
import { AgentError, type ProviderOptions, type ProviderSession } from "./types.js";

// The agent process was ended by a signal (a server restart or Ctrl-C), not by a
// problem with the task: the step is interrupted, not failed.
export function isInterruption(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /exited with code (130|137|143)\b|\b(SIGTERM|SIGINT|SIGKILL)\b/.test(msg);
}

function mcpServer(s: ToolServer): McpServerConfig {
  return createSdkMcpServer({ name: s.name, version: s.version, tools: s.tools.map((t) => tool(t.name, t.description, t.shape, t.handler)) });
}

export async function claudeSession(o: ProviderOptions): Promise<ProviderSession> {
  // Only this agent's own skills are visible (plugin-qualified names).
  const skills = (await fs.readdir(path.join(o.agentDir, "skills")).catch(() => [] as string[])).map((d) => `demopilot-${o.name}:${d}`);
  const mcpServers = Object.fromEntries(Object.entries(o.servers).map(([k, s]) => [k, mcpServer(s)]));
  const mcpToolPatterns = Object.keys(o.servers).map((s) => `mcp__${s}__*`);
  let resume: string | undefined;

  return {
    async send(prompt) {
      const q = query({
        prompt,
        options: {
          model: o.model,
          systemPrompt: o.systemPrompt,
          cwd: o.cwd,
          additionalDirectories: o.additionalDirectories,
          tools: [...o.builtinTools, "Skill"],
          allowedTools: [...o.builtinTools, ...mcpToolPatterns, "Skill"],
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
          mcpServers,
          plugins: [{ type: "local", path: o.agentDir }],
          skills,
          settingSources: [],
          permissionMode: "dontAsk",
          maxTurns: o.maxTurns,
          maxBudgetUsd: o.maxBudgetUsd,
          effort: o.effort,
          outputFormat: { type: "json_schema", schema: o.jsonSchema },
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
          await fs.appendFile(o.transcriptPath, JSON.stringify(msg) + "\n");
          if (msg.type === "system" && msg.subtype === "init") resume = msg.session_id;
          if (msg.type === "result") result = msg;
        }
      } catch (e) {
        if (isInterruption(e)) throw new StopRequested(`${o.name} was interrupted (${e instanceof Error ? e.message : e})`);
        throw e;
      }
      if (!result) throw new AgentError(`${o.name}: no result message`);
      if (result.subtype !== "success") {
        throw new AgentError(`${o.name} failed (${result.subtype}): ${(result as { errors?: string[] }).errors?.join("; ") ?? ""}`);
      }
      return { output: result.structured_output, costUsd: result.total_cost_usd, turns: result.num_turns };
    },
  };
}
