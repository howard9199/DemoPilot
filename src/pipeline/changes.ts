// Applies user changes to a run (DESIGN.md §7 "Redo scope", docs/M4-spec.md).
// A change edits the storyboard and the run state, and resets the steps that
// must run again. Every production step keeps per-scene progress (narration,
// recording, approved clip hash), so resetting a step only redoes the scenes
// whose inputs actually changed; clips of untouched scenes hit the render cache.
import { countWords, type Change, type Preferences, type Storyboard } from "../schemas/index.js";
import { AUTO_STEP_NAMES, type RunState } from "./state.js";

export type ApplyResult = {
  state: RunState;
  storyboard: Storyboard;
  affectedScenes: string[];
  resetSteps: string[];
  deleteFiles: string[]; // paths relative to the run directory
};

export class ChangeError extends Error {}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

// Resets a step and every later step (review points included).
function resetFrom(state: RunState, step: (typeof AUTO_STEP_NAMES)[number]): string[] {
  const order = state.stepOrder ?? [...AUTO_STEP_NAMES];
  const i = order.indexOf(step);
  if (i < 0) throw new ChangeError(`unknown step ${step}`);
  const reset: string[] = [];
  for (const n of order.slice(i)) {
    const st = state.steps[n];
    if (st && st.status !== "pending") reset.push(n);
    state.steps[n] = { status: "pending", attempts: 0 };
    if (n.startsWith("review-") && state.reviews[n]) state.reviews[n] = { status: "pending" };
  }
  return reset;
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

// Acceptance criteria that quote text the user just replaced no longer apply:
// a criterion goes when it contains the old text or quotes most of it.
export function dropStaleAcceptance(acceptance: string[], oldText: string | undefined): string[] {
  if (!oldText?.trim()) return acceptance;
  const old = norm(oldText);
  return acceptance.filter((a) => {
    const quoted = [...a.matchAll(/["“'‘]([^"”]{6,}?)["”'’](?=[\s.,;:)]|$)/g)].map((m) => norm(m[1]));
    // A quoted fragment counts only when it is most of the old text, not a
    // name that also appears in it (such as the product name).
    return !(norm(a).includes(old) || quoted.some((q) => old.includes(q) && q.length >= 0.6 * old.length));
  });
}

// Criteria that quote any on-screen text the user replaced, whoever wrote them
// (the Director, or an agent that rewrote the list later). A criterion that
// quotes the current text stays even if it also matches an older one.
export function withoutReplacedTexts(acceptance: string[], replaced: string[], current: string): string[] {
  const cur = norm(current);
  return acceptance.filter((a) => (cur && norm(a).includes(cur)) || replaced.every((t) => norm(t) === cur || dropStaleAcceptance([a], t).length > 0));
}

const atLeastOne = (acceptance: string[]) => (acceptance.length ? acceptance : ["The scene shows what its narration says."]);

export function applyChange(stateIn: RunState, storyboardIn: Storyboard, change: Change): ApplyResult {
  const state = clone(stateIn);
  const storyboard = clone(storyboardIn);
  const sceneOf = (id: string) => {
    const s = storyboard.scenes.find((x) => x.id === id);
    if (!s) throw new ChangeError(`unknown scene ${id}`);
    return s;
  };
  const sceneState = (id: string) => (state.scenes[id] ??= { status: "approved" });
  // On-screen texts the user replaced in this scene: recorded ones, and the
  // user's own earlier texts in the change log.
  const replacedTexts = (id: string) => [
    ...(sceneState(id).replacedTexts ?? []),
    ...changesForCurrentPlan(state.changeLog, id).flatMap((c) => (c.change.type === "onScreenText" && c.change.sceneId === id ? [c.change.text] : [])),
  ];
  const cleanAcceptance = (s: Storyboard["scenes"][number], list: string[]) => atLeastOne(withoutReplacedTexts(list, replacedTexts(s.id), s.onScreenText ?? ""));
  let affected: string[] = [];
  let resetSteps: string[] = [];
  const deleteFiles: string[] = [];

  switch (change.type) {
    case "narration": {
      const s = sceneOf(change.sceneId);
      const words = countWords(change.text);
      if (words > s.narrationWordLimit) throw new ChangeError(`scene ${s.id}: narration has ${words} words, the limit is ${s.narrationWordLimit}`);
      s.acceptance = change.acceptance ? cleanAcceptance(s, change.acceptance) : atLeastOne(dropStaleAcceptance(s.acceptance, s.narration));
      s.narration = change.text;
      const st = sceneState(s.id);
      if (st.narration) st.prevNarrationMs = st.narration.durationMs;
      delete st.narration;
      deleteFiles.push(`scenes/${s.id}/narration.mp3`, `scenes/${s.id}/timestamps.json`);
      affected = [s.id];
      resetSteps = resetFrom(state, "narration");
      break;
    }
    case "onScreenText": {
      const s = sceneOf(change.sceneId);
      const text = change.text.trim();
      const st = sceneState(s.id);
      if (s.onScreenText?.trim() && s.onScreenText.trim() !== text) st.replacedTexts = [...new Set([...(st.replacedTexts ?? []), s.onScreenText.trim()])];
      s.onScreenText = text;
      s.acceptance = cleanAcceptance(s, [...(change.acceptance ?? s.acceptance), ...(!change.acceptance && text ? [`The on-screen text reads exactly "${text}".`] : [])]);
      // Written into the spec by the program; the Motion Designer is asked only if it does not fit.
      st.userText = text;
      affected = [s.id];
      resetSteps = resetFrom(state, "scenes");
      break;
    }
    case "motion": {
      const s = sceneOf(change.sceneId);
      const st = sceneState(s.id);
      st.motionRequest = [st.motionRequest, change.instructions].filter(Boolean).join("\n");
      if (change.acceptance) s.acceptance = cleanAcceptance(s, change.acceptance);
      affected = [s.id];
      resetSteps = resetFrom(state, "scenes");
      break;
    }
    case "style": {
      state.styleRequest = change.instructions;
      for (const s of storyboard.scenes) delete sceneState(s.id).approvedClip;
      affected = storyboard.scenes.map((s) => s.id);
      resetSteps = resetFrom(state, "style");
      break;
    }
    case "steps": {
      const s = sceneOf(change.sceneId);
      if (s.type !== "screen") throw new ChangeError(`scene ${s.id} is not a screen recording`);
      s.steps = change.steps;
      if (change.acceptance) s.acceptance = cleanAcceptance(s, change.acceptance);
      const st = sceneState(s.id);
      st.status = "approved"; // must be rehearsed again
      if (change.note) st.operatorRequest = change.note;
      delete st.recording;
      delete st.approvedClip;
      affected = [s.id];
      resetSteps = resetFrom(state, "rehearse");
      break;
    }
    case "rerecord": {
      const s = sceneOf(change.sceneId);
      if (s.type !== "screen") throw new ChangeError(`scene ${s.id} is not a screen recording`);
      const st = sceneState(s.id);
      st.operatorRequest = [st.operatorRequest, change.instructions].filter(Boolean).join("\n");
      affected = [s.id];
      if (!st.recording) {
        // Nothing recorded yet (rehearsal review): rehearse this scene again.
        st.status = "approved";
        resetSteps = resetFrom(state, "rehearse");
        break;
      }
      delete st.recording;
      delete st.approvedClip;
      resetSteps = resetFrom(state, "record");
      break;
    }
    case "order": {
      const ids = storyboard.scenes.map((s) => s.id).sort();
      if (JSON.stringify([...change.sceneIds].sort()) !== JSON.stringify(ids)) throw new ChangeError("order must list every scene exactly once");
      change.sceneIds.forEach((id, i) => (sceneOf(id).order = i + 1));
      resetSteps = resetFrom(state, "subtitles");
      break;
    }
    case "remove": {
      sceneOf(change.sceneId);
      if (storyboard.scenes.length <= 1) throw new ChangeError("cannot remove the last scene");
      storyboard.scenes = storyboard.scenes.filter((s) => s.id !== change.sceneId);
      [...storyboard.scenes].sort((a, b) => a.order - b.order).forEach((s, i) => (s.order = i + 1));
      delete state.scenes[change.sceneId];
      resetSteps = resetFrom(state, "subtitles");
      break;
    }
    case "accept": {
      const s = sceneOf(change.sceneId);
      const st = sceneState(s.id);
      st.approvedClip = change.clipHash;
      st.acceptedClip = change.clipHash;
      st.status = "produced";
      delete st.motionRequest;
      affected = [s.id];
      resetSteps = resetFrom(state, "scenes");
      break;
    }
    case "replan": {
      state.replanRequest = change.instructions;
      affected = storyboard.scenes.map((s) => s.id);
      state.scenes = {};
      resetSteps = resetFrom(state, "direct");
      break;
    }
  }
  return { state, storyboard, affectedScenes: affected, resetSteps, deleteFiles };
}

// After new narration: re-record a screen scene when the narration no longer
// fits the recording or its length changed by more than 20%.
export function needsRerecord(prevNarrationMs: number | undefined, newNarrationMs: number, recordingMs: number | undefined): boolean {
  if (recordingMs === undefined) return false;
  if (newNarrationMs + 500 > recordingMs) return true;
  if (!prevNarrationMs) return false;
  return Math.abs(newNarrationMs - prevNarrationMs) / prevNarrationMs > 0.2;
}

// ---- review points (docs/M4-spec.md) ----

// Default video length when the user has not chosen one (also used by auto.ts).
export const DEFAULT_TARGET_DURATION_S = 45;

// Brief choices with "not set" and "the default" made equal, so an untouched
// form never looks like a change. featureIds stays null when unset: that means
// "the Director decides", which differs from an explicit list.
export function normalizeBrief(p: Preferences) {
  const text = (v?: string) => (v ?? "").trim();
  return {
    featureIds: p.featureIds ? [...p.featureIds].sort() : null,
    customFeatures: [...(p.customFeatures ?? [])].map((c) => c.trim()).sort(),
    audience: text(p.audience),
    targetDurationS: p.targetDurationS ?? DEFAULT_TARGET_DURATION_S,
    notes: text(p.notes),
  };
}

// Brief choices that differ between what the storyboard was planned with and the new choices.
export function briefChoicesChanged(planned: Preferences, next: Preferences): string[] {
  const a = normalizeBrief(planned);
  const b = normalizeBrief(next);
  return (Object.keys(a) as (keyof typeof a)[]).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

// A re-plan when the choices differ from the ones the current storyboard was
// planned with; null when there is no storyboard yet or nothing differs.
// `planned` choices come from state.plannedPreferences (runs from before that
// field existed were planned with the defaults, i.e. {}).
export function replanForBrief(planned: Preferences, next: Preferences, hasStoryboard: boolean): Change | null {
  if (!hasStoryboard) return null;
  const changed = briefChoicesChanged(planned, next);
  if (!changed.length) return null;
  return { type: "replan", instructions: `The user changed the brief choices (${changed.join(", ")}). Plan the video again for the new choices.` };
}

// Upload or replacement of an image: clips that use it get a new hash, so the
// scenes step and everything after it run again (untouched clips hit the cache).
export function resetForAssetChange(stateIn: RunState): { state: RunState; resetSteps: string[] } {
  const state = clone(stateIn);
  return { state, resetSteps: resetFrom(state, "scenes") };
}

// Makes a review point wait for the user again (after edits or feedback on it),
// so the run comes back to that page with fresh data.
export function reopenReview(state: RunState, point: string): RunState {
  const next = clone(state);
  if (next.steps[point]) next.steps[point] = { status: "pending", attempts: 0 };
  next.reviews[point] = { status: "pending" };
  return next;
}

// Whether a review point can be approved now: the run is waiting there, or the
// point was reached before (its step ran or was approved).
export function canApprove(state: RunState, point: string): boolean {
  return state.waiting === point || state.steps[point]?.status === "done" || state.reviews[point]?.status === "approved";
}

// ---- status shown on the website ----

export type RunnerStatus = "running" | "thinking" | "waiting" | "failed" | "done" | null;
export type RunStatus = "running" | "thinking" | "waiting" | "failed" | "done" | "stopped";
export type PointStatus = "waiting" | "approved" | "updating" | "outdated" | "not-reached";

// What the run is doing, derived from the state file and the in-memory runner
// (the runner is gone after a server restart, so "stopped" covers that case).
export function runStatus(state: RunState, runner: RunnerStatus): RunStatus {
  if (runner === "running" || runner === "thinking") return runner;
  if (runner === "failed") return "failed";
  if (state.waiting) return "waiting";
  const order = state.stepOrder ?? Object.keys(state.steps);
  if (order.every((n) => state.steps[n]?.status === "done")) return "done";
  return "stopped";
}

// One review point's status. A point is "updating" when it was reached before
// and its step is pending again while the pipeline works towards it, and
// "outdated" when that happens but nothing is running.
export function pointStatus(state: RunState, point: string, run: RunStatus): PointStatus {
  const step = state.steps[point]?.status;
  const reached = !!state.reviews[point];
  if (state.waiting === point && run === "waiting") return "waiting";
  if (step === "done" && state.reviews[point]?.status === "approved") return "approved";
  if (reached && step !== "done") return run === "running" || run === "thinking" ? "updating" : state.waiting === point ? "waiting" : "outdated";
  return "not-reached";
}

// The step the pipeline is working on, if any.
export function currentStep(state: RunState): string | null {
  const order = state.stepOrder ?? Object.keys(state.steps);
  return order.find((n) => state.steps[n]?.status === "running") ?? null;
}

// User changes that still apply to the current plan: everything after the last
// re-plan (a re-plan replaces all scenes, and new scenes may reuse old ids).
// With a scene id, only changes to that scene and whole-video changes.
export function changesForCurrentPlan(log: RunState["changeLog"], sceneId?: string): RunState["changeLog"] {
  let start = 0;
  log.forEach((c, i) => {
    if (c.change.type === "replan") start = i + 1;
  });
  return log.slice(start).filter((c) => !sceneId || c.affectedScenes.includes(sceneId) || !("sceneId" in c.change));
}
