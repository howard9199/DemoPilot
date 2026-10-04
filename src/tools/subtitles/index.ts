// Builds subtitles from known narration text + TTS word timestamps (no ASR).
// Rules (DESIGN.md §10): at most 42 characters per line, at most two lines per
// cue, prefer breaking at punctuation.
import fs from "node:fs/promises";
import path from "node:path";
import type { NarrationTimestamps, WordTiming } from "../../schemas/index.js";

export const MAX_LINE_CHARS = 42;
export const MAX_LINES = 2;
const TAIL_MS = 400; // keep a cue on screen briefly after its last word

export type Cue = { startMs: number; endMs: number; lines: string[] };

const endsSentence = (w: string) => /[.!?]["')\]]?$/.test(w);
const endsClause = (w: string) => /[,;:—–-]["')\]]?$/.test(w) || endsSentence(w);

// Splits text into at most two lines of <= maxChars. Returns null if it cannot fit.
export function wrapLines(words: string[], maxChars = MAX_LINE_CHARS): string[] | null {
  const one = words.join(" ");
  if (one.length <= maxChars) return [one];
  let best: { lines: string[]; score: number } | null = null;
  for (let k = 1; k < words.length; k++) {
    const a = words.slice(0, k).join(" ");
    const b = words.slice(k).join(" ");
    if (a.length > maxChars || b.length > maxChars) continue;
    // Prefer punctuation breaks, then balanced lines.
    const score = (endsClause(words[k - 1]) ? 0 : 100) + Math.abs(a.length - b.length);
    if (!best || score < best.score) best = { lines: [a, b], score };
  }
  return best ? best.lines : null;
}

// Groups one scene's words into cues (times relative to the scene).
export function groupWords(words: WordTiming[], maxChars = MAX_LINE_CHARS): WordTiming[][] {
  const groups: WordTiming[][] = [];
  let cur: WordTiming[] = [];
  const fits = (ws: WordTiming[]) => wrapLines(ws.map((w) => w.text), maxChars) !== null;
  for (const w of words) {
    const next = [...cur, w];
    if (cur.length > 0 && !fits(next)) {
      // Overflow: break at the last clause boundary, unless that leaves a tiny cue.
      let cut = -1;
      for (let i = cur.length - 1; i >= Math.floor(cur.length / 3); i--) {
        if (endsClause(cur[i].text)) {
          cut = i;
          break;
        }
      }
      if (cut >= 0 && cut < cur.length - 1) {
        groups.push(cur.slice(0, cut + 1));
        cur = [...cur.slice(cut + 1), w];
      } else {
        groups.push(cur);
        cur = [w];
      }
    } else {
      cur = next;
    }
    if (endsSentence(w.text) && cur.length > 0) {
      groups.push(cur);
      cur = [];
    }
  }
  if (cur.length) groups.push(cur);
  return groups;
}

export function buildCues(narrations: NarrationTimestamps[], sceneStartsMs: Record<string, number>): Cue[] {
  const cues: Cue[] = [];
  for (const n of narrations) {
    const offset = sceneStartsMs[n.sceneId];
    if (offset === undefined) throw new Error(`no start time for scene ${n.sceneId}`);
    for (const g of groupWords(n.words)) {
      const lines = wrapLines(g.map((w) => w.text));
      if (!lines) throw new Error(`cannot wrap words: ${g.map((w) => w.text).join(" ")}`);
      cues.push({ startMs: offset + g[0].startMs, endMs: offset + g[g.length - 1].endMs + TAIL_MS, lines });
    }
  }
  cues.sort((a, b) => a.startMs - b.startMs);
  // Never overlap: a cue ends when the next one starts.
  for (let i = 0; i + 1 < cues.length; i++) {
    if (cues[i].endMs > cues[i + 1].startMs) cues[i].endMs = cues[i + 1].startMs;
  }
  for (const c of cues) if (c.endMs <= c.startMs) c.endMs = c.startMs + 1;
  return cues;
}

const ts = (ms: number) => {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = Math.round(ms % 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}.${p(r, 3)}`;
};

export function toVtt(cues: Cue[]): string {
  return "WEBVTT\n\n" + cues.map((c, i) => `${i + 1}\n${ts(c.startMs)} --> ${ts(c.endMs)}\n${c.lines.join("\n")}\n`).join("\n");
}

export function parseVtt(text: string): Cue[] {
  const toMs = (t: string) => {
    const [h, m, s] = t.split(":");
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  };
  const cues: Cue[] = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block.trim().split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, b] = lines[i].split("-->").map((x) => x.trim());
    cues.push({ startMs: toMs(a), endMs: toMs(b), lines: lines.slice(i + 1) });
  }
  return cues;
}

export type BuildSubtitlesInput = {
  narrations: NarrationTimestamps[];
  sceneStartsMs: Record<string, number>;
  outPath: string; // .vtt; a .json with the same cues is written next to it
};

export async function buildSubtitles(input: BuildSubtitlesInput): Promise<{ vttPath: string; jsonPath: string; cueCount: number }> {
  const cues = buildCues(input.narrations, input.sceneStartsMs);
  await fs.mkdir(path.dirname(input.outPath), { recursive: true });
  await fs.writeFile(input.outPath, toVtt(cues));
  const jsonPath = input.outPath.replace(/\.vtt$/, "") + ".json";
  await fs.writeFile(jsonPath, JSON.stringify(cues, null, 2));
  return { vttPath: input.outPath, jsonPath, cueCount: cues.length };
}
