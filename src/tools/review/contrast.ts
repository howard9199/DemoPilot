// Logo contrast: how much of a logo would disappear against a background color.
// The logo is drawn in a headless browser (SVG and raster alike) and its opaque
// pixels are compared with the background using the WCAG contrast ratio.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { chromium } from "playwright";

export type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb | null {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Opaque pixel colors of an image, quantized, with their share of the opaque area.
export type ColorShare = { rgb: Rgb; share: number };
const cache = new Map<string, ColorShare[]>();

export async function imageColors(file: string): Promise<ColorShare[]> {
  const data = await fs.readFile(file);
  const key = crypto.createHash("sha256").update(data).digest("hex");
  const hit = cache.get(key);
  if (hit) return hit;
  const mime = file.toLowerCase().endsWith(".svg") ? "image/svg+xml" : file.toLowerCase().endsWith(".png") ? "image/png" : file.toLowerCase().match(/\.jpe?g$/) ? "image/jpeg" : "image/webp";
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const counts = (await page.evaluate(`(async () => {
      const img = new Image();
      img.src = "data:${mime};base64,${data.toString("base64")}";
      await img.decode();
      const scale = 320 / Math.max(img.naturalWidth || 320, img.naturalHeight || 320);
      const w = Math.max(1, Math.round((img.naturalWidth || 320) * scale)), h = Math.max(1, Math.round((img.naturalHeight || 320) * scale));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const g = c.getContext("2d"); g.drawImage(img, 0, 0, w, h);
      const px = g.getImageData(0, 0, w, h).data;
      const counts = {};
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] < 160) continue;
        const k = [px[i] >> 4, px[i + 1] >> 4, px[i + 2] >> 4].join(",");
        counts[k] = (counts[k] || 0) + 1;
      }
      return counts;
    })()`)) as Record<string, number>;
    const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
    const out = Object.entries(counts)
      .map(([k, n]) => ({ rgb: k.split(",").map((v) => Number(v) * 16 + 8) as Rgb, share: n / total }))
      .sort((a, b) => b.share - a.share);
    cache.set(key, out);
    return out;
  } finally {
    await browser.close();
  }
}

// Share of the logo's opaque area whose contrast against `background` is below `minRatio`.
export function lowContrastShare(colors: ColorShare[], background: Rgb, minRatio = 2): number {
  return colors.filter((c) => contrastRatio(c.rgb, background) < minRatio).reduce((a, c) => a + c.share, 0);
}
