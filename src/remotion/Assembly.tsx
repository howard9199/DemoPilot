// M3 assembly: pre-rendered scene clips back to back, narration per scene, and
// burned-in subtitles below the product window.
import React from "react";
import { AbsoluteFill, Audio, OffthreadVideo, Sequence, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { AssemblyProps, ComposeCue, ClipStyle } from "./types.js";

const Subtitles: React.FC<{ cues: ComposeCue[]; style: ClipStyle }> = ({ cues, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ms = (frame / fps) * 1000;
  const cue = cues.find((c) => ms >= c.startMs && ms < c.endMs);
  if (!cue) return null;
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: 18 }}>
      <div style={{ background: "rgba(10,10,10,0.74)", color: "#fff", fontFamily: style.fonts.body, fontSize: 38, lineHeight: 1.25, fontWeight: 500, padding: "8px 24px", borderRadius: 12, textAlign: "center", maxWidth: 1500 }}>
        {cue.lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

export const Assembly: React.FC<AssemblyProps> = ({ clips, cues, style }) => (
  <AbsoluteFill style={{ background: "#000" }}>
    {clips.map((c) => (
      <Sequence key={c.id} from={c.startFrame} durationInFrames={c.durationInFrames} name={c.id}>
        <OffthreadVideo src={staticFile(c.clipSrc)} muted />
        {c.audioSrc ? <Audio src={staticFile(c.audioSrc)} /> : null}
      </Sequence>
    ))}
    <Subtitles cues={cues} style={style} />
  </AbsoluteFill>
);
