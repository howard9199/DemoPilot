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
