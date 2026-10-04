// M1 verification: are Fish Audio TTS timestamps precise enough for subtitles?
// Re-transcribes each narration with Fish ASR (word timestamps, independent of
// the TTS alignment) and compares word and subtitle-cue boundaries.
// Usage: tsx scripts/check-tts-timestamps.ts <run-id>...
import fs from "node:fs/promises";
import path from "node:path";
import { loadEnv, REPO_ROOT } from "../src/util/env.js";
import { groupWords } from "../src/tools/subtitles/index.js";
import type { NarrationTimestamps } from "../src/schemas/index.js";

type W = { text: string; startMs: number; endMs: number };
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

async function asr(file: string): Promise<W[]> {
  const form = new FormData();
  form.append("audio", new Blob([await fs.readFile(file)]), "narration.mp3");
  form.append("language", "en");
  form.append("ignore_timestamps", "false");
  const r = await fetch("https://api.fish.audio/v1/asr", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.FISH_SPEECH_API_KEY}`, model: "transcribe-1-pro" },
    body: form,
  });
  if (!r.ok) throw new Error(`ASR HTTP ${r.status}`);
  const j = (await r.json()) as { segments: { text: string; start: number; end: number }[] };
  return j.segments.map((s) => ({ text: s.text, startMs: Math.round(s.start * 1000), endMs: Math.round(s.end * 1000) }));
}

// Matches words by normalized text in order (LCS), returning index pairs.
function lcsPairs(a: W[], b: W[]): [number, number][] {
  const A = a.map((w) => norm(w.text));
  const B = b.map((w) => norm(w.text));
  const dp = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < A.length && j < B.length; ) {
    if (A[i] === B[j]) pairs.push([i++, j++]);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, median: q(0.5), p90: q(0.9), max: s[s.length - 1] };
};

async function main() {
  loadEnv();
  const wordDiffs: number[] = [];
  const cueDiffs: number[] = [];
  let matched = 0;
  let total = 0;
  for (const runId of process.argv.slice(2)) {
    const scenesDir = path.join(REPO_ROOT, ".demopilot", runId, "scenes");
    for (const id of (await fs.readdir(scenesDir)).sort()) {
      const ts = JSON.parse(await fs.readFile(path.join(scenesDir, id, "timestamps.json"), "utf8")) as NarrationTimestamps;
      if (!ts.words.length) continue;
      const ref = await asr(path.join(scenesDir, id, "narration.mp3"));
      const pairs = lcsPairs(ts.words, ref);
      total += ts.words.length;
      matched += pairs.length;
      const refOf = new Map(pairs);
      for (const [i, j] of pairs) wordDiffs.push(Math.abs(ts.words[i].startMs - ref[j].startMs));
      // Cue boundaries: start of first word, end of last word in each subtitle cue.
      let k = 0;
      for (const g of groupWords(ts.words)) {
        const first = k;
        const last = k + g.length - 1;
        k += g.length;
        const rf = refOf.get(first);
        const rl = refOf.get(last);
        if (rf !== undefined) cueDiffs.push(Math.abs(ts.words[first].startMs - ref[rf].startMs));
        if (rl !== undefined) cueDiffs.push(Math.abs(ts.words[last].endMs - ref[rl].endMs));
      }
      console.log(`${runId}/${id}: ${pairs.length}/${ts.words.length} words matched`);
    }
  }
  const result = { matchedWords: `${matched}/${total}`, wordStartAbsDiffMs: stats(wordDiffs), cueBoundaryAbsDiffMs: stats(cueDiffs) };
  console.log(JSON.stringify(result, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
