import { describe, expect, it } from "vitest";
import { checkRequest } from "../src/server/index.js";
import { ApiError, ApproveSchema, CreateRunSchema, exclusive, FeedbackSchema, UploadSchema, getReview, mediaPath, OrchestratorOutputSchema } from "../src/server/api.js";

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

describe("one request at a time per run (ISSUES.md 4)", () => {
  it("rejects a second request while the first is still working", async () => {
    let release!: () => void;
    const slow = exclusive("lock-test", () => new Promise<string>((r) => (release = () => r("feedback done"))));
    await expect(exclusive("lock-test", async () => "approve")).rejects.toMatchObject({ status: 409 });
    expect(await exclusive("other-run", async () => "ok")).toBe("ok");
    release();
    expect(await slow).toBe("feedback done");
    expect(await exclusive("lock-test", async () => "approve")).toBe("approve");
  });
});

describe("request origin checks (ISSUES.md 5)", () => {
  const req = (method: string, headers: Record<string, string>) => ({ method, headers });
  it("only serves this machine's host names", () => {
    expect(checkRequest(req("GET", { host: "127.0.0.1:4317" }))).toBeNull();
    expect(checkRequest(req("GET", { host: "localhost:4317" }))).toBeNull();
    expect(checkRequest(req("GET", { host: "evil.example:4317" }))?.status).toBe(403);
  });
  it("only accepts same-origin JSON posts", () => {
    const ok = { host: "127.0.0.1:4317", "content-type": "application/json" };
    expect(checkRequest(req("POST", ok))).toBeNull();
    expect(checkRequest(req("POST", { ...ok, origin: "http://127.0.0.1:4317" }))).toBeNull();
    expect(checkRequest(req("POST", { ...ok, origin: "https://evil.example" }))?.status).toBe(403);
    expect(checkRequest(req("POST", { host: "127.0.0.1:4317", "content-type": "text/plain" }))?.status).toBe(415);
  });
  it("never serves login state or deployment files", () => {
    expect(() => mediaPath("some-run", "auth/storage-state.json")).toThrow(ApiError);
    expect(() => mediaPath("some-run", "deploy/compose.override.yml")).toThrow(ApiError);
    expect(() => mediaPath("some-run", "source-backup/x")).toThrow(ApiError);
  });
});
