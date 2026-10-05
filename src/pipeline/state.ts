// Persistent run state (state.json). Written after every step and every scene
// so an interrupted run resumes where it stopped.
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ChangeSchema, PreferencesSchema, SceneStatusSchema } from "../schemas/index.js";

// Steps shared by every pipeline: producing the video from a storyboard and action scripts.
export const PRODUCE_STEPS = ["narration", "record", "subtitles", "draft", "measure", "final"] as const;
// M1: hand-written fixture.
export const STEP_NAMES = ["preflight", "load", ...PRODUCE_STEPS] as const;
// M2: agents plan the video for a project folder.
// M3/M4: agents plan the video; review-* steps are the five user review points
// (auto-approved outside the website).
export const AUTO_STEP_NAMES = [
  "preflight", "snapshot", "analyze", "review-brief", "deploy", "direct", "style", "review-storyboard",
  "rehearse", "review-rehearsal", "narration", "record", "scenes", "subtitles", "draft", "measure",
  "review-roughcut", "final", "review-final",
] as const;
export type StepName = (typeof STEP_NAMES)[number] | (typeof AUTO_STEP_NAMES)[number];

const StepStateSchema = z.object({
  status: z.enum(["pending", "running", "done", "failed"]),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  attempts: z.number().int().default(0),
  // Inputs of a failure that the same inputs always reproduce (see DeterministicFailure).
  failedInputKey: z.string().optional(),
});

const SceneStateSchema = z.object({
  status: SceneStatusSchema,
  narration: z.object({ durationMs: z.number(), finishedAt: z.string() }).optional(),
  recording: z
    .object({ durationMs: z.number(), finishedAt: z.string(), attempts: z.number().int() })
    .optional(),
  // Milliseconds cut from the end of the recording to keep the video within its limit.
  trimMs: z.number().optional(),
  // M3: last clip that passed both check layers (render cache key).
  approvedClip: z.string().optional(),
  // Set when the user accepted approvedClip themselves (it did not pass the checks).
  acceptedClip: z.string().optional(),
  attempts: z.number().int().optional(),
  // M4: requests from user changes, consumed by the next pipeline run.
  motionRequest: z.string().optional(), // for the Motion Designer (this scene only)
  userText: z.string().optional(), // on-screen text the user typed, written into the spec as is
  replacedTexts: z.array(z.string()).optional(), // on-screen texts the user replaced (criteria quoting them are dropped)
  operatorRequest: z.string().optional(), // for the Operator (fix the script, re-record)
  prevNarrationMs: z.number().optional(), // narration length before a narration edit
});

export const RunStateSchema = z.object({
  runId: z.string(),
  kind: z.enum(["fixture", "auto"]).default("fixture"),
  stepOrder: z.array(z.string()).optional(),
  fixtureDir: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  steps: z.record(z.string(), StepStateSchema),
  scenes: z.record(z.string(), SceneStateSchema),
  outputs: z.record(z.string(), z.string()).default({}),
  // M4
  reviews: z.record(z.string(), z.object({ status: z.enum(["pending", "approved"]), at: z.string().optional() })).default({}),
  waiting: z.string().optional(),
  // The model of every agent ("provider:model") the last time the pipeline ran.
  models: z.record(z.string(), z.string()).optional(),
  pendingChanges: z.array(z.object({ point: z.string(), change: ChangeSchema, at: z.string() })).default([]),
  changeLog: z
    .array(z.object({ point: z.string(), change: ChangeSchema, at: z.string(), affectedScenes: z.array(z.string()), resetSteps: z.array(z.string()) }))
    .default([]),
  preferences: PreferencesSchema.default({}),
  // The brief choices the current storyboard was planned with (set by the direct step).
  plannedPreferences: PreferencesSchema.optional(),
  styleRequest: z.string().optional(),
  replanRequest: z.string().optional(),
  interactive: z.boolean().default(false),
});
export type RunState = z.infer<typeof RunStateSchema>;
export type SceneState = z.infer<typeof SceneStateSchema>;

export class StateStore {
  constructor(public readonly runDir: string, public state: RunState) {}

  static file(runDir: string) {
    return path.join(runDir, "state.json");
  }

  static async open(runDir: string, init: () => RunState): Promise<StateStore> {
    await fs.mkdir(runDir, { recursive: true });
    try {
      const raw = JSON.parse(await fs.readFile(StateStore.file(runDir), "utf8"));
      const st = RunStateSchema.parse(raw);
      // A step that was "running" when the process died is retried.
      for (const s of Object.values(st.steps)) if (s.status === "running") s.status = "pending";
      return new StateStore(runDir, st);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const store = new StateStore(runDir, init());
      await store.save();
      return store;
    }
  }

  static fresh(runId: string, fixtureDir: string, kind: "fixture" | "auto" = "fixture"): RunState {
    const now = new Date().toISOString();
    const steps: readonly string[] = kind === "auto" ? AUTO_STEP_NAMES : STEP_NAMES;
    return {
      runId,
      kind,
      stepOrder: [...steps],
      fixtureDir,
      createdAt: now,
      updatedAt: now,
      steps: Object.fromEntries(steps.map((n) => [n, { status: "pending" as const, attempts: 0 }])),
      scenes: {},
      outputs: {},
      reviews: {},
      pendingChanges: [],
      changeLog: [],
      preferences: {},
      interactive: false,
    };
  }

  // Atomic write: temp file + rename, so a crash never leaves a torn state.json.
  async save(): Promise<void> {
    this.state.updatedAt = new Date().toISOString();
    const f = StateStore.file(this.runDir);
    await fs.writeFile(f + ".tmp", JSON.stringify(this.state, null, 2));
    await fs.rename(f + ".tmp", f);
  }

  step(name: StepName) {
    return this.state.steps[name];
  }

  isDone(name: StepName) {
    return this.state.steps[name]?.status === "done";
  }

  async begin(name: StepName) {
    const s = this.state.steps[name];
    s.status = "running";
    s.startedAt = new Date().toISOString();
    s.attempts += 1;
    delete s.error;
    await this.save();
  }

  async finish(name: StepName) {
    const s = this.state.steps[name];
    s.status = "done";
    s.finishedAt = new Date().toISOString();
    await this.save();
  }

  async fail(name: StepName, err: unknown) {
    const s = this.state.steps[name];
    s.status = "failed";
    s.error = String(err instanceof Error ? err.message : err).slice(0, 4000);
    await this.save();
  }

  // Invalidates a step and every later step (used when inputs change).
  async resetFrom(name: StepName) {
    const order = this.state.stepOrder ?? [...STEP_NAMES];
    const i = order.indexOf(name);
    for (const n of order.slice(i)) this.state.steps[n] = { status: "pending", attempts: 0 };
    await this.save();
  }
}
