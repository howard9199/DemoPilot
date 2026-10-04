import React from "react";
import { Composition } from "remotion";
import { DemoVideo } from "./DemoVideo.js";
import { SceneClip } from "./SceneClip.js";
import { Assembly } from "./Assembly.js";
import type { AssemblyProps, DemoVideoProps, SceneClipProps } from "./types.js";

type AnyProps = Record<string, unknown>;
const defaults: DemoVideoProps = { fps: 30, width: 1920, height: 1080, scenes: [], cues: [] };

export const Root: React.FC = () => (
  <>
    {/* M1: recordings + narration + subtitles in one composition. */}
    <Composition
      id="DemoVideo"
      component={DemoVideo as unknown as React.FC<AnyProps>}
      defaultProps={defaults as unknown as AnyProps}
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
    {/* M3: one scene, rendered and cached on its own. */}
    <Composition
      id="SceneClip"
      component={SceneClip as unknown as React.FC<AnyProps>}
      defaultProps={{} as AnyProps}
      fps={30}
      width={1920}
      height={1080}
      durationInFrames={1}
      calculateMetadata={({ props }) => {
        const p = props as unknown as SceneClipProps;
        return { durationInFrames: Math.max(1, p.durationInFrames), fps: p.fps, width: p.width, height: p.height };
      }}
    />
    {/* M3: scene clips + narration + subtitles. */}
    <Composition
      id="Assembly"
      component={Assembly as unknown as React.FC<AnyProps>}
      defaultProps={{} as AnyProps}
      fps={30}
      width={1920}
      height={1080}
      durationInFrames={1}
      calculateMetadata={({ props }) => {
        const p = props as unknown as AssemblyProps;
        const end = Math.max(1, ...p.clips.map((c) => c.startFrame + c.durationInFrames));
        return { durationInFrames: end, fps: p.fps, width: p.width, height: p.height };
      }}
    />
  </>
);
