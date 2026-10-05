import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DeterministicFailure, makeRunContext } from "../src/pipeline/produce.js";
import { StateStore } from "../src/pipeline/state.js";
import { isInterruption } from "../src/agents/runAgent.js";

const newRun = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-steps-"));
  const store = await StateStore.open(dir, () => StateStore.fresh("t", dir, "auto"));
  return { dir, store, ctx: makeRunContext(dir, store) };
};

describe("a step that failed deterministically", () => {
  it("is not run again while its inputs are unchanged", async () => {
    const { ctx, store } = await newRun();
    let key = "a";
    let runs = 0;
    const fn = async () => {
      runs++;
      throw new DeterministicFailure("too long", key);
    };
    await expect(ctx.step("measure", fn, { inputKey: async () => key })).rejects.toThrow("too long");
    await expect(ctx.step("measure", fn, { inputKey: async () => key })).rejects.toThrow(/not retried/);
    expect(runs).toBe(1);
    key = "b"; // the inputs changed: it runs again
    await expect(ctx.step("measure", fn, { inputKey: async () => key })).rejects.toThrow("too long");
    expect(runs).toBe(2);
    expect(store.step("measure").failedInputKey).toBe("b");
  });
  it("other failures are always retried", async () => {
    const { ctx } = await newRun();
    let runs = 0;
    const fn = async () => {
      runs++;
      throw new Error("agent failed");
    };
    for (let i = 0; i < 2; i++) await expect(ctx.step("measure", fn, { inputKey: async () => "same" })).rejects.toThrow("agent failed");
    expect(runs).toBe(2);
  });
});

describe("agent interruptions", () => {
  it("recognizes a process ended by a signal", () => {
    expect(isInterruption(new Error("Claude Code process exited with code 143"))).toBe(true);
    expect(isInterruption(new Error("Claude Code process exited with code 1"))).toBe(false);
    expect(isInterruption(new Error("terminated by SIGTERM"))).toBe(true);
  });
});
