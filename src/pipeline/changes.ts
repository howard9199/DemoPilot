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

export function applyChange(stateIn: RunState, storyboardIn: Storyboard, change: Change): ApplyResult {
  const state = clone(stateIn);
  const storyboard = clone(storyboardIn);
  const sceneOf = (id: string) => {
    const s = storyboard.scenes.find((x) => x.id === id);
    if (!s) throw new ChangeError(`unknown scene ${id}`);
    return s;
  };
  const sceneState = (id: string) => (state.scenes[id] ??= { status: "approved" });
  let affected: string[] = [];
  let resetSteps: string[] = [];
  const deleteFiles: string[] = [];

  switch (change.type) {
    case "narration": {
      const s = sceneOf(change.sceneId);
      const words = countWords(change.text);
      if (words > s.narrationWordLimit) throw new ChangeError(`scene ${s.id}: narration has ${words} words, the limit is ${s.narrationWordLimit}`);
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
      s.onScreenText = change.text;
      const st = sceneState(s.id);
      st.motionRequest = [st.motionRequest, `Use exactly this on-screen text: "${change.text}".`].filter(Boolean).join("\n");
      affected = [s.id];
      resetSteps = resetFrom(state, "scenes");
      break;
    }
    case "motion": {
      const s = sceneOf(change.sceneId);
      const st = sceneState(s.id);
      st.motionRequest = [st.motionRequest, change.instructions].filter(Boolean).join("\n");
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

// Brief choices that change what the video is about.
export function briefChoicesChanged(prev: Preferences, next: Preferences): string[] {
  const norm = (v: unknown) => JSON.stringify(Array.isArray(v) ? [...v].sort() : (v ?? null));
  const keys: (keyof Preferences)[] = ["featureIds", "customFeatures", "audience", "targetDurationS", "notes"];
  return keys.filter((k) => k in next && norm(next[k]) !== norm(prev[k]));
}

// A re-plan when brief choices change after the storyboard was already written;
// null when nothing needs to be redone (no plan yet, or nothing changed).
export function replanForBrief(prev: Preferences, next: Preferences, planned: boolean): Change | null {
  if (!planned) return null;
  const changed = briefChoicesChanged(prev, next);
  if (!changed.length) return null;
  return { type: "replan", instructions: `The user changed the brief choices (${changed.join(", ")}). Plan the video again for the new choices.` };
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
