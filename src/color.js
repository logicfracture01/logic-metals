// Colour: sRGB <-> linear, and a small ACES-style filmic tonemap.

export function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c) {
  const x = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function hexLinear(hex) {
  const h = String(hex).replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  return [
    srgbToLinear(((n >> 16) & 255) / 255),
    srgbToLinear(((n >> 8) & 255) / 255),
    srgbToLinear((n & 255) / 255),
  ];
}

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// Narkowicz's ACES fit: cheap, keeps metal highlights from clipping to white.
export function aces(x) {
  const a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  const v = (x * (a * x + b)) / (x * (c * x + d) + e);
  return clamp01(v);
}

export function tonemap(x, exposure = 1) {
  return linearToSrgb(aces(Math.max(0, x) * exposure));
}
