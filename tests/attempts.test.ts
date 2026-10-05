import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addAttempt, attemptContext, historyNote, loadAttempts, rejectedAttempt } from "../src/pipeline/attempts.js";
import type { Scene } from "../src/schemas/index.js";

const scene: Scene = { id: "s01", order: 1, type: "title", narration: "Meet Jotter.", narrationWordLimit: 9, acceptance: ["logo"], estimatedDurationS: 4, status: "approved" };
const motion = (title: string) => ({ template: "title" as const, title, durationS: 4 });

describe("scene attempt log", () => {
  it("remembers rejected versions and keeps one entry per version", () => {
    let log = { context: "c", attempts: [] as never[] } as ReturnType<typeof addAttempt>;
    log = addAttempt(log, { clipHash: "a", at: "t1", issues: ["logo unreadable"], motion: motion("A") });
    log = addAttempt(log, { clipHash: "b", at: "t2", issues: ["tagline shown"], motion: motion("B") });
    log = addAttempt(log, { clipHash: "a", at: "t3", issues: ["logo still unreadable"], motion: motion("A") });
    expect(log.attempts.map((a) => a.clipHash)).toEqual(["b", "a"]);
    expect(rejectedAttempt(log, "a")?.issues).toEqual(["logo still unreadable"]);
    expect(rejectedAttempt(log, "c")).toBeUndefined();
  });

  it("tells the producer every rejected version and how to report a dead end", () => {
    expect(historyNote({ context: "c", attempts: [] })).toBe("");
    const note = historyNote({ context: "c", attempts: [{ clipHash: "a", at: "t", issues: ["logo unreadable"], motion: motion("A") }, { clipHash: "b", at: "t", issues: ["tagline shown"], motion: motion("B") }] });
    expect(note).toContain("logo unreadable");
    expect(note).toContain("tagline shown");
    expect(note).toContain('"title": "B"');
    expect(note).toContain("blocker");
  });

  it("survives a retry and starts over when the user changes the scene", async () => {
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "attempts-")), "attempts.json");
    const ctx = attemptContext(scene, []);
    await fs.writeFile(file, JSON.stringify(addAttempt(await loadAttempts(file, ctx), { clipHash: "a", at: "t", issues: ["x"] })));
    expect((await loadAttempts(file, attemptContext(scene, []))).attempts).toHaveLength(1);
    expect((await loadAttempts(file, attemptContext(scene, [{ type: "motion", sceneId: "s01", instructions: "use the dark logo" }]))).attempts).toHaveLength(0);
    expect((await loadAttempts(file, attemptContext({ ...scene, narration: "Hello." }, []))).attempts).toHaveLength(0);
  });
});
