#!/usr/bin/env node
// Dev tool: render a PNG as ASCII in the terminal, so an agent without image
// input can still judge composition, silhouette and exposure.
//
//   node tools/ascii.js render.png [--width 72] [--gamma 1]

import fs from "node:fs";
import zlib from "node:zlib";

const RAMP = " .:-=+*#%@";

function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  if (bitDepth !== 8) throw new Error("only 8-bit PNGs");
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`unsupported PNG color type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * channels);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    out.set(cur, y * stride);
    prev = cur;
  }
  return { width, height, channels, data: out };
}

const file = process.argv[2];
if (!file) {
  console.error("usage: node tools/ascii.js render.png [--width 72]");
  process.exit(1);
}
const widthArg = process.argv.indexOf("--width");
const cols = widthArg > 0 ? Number(process.argv[widthArg + 1]) : 72;

const img = decodePNG(fs.readFileSync(file));
const { width, height, channels, data } = img;
const rows = Math.max(1, Math.round((cols * height) / width / 2.1));

let sum = 0, min = 255, max = 0;
const hist = new Array(10).fill(0);
const lines = [];
for (let ry = 0; ry < rows; ry++) {
  let line = "";
  for (let rx = 0; rx < cols; rx++) {
    const x0 = Math.floor((rx * width) / cols);
    const x1 = Math.max(x0 + 1, Math.floor(((rx + 1) * width) / cols));
    const y0 = Math.floor((ry * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((ry + 1) * height) / rows));
    let acc = 0, n = 0;
    for (let y = y0; y < y1 && y < height; y++) {
      for (let x = x0; x < x1 && x < width; x++) {
        const i = (y * width + x) * channels;
        const v = channels === 1 ? data[i] : 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        acc += v;
        n++;
        sum += v;
        if (v < min) min = v;
        if (v > max) max = v;
        hist[Math.min(9, Math.floor(v / 25.6))]++;
      }
    }
    const v = acc / Math.max(1, n);
    line += RAMP[Math.min(RAMP.length - 1, Math.floor((v / 255) * RAMP.length))];
  }
  lines.push(line);
}

const total = width * height;
if (process.argv.includes("--color")) {
  for (let ry = 0; ry < rows; ry++) {
    let line = "";
    for (let rx = 0; rx < cols; rx++) {
      const x0 = Math.floor((rx * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((rx + 1) * width) / cols));
      const y0 = Math.floor((ry * height) / rows);
      const y1 = Math.max(y0 + 1, Math.floor(((ry + 1) * height) / rows));
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = y0; y < y1 && y < height; y++) {
        for (let x = x0; x < x1 && x < width; x++) {
          const i = (y * width + x) * channels;
          if (channels === 1) { r += data[i]; g += data[i]; b += data[i]; }
          else { r += data[i]; g += data[i + 1]; b += data[i + 2]; }
          n++;
        }
      }
      r /= n; g /= n; b /= n;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx === 0 ? 0 : (mx - mn) / mx;
      let ch;
      if (mx < 24) ch = " ";
      else if (sat < 0.18) ch = mx < 60 ? "." : mx < 110 ? ":" : mx < 165 ? "-" : mx < 215 ? "=" : "#";
      else if (r >= g && r >= b) ch = g > b * 1.3 ? (g > r * 0.75 ? "y" : "o") : "r";
      else if (g >= r && g >= b) ch = b > r * 1.3 ? "c" : "g";
      else ch = r > g * 1.3 ? "m" : "b";
      line += ch;
    }
    console.log(line);
  }
  console.log(`\n  colour: r/o/y=warm g/c/b/p=cool m=magenta .:-=#=neutral`);
}
console.log(lines.join("\n"));
console.log(`\n  ${width}x${height} · mean ${(sum / total / 255 * 100).toFixed(1)}% · min ${min} max ${max}`);
console.log("  histogram " + hist.map((h) => `${((h / total) * 100).toFixed(0)}%`).join(" "));
// Corner samples tell us about the background gradient.
const sample = (x, y) => {
  const i = (y * width + x) * channels;
  return channels === 1 ? data[i] : [data[i], data[i + 1], data[i + 2]].join(",");
};
console.log(`  corners  tl ${sample(2, 2)}  tr ${sample(width - 3, 2)}  bl ${sample(2, height - 3)}  br ${sample(width - 3, height - 3)}  center ${sample(width >> 1, height >> 1)}`);
