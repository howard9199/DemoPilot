import { describe, expect, it } from "vitest";
import { fitDuration, floorMs, tooLongMessage } from "../src/pipeline/fit.js";

describe("keeping the video within 60 s", () => {
  // The run that ended at 62.5 s: cards held past their narration.
  const scenes = [
    { id: "s01", type: "title" as const, lengthMs: 5700, minMs: floorMs("title", 5200) },
    { id: "s02", type: "screen" as const, lengthMs: 11700, minMs: floorMs("screen", 10100, 8000) },
    { id: "s03", type: "screen" as const, lengthMs: 11600, minMs: floorMs("screen", 10400, 9000) },
    { id: "s04", type: "transition" as const, lengthMs: 2200, minMs: floorMs("transition", 1600) },
    { id: "s05", type: "screen" as const, lengthMs: 11100, minMs: floorMs("screen", 9500, 7000) },
    { id: "s06", type: "screen" as const, lengthMs: 12600, minMs: floorMs("screen", 12100, 10000) },
    { id: "s07", type: "title" as const, lengthMs: 7600, minMs: floorMs("title", 7100) },
  ];
  it("shortens holds, cards first, until the total fits", () => {
    const r = fitDuration(scenes);
    expect(r.fits).toBe(true);
    expect(r.totalMs).toBeLessThanOrEqual(60000 - 7 * 40);
    // Cards cannot go below their narration: here the time comes from recording ends.
    expect(r.lengthsMs.s01).toBe(5700);
    expect(r.lengthsMs.s02).toBeLessThan(11700);
    expect(r.lengthsMs.s02).toBeGreaterThanOrEqual(10600);
  });
  it("leaves a video that fits alone", () => {
    const r = fitDuration(scenes, 70000);
    expect(r.lengthsMs).toEqual(Object.fromEntries(scenes.map((s) => [s.id, s.lengthMs])));
  });
  it("reports what to shorten when holds are not enough", () => {
    const r = fitDuration(scenes, 50000);
    expect(r.fits).toBe(false);
    const msg = tooLongMessage(r, [{ id: "s06", narrationMs: 12100 }, { id: "s01", narrationMs: 5200 }], 50000);
    expect(msg).toMatch(/over the 50 s limit/);
    expect(msg).toMatch(/s06 12\.1 s/);
  });
  it("keeps a moment after the last action of a recording", () => {
    expect(floorMs("screen", 4000, 9000)).toBe(10500);
    expect(floorMs("transition", 0)).toBe(800);
  });
});
