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
  // M3: when the cursor started moving toward this element (output timeline).
  moveStartMs: z.number().optional(),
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
  // M3: pixels per CSS pixel in the recording (video size = viewport × this).
  deviceScaleFactor: z.number().positive().default(1),
  // M3: where the cursor rests before the first event (CSS pixels).
  cursorStart: z.object({ x: z.number(), y: z.number() }).optional(),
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

// ---- M2: agent outputs (docs/M2-spec.md "Data formats") ----

export const ProjectBriefSchema = z.object({
  name: z.string().min(1),
  purpose: z.string().min(1),
  techStack: z.array(z.string()),
  hasWebUi: z.boolean(),
  features: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        description: z.string(),
        demoValue: z.enum(["high", "medium", "low"]),
        reason: z.string(),
        evidence: z.array(z.string()),
      }),
    )
    .min(1),
  startup: z.object({
    summary: z.string(),
    commands: z.array(z.string()),
    docs: z.array(z.string()),
    defaultUrl: z.string().optional(),
  }),
  envVars: z.array(z.object({ name: z.string(), required: z.boolean(), purpose: z.string(), present: z.boolean() })),
  requiresLogin: z.enum(["yes", "no", "unknown"]),
  loginNotes: z.string().optional(),
  risks: z.array(z.string()),
});
export type ProjectBrief = z.infer<typeof ProjectBriefSchema>;

export const AssetListSchema = z.object({
  images: z.array(
    z.object({
      id: z.string().min(1),
      path: z.string().min(1),
      source: z.enum(["project", "user", "generated"]),
      purpose: z.string(),
      width: z.number().optional(),
      height: z.number().optional(),
    }),
  ),
  brand: z.object({ colors: z.array(z.string()), fonts: z.array(z.string()), notes: z.string().optional() }),
});
export type AssetList = z.infer<typeof AssetListSchema>;

const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/;

export const DeploymentSchema = z.object({
  url: z.string().regex(LOCAL_URL, "must be a localhost / 127.0.0.1 URL"),
  healthy: z.boolean(),
  method: z.string(),
  // `start` brings a stopped service back without rebuilding (used when the app stops mid-run).
  services: z.array(z.object({ kind: z.enum(["compose", "process", "external"]), name: z.string(), stop: z.string().optional(), start: z.string().optional() })),
  login: z.object({
    required: z.boolean(),
    storageStatePath: z.string().optional(),
    account: z.string().optional(),
    notes: z.string().optional(),
  }),
  logs: z.array(z.string()),
  notes: z.string(),
});
export type Deployment = z.infer<typeof DeploymentSchema>;

// Words per second used to turn a scene's estimated duration into a narration word limit.
export const NARRATION_WORDS_PER_SECOND = 2.4;
export const wordLimitFor = (estimatedDurationS: number) => Math.floor(estimatedDurationS * NARRATION_WORDS_PER_SECOND);

// ---- M3: visual style, motion specs, checks and reviews (docs/M3-spec.md) ----

// Fonts installed in the render image (docker/render.Dockerfile).
export const FONT_NAMES = ["Inter", "Roboto", "Lato", "Open Sans", "Noto Sans", "Noto Serif", "DejaVu Sans"] as const;
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "use #rrggbb");

export const VisualStyleSchema = z.object({
  palette: z.object({
    background: hex,
    backgroundAlt: hex,
    surface: hex,
    primary: hex,
    accent: hex,
    text: hex,
    mutedText: hex,
  }),
  fonts: z.object({ heading: z.enum(FONT_NAMES), body: z.enum(FONT_NAMES) }),
  background: z.object({ kind: z.enum(["gradient", "solid"]), angle: z.number().min(0).max(360) }),
  window: z.object({ radius: z.number().min(0).max(40), shadow: z.number().min(0).max(1), scale: z.number().min(0.8).max(0.92) }),
  motion: z.object({ titleIn: z.enum(["rise", "fade", "scale"]), transition: z.enum(["wipe", "fade", "slide"]), speed: z.enum(["calm", "brisk"]) }),
  titleLayout: z.enum(["center", "left"]),
  logoAssetId: z.string().optional(),
});
export type VisualStyle = z.infer<typeof VisualStyleSchema>;

export const MotionSpecSchema = z.discriminatedUnion("template", [
  z.object({
    template: z.literal("title"),
    // Optional: a card can show only the logo (a blank title counts as none).
    title: z.string().max(60).optional(),
    subtitle: z.string().max(90).optional(),
    logo: z.string().optional(),
    // A rounded plate behind the logo, for a logo that is not readable on the background.
    logoPlate: z.enum(["none", "light", "dark"]).optional(),
    durationS: z.number().min(1).max(10),
  }),
  z.object({ template: z.literal("transition"), text: z.string().max(48).optional(), durationS: z.number().min(0.6).max(4) }),
  z.object({ template: z.literal("image"), image: z.string().min(1), caption: z.string().max(90).optional(), durationS: z.number().min(2).max(12) }),
  z.object({
    template: z.literal("screen"),
    super: z.object({ text: z.string().min(1).max(48), fromS: z.number().min(0), toS: z.number().positive() }).optional(),
  }),
]);
export type MotionSpec = z.infer<typeof MotionSpecSchema>;

// The text a spec puts on screen (title, transition text, caption or super).
export function specText(m: MotionSpec): string {
  if (m.template === "title") return m.title?.trim() ?? "";
  if (m.template === "transition") return m.text ?? "";
  if (m.template === "image") return m.caption ?? "";
  return m.super?.text ?? "";
}

// The spec with its on-screen text replaced by the user's text, or null when the
// template cannot take it (too long, or a card that would be left empty).
export function withSpecText(m: MotionSpec, text: string): MotionSpec | null {
  const t = text.trim() || undefined;
  let next: unknown;
  if (m.template === "title") next = { ...m, title: t };
  else if (m.template === "transition") next = { ...m, text: t };
  else if (m.template === "image") next = { ...m, caption: t };
  else next = { ...m, super: t ? { text: t, fromS: m.super?.fromS ?? 0.5, toS: m.super?.toS ?? 4 } : undefined };
  const r = MotionSpecSchema.safeParse(JSON.parse(JSON.stringify(next)));
  if (!r.success) return null;
  if (r.data.template === "title" && !r.data.title?.trim() && !r.data.subtitle?.trim() && !r.data.logo) return null;
  return r.data;
}

export const CheckItemSchema = z.object({ name: z.string(), value: z.union([z.number(), z.string()]), threshold: z.string(), pass: z.boolean() });
export const CheckResultSchema = z.object({
  stage: z.enum(["rehearsal", "scene", "roughcut"]),
  sceneId: z.string().optional(),
  items: z.array(CheckItemSchema),
  pass: z.boolean(),
});
export type CheckResult = z.infer<typeof CheckResultSchema>;

export const ReviewResultSchema = z.object({
  stage: z.enum(["rehearsal", "scene", "roughcut"]),
  sceneId: z.string().optional(),
  pass: z.boolean(),
  issues: z.array(z.string()), // blockers: the reason for a fail
  checked: z.array(z.string()),
  // Things that could be better but do not fail the review (shown to the user).
  minor: z.array(z.string()).default([]),
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

// ---- M4: review points and changes (docs/M4-spec.md) ----

export const REVIEW_POINTS = ["review-brief", "review-storyboard", "review-rehearsal", "review-roughcut", "review-final"] as const;
export type ReviewPoint = (typeof REVIEW_POINTS)[number];

export const ChangeSchema = z.discriminatedUnion("type", [
  // `acceptance` (optional) replaces the scene's acceptance criteria when the change makes some of them wrong.
  z.object({ type: z.literal("narration"), sceneId: z.string(), text: z.string(), acceptance: z.array(z.string().min(1)).optional() }),
  z.object({ type: z.literal("onScreenText"), sceneId: z.string(), text: z.string(), acceptance: z.array(z.string().min(1)).optional() }),
  z.object({ type: z.literal("steps"), sceneId: z.string(), steps: z.array(z.string()).min(1), note: z.string().optional(), acceptance: z.array(z.string().min(1)).optional() }),
  z.object({ type: z.literal("motion"), sceneId: z.string(), instructions: z.string().min(1), acceptance: z.array(z.string().min(1)).optional() }),
  z.object({ type: z.literal("rerecord"), sceneId: z.string(), instructions: z.string().min(1) }),
  z.object({ type: z.literal("style"), instructions: z.string().min(1) }),
  z.object({ type: z.literal("order"), sceneIds: z.array(z.string()).min(1) }),
  z.object({ type: z.literal("remove"), sceneId: z.string() }),
  z.object({ type: z.literal("replan"), instructions: z.string().min(1) }),
  // The user takes a version of a scene that did not pass the checks.
  z.object({ type: z.literal("accept"), sceneId: z.string(), clipHash: z.string().min(1) }),
]);
export type Change = z.infer<typeof ChangeSchema>;

export const PreferencesSchema = z.object({
  featureIds: z.array(z.string()).optional(),
  // Features the user added in their own words (not found by the Analyst).
  customFeatures: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  audience: z.string().optional(),
  targetDurationS: z.number().min(30).max(60).optional(),
  notes: z.string().optional(),
});
export type Preferences = z.infer<typeof PreferencesSchema>;
