// Maps Fish Audio timestamp segments back onto the original narration words.
// Fish strips punctuation and may merge or split words, so alignment is done on
// a normalized character stream instead of word-by-word.
import type { WordTiming } from "../../schemas/index.js";

export type FishSegment = { text: string; start: number; end: number }; // seconds

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function alignWords(narration: string, segments: FishSegment[]): WordTiming[] {
  const tokens = narration.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const segs = segments.filter((s) => norm(s.text).length > 0);
  if (segs.length === 0) return [];

  // Character offsets of each segment in the normalized segment stream.
  const segStarts: number[] = [];
  let segStream = "";
  for (const s of segs) {
    segStarts.push(segStream.length);
    segStream += norm(s.text);
  }
  const origStream = tokens.map(norm).join("");
  const exact = origStream === segStream;
  const scale = segStream.length / Math.max(1, origStream.length);

  // Segment index that covers normalized character index c.
  const segAt = (c: number): number => {
    let lo = 0;
    let hi = segStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segStarts[mid] <= c) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // Time at normalized char position c (interpolated inside the segment).
  const timeAt = (c: number): number => {
    const pos = exact ? c : Math.min(segStream.length - 1e-6, c * scale);
    const i = segAt(Math.floor(pos));
    const s = segs[i];
    const len = norm(s.text).length || 1;
    const frac = Math.min(1, Math.max(0, (pos - segStarts[i]) / len));
    return s.start + (s.end - s.start) * frac;
  };

  const words: WordTiming[] = [];
  let c = 0;
  for (const tok of tokens) {
    const n = norm(tok).length;
    const prevEnd = words.length ? words[words.length - 1].endMs : 0;
    if (n === 0) {
      // Pure punctuation token (e.g. "—"): zero-length word at the current time.
      words.push({ text: tok, startMs: prevEnd, endMs: prevEnd });
      continue;
    }
    const startMs = Math.max(prevEnd, Math.round(timeAt(c) * 1000));
    const endMs = Math.max(startMs, Math.round(timeAt(c + n - 1e-3) * 1000));
    // Snap the end to the end of the covering segment when the word finishes it.
    const lastSeg = segs[segAt(Math.floor(exact ? c + n - 1 : (c + n - 1) * scale))];
    const segEndC = segStarts[segs.indexOf(lastSeg)] + norm(lastSeg.text).length;
    const wordEndC = exact ? c + n : (c + n) * scale;
    const snapped = Math.abs(segEndC - wordEndC) < 0.5 ? Math.round(lastSeg.end * 1000) : endMs;
    words.push({ text: tok, startMs, endMs: Math.max(startMs, snapped) });
    c += n;
  }
  return repairZeroLength(words, Math.round(segs[segs.length - 1].end * 1000));
}

// Fish sometimes returns zero-length timings for words it normalized (e.g. a year
// read as "twenty twenty-four"), followed by a silent-looking gap where the words
// are actually spoken. Spread such runs over the gap up to the next word.
export function repairZeroLength(words: WordTiming[], audioEndMs: number, minMs = 60): WordTiming[] {
  const out = words.map((w) => ({ ...w }));
  let i = 0;
  while (i < out.length) {
    if (out[i].endMs - out[i].startMs >= minMs || !/[\p{L}\p{N}]/u.test(out[i].text)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < out.length && out[j + 1].endMs - out[j + 1].startMs < minMs) j++;
    const from = out[i].startMs;
    const to = j + 1 < out.length ? out[j + 1].startMs : Math.max(audioEndMs, out[j].endMs);
    const run = out.slice(i, j + 1);
    const weights = run.map((w) => Math.max(1, w.text.replace(/[^\p{L}\p{N}]/gu, "").length));
    const total = weights.reduce((a, b) => a + b, 0);
    if (to - from >= run.length * minMs) {
      let t = from;
      run.forEach((w, k) => {
        const d = ((to - from) * weights[k]) / total;
        w.startMs = Math.round(t);
        t += d;
        w.endMs = Math.round(t);
      });
    }
    i = j + 1;
  }
  return out;
}
