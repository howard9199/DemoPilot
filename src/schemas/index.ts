// Data formats shared by the pipeline and tools (DESIGN.md §10 "Data formats").
// Every JSON file read from disk is validated with these schemas.
import { z } from "zod";

export const SceneStatusSchema = z.enum([
  "planned",
  "approved",
  "rehearsed",
  "produced",
  "composed",
  "needs_user",
  "done",
]);
export type SceneStatus = z.infer<typeof SceneStatusSchema>;

export const SceneSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i, "scene id must be a simple slug"),
    order: z.number().int().nonnegative(),
    type: z.enum(["screen", "title", "transition", "image"]),
    narration: z.string(),
    narrationWordLimit: z.number().int().positive(),
    onScreenText: z.string().optional(),
    assets: z.array(z.string()).optional(),
    steps: z.array(z.string()).optional(),
    acceptance: z.array(z.string()),
    estimatedDurationS: z.number().positive(),
    status: SceneStatusSchema,
  })
  .superRefine((s, ctx) => {
    const words = countWords(s.narration);
    if (words > s.narrationWordLimit) {
      ctx.addIssue({
        code: "custom",
        path: ["narration"],
        message: `narration has ${words} words, limit is ${s.narrationWordLimit}`,
      });
    }
  });
export type Scene = z.infer<typeof SceneSchema>;

export const StoryboardSchema = z
  .object({
    language: z.literal("en"),
    targetDurationS: z.number().positive(),
    resolution: z.object({ width: z.literal(1920), height: z.literal(1080) }),
    scenes: z.array(SceneSchema).min(1),
  })
  .superRefine((sb, ctx) => {
    const ids = new Set<string>();
    for (const s of sb.scenes) {
      if (ids.has(s.id)) ctx.addIssue({ code: "custom", path: ["scenes"], message: `duplicate scene id ${s.id}` });
      ids.add(s.id);
    }
    const orders = sb.scenes.map((s) => s.order);
    if (new Set(orders).size !== orders.length) {
      ctx.addIssue({ code: "custom", path: ["scenes"], message: "scene order values must be unique" });
    }
  });
export type Storyboard = z.infer<typeof StoryboardSchema>;

const afterMs = z.number().int().nonnegative().optional();

export const ActionStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), target: z.string().min(1), group: z.string().optional(), afterMs }),
  z.object({
    kind: z.literal("type"),
    target: z.string().min(1),
    text: z.string(),
    group: z.string().optional(),
    afterMs,
    // Extension: per-character delay so typing is visible on screen.
    charDelayMs: z.number().int().nonnegative().optional(),
  }),
  z.object({ kind: z.literal("hover"), target: z.string().min(1), afterMs }),
  z.object({
    kind: z.literal("waitFor"),
    target: z.string().min(1),
    timeoutMs: z.number().int().positive().optional(),
    // Extension: wait until the element is visible (default) or gone.
    state: z.enum(["visible", "hidden"]).optional(),
    // Extension: if the wait takes longer than this, the waited span is
    // fast-forwarded in post so it occupies exactly maxShownMs on screen.
    maxShownMs: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal("pause"), ms: z.number().int().nonnegative() }),
]);
export type ActionStep = z.infer<typeof ActionStepSchema>;

export const ActionScriptSchema = z.object({
  sceneId: z.string(),
  startUrl: z.string().url(),
  viewport: z.object({ width: z.literal(1920), height: z.literal(1080) }),
  steps: z.array(ActionStepSchema).min(1),
});
export type ActionScript = z.infer<typeof ActionScriptSchema>;

export const RectSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

export const ClickEventSchema = z.object({
  tMs: z.number(),
  kind: z.enum(["click", "type", "hover"]),
  x: z.number(),
  y: z.number(),
  rect: RectSchema,
  group: z.string().optional(),
  typingEndMs: z.number().optional(),
  matchedBy: z.string(),
});
export type ClickEvent = z.infer<typeof ClickEventSchema>;

// A span of the trimmed recording that was fast-forwarded (times are in the
// output timeline, i.e. after speed-up).
export const SpeedSegmentSchema = z.object({
  startMs: z.number(),
  endMs: z.number(),
  speed: z.number().positive(),
});
export type SpeedSegment = z.infer<typeof SpeedSegmentSchema>;

export const ClickLogSchema = z.object({
  sceneId: z.string(),
  syncMarkerMs: z.number(),
  durationMs: z.number(),
  events: z.array(ClickEventSchema),
  // Extension: fast-forwarded spans, so compose can label them.
  speedSegments: z.array(SpeedSegmentSchema).default([]),
});
export type ClickLog = z.infer<typeof ClickLogSchema>;

export const WordTimingSchema = z.object({ text: z.string(), startMs: z.number(), endMs: z.number() });
export type WordTiming = z.infer<typeof WordTimingSchema>;

export const NarrationTimestampsSchema = z.object({
  sceneId: z.string(),
  audioPath: z.string(),
  durationMs: z.number().nonnegative(),
  words: z.array(WordTimingSchema),
});
export type NarrationTimestamps = z.infer<typeof NarrationTimestampsSchema>;

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

// Parse with a readable error that names the file.
export function parseOrThrow<T>(schema: z.ZodType<T>, data: unknown, label: string): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid ${label}:\n${issues}`);
  }
  return r.data;
}
