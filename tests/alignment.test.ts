import { describe, expect, it } from "vitest";
import {
  MAX_OVERRUN_RATIO,
  firstFrameAfterMarker,
  holdMsAfterLastAction,
  mapRawToOutput,
  outputSegments,
  recordingOverrun,
  sceneDurationMs,
  speedSpanFor,
} from "../src/tools/recorder/timeline.js";
import { alignWords, repairZeroLength } from "../src/tools/tts/align.js";
import { layoutScenes } from "../src/tools/compose/index.js";
import { parseTarget } from "../src/tools/browser/locate.js";
import type { Storyboard } from "../src/schemas/index.js";

describe("scene length follows narration", () => {
  it("uses narration + 0.5 s when the recording is shorter", () => {
    expect(sceneDurationMs(10000, 7000)).toBe(10500);
  });
  it("uses the recording when it is longer", () => {
    expect(sceneDurationMs(10000, 11800)).toBe(11800);
  });
  it("holds after the last action until narration + 0.5 s", () => {
    expect(holdMsAfterLastAction(6000, 10000)).toBe(4500);
    expect(holdMsAfterLastAction(12000, 10000)).toBe(0);
  });
  it("fails recordings more than 20% longer than narration", () => {
    expect(MAX_OVERRUN_RATIO).toBe(1.2);
    expect(recordingOverrun(10000, 12000).pass).toBe(true);
    expect(recordingOverrun(10000, 12001).pass).toBe(false);
    expect(recordingOverrun(0, 5000).pass).toBe(true);
  });
});

describe("sync marker", () => {
  it("starts the video at the first frame after the marker", () => {
    expect(firstFrameAfterMarker([false, false, true, true, true, false, false])).toBe(5);
  });
  it("ignores frames before the marker and reports a missing marker", () => {
    expect(firstFrameAfterMarker([false, false])).toBe(-1);
    expect(firstFrameAfterMarker([true, true])).toBe(-1);
  });
});

describe("fast-forwarded waits", () => {
  it("only speeds up waits longer than maxShownMs", () => {
    expect(speedSpanFor(1000, 2000, 3000)).toBeNull();
    expect(speedSpanFor(1000, 2000, undefined)).toBeNull();
    expect(speedSpanFor(1000, 13000, 3000)).toEqual({ startMs: 1000, endMs: 13000, speed: 4 });
  });
  it("maps raw times onto the output timeline", () => {
    const spans = [{ startMs: 1000, endMs: 13000, speed: 4 }];
    expect(mapRawToOutput(500, spans)).toBe(500);
    expect(mapRawToOutput(5000, spans)).toBe(2000); // 1000 + 4000/4
    expect(mapRawToOutput(13000, spans)).toBe(4000);
    expect(mapRawToOutput(14000, spans)).toBe(5000);
  });
  it("reports segments in output time", () => {
    const spans = [
      { startMs: 1000, endMs: 13000, speed: 4 },
      { startMs: 15000, endMs: 25000, speed: 5 },
    ];
    expect(outputSegments(spans)).toEqual([
      { startMs: 1000, endMs: 4000, speed: 4 },
      { startMs: 6000, endMs: 8000, speed: 5 },
    ]);
  });
});

describe("word alignment from Fish timestamps", () => {
  it("maps punctuation-stripped segments back to the original words", () => {
    const words = alignWords("Meet BadmintonGPT. It's fast!", [
      { text: "Meet", start: 0, end: 0.4 },
      { text: "BadmintonGPT", start: 0.4, end: 1.8 },
      { text: "Its", start: 2.0, end: 2.3 },
      { text: "fast", start: 2.3, end: 2.8 },
    ]);
    expect(words).toEqual([
      { text: "Meet", startMs: 0, endMs: 400 },
      { text: "BadmintonGPT.", startMs: 400, endMs: 1800 },
      { text: "It's", startMs: 2000, endMs: 2300 },
      { text: "fast!", startMs: 2300, endMs: 2800 },
    ]);
  });
  it("keeps word times monotonic when segments differ from the text", () => {
    const words = alignWords("From 2022 to 2024.", [
      { text: "From", start: 0, end: 0.3 },
      { text: "twenty", start: 0.3, end: 0.6 },
      { text: "twenty two", start: 0.6, end: 1.2 },
      { text: "to", start: 1.2, end: 1.3 },
      { text: "twenty twenty four", start: 1.3, end: 2.2 },
    ]);
    expect(words).toHaveLength(4);
    for (let i = 1; i < words.length; i++) expect(words[i].startMs).toBeGreaterThanOrEqual(words[i - 1].endMs);
    expect(words[3].endMs).toBeLessThanOrEqual(2200);
  });
  it("spreads zero-length words over the following gap", () => {
    const fixed = repairZeroLength(
      [
        { text: "from", startMs: 5360, endMs: 5600 },
        { text: "to", startMs: 6640, endMs: 6640 },
        { text: "2024,", startMs: 6640, endMs: 6640 },
        { text: "and", startMs: 8480, endMs: 8560 },
      ],
      9000,
    );
    expect(fixed[1].startMs).toBe(6640);
    expect(fixed[2].endMs).toBe(8480);
    expect(fixed[2].endMs - fixed[2].startMs).toBeGreaterThan(fixed[1].endMs - fixed[1].startMs);
  });
});

describe("timeline layout", () => {
  it("places scenes back to back on whole frames", () => {
    const sb = {
      language: "en",
      targetDurationS: 30,
      resolution: { width: 1920, height: 1080 },
      scenes: [
        { id: "b", order: 2, type: "screen", narration: "", narrationWordLimit: 1, acceptance: [], estimatedDurationS: 1, status: "approved" },
        { id: "a", order: 1, type: "screen", narration: "", narrationWordLimit: 1, acceptance: [], estimatedDurationS: 1, status: "approved" },
      ],
    } as Storyboard;
    const asset = (id: string, ms: number) => ({ sceneId: id, videoPath: null, audioPath: null, durationMs: ms, speedSegments: [] });
    const l = layoutScenes(sb, [asset("a", 10010), asset("b", 5000)]);
    expect(l.map((x) => x.scene.id)).toEqual(["a", "b"]);
    expect(l[0].durationInFrames).toBe(301);
    expect(l[1].startFrame).toBe(301);
    expect(l[1].startMs).toBe(10033);
  });
});

describe("visible-name targets", () => {
  it("parses plain names, regexes and css escapes", () => {
    expect(parseTarget("Send message")).toEqual({ kind: "name", name: "Send message" });
    expect(parseTarget("/Used \\d+ tools/i")).toEqual({ kind: "name", name: /Used \d+ tools/i });
    expect(parseTarget("css:video")).toEqual({ kind: "css", css: "video" });
  });
});
