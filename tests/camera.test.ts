import { describe, expect, it } from "vitest";
import {
  CAMERA,
  cameraAt,
  cameraChecks,
  cameraKeyframes,
  clampCenter,
  cursorAt,
  cursorPath,
  groupEvents,
  scaleFor,
  visibleRect,
} from "../src/tools/camera/index.js";
import type { ClickEvent } from "../src/schemas/index.js";

const view = { w: 1920, h: 1080 };
const ev = (tMs: number, x: number, y: number, over: Partial<ClickEvent> = {}): ClickEvent => ({
  tMs,
  kind: "click",
  x,
  y,
  rect: { x: x - 20, y: y - 15, w: 40, h: 30 },
  matchedBy: "role:button:exact",
  ...over,
});

describe("grouping", () => {
  it("groups by label and by proximity", () => {
    const g = groupEvents([
      ev(2000, 1000, 500, { group: "ask", kind: "type", typingEndMs: 4000 }),
      ev(4500, 1500, 580, { group: "ask" }),
      ev(9000, 900, 400),
      ev(9800, 950, 420),
    ]);
    expect(g.map((x) => x.events.length)).toEqual([2, 2]);
    expect(g[0].endMs).toBe(4500);
  });
  it("splits different labels even when close", () => {
    expect(groupEvents([ev(2000, 100, 100, { group: "a" }), ev(2500, 900, 900, { group: "b" })])).toHaveLength(2);
  });
});

describe("zoom level and bounds", () => {
  it("zooms more into small regions, within limits", () => {
    expect(scaleFor({ x: 0, y: 0, w: 40, h: 30 }, view)).toBe(CAMERA.maxScale);
    const big = scaleFor({ x: 0, y: 0, w: 1300, h: 200 }, view);
    expect(big).toBeGreaterThanOrEqual(CAMERA.minScale);
    expect(big).toBeLessThan(CAMERA.maxScale);
  });
  it("keeps the visible area inside the frame", () => {
    const c = clampCenter(10, 10, 1.8, view);
    const v = visibleRect({ scale: 1.8, ...c }, view);
    expect(v.x).toBeCloseTo(0);
    expect(v.y).toBeCloseTo(0);
  });
});

describe("camera keyframes", () => {
  const events = [ev(2500, 1096, 520, { group: "ask", kind: "type", typingEndMs: 4200 }), ev(4600, 1527, 580, { group: "ask" })];
  const kfs = cameraKeyframes(events, 12000, view, [{ startMs: 5200, endMs: 7700, speed: 4 }]);

  it("holds the full frame at the start", () => {
    expect(cameraAt(kfs, 0).scale).toBe(1);
    expect(cameraAt(kfs, CAMERA.establishMs).scale).toBe(1);
  });
  it("is zoomed in at the moment of each action", () => {
    for (const e of events) expect(cameraAt(kfs, e.tMs).scale).toBeGreaterThan(1.2);
  });
  it("is back to the full frame during fast-forwarded waits and at the end", () => {
    expect(cameraAt(kfs, 5300).scale).toBeCloseTo(1, 5);
    expect(cameraAt(kfs, 11999).scale).toBeCloseTo(1, 5);
  });
  it("has monotonic keyframe times", () => {
    for (let i = 1; i < kfs.length; i++) expect(kfs[i].tMs).toBeGreaterThanOrEqual(kfs[i - 1].tMs);
  });
  it("passes the bounds and visibility checks", () => {
    const c = cameraChecks(kfs, events, view);
    expect(c.outOfFrame).toBe(0);
    expect(c.clippedTargets).toBe(0);
    expect(c.maxScale).toBeGreaterThan(1.2);
  });
  it("pans directly between close groups instead of zooming out", () => {
    const k2 = cameraKeyframes([ev(2000, 300, 300, { group: "a" }), ev(3200, 1600, 800, { group: "b" })], 8000, view);
    const between = cameraAt(k2, 2900).scale;
    expect(between).toBeGreaterThan(1.2);
  });
  it("is back at the full frame at least 0.5 s before the scene ends", () => {
    const k3 = cameraKeyframes([ev(5600, 1500, 300, { group: "late" })], 7600, view);
    expect(cameraAt(k3, 5600).scale).toBeGreaterThan(1.2);
    expect(cameraAt(k3, 7600 - CAMERA.endHoldMs).scale).toBeCloseTo(1, 5);
  });
  it("does not zoom in for an action right before the end", () => {
    const k4 = cameraKeyframes([ev(2500, 900, 500, { group: "a" }), ev(7200, 1500, 300, { group: "late" })], 7600, view);
    expect(cameraAt(k4, 2500).scale).toBeGreaterThan(1.2);
    expect(cameraAt(k4, 7200).scale).toBeCloseTo(1, 5);
  });
  it("does not zoom without events", () => {
    expect(cameraKeyframes([], 5000, view).every((k) => k.scale === 1)).toBe(true);
  });
});

describe("cursor path", () => {
  it("rests, glides to each target, then stays", () => {
    const events = [ev(3000, 1000, 500, { moveStartMs: 2300 }), ev(6000, 1500, 600, { moveStartMs: 5400 })];
    const path = cursorPath(events, { x: 1190, y: 670 });
    expect(cursorAt(path, 0)).toEqual({ x: 1190, y: 670 });
    expect(cursorAt(path, 2200)).toEqual({ x: 1190, y: 670 });
    expect(cursorAt(path, 3000)).toEqual({ x: 1000, y: 500 });
    const mid = cursorAt(path, 2600);
    expect(mid.x).toBeLessThan(1190);
    expect(mid.x).toBeGreaterThan(1000);
    expect(cursorAt(path, 5000)).toEqual({ x: 1000, y: 500 });
    expect(cursorAt(path, 9000)).toEqual({ x: 1500, y: 600 });
  });
  it("falls back to a short glide without moveStartMs", () => {
    const path = cursorPath([ev(3000, 100, 100)], { x: 500, y: 500 });
    expect(cursorAt(path, 2300)).toEqual({ x: 500, y: 500 });
    expect(cursorAt(path, 2880)).toEqual({ x: 100, y: 100 });
  });
});
