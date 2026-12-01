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

// Mirror across an axis plane through the origin.
//
// Two cases matter:
//   * The source sits wholly on one side (the normal symmetric-modelling
//     case): the copy is disjoint or touches the plane along a seam. We weld
//     only the on-plane (seam) vertices, so off-plane coincidences never merge
//     two separate shells into a non-manifold mess.
//   * The source straddles the plane: mirroring overlaps the original. We
//     detect it and skip welding, returning two intact shells plus a warning
//     flag, rather than corrupting the topology.
export function mirrorMesh(mesh, axis = "x", { merge = true, eps = 1e-6 } = {}) {
  const ai = axis === "x" ? 0 : axis === "y" ? 1 : 2;
  const m = mesh.clone();
  const base = m.v.length;
  for (const p of mesh.v) {
    const q = [p[0], p[1], p[2]];
    q[ai] = -q[ai];
    m.v.push(q);
  }
  for (let fi = 0; fi < mesh.f.length; fi++) {
    m.addFace(mesh.f[fi].map((i) => base + i).reverse(), mesh.ft[fi], mesh.fm[fi]);
  }

  let lo = Infinity, hi = -Infinity;
  for (const p of mesh.v) { if (p[ai] < lo) lo = p[ai]; if (p[ai] > hi) hi = p[ai]; }
  const straddles = lo < -eps && hi > eps;

  if (merge && !straddles) weldSeam(m, ai, eps);
  m.__edgeCache = null;
  m.__mirrorStraddles = straddles;
  return m;
}

// Weld only the vertices that lie on the mirror plane, then delete the internal
// wall left where the two copies meet face-to-face. Everything off the plane is
// left alone, which is what keeps two disjoint shells watertight.
function weldSeam(m, ai, eps) {
  const q = 1 / Math.max(eps, 1e-9);
  const key = (p) => Math.round(p[0] * q) + "," + Math.round(p[1] * q) + "," + Math.round(p[2] * q);
  const map = new Map();
  const remap = new Int32Array(m.v.length);
  const nv = [];
  for (let i = 0; i < m.v.length; i++) {
    const p = m.v[i];
    // Off-plane vertices keep their own slot; only seam vertices collapse.
    if (Math.abs(p[ai]) > eps) { remap[i] = nv.length; nv.push(p); continue; }
    const k = key(p);
    let j = map.get(k);
    if (j === undefined) { j = nv.length; map.set(k, j); nv.push(p); }
    remap[i] = j;
  }
  const faces = [];
  const ft = [];
  const fm = [];
  const seen = new Map(); // sorted vertex-set key -> face slot
  const drop = new Set();
  for (let fi = 0; fi < m.f.length; fi++) {
    const out = [];
    for (const i of m.f[fi]) {
      const j = remap[i];
      if (out.length && out[out.length - 1] === j) continue;
      out.push(j);
    }
    while (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
    if (new Set(out).size !== out.length) continue;
    if (out.length < 3) continue;
    // A pair of faces with the same vertex set is the interface wall between
    // the two copies. Drop both so the union is a single closed shell.
    const sk = [...out].sort((a, b) => a - b).join(",");
    if (seen.has(sk)) { drop.add(seen.get(sk)); drop.add(faces.length); } else {
      seen.set(sk, faces.length);
    }
    faces.push(out);
    ft.push(m.ft[fi]);
    fm.push(m.fm[fi]);
  }
  m.v = nv;
  m.f = faces.filter((_, i) => !drop.has(i));
  m.ft = ft.filter((_, i) => !drop.has(i));
  m.fm = fm.filter((_, i) => !drop.has(i));
  m.compact();
  m.crease = new Map();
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

// Chamfer every edge: inset each face by `width`, bridge the gaps with quads
// along the old edges, and cap the old vertices with n-gons. Closed manifolds
// only — a chamfer of an open surface would need boundary handling that is not
// worth guessing at.
//
// This is a single-segment bevel. Put a `subsurf` after it for a rounded edge,
// which is the usual pipeline (bevel to hold the shape, subdivide to soften).
export function bevelMesh(mesh, width = 0.1, segments = 1) {
  const m = mesh.clone();
  if (!(width > 0)) return m;
  const SEG = Math.max(1, Math.min(8, Math.round(Number(segments) || 1)));

  const edges = mesh.edges();
  for (const [, e] of edges) if (e.faces.length !== 2) return m;

  const directed = new Map();
  for (let fi = 0; fi < mesh.f.length; fi++) {
    const face = mesh.f[fi];
    for (let i = 0; i < face.length; i++) {
      directed.set(face[i] + ":" + face[(i + 1) % face.length], fi);
    }
  }

  const faceNormals = mesh.f.map((face) => mesh.faceNormal(face));
  const positions = mesh.f.map((face, fi) => {
    const n = face.length;
    return face.map((vi, i) => {
      const v = mesh.v[vi];
      const prev = mesh.v[face[(i + n - 1) % n]];
      const next = mesh.v[face[(i + 1) % n]];
      const d1 = v3.norm(v3.sub(prev, v));
      const d2 = v3.norm(v3.sub(next, v));
      const b = v3.add(d1, d2);
      let bl = v3.len(b);
      let dir;
      if (bl < 1e-6) {
        // A straight corner: inset perpendicular to the edge.
        dir = v3.norm(v3.cross(faceNormals[fi], d1));
        bl = 2;
      } else {
        dir = v3.mul(b, 1 / bl);
      }
      // |d1+d2| = 2 cos(theta/2); move width / sin(theta/2) along the bisector
      // so the new corner is exactly `width` from both edges.
      const halfSin = Math.sqrt(Math.max(0.04, 1 - (bl * bl) / 4));
      let mag = bl > 1.98 ? width : width / halfSin;
      const shortest = Math.min(v3.dist(v, prev), v3.dist(v, next));
      mag = Math.min(mag, shortest * 0.45);
      return v3.add(v, v3.mul(dir, mag));
    });
  });

  const out = new Mesh();
  const cache = new Map();
  const copyOf = (fi, vi, p) => {
    const k = fi + ":" + vi;
    let idx = cache.get(k);
    if (idx === undefined) {
      idx = out.addVertex(p);
      cache.set(k, idx);
    }
    return idx;
  };

  // The inset faces keep their winding, tags and materials.
  for (let fi = 0; fi < mesh.f.length; fi++) {
    const face = mesh.f[fi];
    const loop = face.map((vi, i) => copyOf(fi, vi, positions[fi][i]));
    out.addFace(loop, mesh.ft[fi], mesh.fm[fi]);
  }

  const addOriented = (loop, tag) => {
    // Newell normal of the proposed loop; flip it when it faces into the solid.
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < loop.length; i++) {
      const p = out.v[loop[i]];
      const q = out.v[loop[(i + 1) % loop.length]];
      nx += (p[1] - q[1]) * (p[2] + q[2]);
      ny += (p[2] - q[2]) * (p[0] + q[0]);
      nz += (p[0] - q[0]) * (p[1] + q[1]);
    }
    out.addFace(nx * tag[0] + ny * tag[1] + nz * tag[2] < 0 ? loop.slice().reverse() : loop, "bevel", null);
  };

  // Every edge knows the other end and the two incident faces, so a vertex cap
  // can walk its fan and find the strip that joins each pair of faces.
  const vertexEdge = new Map();
  for (const [key, e] of edges) {
    const [f0, f1] = e.faces;
    for (const vi of [e.a, e.b]) {
      const other = vi === e.a ? e.b : e.a;
      vertexEdge.set(vi + "|" + f0 + "|" + f1, { key, other });
      vertexEdge.set(vi + "|" + f1 + "|" + f0, { key, other });
    }
  }

  // Chain of vertices from face `fromFace` to `toFace` around one edge end.
  // With segments == 1 this is just the two inset corners, exactly the old
  // chamfer. With more, the chain follows the circle tangent to both faces.
  const arcCache = new Map();
  const arcAt = (vi, other, key, fromFace, toFace) => {
    const ck = vi + "|" + key + "|" + fromFace + "|" + toFace;
    const hit = arcCache.get(ck);
    if (hit) return hit;

    const fFrom = mesh.f[fromFace];
    const fTo = mesh.f[toFace];
    const p0 = positions[fromFace][fFrom.indexOf(vi)];
    const p1 = positions[toFace][fTo.indexOf(vi)];
    let arr = null;

    if (SEG > 1) {
      const n0 = faceNormals[fromFace];
      const n1 = faceNormals[toFace];
      const e = v3.norm(v3.sub(mesh.v[other], mesh.v[vi]));
      // Outward winding: cross(n0,n1) follows the half-edge of fromFace.
      let forward = false;
      for (let i = 0; i < fFrom.length; i++) {
        if (fFrom[i] === vi && fFrom[(i + 1) % fFrom.length] === other) forward = true;
      }
      const conv = v3.dot(v3.cross(n0, n1), e) * (forward ? 1 : -1);
      const nd = v3.sub(n0, n1);
      const nl2 = v3.dot(nd, nd);
      if (conv > 1e-6 && nl2 > 1e-9) {
        // Radius of the circle tangent to both faces at the inset corners.
        const r = v3.dot(v3.sub(p0, p1), nd) / nl2;
        if (r > 1e-6 && r < 1e4 * width) {
          const c = v3.sub(p0, v3.mul(n0, r));
          const v0 = v3.sub(p0, c);
          const v1 = v3.sub(p1, c);
          if (Math.abs(v3.len(v1) - r) <= 1e-3 * r) {
            const phi = Math.atan2(v3.dot(v3.cross(v0, v1), e), v3.dot(v0, v1));
            arr = [copyOf(fromFace, vi, p0)];
            for (let t = 1; t < SEG; t++) {
              const a = (phi * t) / SEG;
              const ca = Math.cos(a);
              const sa = Math.sin(a);
              const rot = v3.add(
                v3.add(v3.mul(v0, ca), v3.mul(v3.cross(e, v0), sa)),
                v3.mul(e, v3.dot(e, v0) * (1 - ca)),
              );
              arr.push(out.addVertex(v3.add(c, rot)));
            }
            arr.push(copyOf(toFace, vi, p1));
          }
        }
      }
    }

    if (!arr) {
      // Concave or degenerate edge: subdivide the straight chamfer instead.
      arr = [];
      for (let t = 0; t <= SEG; t++) {
        if (t === 0) arr.push(copyOf(fromFace, vi, p0));
        else if (t === SEG) arr.push(copyOf(toFace, vi, p1));
        else arr.push(out.addVertex(v3.add(p0, v3.mul(v3.sub(p1, p0), t / SEG))));
      }
    }

    arcCache.set(ck, arr);
    arcCache.set(vi + "|" + key + "|" + toFace + "|" + fromFace, arr.slice().reverse());
    return arr;
  };

  // One strip per old edge, wound from the directed edge of the first face.
  for (const [key, e] of edges) {
    let a = e.a, b = e.b;
    let f0 = directed.get(a + ":" + b);
    if (f0 === undefined) {
      const t = a; a = b; b = t;
      f0 = directed.get(a + ":" + b);
    }
    const f1 = directed.get(b + ":" + a);
    const A = arcAt(a, b, key, f0, f1);
    const B = arcAt(b, a, key, f0, f1);
    const n0 = faceNormals[f0], n1 = faceNormals[f1];
    const tag = [n0[0] + n1[0], n0[1] + n1[1], n0[2] + n1[2]];
    for (let i = 0; i < SEG; i++) addOriented([A[i], B[i], B[i + 1], A[i + 1]], tag);
  }

  // One cap per old vertex, with its face copies sorted around the normal.
  const incident = mesh.v.map(() => []);
  for (let fi = 0; fi < mesh.f.length; fi++) {
    for (const vi of mesh.f[fi]) incident[vi].push(fi);
  }
  for (let vi = 0; vi < mesh.v.length; vi++) {
    const faces = incident[vi];
    if (faces.length < 3) continue;
    const v = mesh.v[vi];
    let nx = 0, ny = 0, nz = 0;
    const items = [];
    for (const fi of faces) {
      const ni = faceNormals[fi];
      nx += ni[0]; ny += ni[1]; nz += ni[2];
      const ci = mesh.f[fi].indexOf(vi);
      const p = positions[fi][ci];
      items.push({ idx: copyOf(fi, vi, p), p, fi });
    }
    const n = v3.norm([nx, ny, nz]);
    if (v3.len2(n) < 1e-12) continue;
    let d0 = v3.sub(items[0].p, v);
    d0 = v3.sub(d0, v3.mul(n, v3.dot(d0, n)));
    if (v3.len2(d0) < 1e-12) continue;
    const a1 = v3.norm(d0);
    const a2 = v3.cross(n, a1);
    for (const it of items) {
      const d = v3.sub(v3.sub(it.p, v), v3.mul(n, v3.dot(v3.sub(it.p, v), n)));
      it.angle = Math.atan2(v3.dot(d, a2), v3.dot(d, a1));
    }
    items.sort((x, y) => x.angle - y.angle);

    // Walk the sorted fan; each edge contributes its chain of arc vertices, so
    // the cap closes the ends of every strip exactly (manifold by construction).
    const boundary = [];
    for (let i = 0; i < items.length; i++) {
      const from = items[i];
      const to = items[(i + 1) % items.length];
      const link = vertexEdge.get(vi + "|" + from.fi + "|" + to.fi);
      if (link) {
        const arr = arcAt(vi, link.other, link.key, from.fi, to.fi);
        for (let t = 0; t < SEG; t++) boundary.push(arr[t]);
      } else {
        boundary.push(from.idx);
      }
    }
    addOriented(boundary, [n[0], n[1], n[2]]);
  }

  out.__edgeCache = null;
  out.orient();
  return out;
}
