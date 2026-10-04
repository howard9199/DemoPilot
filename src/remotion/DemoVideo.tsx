// The M1 timeline: screen recordings back to back, narration per scene, and
// burned-in subtitles. Fast-forwarded spans get a small speed badge.
import React from "react";
import { AbsoluteFill, Audio, OffthreadVideo, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { ComposeCue, ComposeScene, DemoVideoProps } from "./types.js";

const FONT = "'Inter', 'Helvetica Neue', 'Segoe UI', Arial, sans-serif";

const SpeedBadge: React.FC<{ scene: ComposeScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ms = (frame / fps) * 1000;
  const seg = scene.speedSegments.find((s) => ms >= s.startMs && ms < s.endMs);
  if (!seg) return null;
  return (
    <div
      style={{
        position: "absolute", top: 36, right: 40, padding: "10px 20px", borderRadius: 999,
        background: "rgba(17,17,17,0.78)", color: "#fff", fontFamily: FONT, fontSize: 30, fontWeight: 600,
        letterSpacing: 0.5,
      }}
    >
      {"▶▶"} {seg.speed >= 10 ? Math.round(seg.speed) : seg.speed.toFixed(1)}x
    </div>
  );
};

const Subtitles: React.FC<{ cues: ComposeCue[] }> = ({ cues }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ms = (frame / fps) * 1000;
  const cue = cues.find((c) => ms >= c.startMs && ms < c.endMs);
  if (!cue) return null;
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: 64 }}>
      <div
        style={{
          background: "rgba(10,10,10,0.72)", color: "#fff", fontFamily: FONT, fontSize: 44, lineHeight: 1.3,
          fontWeight: 500, padding: "12px 28px", borderRadius: 14, textAlign: "center", maxWidth: 1500,
        }}
      >
        {cue.lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

export const DemoVideo: React.FC<DemoVideoProps> = ({ scenes, cues }) => (
  <AbsoluteFill style={{ background: "#000" }}>
    {scenes.map((s) => (
      <Sequence key={s.id} from={s.startFrame} durationInFrames={s.durationInFrames} name={s.id}>
        {s.videoSrc ? <OffthreadVideo src={staticFile(s.videoSrc)} muted /> : null}
        {s.audioSrc ? <Audio src={staticFile(s.audioSrc)} /> : null}
        <SpeedBadge scene={s} />
      </Sequence>
    ))}
    <Subtitles cues={cues} />
  </AbsoluteFill>
);
