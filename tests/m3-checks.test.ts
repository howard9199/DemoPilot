import { describe, expect, it } from "vitest";
import { freezeStats, parseFreezes, checkMotionScene } from "../src/tools/measure/sceneChecks.js";
import { specHash } from "../src/tools/compose/scenes.js";
import { extractColors } from "../src/mcp/index.js";

describe("freeze detection", () => {
  const log = `[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 1.2
[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 3.0
[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 4.2
[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 8.5`;
  it("parses spans, closing an open span at the end of the video", () => {
    expect(parseFreezes(log, 10)).toEqual([
      { startS: 1.2, endS: 4.2 },
      { startS: 8.5, endS: 10 },
    ]);
  });
  it("computes ratio and longest span", () => {
    const s = freezeStats(parseFreezes(log, 10), 10);
    expect(s.ratio).toBeCloseTo(0.45);
    expect(s.longestS).toBeCloseTo(3.0);
    expect(freezeStats([], 10)).toEqual({ ratio: 0, longestS: 0 });
  });
});

describe("motion scene checks", () => {
  it("fails when narration is longer than the scene or assets are missing", () => {
    expect(checkMotionScene({ sceneId: "s01", narrationMs: 3000, sceneMs: 3500, missingAssets: [] }).pass).toBe(true);
    expect(checkMotionScene({ sceneId: "s01", narrationMs: 4000, sceneMs: 3500, missingAssets: [] }).pass).toBe(false);
    expect(checkMotionScene({ sceneId: "s01", narrationMs: 0, sceneMs: 3500, missingAssets: ["logo"] }).pass).toBe(false);
  });
});

describe("render cache key", () => {
  it("does not depend on key order but on every value", () => {
    expect(specHash({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(specHash({ b: { d: "x", c: [1, 2] }, a: 1 }));
    expect(specHash({ a: 1, b: { c: [1, 2] } })).not.toBe(specHash({ a: 1, b: { c: [2, 1] } }));
    expect(specHash({ title: "Hello" })).not.toBe(specHash({ title: "Hello!" }));
  });
});

describe("color extraction", () => {
  it("normalizes hex and rgb colors", () => {
    expect(extractColors(":root{--a:#1D9E6C;--b:#fff;color:rgb(10, 20, 30)} fill=\"#4ade80\"")).toEqual(["#1d9e6c", "#ffffff", "#4ade80", "#0a141e"]);
  });
});

describe("recording reliability", async () => {
  const { takeVerdict } = await import("../src/pipeline/produce3.js");
  const { tuneWaits, startCommands } = await import("../src/pipeline/auto.js");
  it("retries a failed step once with the same script before calling it a script problem", () => {
    const first = takeVerdict('step 5 (waitFor "css:video"): Timed out', null);
    expect(first).toEqual({ failedStep: 5, scriptProblem: false });
    expect(takeVerdict('step 5 (waitFor "css:video"): Timed out', first.failedStep).scriptProblem).toBe(true);
    expect(takeVerdict('step 3 (click "Send"): not found', first.failedStep).scriptProblem).toBe(false);
    expect(takeVerdict("page.goto: net::ERR_CONNECTION_REFUSED", null)).toEqual({ failedStep: null, scriptProblem: false });
  });
  it("sets wait timeouts from the slowest rehearsal", () => {
    const script = {
      sceneId: "s02",
      startUrl: "http://127.0.0.1:1/",
      viewport: { width: 1920, height: 1080 },
      steps: [
        { kind: "click" as const, target: "Send" },
        { kind: "waitFor" as const, target: "Copy reply", timeoutMs: 300000 },
        { kind: "waitFor" as const, target: "css:video" },
      ],
    };
    const runs = [
      { steps: [{ index: 1, kind: "click", elapsedMs: 600 }, { index: 2, kind: "waitFor", elapsedMs: 21000 }, { index: 3, kind: "waitFor", elapsedMs: 200 }] },
      { steps: [{ index: 1, kind: "click", elapsedMs: 600 }, { index: 2, kind: "waitFor", elapsedMs: 34500 }, { index: 3, kind: "waitFor", elapsedMs: 900 }] },
    ];
    const t = tuneWaits(script as never, runs);
    expect(t.script.steps.map((s) => ("timeoutMs" in s ? s.timeoutMs : null))).toEqual([null, 104000, 10000]);
  });
  it("derives a start command from a compose stop command", () => {
    const d = {
      url: "http://127.0.0.1:18871/", healthy: true, method: "compose", login: { required: false }, logs: [], notes: "",
      services: [
        { kind: "compose" as const, name: "gateway", stop: "docker compose -p demopilot-x -f a.yml -f b.yml down" },
        { kind: "compose" as const, name: "db", stop: "docker compose -p demopilot-x -f a.yml -f b.yml down" },
        { kind: "process" as const, name: "web", stop: "kill 1", start: "npm run dev -- --port 18872" },
      ],
    };
    expect(startCommands(d)).toEqual([
      { name: "gateway", command: "docker compose -p demopilot-x -f a.yml -f b.yml up -d --no-build", background: false },
      { name: "web", command: "npm run dev -- --port 18872", background: true },
    ]);
  });
});

describe("review verdicts", async () => {
  const { reviewVerdict } = await import("../src/pipeline/auto.js");
  it("fails only on blockers that cite a rule", () => {
    const v = reviewVerdict(
      {
        issues: [
          { rule: "A2", severity: "blocker", text: "The chart is missing." },
          { rule: "c8", severity: "blocker", text: "[s03] The super is unreadable." },
          { rule: "", severity: "blocker", text: "I would prefer a bigger logo." },
          { rule: "A9", severity: "blocker", text: "Cites a criterion that does not exist." },
          { rule: "C13", severity: "minor", text: "The result could stay a bit longer." },
        ],
        checked: ["A1 ok"],
      },
      3,
    );
    expect(v.pass).toBe(false);
    expect(v.issues).toEqual(["The chart is missing. (A2)", "[s03] The super is unreadable. (C8)"]);
    expect(v.minor).toEqual(["I would prefer a bigger logo.", "Cites a criterion that does not exist.", "The result could stay a bit longer. (C13)"]);
  });
  it("passes with only minor notes", () => {
    expect(reviewVerdict({ issues: [{ rule: "C15", severity: "minor", text: "x" }], checked: [] }, 0).pass).toBe(true);
  });
});

describe("logo contrast", async () => {
  const { contrastRatio, lowContrastShare, parseHex } = await import("../src/tools/review/contrast.js");
  it("measures the share of a logo that disappears on a background", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 0);
    // A two-color logo: dark lettering (60%) and a green mark (40%).
    const logo = [{ rgb: [24, 40, 24] as [number, number, number], share: 0.6 }, { rgb: [56, 200, 104] as [number, number, number], share: 0.4 }];
    expect(lowContrastShare(logo, parseHex("#102019")!)).toBeCloseTo(0.6);
    expect(lowContrastShare(logo, parseHex("#ffffff")!)).toBe(0);
  });
});
