// Polygon mesh: n-gon faces, per-face tags and material slots, edge creases.
// Triangles exist only at render/export time (see triangulate()).

import { v3 } from "./math.js";

const edgeKey = (a, b) => (a < b ? a + ":" + b : b + ":" + a);

export class Mesh {
  constructor() {
    this.v = []; // vertex positions [x,y,z]
    this.f = []; // faces: arrays of vertex indices
    this.ft = []; // face tags ("side", "cap", user ids...)
    this.fm = []; // face material names (null = object material)
    this.crease = new Map(); // "a:b" -> 0..1 sharpness for subdivision
  }

  static from(v, f, tags = []) {
    const m = new Mesh();
    m.v = v.map((p) => [p[0], p[1], p[2]]);
    m.f = f.map((face) => face.slice());
    m.ft = f.map((_, i) => tags[i] ?? null);
    m.fm = f.map(() => null);
    return m;
  }

  clone() {
    const m = new Mesh();
    m.v = this.v.map((p) => [p[0], p[1], p[2]]);
    m.f = this.f.map((face) => face.slice());
    m.ft = this.ft.slice();
    m.fm = this.fm.slice();
    m.crease = new Map(this.crease);
    return m;
  }

  get faceCount() {
    return this.f.length;
  }

  addVertex(p) {
    this.v.push([p[0], p[1], p[2]]);
    return this.v.length - 1;
  }

  addFace(loop, tag = null, mat = null) {
    this.f.push(loop.slice());
    this.ft.push(tag);
    this.fm.push(mat);
    return this.f.length - 1;
  }

  bbox() {
    if (!this.v.length) return { min: [0, 0, 0], max: [0, 0, 0] };
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const p of this.v) {
      for (let i = 0; i < 3; i++) {
        if (p[i] < min[i]) min[i] = p[i];
        if (p[i] > max[i]) max[i] = p[i];
      }
    }
    return { min, max };
  }

  centroid(face) {
    const c = [0, 0, 0];
    for (const i of face) {
      c[0] += this.v[i][0];
      c[1] += this.v[i][1];
      c[2] += this.v[i][2];
    }
    const n = face.length || 1;
    return [c[0] / n, c[1] / n, c[2] / n];
  }

  faceNormal(face) {
    // Newell's method: robust for non-planar n-gons.
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < face.length; i++) {
      const p = this.v[face[i]];
      const q = this.v[face[(i + 1) % face.length]];
      nx += (p[1] - q[1]) * (p[2] + q[2]);
      ny += (p[2] - q[2]) * (p[0] + q[0]);
      nz += (p[0] - q[0]) * (p[1] + q[1]);
    }
    return v3.norm([nx, ny, nz]);
  }

  edges() {
    const map = new Map();
    for (let fi = 0; fi < this.f.length; fi++) {
      const face = this.f[fi];
      for (let i = 0; i < face.length; i++) {
        const a = face[i];
        const b = face[(i + 1) % face.length];
        if (a === b) continue;
        const k = edgeKey(a, b);
        let e = map.get(k);
        if (!e) {
          e = { a: Math.min(a, b), b: Math.max(a, b), faces: [], crease: this.crease.get(k) ?? 0 };
          map.set(k, e);
        }
        e.faces.push(fi);
      }
    }
    return map;
  }

  // Topology report used by `lm build`.
  validate() {
    const issues = [];
    const edges = this.edges();
    const open = [];
    const bad = [];
    for (const [, e] of edges) {
      if (e.faces.length === 1) open.push(e);
      else if (e.faces.length > 2) bad.push(e);
    }
    if (open.length) issues.push({ kind: "open-edge", count: open.length, sample: open.slice(0, 5) });
    if (bad.length) issues.push({ kind: "non-manifold-edge", count: bad.length, sample: bad.slice(0, 5) });
    let degenerate = 0;
    for (const face of this.f) if (new Set(face).size < 3) degenerate++;
    if (degenerate) issues.push({ kind: "degenerate-face", count: degenerate });
    const vol = this.volume();
    const closed = open.length === 0 && bad.length === 0;
    return {
      closed,
      watertight: closed && degenerate === 0,
      volume: vol,
      signedVolume: vol,
      openEdges: open.length,
      nonManifoldEdges: bad.length,
      degenerateFaces: degenerate,
      issues,
    };
  }

  // Signed volume via the divergence theorem (needs a triangulated closed shell).
  volume() {
    let vol = 0;
    for (const face of this.f) {
      const a = this.v[face[0]];
      for (let i = 1; i + 1 < face.length; i++) {
        const b = this.v[face[i]];
        const c = this.v[face[i + 1]];
        vol += v3.dot(a, v3.cross(b, c)) / 6;
      }
    }
    return vol;
  }

  flip() {
    for (const face of this.f) face.reverse();
    return this;
  }

  // Make every closed shell face outward. Cheap insurance for generators.
  orient() {
    if (this.validate().closed && this.volume() < 0) this.flip();
    return this;
  }

  transform(m) {
    this.v = this.v.map((p) => {
      const x = p[0], y = p[1], z = p[2];
      return [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      ];
    });
    return this;
  }

  // Merge vertices within eps, drop degenerate faces and unreferenced verts.
  weld(eps = 1e-6) {
    const q = 1 / eps;
    const map = new Map();
    const remap = new Int32Array(this.v.length).fill(-1);
    const nv = [];
    for (let i = 0; i < this.v.length; i++) {
      const p = this.v[i];
      const k = Math.round(p[0] * q) + "," + Math.round(p[1] * q) + "," + Math.round(p[2] * q);
      let j = map.get(k);
      if (j === undefined) {
        j = nv.length;
        map.set(k, j);
        nv.push([p[0], p[1], p[2]]);
      }
      remap[i] = j;
    }
    const nf = [];
    const nft = [];
    const nfm = [];
    for (let fi = 0; fi < this.f.length; fi++) {
      const out = [];
      for (const i of this.f[fi]) {
        const j = remap[i];
        if (out.length && out[out.length - 1] === j) continue;
        out.push(j);
      }
      while (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
      // A pinch (the same vertex twice) is zero-area; keep the shell manifold.
      if (new Set(out).size !== out.length) continue;
      if (out.length < 3) continue;
      nf.push(out);
      nft.push(this.ft[fi]);
      nfm.push(this.fm[fi]);
    }
    this.v = nv;
    this.f = nf;
    this.ft = nft;
    this.fm = nfm;
    this.crease = new Map();
    this.compact();
    return this;
  }

  compact() {
    const used = new Int32Array(this.v.length).fill(-1);
    const nv = [];
    for (const face of this.f) {
      for (let i = 0; i < face.length; i++) {
        let j = face[i];
        if (used[j] < 0) {
          used[j] = nv.length;
          nv.push(this.v[j]);
        }
        face[i] = used[j];
      }
    }
    this.v = nv;
    return this;
  }

  stats() {
    let tris = 0;
    for (const f of this.f) tris += Math.max(0, f.length - 2);
    return { vertices: this.v.length, faces: this.f.length, triangles: tris };
  }

  setCrease(loopA, loopB, value) {
    this.crease.set(edgeKey(loopA, loopB), Math.max(0, Math.min(1, value)));
  }

  // Per-face-corner normals with auto-smooth: a corner averages only the
  // incident faces within `angleDeg` of its own face normal.
  cornerNormals(angleDeg = 42) {
    const cosLimit = Math.cos((angleDeg * Math.PI) / 180);
    const fn = this.f.map((face) => this.faceNormal(face));
    const incident = Array.from({ length: this.v.length }, () => []);
    for (let fi = 0; fi < this.f.length; fi++) {
      for (const vi of this.f[fi]) incident[vi].push(fi);
    }
    return this.f.map((face, fi) => {
      const own = fn[fi];
      return face.map((vi) => {
        let sx = 0, sy = 0, sz = 0;
        for (const fj of incident[vi]) {
          const n = fn[fj];
          if (v3.dot(n, own) >= cosLimit) {
            sx += n[0];
            sy += n[1];
            sz += n[2];
          }
        }
        const n = v3.norm([sx, sy, sz]);
        return v3.len2(n) > 0 ? n : own;
      });
    });
  }

  // Flat triangle list for the renderer/exporter. N-gons fan-triangulated.
  triangulate({ smooth = true } = {}) {
    const normals = smooth ? this.cornerNormals() : null;
    const pos = [];
    const nrm = [];
    const triFace = [];
    for (let fi = 0; fi < this.f.length; fi++) {
      const face = this.f[fi];
      const fn = this.faceNormal(face);
      const cn = normals ? normals[fi] : null;
      for (let i = 1; i + 1 < face.length; i++) {
        const ids = [face[0], face[i], face[i + 1]];
        for (let k = 0; k < 3; k++) {
          const p = this.v[ids[k]];
          pos.push(p[0], p[1], p[2]);
          const n = cn ? cn[k === 0 ? 0 : i + k - 1] : fn;
          nrm.push(n[0], n[1], n[2]);
        }
        triFace.push(fi);
      }
    }
    return {
      positions: new Float64Array(pos),
      normals: new Float64Array(nrm),
      triFace: new Int32Array(triFace),
      triangleCount: triFace.length,
    };
  }
}

export { edgeKey };
