import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ActionScriptSchema,
  ClickLogSchema,
  NarrationTimestampsSchema,
  StoryboardSchema,
  countWords,
  parseOrThrow,
} from "../src/schemas/index.js";

const fixture = path.join(__dirname, "..", "fixtures", "badmintongpt");
const scene = (over: Record<string, unknown> = {}) => ({
  id: "s01",
  order: 1,
  type: "screen",
  narration: "Hello world.",
  narrationWordLimit: 10,
  acceptance: ["something visible"],
  estimatedDurationS: 5,
  status: "approved",
  ...over,
});
const board = (scenes: unknown[]) => ({ language: "en", targetDurationS: 40, resolution: { width: 1920, height: 1080 }, scenes });

describe("storyboard schema", () => {
  it("accepts the BadmintonGPT fixture", () => {
    const sb = JSON.parse(fs.readFileSync(path.join(fixture, "storyboard.json"), "utf8"));
    expect(() => parseOrThrow(StoryboardSchema, sb, "fixture")).not.toThrow();
  });
  it("rejects narration over the word limit", () => {
    const r = StoryboardSchema.safeParse(board([scene({ narration: "one two three", narrationWordLimit: 2 })]));
    expect(r.success).toBe(false);
  });
  it("rejects non-English language and other resolutions", () => {
    expect(StoryboardSchema.safeParse({ ...board([scene()]), language: "zh" }).success).toBe(false);
    expect(StoryboardSchema.safeParse({ ...board([scene()]), resolution: { width: 1280, height: 720 } }).success).toBe(false);
  });
  it("rejects duplicate scene ids and orders", () => {
    expect(StoryboardSchema.safeParse(board([scene(), scene({ order: 2 })])).success).toBe(false);
    expect(StoryboardSchema.safeParse(board([scene(), scene({ id: "s02" })])).success).toBe(false);
  });
  it("rejects unknown scene status and type", () => {
    expect(StoryboardSchema.safeParse(board([scene({ status: "finished" })])).success).toBe(false);
    expect(StoryboardSchema.safeParse(board([scene({ type: "video" })])).success).toBe(false);
  });
  it("names the bad field in errors", () => {
    expect(() => parseOrThrow(StoryboardSchema, board([scene({ estimatedDurationS: -1 })]), "sb")).toThrow(/scenes\.0\.estimatedDurationS/);
  });
  it("counts words", () => {
    expect(countWords("  a b\nc ")).toBe(3);
    expect(countWords("")).toBe(0);
  });
});

describe("action script schema", () => {
  it("accepts every fixture action script", () => {
    for (const f of fs.readdirSync(path.join(fixture, "action-scripts"))) {
      const j = JSON.parse(fs.readFileSync(path.join(fixture, "action-scripts", f), "utf8"));
      expect(() => parseOrThrow(ActionScriptSchema, j, f)).not.toThrow();
    }
  });
  it("rejects unknown step kinds and missing targets", () => {
    const base = { sceneId: "s01", startUrl: "http://localhost:3000/", viewport: { width: 1920, height: 1080 } };
    expect(ActionScriptSchema.safeParse({ ...base, steps: [{ kind: "drag", target: "x" }] }).success).toBe(false);
    expect(ActionScriptSchema.safeParse({ ...base, steps: [{ kind: "click" }] }).success).toBe(false);
    expect(ActionScriptSchema.safeParse({ ...base, steps: [] }).success).toBe(false);
    expect(ActionScriptSchema.safeParse({ ...base, startUrl: "not a url", steps: [{ kind: "pause", ms: 1 }] }).success).toBe(false);
  });
});

describe("click log and timestamps schemas", () => {
  it("defaults speedSegments to an empty list", () => {
    const r = ClickLogSchema.parse({ sceneId: "s01", syncMarkerMs: 1200, durationMs: 9000, events: [] });
    expect(r.speedSegments).toEqual([]);
  });
  it("validates click events", () => {
    const ev = { tMs: 10, kind: "click", x: 1, y: 2, rect: { x: 0, y: 0, w: 5, h: 5 }, matchedBy: "role:button:exact" };
    expect(ClickLogSchema.safeParse({ sceneId: "s", syncMarkerMs: 0, durationMs: 1, events: [ev] }).success).toBe(true);
    expect(ClickLogSchema.safeParse({ sceneId: "s", syncMarkerMs: 0, durationMs: 1, events: [{ ...ev, kind: "scroll" }] }).success).toBe(false);
  });
  it("validates narration timestamps", () => {
    expect(NarrationTimestampsSchema.safeParse({ sceneId: "s", audioPath: "a.mp3", durationMs: 10, words: [{ text: "a", startMs: 0, endMs: 5 }] }).success).toBe(true);
    expect(NarrationTimestampsSchema.safeParse({ sceneId: "s", audioPath: "a.mp3", durationMs: -1, words: [] }).success).toBe(false);
  });
});
