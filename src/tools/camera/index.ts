// Automatic camera and cursor, derived only from the click log
// (DESIGN.md §3 "Recording and camera", docs/M3-spec.md "Camera rules").
// All coordinates are CSS pixels of the recorded viewport; times are ms in the
// scene's (trimmed, fast-forwarded) timeline.
import type { ClickEvent, SpeedSegment } from "../../schemas/index.js";

export type Size = { w: number; h: number };
export type Keyframe = { tMs: number; scale: number; cx: number; cy: number };
export type Rect = { x: number; y: number; w: number; h: number };

export const CAMERA = {
  establishMs: 1200, // hold the full frame at the start
  leadMs: 700, // start zooming this long before the group's first action
  moveMs: 600, // zoom / pan duration
  lingerMs: 1000, // stay zoomed this long after the group's last action
  // Recordings are 1080p (Chromium screencasts at CSS-pixel size, whatever the
  // device scale factor), so zoom stays moderate to keep text sharp enough.
  minScale: 1.25,
  maxScale: 1.5,
  skipBelowScale: 1.1, // regions too big to zoom into meaningfully
  padding: 80, // around the focus region
  groupGapMs: 1500, // ungrouped actions closer than this belong together
  endHoldMs: 500, // the full frame shows at least this long before the scene ends
};

export type Group = { events: ClickEvent[]; startMs: number; endMs: number; region: Rect };

const evEnd = (e: ClickEvent) => Math.max(e.tMs, e.typingEndMs ?? e.tMs);

export function groupEvents(events: ClickEvent[]): Group[] {
  const sorted = [...events].sort((a, b) => a.tMs - b.tMs);
  const groups: Group[] = [];
  for (const e of sorted) {
    const g = groups[groups.length - 1];
    const sameLabel = g && e.group !== undefined && g.events.some((x) => x.group === e.group);
    const differentLabel = g && e.group !== undefined && g.events.every((x) => x.group !== undefined && x.group !== e.group);
    const close = g && e.tMs - g.endMs <= CAMERA.groupGapMs;
    if (g && (sameLabel || (close && !differentLabel))) {
      g.events.push(e);
      g.endMs = Math.max(g.endMs, evEnd(e));
      g.region = union(g.region, e.rect);
    } else {
      groups.push({ events: [e], startMs: e.tMs, endMs: evEnd(e), region: { ...e.rect } });
    }
  }
  return groups;
}

export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

// Zoom level that frames the region with padding, within the allowed range.
export function scaleFor(region: Rect, view: Size): number {
  const w = region.w + 2 * CAMERA.padding;
  const h = region.h + 2 * CAMERA.padding;
  const fit = Math.min(view.w / w, view.h / h);
  return Math.min(CAMERA.maxScale, Math.max(Math.min(fit, CAMERA.minScale), Math.min(fit, CAMERA.maxScale)));
}

// Keeps the visible area inside the frame.
export function clampCenter(cx: number, cy: number, scale: number, view: Size): { cx: number; cy: number } {
  const hw = view.w / (2 * scale);
  const hh = view.h / (2 * scale);
  return { cx: Math.min(view.w - hw, Math.max(hw, cx)), cy: Math.min(view.h - hh, Math.max(hh, cy)) };
}

export function visibleRect(k: { scale: number; cx: number; cy: number }, view: Size): Rect {
  const w = view.w / k.scale;
  const h = view.h / k.scale;
  return { x: k.cx - w / 2, y: k.cy - h / 2, w, h };
}

export function cameraKeyframes(events: ClickEvent[], durationMs: number, view: Size, speedSegments: SpeedSegment[] = []): Keyframe[] {
  const full = (tMs: number): Keyframe => ({ tMs, scale: 1, cx: view.w / 2, cy: view.h / 2 });
  const kfs: Keyframe[] = [full(0)];
  // Too close to the end to zoom in, linger and get back to the full frame in time.
  const latestStart = durationMs - CAMERA.endHoldMs - CAMERA.moveMs - 300;
  const groups = groupEvents(events).filter((g) => scaleFor(g.region, view) >= CAMERA.skipBelowScale && g.startMs <= latestStart);
  const last = () => kfs[kfs.length - 1];
  const push = (k: Keyframe) => {
    const t = Math.max(k.tMs, last().tMs);
    if (t === last().tMs && kfs.length > 1) kfs[kfs.length - 1] = { ...k, tMs: t };
    else kfs.push({ ...k, tMs: t });
  };

  groups.forEach((g, i) => {
    const scale = scaleFor(g.region, view);
    const c = clampCenter(g.region.x + g.region.w / 2, g.region.y + g.region.h / 2, scale, view);
    const target = { scale, ...c };
    // Zoom in: lead the first action, never before the establishing shot ends.
    const inStart = Math.max(CAMERA.establishMs, g.startMs - CAMERA.leadMs, last().tMs);
    const inEnd = Math.min(Math.max(inStart + 250, g.startMs - 100), inStart + CAMERA.moveMs);
    push({ ...last(), tMs: inStart });
    push({ tMs: inEnd, ...target });

    // Zoom out: after lingering, but full frame before any fast-forwarded wait
    // and before the next group starts zooming in somewhere else.
    let outStart = g.endMs + CAMERA.lingerMs;
    const nextSeg = speedSegments.find((s) => s.endMs > g.endMs);
    if (nextSeg) outStart = Math.min(outStart, nextSeg.startMs - CAMERA.moveMs);
    // Always be back at the full frame a moment before the scene ends.
    outStart = Math.min(outStart, durationMs - CAMERA.moveMs - CAMERA.endHoldMs);
    outStart = Math.max(outStart, inEnd);
    const next = groups[i + 1];
    const nextInStart = next ? Math.max(CAMERA.establishMs, next.startMs - CAMERA.leadMs) : Infinity;
    const outEnd = Math.min(outStart + CAMERA.moveMs, durationMs);
    const waitBetween = nextSeg && next && nextSeg.startMs < next.startMs;
    if (next && !waitBetween && nextInStart <= outEnd) {
      // The next group follows closely: hold here, then pan straight to it.
      push({ tMs: Math.min(outStart, nextInStart), ...target });
      return;
    }
    push({ tMs: outStart, ...target });
    push(full(Math.max(outEnd, outStart + 1)));
  });
  if (last().scale !== 1) push(full(Math.max(last().tMs + 1, durationMs - CAMERA.endHoldMs)));
  return kfs;
}

export const easeInOut = (p: number) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

// Camera state at time t, eased between keyframes.
export function cameraAt(kfs: Keyframe[], tMs: number): { scale: number; cx: number; cy: number } {
  if (tMs <= kfs[0].tMs) return kfs[0];
  for (let i = 1; i < kfs.length; i++) {
    const a = kfs[i - 1];
    const b = kfs[i];
    if (tMs <= b.tMs) {
      const p = b.tMs === a.tMs ? 1 : easeInOut((tMs - a.tMs) / (b.tMs - a.tMs));
      return { scale: a.scale + (b.scale - a.scale) * p, cx: a.cx + (b.cx - a.cx) * p, cy: a.cy + (b.cy - a.cy) * p };
    }
  }
  return kfs[kfs.length - 1];
}

// ---- cursor ----

export type CursorPoint = { tMs: number; x: number; y: number };
const GLIDE_SETTLE_MS = 120; // the recorder pauses this long after a glide

// Cursor path: rests at its start, glides to each event between moveStartMs and
// the event (same easing as the recorder), then stays put.
export function cursorPath(events: ClickEvent[], start: { x: number; y: number }): CursorPoint[] {
  const pts: CursorPoint[] = [{ tMs: 0, ...start }];
  for (const e of [...events].sort((a, b) => a.tMs - b.tMs)) {
    const prev = pts[pts.length - 1];
    const arrive = Math.max(prev.tMs, e.tMs - GLIDE_SETTLE_MS);
    const depart = Math.min(arrive, Math.max(prev.tMs, e.moveStartMs ?? arrive - 500));
    if (depart > prev.tMs) pts.push({ tMs: depart, x: prev.x, y: prev.y });
    pts.push({ tMs: arrive, x: e.x, y: e.y });
  }
  return pts;
}

export function cursorAt(path: CursorPoint[], tMs: number): { x: number; y: number } {
  const xy = (p: CursorPoint) => ({ x: p.x, y: p.y });
  if (tMs <= path[0].tMs) return xy(path[0]);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (tMs <= b.tMs) {
      if (b.x === a.x && b.y === a.y) return xy(a);
      const p = b.tMs === a.tMs ? 1 : easeInOut((tMs - a.tMs) / (b.tMs - a.tMs));
      return { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p };
    }
  }
  return xy(path[path.length - 1]);
}

// ---- checks (docs/M3-spec.md "Programmatic checks") ----

const inside = (r: Rect, v: Rect, tol = 1) => r.x >= v.x - tol && r.y >= v.y - tol && r.x + r.w <= v.x + v.w + tol && r.y + r.h <= v.y + v.h + tol;

export function cameraChecks(kfs: Keyframe[], events: ClickEvent[], view: Size) {
  const frame: Rect = { x: 0, y: 0, w: view.w, h: view.h };
  const outOfFrame = kfs.filter((k) => !inside(visibleRect(k, view), frame)).length;
  const clipped = events.filter((e) => {
    const v = visibleRect(cameraAt(kfs, e.tMs), view);
    // Elements larger than the frame cannot be fully inside; require the click point then.
    const r = e.rect.w > v.w || e.rect.h > v.h ? { x: e.x, y: e.y, w: 0, h: 0 } : e.rect;
    return !inside(r, v);
  }).length;
  const maxScale = Math.max(...kfs.map((k) => k.scale));
  return { outOfFrame, clippedTargets: clipped, maxScale, zooms: kfs.filter((k) => k.scale > 1.01).length };
}
