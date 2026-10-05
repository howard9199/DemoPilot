// One scene rendered on its own (cached by spec hash): screen recordings get the
// window background, automatic camera, vector cursor and click ripples; title,
// transition and image scenes are parameterized templates styled by the
// Motion Designer's visual style.
import React from "react";
import { AbsoluteFill, Img, OffthreadVideo, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig, Easing } from "remotion";
import type { CameraKeyframe, ClipStyle, ImageClipProps, SceneClipProps, ScreenClipProps, TitleClipProps, TransitionClipProps } from "./types.js";
import { LOGO_PLATE } from "./types.js";

const ease = (p: number) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

function cameraAt(kfs: CameraKeyframe[], t: number) {
  if (kfs.length === 0 || t <= kfs[0].tMs) return kfs[0] ?? { tMs: 0, scale: 1, cx: 960, cy: 540 };
  for (let i = 1; i < kfs.length; i++) {
    const a = kfs[i - 1];
    const b = kfs[i];
    if (t <= b.tMs) {
      const p = b.tMs === a.tMs ? 1 : ease((t - a.tMs) / (b.tMs - a.tMs));
      return { tMs: t, scale: a.scale + (b.scale - a.scale) * p, cx: a.cx + (b.cx - a.cx) * p, cy: a.cy + (b.cy - a.cy) * p };
    }
  }
  return kfs[kfs.length - 1];
}

function cursorAt(path: { tMs: number; x: number; y: number }[], t: number) {
  if (path.length === 0) return null;
  if (t <= path[0].tMs) return path[0];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (t <= b.tMs) {
      const p = b.tMs === a.tMs ? 1 : ease((t - a.tMs) / (b.tMs - a.tMs));
      return { tMs: t, x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p };
    }
  }
  return path[path.length - 1];
}

export const backgroundCss = (s: ClipStyle) =>
  s.background.kind === "gradient"
    ? `linear-gradient(${s.background.angle}deg, ${s.palette.background} 0%, ${s.palette.backgroundAlt} 100%)`
    : s.palette.background;

// Window geometry shared with the camera checks: the product window is placed
// top-centered and leaves room at the bottom for subtitles.
export function windowBox(width: number, height: number, scale: number) {
  const w = Math.round(width * scale);
  const h = Math.round((w * 9) / 16);
  return { left: Math.round((width - w) / 2), top: Math.round(height * 0.035), w, h };
}

const Cursor: React.FC<{ size: number }> = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" style={{ position: "absolute", left: -3 * (size / 28), top: -2 * (size / 28), filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.35))" }}>
    <path d="M3 2 L3 22 L8.5 17 L12.5 26 L16 24.5 L12 15.8 L19.5 15.8 Z" fill="#111" stroke="#fff" strokeWidth={1.6} strokeLinejoin="round" />
  </svg>
);

const Screen: React.FC<{ p: ScreenClipProps; style: ClipStyle }> = ({ p, style }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const t = (frame / fps) * 1000;
  const box = windowBox(width, height, style.window.scale);
  const k = box.w / p.viewport.w; // CSS px -> window px
  const cam = cameraAt(p.keyframes, t);
  // Camera: scale around the focus point (cx, cy), in viewport CSS pixels.
  const tx = p.viewport.w / 2 - cam.cx * cam.scale;
  const ty = p.viewport.h / 2 - cam.cy * cam.scale;
  const cur = cursorAt(p.cursor, t);
  const seg = p.speedSegments.find((s) => t >= s.startMs && t < s.endMs);
  const sup = p.superText;
  const supIn = sup ? interpolate(t, [sup.fromS * 1000, sup.fromS * 1000 + 400, sup.toS * 1000 - 300, sup.toS * 1000], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) : 0;
  return (
    <AbsoluteFill style={{ background: backgroundCss(style) }}>
      <div
        style={{
          position: "absolute", left: box.left, top: box.top, width: box.w, height: box.h, overflow: "hidden",
          borderRadius: style.window.radius, boxShadow: `0 ${24}px ${70}px rgba(0,0,0,${0.45 * style.window.shadow})`, background: "#fff",
        }}
      >
        <div style={{ position: "absolute", left: 0, top: 0, width: p.viewport.w, height: p.viewport.h, transformOrigin: "0 0", transform: `scale(${k})` }}>
          <div style={{ position: "absolute", left: 0, top: 0, width: p.viewport.w, height: p.viewport.h, transformOrigin: "0 0", transform: `translate(${tx}px, ${ty}px) scale(${cam.scale})` }}>
            <OffthreadVideo src={staticFile(p.videoSrc)} muted style={{ width: p.viewport.w, height: p.viewport.h }} />
            {p.clicks.map((c, i) => {
              const dt = t - c.tMs;
              if (dt < 0 || dt > 550) return null;
              const q = dt / 550;
              const r = 10 + 34 * Easing.out(Easing.cubic)(q);
              return (
                <div key={i} style={{ position: "absolute", left: c.x - r, top: c.y - r, width: 2 * r, height: 2 * r, borderRadius: "50%", border: `4px solid ${style.palette.accent}`, background: `${style.palette.accent}33`, opacity: 1 - q }} />
              );
            })}
            {cur ? (
              <div style={{ position: "absolute", left: cur.x, top: cur.y }}>
                <Cursor size={30 / Math.sqrt(cam.scale)} />
              </div>
            ) : null}
          </div>
        </div>
        {seg ? (
          <div style={{ position: "absolute", top: 20, right: 24, padding: "8px 18px", borderRadius: 999, background: "rgba(17,17,17,0.78)", color: "#fff", fontFamily: style.fonts.body, fontSize: 26, fontWeight: 600 }}>
            {"▶▶"} {seg.speed >= 10 ? Math.round(seg.speed) : seg.speed.toFixed(1)}x
          </div>
        ) : null}
        {sup ? (
          <div
            style={{
              position: "absolute", left: 32, bottom: 32 + (1 - supIn) * -20, opacity: supIn, padding: "14px 26px", borderRadius: 14,
              background: style.palette.primary, color: "#fff", fontFamily: style.fonts.heading, fontSize: 38, fontWeight: 700, boxShadow: "0 10px 30px rgba(0,0,0,0.25)",
            }}
          >
            {sup.text}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

const enter = (style: ClipStyle, frame: number, fps: number, delay = 0) => {
  const s = spring({ frame: frame - delay, fps, config: { damping: style.motion.speed === "brisk" ? 18 : 26, mass: style.motion.speed === "brisk" ? 0.6 : 0.9 } });
  if (style.motion.titleIn === "fade") return { opacity: s, transform: "none" };
  if (style.motion.titleIn === "scale") return { opacity: s, transform: `scale(${0.88 + 0.12 * s})` };
  return { opacity: s, transform: `translateY(${(1 - s) * 40}px)` };
};

const Title: React.FC<{ p: TitleClipProps; style: ClipStyle }> = ({ p, style }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const out = interpolate(frame, [durationInFrames - 10, durationInFrames], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const center = style.titleLayout === "center";
  return (
    <AbsoluteFill style={{ background: backgroundCss(style), justifyContent: "center", alignItems: center ? "center" : "flex-start", padding: center ? 0 : "0 160px", opacity: out }}>
      {p.logoSrc ? (
        <div
          style={{
            marginBottom: p.title || p.subtitle ? 44 : 0,
            ...(p.logoPlate && p.logoPlate !== "none" ? { background: LOGO_PLATE[p.logoPlate], padding: "40px 64px", borderRadius: 32, boxShadow: "0 18px 50px rgba(0,0,0,0.28)" } : {}),
            ...enter(style, frame, fps, 0),
          }}
        >
          {/* A card with only the logo shows it larger. */}
          <Img src={staticFile(p.logoSrc)} style={{ height: p.title || p.subtitle ? 150 : 260, maxWidth: p.title || p.subtitle ? 900 : 1300, objectFit: "contain", display: "block" }} />
        </div>
      ) : null}
      {p.title ? (
        <div style={{ fontFamily: style.fonts.heading, fontWeight: 800, fontSize: 96, color: style.palette.text, letterSpacing: -1.5, textAlign: center ? "center" : "left", maxWidth: 1600, lineHeight: 1.08, ...enter(style, frame, fps, 6) }}>
          {p.title}
        </div>
      ) : null}
      {p.subtitle ? (
        <div style={{ marginTop: 26, fontFamily: style.fonts.body, fontSize: 44, color: style.palette.mutedText, textAlign: center ? "center" : "left", maxWidth: 1400, ...enter(style, frame, fps, 14) }}>
          {p.subtitle}
        </div>
      ) : null}
      {/* The accent bar underlines text; a logo-only card shows just the logo. */}
      {p.title || p.subtitle ? (
        <div style={{ marginTop: 40, height: 8, width: interpolate(frame, [16, 40], [0, 220], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }), borderRadius: 4, background: style.palette.accent }} />
      ) : null}
    </AbsoluteFill>
  );
};

const Transition: React.FC<{ p: TransitionClipProps; style: ClipStyle }> = ({ p, style }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width } = useVideoConfig();
  const inP = Easing.inOut(Easing.cubic)(interpolate(frame, [0, Math.min(14, durationInFrames / 3)], [0, 1], { extrapolateRight: "clamp" }));
  const outP = Easing.inOut(Easing.cubic)(interpolate(frame, [durationInFrames - Math.min(14, durationInFrames / 3), durationInFrames], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }));
  let panel: React.CSSProperties = {};
  if (style.motion.transition === "wipe") panel = { clipPath: `inset(0 ${(1 - inP) * 100}% 0 ${outP * 100}%)` };
  else if (style.motion.transition === "slide") panel = { transform: `translateX(${(1 - inP) * width - outP * width}px)` };
  else panel = { opacity: inP * (1 - outP) };
  const text = enter(style, frame, fps, 6);
  return (
    <AbsoluteFill style={{ background: backgroundCss(style) }}>
      <AbsoluteFill style={{ background: style.palette.primary, justifyContent: "center", alignItems: "center", ...panel }}>
        {p.text ? (
          <div style={{ fontFamily: style.fonts.heading, fontWeight: 800, fontSize: 84, color: "#fff", letterSpacing: -1, textAlign: "center", maxWidth: 1500, ...text, opacity: (text.opacity as number) * (1 - outP) }}>
            {p.text}
          </div>
        ) : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const ImageScene: React.FC<{ p: ImageClipProps; style: ClipStyle }> = ({ p, style }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const out = interpolate(frame, [durationInFrames - 10, durationInFrames], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const zoom = interpolate(frame, [0, durationInFrames], [1, 1.04]);
  return (
    <AbsoluteFill style={{ background: backgroundCss(style), justifyContent: "center", alignItems: "center", opacity: out }}>
      <div style={{ background: style.palette.surface, borderRadius: 24, padding: 40, boxShadow: "0 24px 70px rgba(0,0,0,0.25)", ...enter(style, frame, fps, 0) }}>
        <Img src={staticFile(p.imageSrc)} style={{ maxWidth: 1500, maxHeight: p.caption ? 720 : 840, objectFit: "contain", display: "block", transform: `scale(${zoom})` }} />
      </div>
      {p.caption ? <div style={{ marginTop: 36, fontFamily: style.fonts.heading, fontSize: 48, fontWeight: 700, color: style.palette.text, ...enter(style, frame, fps, 10) }}>{p.caption}</div> : null}
    </AbsoluteFill>
  );
};

export const SceneClip: React.FC<SceneClipProps> = ({ style, scene }) => {
  switch (scene.kind) {
    case "screen":
      return <Screen p={scene} style={style} />;
    case "title":
      return <Title p={scene} style={style} />;
    case "transition":
      return <Transition p={scene} style={style} />;
    case "image":
      return <ImageScene p={scene} style={style} />;
  }
};
