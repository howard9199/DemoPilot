// Memory of the fix loop for one scene (scenes/<id>/attempts.json): every
// version that was rejected and why. It keeps the loop from going in circles:
// the producer sees what was already tried, a rejected version is never
// reviewed twice, and a fix that only repeats a rejected version stops the
// loop so the user can decide. The log survives retries of the run and starts
// over when the scene or the user's changes to it change.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import type { ActionScript, MotionSpec, Scene } from "../schemas/index.js";

export type SceneAttempt = {
  clipHash: string;
  at: string;
  issues: string[];
  // What produced this version, so the producer can see it and the user can pick it.
  motion?: MotionSpec;
  script?: ActionScript;
  sheet?: string; // contact sheet of the clip, relative to the run directory
};

export type AttemptLog = { context: string; attempts: SceneAttempt[] };

// Identifies what the attempts were made for: the scene as planned plus the
// user's changes to it.
export function attemptContext(scene: Scene, userChanges: unknown[]): string {
  return crypto.createHash("sha256").update(JSON.stringify({ scene, userChanges })).digest("hex").slice(0, 16);
}

export async function loadAttempts(file: string, context: string): Promise<AttemptLog> {
  try {
    const log = JSON.parse(await fs.readFile(file, "utf8")) as AttemptLog;
    if (log.context === context && Array.isArray(log.attempts)) return log;
  } catch {
    /* no log yet */
  }
  return { context, attempts: [] };
}

// Adds a rejected version; a version rejected again keeps one entry with the latest issues.
export function addAttempt(log: AttemptLog, attempt: SceneAttempt): AttemptLog {
  return { context: log.context, attempts: [...log.attempts.filter((a) => a.clipHash !== attempt.clipHash), attempt] };
}

export function rejectedAttempt(log: AttemptLog, clipHash: string): SceneAttempt | undefined {
  return log.attempts.find((a) => a.clipHash === clipHash);
}

const MAX_SHOWN = 4;

// What the producer is told about earlier versions when asked for a fix.
export function historyNote(log: AttemptLog): string {
  if (!log.attempts.length) return "";
  const shown = log.attempts.slice(-MAX_SHOWN);
  return [
    `Versions of this scene that were already rejected (${log.attempts.length} so far, latest last):`,
    ...shown.map((a, i) => `Version ${i + 1}:\n${JSON.stringify(a.motion ?? a.script ?? null, null, 2)}\nRejected because:\n- ${a.issues.join("\n- ")}`),
    "Do not return any of these versions again; returning one ends the attempt without a review.",
    "Your fix has to solve the latest issues without bringing back the issues of the other versions.",
    "If the issues contradict each other, or cannot all be solved with the templates, assets and constraints you have, do not guess: " +
      "set `blocker` in your output to one or two sentences for the user that say what cannot be done and which choices they have " +
      "(and still return your best version).",
  ].join("\n\n");
}
