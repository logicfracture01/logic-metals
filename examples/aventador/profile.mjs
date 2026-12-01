// Numeric profile report for the Aventador build. Prints, for a grid of
// longitudinal stations, the min/max Y of the body and the cabin, plus the
// overall bounding box. This is a pure-geometry check, no rendering.
//
//   node examples/aventador/profile.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importMesh } from "../../src/importers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const body = importMesh(path.join(here, "assets/aventador-body.obj"));
const cabin = importMesh(path.join(here, "assets/aventador-cabin.obj"));

function ranges(mesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of mesh.v) for (let k = 0; k < 3; k++) {
    if (p[k] < min[k]) min[k] = p[k];
    if (p[k] > max[k]) max[k] = p[k];
  }
  return { min, max };
}

// Sample the loft at regularly spaced z by interpolating between the station
// rings (the mesh has vertices only at station z, so binning leaves gaps).
function envelope(mesh, bins = 24) {
  const { min, max } = ranges(mesh);
  const zs = [...new Set(mesh.v.map((p) => +p[2].toFixed(3)))].sort((a, b) => a - b);
  const at = zs.map((z) => {
    const idx = [];
    mesh.v.forEach((p, i) => { if (+p[2].toFixed(3) === z) idx.push(i); });
    let y0 = Infinity, y1 = -Infinity, w = 0;
    for (const i of idx) { y0 = Math.min(y0, mesh.v[i][1]); y1 = Math.max(y1, mesh.v[i][1]); w = Math.max(w, Math.abs(mesh.v[i][0])); }
    return { z, y0, y1, w };
  });
  return { at, min, max };
}

const f = (n) => Math.round(n).toString().padStart(5);
const bb = ranges(body);
const cb = ranges(cabin);
console.log("body bbox  x", f(bb.min[0]), f(bb.max[0]), " y", f(bb.min[1]), f(bb.max[1]), " z", f(bb.min[2]), f(bb.max[2]));
console.log("cabin bbox x", f(cb.min[0]), f(cb.max[0]), " y", f(cb.min[1]), f(cb.max[1]), " z", f(cb.min[2]), f(cb.max[2]));
const L = bb.max[2] - bb.min[2];
const W = bb.max[0] - bb.min[0];
const H = cb.max[1] - bb.min[1];
console.log(`length ${f(L)} mm   width ${f(W)} mm   height ${f(H)} mm   L/W ${(L / W).toFixed(2)}  L/H ${(L / H).toFixed(2)}`);

console.log("\n z-station   body y0 .. y1   halfwidth   cabin top");
const be = envelope(body);
const ce = envelope(cabin);
const cabinTop = (z) => {
  // nearest cabin station within its z range
  if (z < ce.min[2] || z > ce.max[2]) return "    -";
  const s = ce.at.reduce((a, b) => (Math.abs(b.z - z) < Math.abs(a.z - z) ? b : a));
  return f(s.y1);
};
for (const s of be.at) {
  console.log(`  ${f(s.z)}        ${f(s.y0)} .. ${f(s.y1)}      ${f(s.w)}       ${cabinTop(s.z)}`);
}