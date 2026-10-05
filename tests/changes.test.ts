import { describe, expect, it } from "vitest";
import { applyChange, briefChoicesChanged, changesForCurrentPlan, canApprove, ChangeError, currentStep, needsRerecord, pointStatus, reopenReview, replanForBrief, resetForAssetChange, runStatus } from "../src/pipeline/changes.js";
import { StateStore, type RunState } from "../src/pipeline/state.js";
import type { Change, Storyboard } from "../src/schemas/index.js";

const sb: Storyboard = {
  language: "en",
  targetDurationS: 40,
  resolution: { width: 1920, height: 1080 },
  scenes: [
    { id: "s01", order: 1, type: "title", narration: "Meet Jotter.", narrationWordLimit: 9, onScreenText: "Jotter", acceptance: ["logo"], estimatedDurationS: 4, status: "approved" },
    { id: "s02", order: 2, type: "screen", narration: "Write a note and add it.", narrationWordLimit: 28, steps: ["Type a note"], acceptance: ["note"], estimatedDurationS: 12, status: "approved" },
    { id: "s03", order: 3, type: "transition", narration: "", narrationWordLimit: 3, onScreenText: "Pin it", acceptance: ["text"], estimatedDurationS: 1.5, status: "approved" },
    { id: "s04", order: 4, type: "screen", narration: "Pin what matters.", narrationWordLimit: 28, steps: ["Click Pin"], acceptance: ["pinned"], estimatedDurationS: 12, status: "approved" },
  ],
};

// A run that finished everything.
function doneState(): RunState {
  const st = StateStore.fresh("r", "/p", "auto");
  for (const k of Object.keys(st.steps)) st.steps[k] = { status: "done", attempts: 1 };
  for (const s of sb.scenes) {
    st.scenes[s.id] = {
      status: "composed",
      narration: { durationMs: 3000, finishedAt: "t" },
      approvedClip: `clip-${s.id}`,
      ...(s.type === "screen" ? { recording: { durationMs: 12000, finishedAt: "t", attempts: 1 } } : {}),
    };
  }
  for (const r of ["review-brief", "review-storyboard", "review-rehearsal", "review-roughcut", "review-final"]) st.reviews[r] = { status: "approved" };
  return st;
}
const untouched = (before: RunState, after: RunState, ids: string[]) => {
  for (const id of ids) expect(after.scenes[id]).toEqual(before.scenes[id]);
};

describe("redo scope of changes", () => {
  it("narration: only that scene's TTS, from the narration step on", () => {
    const before = doneState();
    const r = applyChange(before, sb, { type: "narration", sceneId: "s02", text: "Write a note, then add it to the top." });
    expect(r.affectedScenes).toEqual(["s02"]);
    expect(r.state.scenes.s02.narration).toBeUndefined();
    expect(r.state.scenes.s02.prevNarrationMs).toBe(3000);
    expect(r.state.scenes.s02.recording).toBeDefined(); // re-record decided after TTS
    expect(r.deleteFiles).toContain("scenes/s02/narration.mp3");
    expect(r.state.steps.record.status).toBe("pending");
    expect(r.state.steps.rehearse.status).toBe("done");
    expect(r.state.reviews["review-roughcut"].status).toBe("pending");
    expect(r.state.reviews["review-storyboard"].status).toBe("approved");
    untouched(before, r.state, ["s01", "s03", "s04"]);
  });
  it("narration over the word limit is rejected", () => {
    expect(() => applyChange(doneState(), sb, { type: "narration", sceneId: "s01", text: "one two three four five six seven eight nine ten" })).toThrow(ChangeError);
  });
  it("on-screen text: only that scene's animation", () => {
    const before = doneState();
    const r = applyChange(before, sb, { type: "onScreenText", sceneId: "s03", text: "Pin what matters" });
    expect(r.storyboard.scenes[2].onScreenText).toBe("Pin what matters");
    // The program writes the user's words into the spec; no Motion Designer round.
    expect(r.state.scenes.s03.userText).toBe("Pin what matters");
    expect(r.state.scenes.s03.motionRequest).toBeUndefined();
    expect(r.storyboard.scenes[2].acceptance).toContain('The on-screen text reads exactly "Pin what matters".');
    expect(r.state.scenes.s03.narration).toBeDefined();
    expect(r.state.steps.narration.status).toBe("done");
    expect(r.state.steps.record.status).toBe("done");
    expect(r.state.steps.scenes.status).toBe("pending");
    untouched(before, r.state, ["s01", "s02", "s04"]);
  });
  it("steps: re-rehearse and re-record only that scene, keep its narration", () => {
    const before = doneState();
    const r = applyChange(before, sb, { type: "steps", sceneId: "s04", steps: ["Click Pin on the Dentist note"] });
    expect(r.state.scenes.s04.status).toBe("approved");
    expect(r.state.scenes.s04.recording).toBeUndefined();
    expect(r.state.scenes.s04.narration).toBeDefined();
    expect(r.state.steps.rehearse.status).toBe("pending");
    expect(r.state.reviews["review-rehearsal"].status).toBe("pending");
    untouched(before, r.state, ["s01", "s02", "s03"]);
  });
  it("rerecord: only that recording", () => {
    const before = doneState();
    const r = applyChange(before, sb, { type: "rerecord", sceneId: "s02", instructions: "Wait for the note to appear" });
    expect(r.state.scenes.s02.recording).toBeUndefined();
    expect(r.state.scenes.s02.operatorRequest).toContain("Wait");
    expect(r.state.steps.rehearse.status).toBe("done");
    expect(r.state.steps.narration.status).toBe("done");
    untouched(before, r.state, ["s01", "s03", "s04"]);
    expect(() => applyChange(before, sb, { type: "rerecord", sceneId: "s01", instructions: "x" })).toThrow(ChangeError);
  });
  it("rerecord before anything was recorded: rehearse that scene again", () => {
    const before = doneState();
    delete before.scenes.s02.recording;
    before.scenes.s02.status = "rehearsed";
    const r = applyChange(before, sb, { type: "rerecord", sceneId: "s02", instructions: "Scroll to the chart" });
    expect(r.state.scenes.s02.status).toBe("approved");
    expect(r.state.steps.rehearse.status).toBe("pending");
    untouched(before, r.state, ["s01", "s03", "s04"]);
  });
  it("style: every clip again, but no narration or recording", () => {
    const r = applyChange(doneState(), sb, { type: "style", instructions: "Use a lighter background" });
    expect(r.state.styleRequest).toBe("Use a lighter background");
    for (const s of sb.scenes) {
      expect(r.state.scenes[s.id].approvedClip).toBeUndefined();
      expect(r.state.scenes[s.id].narration).toBeDefined();
    }
    expect(r.state.scenes.s02.recording).toBeDefined();
    expect(r.state.steps.style.status).toBe("pending");
  });
  it("order and remove: only re-assemble", () => {
    const before = doneState();
    const r = applyChange(before, sb, { type: "order", sceneIds: ["s01", "s04", "s03", "s02"] });
    expect(r.storyboard.scenes.find((s) => s.id === "s04")!.order).toBe(2);
    expect(r.state.steps.scenes.status).toBe("done");
    expect(r.state.steps.subtitles.status).toBe("pending");
    untouched(before, r.state, ["s01", "s02", "s03", "s04"]);
    expect(() => applyChange(before, sb, { type: "order", sceneIds: ["s01", "s02"] })).toThrow(ChangeError);
    const rm = applyChange(before, sb, { type: "remove", sceneId: "s03" });
    expect(rm.storyboard.scenes.map((s) => [s.id, s.order])).toEqual([["s01", 1], ["s02", 2], ["s04", 3]]);
    expect(rm.state.steps.scenes.status).toBe("done");
  });
  it("replan: start again from the storyboard, keep the deployment", () => {
    const r = applyChange(doneState(), sb, { type: "replan", instructions: "Focus on search" });
    expect(r.state.steps.deploy.status).toBe("done");
    expect(r.state.steps.direct.status).toBe("pending");
    expect(r.state.scenes).toEqual({});
  });
  it("does not modify its inputs", () => {
    const before = doneState();
    const copy = JSON.parse(JSON.stringify(before));
    applyChange(before, sb, { type: "style", instructions: "x" });
    expect(before).toEqual(copy);
  });
});

describe("re-record after a narration edit", () => {
  it("re-records when the narration no longer fits or changed a lot", () => {
    expect(needsRerecord(10000, 10500, 12000)).toBe(false);
    expect(needsRerecord(10000, 11800, 12000)).toBe(true); // + 0.5 s tail no longer fits
    expect(needsRerecord(10000, 7000, 12000)).toBe(true); // 30% shorter
    expect(needsRerecord(undefined, 5000, undefined)).toBe(false);
  });
});

describe("review points", () => {
  it("re-plans when brief choices change after the storyboard exists", () => {
    const prev = { featureIds: ["a", "b"], audience: "coaches", targetDurationS: 45 };
    expect(replanForBrief(prev, { featureIds: ["b", "a"], audience: "coaches", targetDurationS: 45 }, true)).toBeNull();
    expect(replanForBrief(prev, { ...prev, featureIds: ["a"] }, false)).toBeNull(); // no storyboard yet
    const r = replanForBrief(prev, { ...prev, customFeatures: ["Dark mode"], targetDurationS: 40 }, true);
    expect(r?.type).toBe("replan");
    expect(briefChoicesChanged(prev, { ...prev, customFeatures: ["Dark mode"], targetDurationS: 40 })).toEqual(["customFeatures", "targetDurationS"]);
  });
  it("a brief re-plan redoes everything from the storyboard but keeps the deployment", () => {
    const r = applyChange(doneState(), sb, replanForBrief({ audience: "a" }, { audience: "b" }, true)!);
    expect(r.state.steps.deploy.status).toBe("done");
    expect(r.state.steps["review-brief"].status).toBe("done");
    expect(r.state.steps.direct.status).toBe("pending");
    for (const p of ["review-storyboard", "review-rehearsal", "review-roughcut", "review-final"]) expect(r.state.reviews[p].status).toBe("pending");
  });
  it("edits on a passed review point bring the run back to it", () => {
    const st = reopenReview(doneState(), "review-storyboard");
    expect(st.steps["review-storyboard"].status).toBe("pending");
    expect(st.reviews["review-storyboard"].status).toBe("pending");
    expect(st.steps.rehearse.status).toBe("done"); // later work is kept unless a change resets it
  });
  it("only approves review points the run has reached", () => {
    const st = StateStore.fresh("r", "/p", "auto");
    st.steps.analyze = { status: "done", attempts: 1 };
    st.waiting = "review-brief";
    expect(canApprove(st, "review-brief")).toBe(true);
    expect(canApprove(st, "review-roughcut")).toBe(false);
    expect(canApprove(doneState(), "review-roughcut")).toBe(true);
  });
});

describe("brief re-plan baseline (ISSUES.md 1, 3)", () => {
  it("still re-plans when the new choices were saved earlier but never planned", () => {
    // Saved choices are already the new ones (e.g. approved on an older server),
    // but the storyboard was planned with the defaults.
    const saved = { featureIds: ["a", "b"], audience: "coaches", targetDurationS: 60 };
    expect(replanForBrief({}, saved, true)?.type).toBe("replan");
    // Once planned with them, approving again does nothing.
    expect(replanForBrief(saved, saved, true)).toBeNull();
  });
  it("treats an untouched form as no change", () => {
    expect(briefChoicesChanged({}, { customFeatures: [], targetDurationS: 45, audience: "", notes: "  " })).toEqual([]);
    expect(replanForBrief({}, { customFeatures: [], targetDurationS: 45 }, true)).toBeNull();
    // An explicit feature list differs from "the Director decides".
    expect(briefChoicesChanged({}, { featureIds: ["a"] })).toEqual(["featureIds"]);
  });
});

describe("status shown on the website (ISSUES.md 2, 6)", () => {
  it("derives the run status", () => {
    const st = doneState();
    expect(runStatus(st, null)).toBe("done");
    expect(runStatus(st, "running")).toBe("running");
    expect(runStatus(st, "thinking")).toBe("thinking");
    const half = doneState();
    half.steps.final = { status: "pending", attempts: 0 };
    expect(runStatus(half, null)).toBe("stopped"); // e.g. after a server restart
    half.waiting = "review-roughcut";
    expect(runStatus(half, null)).toBe("waiting");
  });
  it("marks a reached review point as updating while it is redone, outdated when nothing runs", () => {
    const r = applyChange(doneState(), sb, { type: "narration", sceneId: "s02", text: "New words for scene two." });
    expect(pointStatus(r.state, "review-roughcut", "running")).toBe("updating");
    expect(pointStatus(r.state, "review-roughcut", "stopped")).toBe("outdated");
    expect(pointStatus(r.state, "review-storyboard", "running")).toBe("approved");
    const fresh = StateStore.fresh("r", "/p", "auto");
    expect(pointStatus(fresh, "review-final", "running")).toBe("not-reached");
    fresh.waiting = "review-brief";
    fresh.reviews["review-brief"] = { status: "pending" };
    expect(pointStatus(fresh, "review-brief", "waiting")).toBe("waiting");
    fresh.steps.analyze = { status: "running", attempts: 1 };
    expect(currentStep(fresh)).toBe("analyze");
  });
});

describe("image uploads (ISSUES.md 7)", () => {
  it("re-run the scenes step and later steps, nothing before", () => {
    const r = resetForAssetChange(doneState());
    expect(r.resetSteps[0]).toBe("scenes");
    expect(r.state.steps.record.status).toBe("done");
    expect(r.state.steps.scenes.status).toBe("pending");
    expect(r.state.reviews["review-roughcut"].status).toBe("pending");
    const reopened = reopenReview(r.state, "review-storyboard");
    expect(reopened.steps["review-storyboard"].status).toBe("pending");
  });
});

describe("user changes shown to the Reviewer", () => {
  it("ignore changes made before the last re-plan", () => {
    const e = (change: Change, affected: string[]) => ({ point: "p", change, at: "t", affectedScenes: affected, resetSteps: [] });
    const log = [
      e({ type: "onScreenText", sceneId: "s03", text: "Compare players" }, ["s03"]),
      e({ type: "replan", instructions: "new choices" }, ["s01", "s02", "s03"]),
      e({ type: "narration", sceneId: "s02", text: "New." }, ["s02"]),
      e({ type: "style", instructions: "lighter" }, ["s01", "s02", "s03"]),
    ];
    expect(changesForCurrentPlan(log, "s03").map((c) => c.change.type)).toEqual(["style"]);
    expect(changesForCurrentPlan(log, "s02").map((c) => c.change.type)).toEqual(["narration", "style"]);
    expect(changesForCurrentPlan(log).length).toBe(2);
  });
});

describe("accept a version that did not pass", () => {
  it("makes it the approved clip and redoes the assembly only", () => {
    const st = doneState();
    st.scenes.s01.status = "needs_user";
    delete st.scenes.s01.approvedClip;
    const r = applyChange(st, sb, { type: "accept", sceneId: "s01", clipHash: "h1-draft" });
    expect(r.state.scenes.s01).toMatchObject({ approvedClip: "h1-draft", acceptedClip: "h1-draft", status: "produced" });
    expect(r.resetSteps[0]).toBe("scenes");
    expect(r.state.steps.record.status).toBe("done");
    expect(r.affectedScenes).toEqual(["s01"]);
  });
});

describe("acceptance criteria after a user edit", async () => {
  const { dropStaleAcceptance } = await import("../src/pipeline/changes.js");
  const { withSpecText, specText } = await import("../src/schemas/index.js");
  it("drops criteria that quote the replaced text", () => {
    const acc = [
      "The text 'BadmintonGPT — Match analysis in plain English' is fully readable",
      'The super reads "Comparison charts on demand"',
      "The chart compares two players",
    ];
    expect(dropStaleAcceptance(acc, "BadmintonGPT — Match analysis in plain English")).toEqual(acc.slice(1));
    expect(dropStaleAcceptance(acc, "Comparison charts on demand for coaches")).toEqual([acc[0], acc[2]]);
    expect(dropStaleAcceptance(acc, undefined)).toEqual(acc);
  });
  it("writes the user's text into each template", () => {
    expect(specText(withSpecText({ template: "transition", text: "Old", durationS: 1.5 }, "Compare players")!)).toBe("Compare players");
    expect(withSpecText({ template: "screen", super: { text: "Old", fromS: 1, toS: 3 } }, "New super")).toEqual({ template: "screen", super: { text: "New super", fromS: 1, toS: 3 } });
    expect(withSpecText({ template: "title", title: "Old", durationS: 4 }, "")).toBeNull(); // the card would be empty
    expect(withSpecText({ template: "title", title: "Old", logo: "logo", durationS: 4 }, "")).toEqual({ template: "title", logo: "logo", durationS: 4 });
    expect(withSpecText({ template: "transition", durationS: 1.5 }, "x".repeat(60))).toBeNull(); // too long for the template
  });
});

describe("criteria quoting replaced on-screen text", async () => {
  const { withoutReplacedTexts } = await import("../src/pipeline/changes.js");
  it("are dropped even when an agent's new list carries them over", () => {
    // The user changed the text to "BadmintonGPT — Match analysis", then removed it;
    // the Orchestrator's new list still quoted the Director's original tagline.
    const list = [
      "The logo is the horizontal lockup",
      "The text 'BadmintonGPT — Match analysis in plain English' is fully readable",
    ];
    expect(withoutReplacedTexts(list, ["BadmintonGPT — Match analysis", ""], "")).toEqual([list[0]]);
    // Quoting only the product name, which is part of the old text, is not stale.
    const logo = "The logo is the horizontal lockup: the icon on the left and the 'BadmintonGPT' wordmark on the right";
    expect(withoutReplacedTexts([logo], ["BadmintonGPT — Match analysis"], "")).toEqual([logo]);
  });
  it("keep a criterion about the current text", () => {
    expect(withoutReplacedTexts(['The on-screen text reads exactly "Compare players fast".'], ["Compare players"], "Compare players fast")).toHaveLength(1);
  });
});
