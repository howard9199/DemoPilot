import { describe, expect, it } from "vitest";
import { MAX_LINE_CHARS, buildCues, groupWords, parseVtt, toVtt, wrapLines } from "../src/tools/subtitles/index.js";
import type { NarrationTimestamps } from "../src/schemas/index.js";

// Evenly timed words, 300 ms each.
const timed = (text: string, start = 0) =>
  text.split(" ").map((t, i) => ({ text: t, startMs: start + i * 300, endMs: start + i * 300 + 280 }));

describe("wrapLines", () => {
  it("keeps short text on one line", () => {
    expect(wrapLines(["Hello", "there."])).toEqual(["Hello there."]);
  });
  it("splits into two lines of at most 42 characters", () => {
    const words = "Ask it about one hundred ninety four matches from the database today".split(" ");
    const lines = wrapLines(words)!;
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(MAX_LINE_CHARS);
  });
  it("prefers breaking after punctuation", () => {
    const words = "Need a quick comparison chart, just ask for one in plain English".split(" ");
    expect(wrapLines(words)).toEqual(["Need a quick comparison chart,", "just ask for one in plain English"]);
  });
  it("returns null when text cannot fit in two lines", () => {
    expect(wrapLines(Array(40).fill("word"))).toBeNull();
  });
});

describe("groupWords", () => {
  it("ends a cue at the end of a sentence", () => {
    const g = groupWords(timed("Meet BadmintonGPT. Ask it anything."));
    expect(g.map((x) => x.map((w) => w.text).join(" "))).toEqual(["Meet BadmintonGPT.", "Ask it anything."]);
  });
  it("never produces a cue longer than two lines of 42 characters", () => {
    const text =
      "BadmintonGPT is an assistant for badminton match analysis, and it can answer questions, compare players, draw charts and find clips from real matches without any setup at all";
    for (const g of groupWords(timed(text))) {
      const lines = wrapLines(g.map((w) => w.text));
      expect(lines).not.toBeNull();
      expect(lines!.length).toBeLessThanOrEqual(2);
    }
  });
  it("breaks overflowing cues at a clause boundary when possible", () => {
    const text = "Describe a play in your own words, such as a cross-court smash by Chou Tien-chen in the final";
    const first = groupWords(timed(text))[0].map((w) => w.text).join(" ");
    expect(first.endsWith(",")).toBe(true);
  });
});

describe("buildCues", () => {
  const n = (sceneId: string, text: string): NarrationTimestamps => ({ sceneId, audioPath: "", durationMs: 0, words: timed(text) });

  it("offsets cues by each scene's start time", () => {
    const cues = buildCues([n("a", "One two."), n("b", "Three four.")], { a: 0, b: 10000 });
    expect(cues[0].startMs).toBe(0);
    expect(cues[1].startMs).toBe(10000);
  });
  it("never overlaps consecutive cues", () => {
    const cues = buildCues([n("a", "One. Two. Three. Four.")], { a: 0 });
    for (let i = 0; i + 1 < cues.length; i++) expect(cues[i].endMs).toBeLessThanOrEqual(cues[i + 1].startMs);
  });
  it("requires a start time for every scene", () => {
    expect(() => buildCues([n("x", "Hi.")], {})).toThrow(/no start time/);
  });
  it("round-trips through WebVTT", () => {
    const cues = buildCues([n("a", "Meet BadmintonGPT. Ask it about matches from the database, and get answers.")], { a: 1500 });
    const back = parseVtt(toVtt(cues));
    expect(back).toEqual(cues);
  });
});
