import { describe, expect, it } from "vitest";
import { DeploymentSchema, ProjectBriefSchema, wordLimitFor } from "../src/schemas/index.js";
import { DirectorStoryboardSchema, OperatorOutputSchema } from "../src/pipeline/auto.js";

const scene = (i: number, over: Record<string, unknown> = {}) => ({
  id: `s0${i}`,
  order: i,
  type: "screen",
  narration: "Ask a question and get an answer.",
  narrationWordLimit: wordLimitFor(12),
  steps: ["Click 'Send'"],
  acceptance: ["An answer appears"],
  estimatedDurationS: 12,
  status: "planned",
  ...over,
});
const board = (scenes: unknown[]) => ({ language: "en", targetDurationS: 36, resolution: { width: 1920, height: 1080 }, scenes });

describe("director storyboard rules", () => {
  it("accepts 3 well-formed screen scenes", () => {
    expect(DirectorStoryboardSchema.safeParse(board([scene(1), scene(2), scene(3)])).success).toBe(true);
  });
  it("enforces the word limit formula", () => {
    expect(wordLimitFor(12)).toBe(28);
    expect(DirectorStoryboardSchema.safeParse(board([scene(1, { narrationWordLimit: 40 }), scene(2), scene(3)])).success).toBe(false);
  });
  it("enforces total length, scene count, ids and type", () => {
    expect(DirectorStoryboardSchema.safeParse(board([scene(1), scene(2)])).success).toBe(false);
    const long = { estimatedDurationS: 25, narrationWordLimit: wordLimitFor(25) };
    expect(DirectorStoryboardSchema.safeParse(board([scene(1, long), scene(2, long), scene(3, long)])).success).toBe(false);
    expect(DirectorStoryboardSchema.safeParse(board([scene(1), scene(2, { id: "intro" }), scene(3)])).success).toBe(false);
    expect(DirectorStoryboardSchema.safeParse(board([scene(1), scene(2, { type: "title" }), scene(3)])).success).toBe(false);
  });
});

describe("M2 data formats", () => {
  it("validates a project brief", () => {
    const brief = {
      name: "Jotter",
      purpose: "Take notes.",
      techStack: ["Node.js"],
      hasWebUi: true,
      features: [{ id: "add-note", title: "Add a note", description: "Write a note", demoValue: "high", reason: "Visible", evidence: ["server.js"] }],
      startup: { summary: "node server.js", commands: ["PORT=3000 node server.js"], docs: ["README.md"] },
      envVars: [],
      requiresLogin: "yes",
      risks: [],
    };
    expect(ProjectBriefSchema.safeParse(brief).success).toBe(true);
    expect(ProjectBriefSchema.safeParse({ ...brief, features: [] }).success).toBe(false);
    expect(ProjectBriefSchema.safeParse({ ...brief, requiresLogin: "maybe" }).success).toBe(false);
  });
  it("only accepts local deployment URLs", () => {
    const d = { url: "http://127.0.0.1:18801/", healthy: true, method: "process", services: [], login: { required: false }, logs: [], notes: "" };
    expect(DeploymentSchema.safeParse(d).success).toBe(true);
    expect(DeploymentSchema.safeParse({ ...d, url: "http://localhost:3000" }).success).toBe(true);
    expect(DeploymentSchema.safeParse({ ...d, url: "https://badmintongpt.example.com/" }).success).toBe(false);
  });
  it("validates operator output scripts", () => {
    const script = { sceneId: "s01", startUrl: "http://127.0.0.1:1/", viewport: { width: 1920, height: 1080 }, steps: [{ kind: "click", target: "Add note" }] };
    expect(OperatorOutputSchema.safeParse({ script, projectedDurationMs: 5000, notes: "" }).success).toBe(true);
    expect(OperatorOutputSchema.safeParse({ script: { ...script, steps: [{ kind: "drag" }] }, projectedDurationMs: 1, notes: "" }).success).toBe(false);
  });
});
