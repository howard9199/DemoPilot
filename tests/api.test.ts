import { describe, expect, it } from "vitest";
import { ApiError, ApproveSchema, CreateRunSchema, FeedbackSchema, UploadSchema, getReview, mediaPath, OrchestratorOutputSchema } from "../src/server/api.js";

describe("API input validation", () => {
  it("needs exactly one project source", () => {
    expect(CreateRunSchema.safeParse({ projectDir: "/p" }).success).toBe(true);
    expect(CreateRunSchema.safeParse({ repoUrl: "https://github.com/a/b.git" }).success).toBe(true);
    expect(CreateRunSchema.safeParse({}).success).toBe(false);
    expect(CreateRunSchema.safeParse({ projectDir: "/p", repoUrl: "https://x/y" }).success).toBe(false);
    expect(CreateRunSchema.safeParse({ projectDir: "/p", targetDurationS: 90 }).success).toBe(false);
  });
  it("accepts feedback only for known review points", () => {
    expect(FeedbackSchema.safeParse({ point: "review-roughcut", sceneId: "s02", text: "too fast" }).success).toBe(true);
    expect(FeedbackSchema.safeParse({ point: "deploy", text: "x" }).success).toBe(false);
    expect(FeedbackSchema.safeParse({ point: "review-final", text: "" }).success).toBe(false);
  });
  it("only accepts image uploads with safe names", () => {
    expect(UploadSchema.safeParse({ name: "logo.svg", dataBase64: "AA==" }).success).toBe(true);
    expect(UploadSchema.safeParse({ name: "../evil.png", dataBase64: "AA==" }).success).toBe(false);
    expect(UploadSchema.safeParse({ name: "script.js", dataBase64: "AA==" }).success).toBe(false);
  });
  it("accepts features the user adds in their own words", () => {
    expect(ApproveSchema.safeParse({ preferences: { featureIds: ["a"], customFeatures: ["Dark mode toggle"] } }).success).toBe(true);
    expect(ApproveSchema.safeParse({ preferences: { customFeatures: [""] } }).success).toBe(false);
    expect(ApproveSchema.safeParse({ preferences: { customFeatures: Array(11).fill("x") } }).success).toBe(false);
  });
  it("validates Orchestrator output changes", () => {
    expect(OrchestratorOutputSchema.safeParse({ summary: "ok", changes: [{ type: "onScreenText", sceneId: "s05", text: "Web search" }] }).success).toBe(true);
    expect(OrchestratorOutputSchema.safeParse({ summary: "ok", changes: [{ type: "delete-everything" }] }).success).toBe(false);
  });
});

describe("API safety", () => {
  it("keeps media inside the run directory", () => {
    expect(() => mediaPath("some-run", "../../.env")).toThrow(ApiError);
    expect(() => mediaPath("../etc", "passwd")).toThrow(ApiError);
    expect(mediaPath("some-run", "out/final.mp4")).toMatch(/\.demopilot\/some-run\/out\/final\.mp4$/);
  });
  it("rejects unknown review points", async () => {
    await expect(getReview("some-run", "review-nothing")).rejects.toMatchObject({ status: 404 });
  });
});
