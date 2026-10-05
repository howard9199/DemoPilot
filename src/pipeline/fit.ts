// Keeps the video within its length limit (docs/RELIABILITY-AND-OPENAI.md 1.3).
// Narration fixes most of the length; what can give is the time a scene holds
// after its narration: title, transition and image cards down to a short
// minimum, and the end of a screen recording down to a moment after its last
// action. Only when that is not enough does the user have to shorten something.
import { NARRATION_TAIL_MS } from "../tools/recorder/timeline.js";

export const MAX_VIDEO_MS = 60000;
// Shortest a card may become when the video is too long.
export const CARD_FLOOR_MS = { title: 2500, transition: 800, image: 3000 } as const;
// A screen recording keeps at least this long after its last action.
export const AFTER_LAST_ACTION_MS = 1500;
// Frames are rounded up per scene; keep this much per scene in reserve.
const FRAME_SLACK_MS = 40;

export type FitScene = {
  id: string;
  type: "title" | "transition" | "image" | "screen";
  lengthMs: number; // current length on the timeline
  minMs: number; // shortest it may become
};

export type FitResult = { fits: boolean; totalMs: number; overMs: number; lengthsMs: Record<string, number> };

// The scene's floor: its narration plus the tail, and for cards the card minimum,
// for recordings the end of the last action plus a moment to see the result.
export function floorMs(type: FitScene["type"], narrationMs: number, lastActionEndMs = 0): number {
  const spoken = narrationMs > 0 ? narrationMs + NARRATION_TAIL_MS : 0;
  return type === "screen" ? Math.max(spoken, lastActionEndMs + AFTER_LAST_ACTION_MS) : Math.max(spoken, CARD_FLOOR_MS[type]);
}

// Shortens cards first, then the ends of recordings, until the total fits.
export function fitDuration(scenes: FitScene[], maxMs = MAX_VIDEO_MS): FitResult {
  const limit = maxMs - FRAME_SLACK_MS * scenes.length;
  const lengthsMs = Object.fromEntries(scenes.map((s) => [s.id, s.lengthMs]));
  let total = scenes.reduce((a, s) => a + s.lengthMs, 0);
  const order = [...scenes.filter((s) => s.type !== "screen"), ...scenes.filter((s) => s.type === "screen")];
  for (const s of order) {
    if (total <= limit) break;
    const cut = Math.min(total - limit, Math.max(0, s.lengthMs - s.minMs));
    lengthsMs[s.id] = s.lengthMs - cut;
    total -= cut;
  }
  return { fits: total <= limit, totalMs: total, overMs: Math.max(0, total - limit), lengthsMs };
}

// What the user is told when shortening holds is not enough.
export function tooLongMessage(r: FitResult, narrations: { id: string; narrationMs: number }[], maxMs = MAX_VIDEO_MS): string {
  const longest = [...narrations].sort((a, b) => b.narrationMs - a.narrationMs).slice(0, 3);
  return (
    `the video would last ${(r.totalMs / 1000).toFixed(1)} s, ${(r.overMs / 1000).toFixed(1)} s over the ${maxMs / 1000} s limit, ` +
    `even with title and transition cards and the ends of screen recordings shortened. ` +
    `Shorten the narration of the longest scenes (${longest.map((n) => `${n.id} ${(n.narrationMs / 1000).toFixed(1)} s`).join(", ")}) on the Storyboard page, or remove a scene.`
  );
}
