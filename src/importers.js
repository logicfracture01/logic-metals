// Importers: OBJ and STL (binary + ASCII) into a Mesh.

import fs from "node:fs";
import path from "node:path";
import { Mesh } from "./mesh.js";

export function importMesh(file, { warn = () => {} } = {}) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".obj") return importOBJ(file);
  if (ext === ".stl") return importSTL(file);
  throw new Error(`unsupported mesh format "${ext}" (supported: .obj, .stl)`);
}

export function importOBJ(file) {
  const text = fs.readFileSync(file, "utf8");
  const v = [];
  const f = [];
  const tags = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === "v") {
      v.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
    } else if (parts[0] === "f") {
      const loop = [];
      for (let i = 1; i < parts.length; i++) {
        const idx = Number(parts[i].split("/")[0]);
        if (!Number.isFinite(idx)) continue;
        loop.push(idx > 0 ? idx - 1 : v.length + idx);
      }
      if (loop.length >= 3) {
        f.push(loop);
        tags.push(null);
      }
    }
  }
  const m = Mesh.from(v, f, tags);
  m.weld(1e-6);
  return m;
}

export function importSTL(file) {
  const buf = fs.readFileSync(file);
  const isAscii = (() => {
    if (buf.length < 84) return true;
    const count = buf.readUInt32LE(80);
    return buf.length !== 84 + count * 50;
  })();
  if (isAscii) return importSTLAscii(buf.toString("utf8"));
  const count = buf.readUInt32LE(80);
  const v = [];
  const f = [];
  for (let i = 0; i < count; i++) {
    const off = 84 + i * 50 + 12;
    const base = v.length;
    for (let k = 0; k < 3; k++) {
      v.push([buf.readFloatLE(off + k * 12), buf.readFloatLE(off + k * 12 + 4), buf.readFloatLE(off + k * 12 + 8)]);
    }
    f.push([base, base + 1, base + 2]);
  }
  return Mesh.from(v, f).weld(1e-6);
}

function importSTLAscii(text) {
  const v = [];
  const f = [];
  let loop = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("vertex ")) {
      const p = line.split(/\s+/).slice(1).map(Number);
      loop.push(v.push(p) - 1);
      if (loop.length === 3) {
        f.push(loop);
        loop = [];
      }
    }
  }
  return Mesh.from(v, f).weld(1e-6);
}
