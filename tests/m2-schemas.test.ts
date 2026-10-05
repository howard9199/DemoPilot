import { describe, expect, it } from "vitest";
import { DeploymentSchema, ProjectBriefSchema, wordLimitFor } from "../src/schemas/index.js";
import { DirectorStoryboardSchema, MotionDesignerOutputSchema, OperatorOutputSchema, motionOutputIssues } from "../src/pipeline/auto.js";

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

describe("director storyboard rules (M3)", () => {
  const t = (i: number, est: number, over: Record<string, unknown> = {}) =>
    scene(i, { type: "title", estimatedDurationS: est, narrationWordLimit: wordLimitFor(est), steps: undefined, onScreenText: "Hi", ...over });
  const x = (i: number) => scene(i, { type: "transition", estimatedDurationS: 1.5, narrationWordLimit: wordLimitFor(1.5), narration: "", steps: undefined });
  const good = () => [t(1, 4), scene(2), x(3), scene(4), x(5), scene(6, { estimatedDurationS: 10, narrationWordLimit: wordLimitFor(10) })];

  it("accepts title + screens + transitions", () => {
    const r = DirectorStoryboardSchema.safeParse(board(good()));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });
  it("enforces the word limit formula", () => {
    expect(wordLimitFor(12)).toBe(28);
    const scenes = good();
    scenes[1] = scene(2, { narrationWordLimit: 40 });
    expect(DirectorStoryboardSchema.safeParse(board(scenes)).success).toBe(false);
  });
  it("requires an opening title and a transition", () => {
    const noTitle = good();
    noTitle[0] = scene(1, { estimatedDurationS: 8, narrationWordLimit: wordLimitFor(8) });
    expect(DirectorStoryboardSchema.safeParse(board(noTitle)).success).toBe(false);
    const noTransition = [t(1, 4), scene(2), scene(3), scene(4), t(5, 5)];
    expect(DirectorStoryboardSchema.safeParse(board(noTransition)).success).toBe(false);
  });
  it("keeps headroom for the hold after each scene's narration", () => {
    // 7 scenes planned to 59 s become about 63 s: rejected.
    const sc = [t(1, 5), scene(2, { estimatedDurationS: 13, narrationWordLimit: wordLimitFor(13) }), x(3), scene(4, { estimatedDurationS: 13, narrationWordLimit: wordLimitFor(13) }), x(5), scene(6, { estimatedDurationS: 16, narrationWordLimit: wordLimitFor(16) }), t(7, 6)];
    expect(sc.reduce((a, s) => a + (s.estimatedDurationS as number), 0)).toBe(56);
    expect(DirectorStoryboardSchema.safeParse(board(sc)).success).toBe(true);
    sc[6] = t(7, 6);
    sc[5] = scene(6, { estimatedDurationS: 16, narrationWordLimit: wordLimitFor(16) });
    sc[1] = scene(2, { estimatedDurationS: 16, narrationWordLimit: wordLimitFor(16) });
    expect(DirectorStoryboardSchema.safeParse(board(sc)).success).toBe(false); // 59 s planned
  });
  it("enforces per-type durations, total length and ids", () => {
    const longTitle = good();
    longTitle[0] = t(1, 9);
    expect(DirectorStoryboardSchema.safeParse(board(longTitle)).success).toBe(false);
    expect(DirectorStoryboardSchema.safeParse(board([t(1, 4), scene(2), x(3), scene(4)])).success).toBe(false);
    const badId = good();
    badId[2] = { ...x(3), id: "intro" };
    expect(DirectorStoryboardSchema.safeParse(board(badId)).success).toBe(false);
  });
});

describe("motion designer output", () => {
  const style = {
    palette: { background: "#0f3d2e", backgroundAlt: "#1f6f4f", surface: "#ffffff", primary: "#1d9e6c", accent: "#4ade80", text: "#ffffff", mutedText: "#cfe9dc" },
    fonts: { heading: "Lato", body: "Inter" },
    background: { kind: "gradient", angle: 135 },
    window: { radius: 18, shadow: 0.8, scale: 0.86 },
    motion: { titleIn: "rise", transition: "wipe", speed: "brisk" },
    titleLayout: "center",
  };
  const sb = board([
    scene(1, { type: "title", estimatedDurationS: 4, narrationWordLimit: 9 }),
    scene(2),
    scene(3, { type: "transition", estimatedDurationS: 1.5, narrationWordLimit: 3, narration: "" }),
  ]) as unknown as Parameters<typeof motionOutputIssues>[1];
  const ok = { title: { template: "title", title: "Jotter", logo: "logo", durationS: 3 }, screen: { template: "screen" }, transition: { template: "transition", text: "Pin it", durationS: 1.4 } };

  it("validates style and spec schemas", () => {
    expect(MotionDesignerOutputSchema.safeParse({ style, motions: { s01: ok.title } }).success).toBe(true);
    expect(MotionDesignerOutputSchema.safeParse({ style: { ...style, fonts: { heading: "Comic Sans", body: "Inter" } }, motions: {} }).success).toBe(false);
    expect(MotionDesignerOutputSchema.safeParse({ style: { ...style, palette: { ...style.palette, primary: "green" } }, motions: {} }).success).toBe(false);
  });
  it("checks specs against the storyboard and assets", () => {
    const out = MotionDesignerOutputSchema.parse({ style, motions: { s01: ok.title, s02: ok.screen, s03: ok.transition } });
    expect(motionOutputIssues(out, sb, new Set(["logo"]))).toEqual([]);
    expect(motionOutputIssues(out, sb, new Set())).toEqual(['scene s01: logo "logo" is not an asset id']);
    const wrong = MotionDesignerOutputSchema.parse({ style, motions: { s01: ok.title, s02: ok.transition } });
    const issues = motionOutputIssues(wrong, sb, new Set(["logo"]));
    expect(issues).toContain("scene s02 is a screen scene but its spec uses the transition template");
    expect(issues).toContain("missing motion spec for scene s03");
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

describe("redeploy on another address", () => {
  it("moves every action script to the new origin", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { moveScriptOrigins } = await import("../src/pipeline/auto.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-scenes-"));
    for (const [id, url] of [["s02", "http://127.0.0.1:18871/"], ["s03", "http://127.0.0.1:18871/chat?x=1"], ["s04", "http://localhost:9999/"]]) {
      fs.mkdirSync(path.join(dir, id));
      fs.writeFileSync(path.join(dir, id, "action-script.json"), JSON.stringify({ sceneId: id, startUrl: url, steps: [] }));
    }
    fs.mkdirSync(path.join(dir, "s01")); // a title scene has no script
    expect(await moveScriptOrigins(dir, "http://127.0.0.1:18871", "http://127.0.0.1:18872")).toBe(2);
    const read = (id: string) => JSON.parse(fs.readFileSync(path.join(dir, id, "action-script.json"), "utf8")).startUrl;
    expect(read("s02")).toBe("http://127.0.0.1:18872/");
    expect(read("s03")).toBe("http://127.0.0.1:18872/chat?x=1");
    expect(read("s04")).toBe("http://localhost:9999/");
  });
});
