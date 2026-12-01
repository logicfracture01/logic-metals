// CSG on the mesh kernel: union, difference and intersection with a BSP tree.
//
// This is the classic csg.js algorithm, rewritten with typed-array-free small
// polygons because boolean results are convex fragments of the input faces.
// The output is welded, oriented and may be triangulated where the kernel wants
// it; the result is a normal Mesh that the rest of the tool understands.
//
// Booleans are exact-ish on closed, manifold shells. Coplanar faces are kept on
// the correct side, which is what makes "cut a hole with a cylinder" clean.

import { Mesh } from "./mesh.js";

const EPS = 1e-5;
const COPLANAR = 0;
const FRONT = 1;
const BACK = 2;
const SPANNING = 3;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function polyPlane(poly) {
  // Newell's method, then the plane constant.
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= l; ny /= l; nz /= l;
  return [nx, ny, nz, -dot([nx, ny, nz], poly[0])];
}

// Split `poly` by `plane`, appending to coplanarFront/coplanarBack/front/back.
function splitPolygon(poly, plane, coplanarFront, coplanarBack, front, back) {
  const [a, b, c, d] = plane;
  const types = new Array(poly.length);
  let polyType = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const t = a * p[0] + b * p[1] + c * p[2] + d;
    const type = t < -EPS ? BACK : t > EPS ? FRONT : COPLANAR;
    polyType |= type;
    types[i] = type;
  }
  if (polyType === COPLANAR) {
    if (dot([a, b, c], polyPlane(poly)) > 0) coplanarFront.push(poly);
    else coplanarBack.push(poly);
    return;
  }
  if (polyType === FRONT) { front.push(poly); return; }
  if (polyType === BACK) { back.push(poly); return; }

  const f = [];
  const bk = [];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const ti = types[i], tj = types[j];
    const vi = poly[i], vj = poly[j];
    if (ti !== BACK) f.push(vi);
    if (ti !== FRONT) bk.push(ti !== BACK ? vi.slice() : vi);
    if ((ti | tj) === SPANNING) {
      const t = (a * vi[0] + b * vi[1] + c * vi[2] + d) /
        ((a * vi[0] + b * vi[1] + c * vi[2] + d) - (a * vj[0] + b * vj[1] + c * vj[2] + d));
      const v = [
        vi[0] + (vj[0] - vi[0]) * t,
        vi[1] + (vj[1] - vi[1]) * t,
        vi[2] + (vj[2] - vi[2]) * t,
      ];
      f.push(v);
      bk.push(v);
    }
  }
  if (f.length >= 3) front.push(f);
  if (bk.length >= 3) back.push(bk);
}

// Pick a split plane that balances the tree. The first polygon (what csg.js
// does) makes tessellated surfaces degenerate into a near-list tree, which made
// a 6k-triangle tire take 100 s to cut; sampling candidates brings the depth
// back to log n.
const CANDIDATES = 9;

function choosePlane(polys) {
  const n = polys.length;
  if (n <= 3) return polyPlane(polys[0]);
  let best = null;
  let bestScore = Infinity;
  const k = Math.min(CANDIDATES, n);
  for (let c = 0; c < k; c++) {
    const idx = Math.min(n - 1, Math.floor((c * n) / k));
    const plane = polyPlane(polys[idx]);
    const [a, b, cc, d] = plane;
    let front = 0, back = 0, span = 0;
    for (let i = 0; i < n; i++) {
      const poly = polys[i];
      let lo = Infinity, hi = -Infinity;
      for (let j = 0; j < poly.length; j++) {
        const p = poly[j];
        const t = a * p[0] + b * p[1] + cc * p[2] + d;
        if (t < lo) lo = t;
        if (t > hi) hi = t;
      }
      if (hi < -EPS) back++;
      else if (lo > EPS) front++;
      else span++;
    }
    const score = Math.abs(front - back) + span * 3;
    if (score < bestScore) {
      bestScore = score;
      best = plane;
    }
    if (score === 0) break;
  }
  return best;
}

class BSP {
  constructor(polys) {
    this.plane = null;
    this.front = null;
    this.back = null;
    this.polys = [];
    if (polys && polys.length) this.build(polys);
  }

  build(polys) {
    const stack = [[this, polys]];
    while (stack.length) {
      const [node, list] = stack.pop();
      if (!list.length) continue;
      if (!node.plane) node.plane = choosePlane(list);
      const front = [];
      const back = [];
      for (let i = 0; i < list.length; i++) {
        splitPolygon(list[i], node.plane, node.polys, node.polys, front, back);
      }
      if (front.length) {
        if (!node.front) node.front = new BSP();
        stack.push([node.front, front]);
      }
      if (back.length) {
        if (!node.back) node.back = new BSP();
        stack.push([node.back, back]);
      }
    }
  }

  invert() {
    const stack = [this];
    while (stack.length) {
      const node = stack.pop();
      if (node.polys) {
        for (const poly of node.polys) poly.reverse();
      }
      if (node.plane) {
        node.plane = [-node.plane[0], -node.plane[1], -node.plane[2], -node.plane[3]];
      }
      const f = node.front;
      node.front = node.back;
      node.back = f;
      if (node.front) stack.push(node.front);
      if (node.back) stack.push(node.back);
    }
  }

  // Remove the parts of `polys` that are inside this tree.
  clipPolygons(polys) {
    if (!this.plane) return polys;
    const out = [];
    const stack = [[this, polys]];
    while (stack.length) {
      const [node, list] = stack.pop();
      if (!list.length) continue;
      if (!node.plane) { out.push(...list); continue; }
      const front = [];
      const back = [];
      for (let i = 0; i < list.length; i++) {
        splitPolygon(list[i], node.plane, front, back, front, back);
      }
      if (node.front) stack.push([node.front, front]);
      else out.push(...front);
      if (node.back) stack.push([node.back, back]);
      // No back child: those polygons are inside, drop them.
    }
    return out;
  }

  clipTo(other) {
    const stack = [this];
    while (stack.length) {
      const node = stack.pop();
      node.polys = other.clipPolygons(node.polys);
      if (node.front) stack.push(node.front);
      if (node.back) stack.push(node.back);
    }
  }

  allPolygons() {
    const out = [];
    const stack = [this];
    while (stack.length) {
      const node = stack.pop();
      if (node.polys) out.push(...node.polys);
      if (node.front) stack.push(node.front);
      if (node.back) stack.push(node.back);
    }
    return out;
  }
}

function polygonsFromMesh(mesh) {
  const soup = mesh.triangulate({ smooth: false });
  const polys = [];
  const p = soup.positions;
  for (let t = 0; t < soup.triangleCount; t++) {
    const o = t * 9;
    polys.push([
      [p[o], p[o + 1], p[o + 2]],
      [p[o + 3], p[o + 4], p[o + 5]],
      [p[o + 6], p[o + 7], p[o + 8]],
    ]);
  }
  return polys;
}

// BSP clipping leaves T-junctions: a long edge of one face meets two short
// edges of another. Insert the missing vertices into the long edges, weld, and
// repeat. This is what turns the raw CSG output into a manifold shell.
function stitchTJunctions(mesh, eps = 1e-4, rounds = 4) {
  const edgeKey = (a, b) => (a < b ? a + ":" + b : b + ":" + a);
  for (let round = 0; round < rounds; round++) {
    const edges = mesh.edges();
    const open = [];
    for (const [, e] of edges) if (e.faces.length === 1) open.push(e);
    if (!open.length) return mesh;

    let changed = false;
    for (const e of open) {
      const a = mesh.v[e.a], b = mesh.v[e.b];
      const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
      const len2 = abx * abx + aby * aby + abz * abz;
      if (len2 < 1e-12) continue;
      const minX = Math.min(a[0], b[0]) - eps, maxX = Math.max(a[0], b[0]) + eps;
      const minY = Math.min(a[1], b[1]) - eps, maxY = Math.max(a[1], b[1]) + eps;
      const minZ = Math.min(a[2], b[2]) - eps, maxZ = Math.max(a[2], b[2]) + eps;
      const hits = [];
      for (let vi = 0; vi < mesh.v.length; vi++) {
        if (vi === e.a || vi === e.b) continue;
        const p = mesh.v[vi];
        if (p[0] < minX || p[0] > maxX || p[1] < minY || p[1] > maxY || p[2] < minZ || p[2] > maxZ) continue;
        const t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / len2;
        if (t <= 1e-6 || t >= 1 - 1e-6) continue;
        const cx = a[0] + abx * t, cy = a[1] + aby * t, cz = a[2] + abz * t;
        const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
        if (dx * dx + dy * dy + dz * dz <= eps * eps) hits.push([t, vi]);
      }
      if (!hits.length) continue;
      hits.sort((x, y) => x[0] - y[0]);
      const fi = e.faces[0];
      const face = mesh.f[fi];
      for (let i = 0; i < face.length; i++) {
        const j = (i + 1) % face.length;
        if (face[i] === e.a && face[j] === e.b) {
          const insert = hits.map((h) => h[1]);
          face.splice(i + 1, 0, ...insert);
          changed = true;
          break;
        }
        if (face[i] === e.b && face[j] === e.a) {
          const insert = hits.map((h) => h[1]).reverse();
          face.splice(i + 1, 0, ...insert);
          changed = true;
          break;
        }
      }
    }
    // `open` edges refer to the old faces; any change invalidates the loop.
    // Re-weld and re-scan instead of continuing on stale indices.
    mesh.weld(1e-5);
    if (!changed) return mesh;
  }
  return mesh;
}

function meshFromPolygons(polys) {
  const mesh = new Mesh();
  const map = new Map();
  const q = 1e5;
  const index = (v) => {
    const k = Math.round(v[0] * q) + "," + Math.round(v[1] * q) + "," + Math.round(v[2] * q);
    let i = map.get(k);
    if (i === undefined) {
      i = mesh.addVertex(v);
      map.set(k, i);
    }
    return i;
  };
  for (const poly of polys) {
    if (poly.length < 3) continue;
    const loop = [];
    for (const v of poly) {
      const i = index(v);
      if (loop.length && loop[loop.length - 1] === i) continue;
      loop.push(i);
    }
    while (loop.length > 1 && loop[0] === loop[loop.length - 1]) loop.pop();
    // A pinched fragment (the same vertex twice, not adjacent) is zero-area and
    // would make its edges non-manifold. Drop it.
    if (new Set(loop).size !== loop.length) continue;
    if (loop.length < 3) continue;
    mesh.addFace(loop);
  }
  mesh.weld(1e-5);
  stitchTJunctions(mesh);
  mesh.weld(1e-5);
  mesh.orient();
  return mesh;
}

function bboxOverlap(a, b) {
  return !(a.max[0] < b.min[0] || a.min[0] > b.max[0] ||
    a.max[1] < b.min[1] || a.min[1] > b.max[1] ||
    a.max[2] < b.min[2] || a.min[2] > b.max[2]);
}

function mergeMeshes(a, b) {
  const m = a.clone();
  const off = m.v.length;
  for (const p of b.v) m.addVertex(p);
  for (let i = 0; i < b.f.length; i++) {
    m.addFace(b.f[i].map((x) => x + off), b.ft[i], b.fm[i]);
  }
  return m;
}

export function booleanMesh(a, b, mode = "subtract") {
  if (!a.f.length) throw new Error("boolean: the first mesh has no faces");
  if (!b.f.length) throw new Error("boolean: the second mesh has no faces");

  // Non-overlapping solids are the common assembly case (union parts that
  // touch nowhere). Skip the BSP entirely: otherwise every plane of B carves
  // up every triangle of A even though the surfaces never meet.
  if (!bboxOverlap(a.bbox(), b.bbox())) {
    if (mode === "union") return mergeMeshes(a, b);
    if (mode === "intersect" || mode === "intersection") return new Mesh();
    if (mode === "subtract" || mode === "difference") return a.clone();
    throw new Error(`boolean: unknown mode "${mode}" (use union, subtract or intersect)`);
  }
  const pa = polygonsFromMesh(a);
  const pb = polygonsFromMesh(b);
  const A = new BSP(pa);
  const B = new BSP(pb);

  if (mode === "union") {
    A.clipTo(B);
    B.clipTo(A);
    B.invert();
    B.clipTo(A);
    B.invert();
    A.build(B.allPolygons());
  } else if (mode === "intersect" || mode === "intersection") {
    A.invert();
    B.clipTo(A);
    B.invert();
    A.clipTo(B);
    B.clipTo(A);
    A.build(B.allPolygons());
    A.invert();
  } else if (mode === "subtract" || mode === "difference") {
    A.invert();
    A.clipTo(B);
    B.clipTo(A);
    B.invert();
    B.clipTo(A);
    B.invert();
    A.build(B.allPolygons());
    A.invert();
  } else {
    throw new Error(`boolean: unknown mode "${mode}" (use union, subtract or intersect)`);
  }

  return meshFromPolygons(A.allPolygons());
}
