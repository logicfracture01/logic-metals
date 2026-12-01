// Framing helper: render the car on pure black at low res and report the
// bounding box of non-background pixels, so camera distance/aim is a number
// rather than a guess.
//
//   node examples/aventador/frame.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { buildScene } from "../../src/scene.js";
import { renderScene } from "../../src/render.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(fs.readFileSync(path.join(here, "scene.json"), "utf8"));

const candidates = {
  "near-46": { at: [3100, 1150, 3500], look: [0, 540, 20], lens: 46 },
  "mid-50": { at: [3700, 1250, 4200], look: [0, 540, 20], lens: 50 },
  "far-70": { at: [5200, 1600, 5900], look: [0, 540, 20], lens: 70 },
};

// Simple PNG decode for our own RGBA output (filter 0 rows only is not
// guaranteed, so decode the standard filters).
function decode(buf) {
  let off = 8, w = 0, h = 0, ct = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const d = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; }
    else if (type === "IDAT") idat.push(d);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  const ch = ct === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(w * h * ch);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = Buffer.from(line);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      if (f === 1) cur[i] = (cur[i] + a) & 255;
      else if (f === 2) cur[i] = (cur[i] + b) & 255;
      else if (f === 3) cur[i] = (cur[i] + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        cur[i] = (cur[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { w, h, ch, px: out };
}

for (const [name, cam] of Object.entries(candidates)) {
  const s = JSON.parse(JSON.stringify(base));
  s.nodes = s.nodes.filter((n) => n.type !== "camera");
  s.nodes.push({ id: "cam", type: "camera", ...cam });
  s.render = {
    ...s.render, size: [320, 180], samples: 1, exposure: 1.0,
    env: { top: "#000", horizon: "#000", bottom: "#000", strength: 0, softboxes: [] },
    ground: false, fog: 0,
  };
  const scene = buildScene(s, { baseDir: here });
  const img = renderScene(scene, { width: 320, height: 180, samples: 1 });
  const { w, h, ch, px } = decode(img.png);
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * ch;
    if (px[i] + px[i + 1] + px[i + 2] > 18) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  console.log(`${name.padEnd(8)} fill ${(100 * bw / w).toFixed(0)}% wide x ${(100 * bh / h).toFixed(0)}% tall  ` +
    `x[${minX}-${maxX}] y[${minY}-${maxY}]  centre (${(((minX + maxX) / 2) / w * 100).toFixed(0)}%,${(((minY + maxY) / 2) / h * 100).toFixed(0)}%)`);
}