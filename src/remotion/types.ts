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

// ---- M3: per-scene clips and the assembly of clips ----

export type ClipStyle = {
  palette: { background: string; backgroundAlt: string; surface: string; primary: string; accent: string; text: string; mutedText: string };
  fonts: { heading: string; body: string };
  background: { kind: "gradient" | "solid"; angle: number };
  window: { radius: number; shadow: number; scale: number };
  motion: { titleIn: "rise" | "fade" | "scale"; transition: "wipe" | "fade" | "slide"; speed: "calm" | "brisk" };
  titleLayout: "center" | "left";
};

export type CameraKeyframe = { tMs: number; scale: number; cx: number; cy: number };

export type ScreenClipProps = {
  kind: "screen";
  videoSrc: string;
  viewport: { w: number; h: number }; // CSS pixels of the recording
  keyframes: CameraKeyframe[];
  cursor: { tMs: number; x: number; y: number }[];
  clicks: { tMs: number; x: number; y: number }[];
  speedSegments: { startMs: number; endMs: number; speed: number }[];
  superText?: { text: string; fromS: number; toS: number };
};
// Colors of the plate a title card can draw behind its logo.
export const LOGO_PLATE = { light: "#ffffff", dark: "#0e1512" } as const;

export type TitleClipProps = { kind: "title"; title?: string; subtitle?: string; logoSrc?: string; logoPlate?: "none" | "light" | "dark" };
export type TransitionClipProps = { kind: "transition"; text?: string };
export type ImageClipProps = { kind: "image"; imageSrc: string; caption?: string };

export type SceneClipProps = {
  fps: number;
  width: number;
  height: number;
  durationInFrames: number;
  style: ClipStyle;
  scene: ScreenClipProps | TitleClipProps | TransitionClipProps | ImageClipProps;
};

export type AssemblyProps = {
  fps: number;
  width: number;
  height: number;
  style: ClipStyle;
  clips: { id: string; clipSrc: string; audioSrc: string | null; startFrame: number; durationInFrames: number }[];
  cues: ComposeCue[];
};
