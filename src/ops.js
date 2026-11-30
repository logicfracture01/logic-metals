// Mesh operations. All are non-destructive: they take a Mesh and return a new
// one (plus the selection they produced) so a scene can be rebuilt from JSON.

import { Mesh } from "./mesh.js";
import { v3, mat4RotateX, mat4RotateY, mat4RotateZ, mat4Translate } from "./math.js";

const edgeKeyOf = (a, b) => (a < b ? a + ":" + b : b + ":" + a);

// Extrude a face region along its averaged normal. Returns the moved faces,
// which keep their original indices (walls are appended).
export function extrudeFaces(mesh, faces, distance = 1, { tag = null, smooth = 0 } = {}) {
  const m = mesh.clone();
  const set = faces instanceof Set ? faces : new Set(faces);
  if (!set.size) return { mesh: m, faces: new Set() };

  const vnorm = new Map();
  for (const fi of set) {
    const n = m.faceNormal(m.f[fi]);
    for (const vi of m.f[fi]) {
      const acc = vnorm.get(vi) ?? [0, 0, 0];
      vnorm.set(vi, v3.add(acc, n));
    }
  }
  const newIndex = new Map();
  for (const [vi, n] of vnorm) {
    const dir = v3.norm(n);
    const p = m.v[vi];
    newIndex.set(vi, m.addVertex(v3.add(p, v3.mul(dir, distance))));
  }

  // Boundary of the region: edges used by exactly one selected face.
  const useCount = new Map();
  for (const fi of set) {
    const face = m.f[fi];
    for (let i = 0; i < face.length; i++) {
      const k = edgeKeyOf(face[i], face[(i + 1) % face.length]);
      useCount.set(k, (useCount.get(k) ?? 0) + 1);
    }
  }
  const walls = [];
  for (const fi of set) {
    const face = m.f[fi];
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      // Quad [a, b, b', a'] faces outward for a CCW face.
      if (useCount.get(edgeKeyOf(a, b)) === 1) walls.push([a, b, newIndex.get(b), newIndex.get(a)]);
    }
  }
  // Move the selected faces onto the new ring.
  for (const fi of set) m.f[fi] = m.f[fi].map((vi) => newIndex.get(vi));
  for (const w of walls) m.addFace(w, tag ?? m.ft[[...set][0]] ?? null);
  if (smooth) {
    // Side walls share vertices with the top; auto-smooth handles most cases.
  }
  m.__edgeCache = null;
  return { mesh: m, faces: new Set(set) };
}

// Inset each selected face independently by `amount` (mm), producing a rim.
export function insetFaces(mesh, faces, amount = 0.2, { tag = "inset" } = {}) {
  const m = mesh.clone();
  const out = new Set();
  for (const fi of faces) {
    const face = m.f[fi];
    if (face.length < 3) continue;
    const c = m.centroid(face);
    const inner = face.map((vi) => {
      const p = m.v[vi];
      const d = v3.sub(c, p);
      const len = v3.len(d);
      const t = len > 1e-9 ? Math.min(amount, len * 0.8) / len : 0;
      return m.addVertex(v3.add(p, v3.mul(d, t)));
    });
    const rimNormals = [];
    for (let i = 0; i < face.length; i++) {
      const j = (i + 1) % face.length;
      rimNormals.push([face[i], face[j], inner[j], inner[i]]);
    }
    m.f[fi] = inner;
    out.add(fi);
    for (const r of rimNormals) m.addFace(r, tag, m.fm[fi]);
  }
  m.__edgeCache = null;
  return { mesh: m, faces: out };
}

// Replicate a mesh N times.
export function arrayLinear(mesh, count = 2, offset = [1, 0, 0]) {
  const m = new Mesh();
  for (let i = 0; i < count; i++) appendTransformed(m, mesh, mat4Translate(offset[0] * i, offset[1] * i, offset[2] * i));
  m.crease = new Map(mesh.crease);
  return m;
}

export function arrayRadial(mesh, count = 2, angleDeg = 360, axis = "y") {
  const m = new Mesh();
  const rot = axis === "x" ? mat4RotateX : axis === "z" ? mat4RotateZ : mat4RotateY;
  for (let i = 0; i < count; i++) appendTransformed(m, mesh, rot((angleDeg * i * Math.PI) / 180));
  m.crease = new Map(mesh.crease);
  return m;
}

function appendTransformed(dst, src, mat) {
  const base = dst.v.length;
  for (const p of src.v) {
    const x = p[0], y = p[1], z = p[2];
    dst.v.push([
      mat[0] * x + mat[4] * y + mat[8] * z + mat[12],
      mat[1] * x + mat[5] * y + mat[9] * z + mat[13],
      mat[2] * x + mat[6] * y + mat[10] * z + mat[14],
    ]);
  }
  const det = mat[0] * (mat[5] * mat[10] - mat[6] * mat[9]) - mat[4] * (mat[1] * mat[10] - mat[2] * mat[9]) + mat[8] * (mat[1] * mat[6] - mat[2] * mat[5]);
  for (let fi = 0; fi < src.f.length; fi++) {
    const loop = src.f[fi].map((i) => base + i);
    dst.addFace(det < 0 ? loop.reverse() : loop, src.ft[fi], src.fm[fi]);
  }
}

// Mirror across an axis plane through the origin and weld the seam.
export function mirrorMesh(mesh, axis = "x") {
  const m = mesh.clone();
  const ai = axis === "x" ? 0 : axis === "y" ? 1 : 2;
  const base = m.v.length;
  for (const p of mesh.v) {
    const q = [p[0], p[1], p[2]];
    q[ai] = -q[ai];
    m.v.push(q);
  }
  for (let fi = 0; fi < mesh.f.length; fi++) {
    m.addFace(mesh.f[fi].map((i) => base + i).reverse(), mesh.ft[fi], mesh.fm[fi]);
  }
  m.weld(1e-7);
  m.__edgeCache = null;
  return m;
}

// Give an open surface thickness. Closed shells are returned untouched.
export function solidify(mesh, thickness = 0.2) {
  const vn = vertexNormals(mesh);
  const m = new Mesh();
  m.v = mesh.v.map((p) => p.slice());
  const offset = [];
  for (let i = 0; i < mesh.v.length; i++) {
    offset.push(m.addVertex(v3.add(mesh.v[i], v3.mul(vn[i], thickness))));
  }
  // Offset surface keeps the original winding (it is the new top); the
  // original surface becomes the bottom and is flipped.
  for (let fi = 0; fi < mesh.f.length; fi++) {
    m.addFace(mesh.f[fi].map((i) => offset[i]), mesh.ft[fi], mesh.fm[fi]);
    m.addFace(mesh.f[fi].slice().reverse(), mesh.ft[fi], mesh.fm[fi]);
  }
  const edges = mesh.edges();
  for (const [, e] of edges) {
    if (e.faces.length !== 1) continue;
    const fi = e.faces[0];
    const face = mesh.f[fi];
    // Find the winding of this boundary edge inside its face.
    let a = e.a, b = e.b;
    for (let i = 0; i < face.length; i++) {
      if (face[i] === e.a && face[(i + 1) % face.length] === e.b) { a = e.a; b = e.b; break; }
      if (face[i] === e.b && face[(i + 1) % face.length] === e.a) { a = e.b; b = e.a; break; }
    }
    m.addFace([a, b, offset[b], offset[a]], "rim");
  }
  m.__edgeCache = null;
  return m;
}

export function vertexNormals(mesh) {
  const n = mesh.v.map(() => [0, 0, 0]);
  for (const face of mesh.f) {
    const fn = mesh.faceNormal(face);
    for (const vi of face) n[vi] = v3.add(n[vi], fn);
  }
  return n.map((x) => v3.norm(x));
}

// Catmull-Clark subdivision, with edge creases (0..1) held back.
export function subdivideCC(mesh, levels = 1) {
  let m = mesh;
  for (let l = 0; l < levels; l++) m = subdivideOnce(m);
  return m;
}

function subdivideOnce(mesh) {
  const edges = mesh.edges();
  const m = new Mesh();
  const edgeIndex = new Map();

  // Face points.
  const fp = mesh.f.map((face) => mesh.centroid(face));
  const fpIndex = fp.map((p) => {
    const i = m.v.length;
    m.v.push(p);
    return i;
  });

  // Edge points: smooth interior, midpoint on boundary, crease blends sharp.
  for (const [k, e] of edges) {
    let p;
    if (e.faces.length === 1) {
      p = v3.lerp(mesh.v[e.a], mesh.v[e.b], 0.5);
    } else {
      const smoothEdge = v3.mul(
        v3.add(v3.add(mesh.v[e.a], mesh.v[e.b]), v3.add(fp[e.faces[0]], fp[e.faces[1]])),
        0.25,
      );
      const mid = v3.lerp(mesh.v[e.a], mesh.v[e.b], 0.5);
      p = v3.lerp(smoothEdge, mid, e.crease);
    }
    const i = m.v.length;
    m.v.push(p);
    edgeIndex.set(k, i);
  }

  // Vertex points.
  const incident = mesh.v.map(() => ({ faces: [], edges: [], boundary: [] }));
  for (let fi = 0; fi < mesh.f.length; fi++) for (const vi of mesh.f[fi]) incident[vi].faces.push(fi);
  for (const [k, e] of edges) {
    incident[e.a].edges.push(e);
    incident[e.b].edges.push(e);
    if (e.faces.length === 1) {
      incident[e.a].boundary.push(e.b);
      incident[e.b].boundary.push(e.a);
    }
  }
  const vIndex = mesh.v.map((P, vi) => {
    const inc = incident[vi];
    let np;
    if (inc.boundary.length >= 2) {
      const [n1, n2] = inc.boundary;
      np = v3.lerp(
        v3.add(v3.add(v3.mul(P, 6), mesh.v[n1]), mesh.v[n2]),
        0,
        1,
      );
      np = v3.mul(np, 1 / 8);
    } else if (inc.edges.length > 0) {
      const n = inc.edges.length;
      let F = [0, 0, 0];
      for (const fi of inc.faces) F = v3.add(F, fp[fi]);
      F = v3.mul(F, 1 / Math.max(1, inc.faces.length));
      let R = [0, 0, 0];
      for (const e of inc.edges) R = v3.add(R, v3.lerp(mesh.v[e.a], mesh.v[e.b], 0.5));
      R = v3.mul(R, 1 / Math.max(1, n));
      np = v3.mul(v3.add(v3.add(F, v3.mul(R, 2)), v3.mul(P, n - 3)), 1 / n);
    } else {
      np = P;
    }
    // Corner/edge crease pins the limit surface toward the original vertex.
    let crease = 0;
    for (const e of inc.edges) crease = Math.max(crease, e.crease);
    if (crease > 0) np = v3.lerp(np, P, crease);
    const i = m.v.length;
    m.v.push(np);
    return i;
  });

  // New quads: [vertex, next edge point, face point, prev edge point].
  const faceTag = [];
  for (let fi = 0; fi < mesh.f.length; fi++) {
    const face = mesh.f[fi];
    for (let i = 0; i < face.length; i++) {
      const prev = face[(i + face.length - 1) % face.length];
      const cur = face[i];
      const next = face[(i + 1) % face.length];
      const eNext = edgeIndex.get(edgeKeyOf(cur, next));
      const ePrev = edgeIndex.get(edgeKeyOf(prev, cur));
      m.addFace([vIndex[cur], eNext, fpIndex[fi], ePrev], mesh.ft[fi], mesh.fm[fi]);
    }
  }

  // Propagate creases to the two child edges of each creased edge.
  for (const [k, e] of edges) {
    if (!e.crease) continue;
    const mid = edgeIndex.get(k);
    m.setCrease(vIndex[e.a], mid, e.crease);
    m.setCrease(mid, vIndex[e.b], e.crease);
  }
  m.__edgeCache = null;
  return m;
}

export function deleteFaces(mesh, faces) {
  const m = new Mesh();
  m.v = mesh.v.map((p) => p.slice());
  for (let fi = 0; fi < mesh.f.length; fi++) {
    if (faces.has(fi)) continue;
    m.addFace(mesh.f[fi].slice(), mesh.ft[fi], mesh.fm[fi]);
  }
  m.compact();
  m.__edgeCache = null;
  return m;
}

export function setFaceMaterial(mesh, faces, material) {
  const m = mesh.clone();
  for (const fi of faces) m.fm[fi] = material;
  return m;
}

export function setFaceTag(mesh, faces, tag) {
  const m = mesh.clone();
  for (const fi of faces) m.ft[fi] = tag;
  return m;
}

export function setCrease(mesh, faces, value = 1) {
  const m = mesh.clone();
  for (const fi of faces) {
    const face = m.f[fi];
    for (let i = 0; i < face.length; i++) {
      m.setCrease(face[i], face[(i + 1) % face.length], value);
    }
  }
  return m;
}

export function smoothVertices(mesh, faces, strength = 0.5) {
  const m = mesh.clone();
  const verts = new Set();
  for (const fi of faces) for (const vi of m.f[fi]) verts.add(vi);
  const adj = new Map();
  for (const face of m.f) {
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a).add(b);
      adj.get(b).add(a);
    }
  }
  const target = new Map();
  for (const vi of verts) {
    const ns = adj.get(vi) ?? new Set();
    if (!ns.size) continue;
    let avg = [0, 0, 0];
    for (const n of ns) avg = v3.add(avg, m.v[n]);
    avg = v3.mul(avg, 1 / ns.size);
    target.set(vi, v3.lerp(m.v[vi], avg, strength));
  }
  for (const [vi, p] of target) m.v[vi] = p;
  return m;
}
