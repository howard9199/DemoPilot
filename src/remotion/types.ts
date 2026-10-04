// Props passed from tools/compose to the Remotion composition.
export type ComposeScene = {
  id: string;
  startFrame: number;
  durationInFrames: number;
  videoSrc: string | null; // path relative to the bundle's public dir
  audioSrc: string | null;
  speedSegments: { startMs: number; endMs: number; speed: number }[];
};

export type ComposeCue = { startMs: number; endMs: number; lines: string[] };

export type DemoVideoProps = {
  fps: number;
  width: number;
  height: number;
  scenes: ComposeScene[];
  cues: ComposeCue[];
};
