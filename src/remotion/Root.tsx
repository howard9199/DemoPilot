import React from "react";
import { Composition } from "remotion";
import { DemoVideo } from "./DemoVideo.js";
import type { DemoVideoProps } from "./types.js";

const defaults: DemoVideoProps = { fps: 30, width: 1920, height: 1080, scenes: [], cues: [] };

export const Root: React.FC = () => (
  <Composition
    id="DemoVideo"
    component={DemoVideo as unknown as React.FC<Record<string, unknown>>}
    defaultProps={defaults as unknown as Record<string, unknown>}
    fps={30}
    width={1920}
    height={1080}
    durationInFrames={1}
    calculateMetadata={({ props }) => {
      const p = props as unknown as DemoVideoProps;
      const end = Math.max(1, ...p.scenes.map((s) => s.startFrame + s.durationInFrames));
      return { durationInFrames: end, fps: p.fps, width: p.width, height: p.height };
    }}
  />
);
