// OpenAI provider: one OpenAI Agents SDK run per turn, with DemoPilot's own
// Read/Glob/Grep (localTools.ts), the same tool servers as Claude agents, and the
// agent's skills appended to its instructions (there is no skill loading).
import fs from "node:fs/promises";
import path from "node:path";
import { Agent, run, tool as functionTool, user, type AgentInputItem } from "@openai/agents";
import { z } from "zod";
import type { ToolDef } from "../mcp/define.js";
import { localTools, type LocalToolText } from "./localTools.js";
import { costUsd } from "./pricing.js";
import { AgentError, type ProviderOptions, type ProviderSession } from "./types.js";

// The agent's skills, inlined: "# Skill: <name>" sections after the system prompt.
export async function skillsText(agentDir: string): Promise<string> {
  const dir = path.join(agentDir, "skills");
  const names = (await fs.readdir(dir).catch(() => [] as string[])).sort();
  const parts: string[] = [];
  for (const n of names) {
    const body = await fs.readFile(path.join(dir, n, "SKILL.md"), "utf8").catch(() => null);
    if (body) parts.push(`# Skill: ${n}\n\n${body.replace(/^---[\s\S]*?---\n/, "").trim()}`);
  }
  if (!parts.length) return "";
  return `\n\n---\n\nYour skills follow. When your instructions say to read or use a skill, use the section with its name.\n\n${parts.join("\n\n---\n\n")}`;
}

// A plain JSON schema: zod's output carries a Standard Schema marker and $schema,
// which the Agents SDK would take for a schema it has to run in strict mode.
export function plainSchema(schema: unknown): Record<string, unknown> {
  const { ["~standard"]: _marker, $schema: _version, ...rest } = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  return rest;
}

const log = (file: string, entry: unknown) => fs.appendFile(file, JSON.stringify(entry) + "\n");

export async function openaiSession(o: ProviderOptions): Promise<ProviderSession> {
  const instructions = o.systemPrompt + (await skillsText(o.agentDir));
  const roots = [o.cwd, ...(o.additionalDirectories ?? [])];
  let spentUsd = 0;
  let abort = new AbortController();
  const usageCost = (u: { inputTokens: number; outputTokens: number }) => costUsd(o.model, u.inputTokens, u.outputTokens) ?? 0;

  // Every tool runs through here: arguments validated with zod, a transcript
  // line in the same shape as Claude's (so toolsUsed() works), images passed on.
  const wrap = (def: ToolDef, qualified: string) =>
    functionTool({
      name: def.name,
      description: def.description,
      parameters: plainSchema(z.toJSONSchema(z.object(def.shape), { target: "draft-7" })) as never,
      strict: false,
      execute: async (input: unknown, ctx) => {
        if (ctx && spentUsd + usageCost(ctx.usage) > o.maxBudgetUsd) abort.abort(new AgentError(`${o.name}: budget of $${o.maxBudgetUsd} used up`));
        const args = z.object(def.shape).safeParse(input);
        await log(o.transcriptPath, { type: "assistant", message: { content: [{ type: "tool_use", name: qualified, input }] } });
        if (!args.success) return `Invalid arguments: ${args.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
        const r = (await def.handler(args.data).catch((e) => ({ content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }], isError: true }))) as LocalToolText;
        const out = (r.isError ? "Error: " : "") + r.content.map((c) => c.text).join("\n");
        await log(o.transcriptPath, { type: "tool_result", name: qualified, isError: !!r.isError, text: out.slice(0, 4000), images: r.images?.length ?? 0 });
        if (!r.images?.length) return out;
        return [{ type: "text" as const, text: out }, ...r.images.map((im) => ({ type: "image" as const, image: { data: im.data, mediaType: im.mediaType }, detail: "high" as const }))];
      },
    });

  const tools = [
    ...localTools(o.builtinTools, roots, o.cwd).map((t) => wrap(t, t.name)),
    ...Object.entries(o.servers).flatMap(([key, s]) => s.tools.map((t) => wrap(t, `mcp__${key}__${t.name}`))),
  ];
  const agent = new Agent({
    name: o.name,
    instructions,
    model: o.model,
    tools,
    outputType: { type: "json_schema", name: "result", strict: false, schema: plainSchema(o.jsonSchema) as never },
    modelSettings: { reasoning: { effort: o.effort as never } },
  });

  let history: AgentInputItem[] = [];
  return {
    async send(prompt) {
      await log(o.transcriptPath, { type: "user", text: prompt });
      abort = new AbortController();
      let result;
      try {
        result = await run(agent, [...history, user(prompt)], { maxTurns: o.maxTurns, signal: abort.signal });
      } catch (e) {
        if (abort.signal.aborted && abort.signal.reason instanceof AgentError) throw abort.signal.reason;
        throw new AgentError(`${o.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      history = result.history;
      const usage = result.state.usage;
      const cost = usageCost(usage);
      spentUsd += cost;
      const raw = result.finalOutput as unknown;
      let output: unknown = raw;
      if (typeof raw === "string") {
        try {
          output = JSON.parse(raw);
        } catch {
          output = raw;
        }
      }
      const turns = result.rawResponses.length;
      await log(o.transcriptPath, { type: "result", model: o.model, output, turns, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costUsd: cost });
      return { output, costUsd: cost, turns };
    },
  };
}
