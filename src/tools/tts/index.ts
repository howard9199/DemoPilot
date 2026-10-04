// Narration synthesis with Fish Audio's timestamped streaming endpoint:
// POST https://api.fish.audio/v1/tts/stream/with-timestamp (Server-Sent Events).
import fs from "node:fs/promises";
import path from "node:path";
import { loadEnv } from "../../util/env.js";
import { probeDurationMs } from "../../util/proc.js";
import type { NarrationTimestamps } from "../../schemas/index.js";
import { alignWords, type FishSegment } from "./align.js";

export const FISH_ENDPOINT = "https://api.fish.audio/v1/tts/stream/with-timestamp";
export const FISH_MODEL = "s2.1-pro";
// "Adrian" — a widely used English voice in the Fish Audio library.
export const DEFAULT_VOICE_ID = "bf322df2096a46f18c579d0baa36f41d";

export type SynthesizeInput = {
  sceneId: string;
  text: string;
  outDir: string; // the scene directory; writes narration.mp3 and timestamps.json
  voiceId?: string;
};

type SseEvent = {
  audio_base64?: string;
  alignment?: { segments: FishSegment[]; audio_duration: number } | null;
  chunk_seq?: number;
  chunk_audio_offset_sec?: number;
};

export async function synthesizeNarration(input: SynthesizeInput): Promise<NarrationTimestamps> {
  loadEnv();
  const audioPath = path.join(input.outDir, "narration.mp3");
  const tsPath = path.join(input.outDir, "timestamps.json");
  await fs.mkdir(input.outDir, { recursive: true });

  if (!input.text.trim()) {
    const empty: NarrationTimestamps = { sceneId: input.sceneId, audioPath, durationMs: 0, words: [] };
    await fs.writeFile(tsPath, JSON.stringify(empty, null, 2));
    return empty;
  }

  const key = process.env.FISH_SPEECH_API_KEY;
  if (!key) throw new Error("FISH_SPEECH_API_KEY is not set");

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { audio, segments } = await requestTts(key, input.text, input.voiceId ?? DEFAULT_VOICE_ID);
      await fs.writeFile(audioPath, audio);
      const durationMs = await probeDurationMs(audioPath);
      const words = alignWords(input.text, segments);
      const result: NarrationTimestamps = { sceneId: input.sceneId, audioPath, durationMs, words };
      await fs.writeFile(tsPath, JSON.stringify(result, null, 2));
      await fs.writeFile(path.join(input.outDir, "fish-segments.json"), JSON.stringify(segments, null, 2));
      return result;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error(`TTS failed for scene ${input.sceneId}: ${String(lastErr)}`);
}

async function requestTts(key: string, text: string, voiceId: string): Promise<{ audio: Buffer; segments: FishSegment[] }> {
  const res = await fetch(FISH_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", model: FISH_MODEL },
    body: JSON.stringify({
      text,
      reference_id: voiceId,
      format: "mp3",
      mp3_bitrate: 192,
      sample_rate: 44100,
      normalize: true,
      latency: "normal",
      // Lower temperature keeps delivery and length consistent between runs.
      temperature: 0.5,
      top_p: 0.7,
    }),
  });
  if (!res.ok || !res.body) throw new Error(`Fish Audio HTTP ${res.status}: ${await res.text().catch(() => "")}`);

  const chunks: Buffer[] = [];
  // Latest cumulative alignment per chunk_seq, plus the chunk's offset in the full audio.
  const alignments = new Map<number, { offset: number; segments: FishSegment[] }>();
  const decoder = new TextDecoder();
  let buf = "";
  const handle = (data: string) => {
    if (!data || data === "[DONE]") return;
    const ev = JSON.parse(data) as SseEvent;
    if (ev.audio_base64) chunks.push(Buffer.from(ev.audio_base64, "base64"));
    if (ev.alignment && ev.chunk_seq !== undefined) {
      alignments.set(ev.chunk_seq, { offset: ev.chunk_audio_offset_sec ?? 0, segments: ev.alignment.segments });
    }
  };
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(part, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      handle(data);
    }
  }
  if (buf.trim()) handle(buf.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n"));

  const segments: FishSegment[] = [...alignments.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([, a]) => a.segments.map((s) => ({ text: s.text, start: s.start + a.offset, end: s.end + a.offset })));
  if (chunks.length === 0) throw new Error("Fish Audio returned no audio");
  if (segments.length === 0) throw new Error("Fish Audio returned no timestamps");
  return { audio: Buffer.concat(chunks), segments };
}
