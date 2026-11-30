// Selectors: how a terminal addresses geometry. A selector is a JSON predicate
// over faces; every op can return a named selection that later ops reuse.

import { v3 } from "./math.js";

// Resolve a selector to a Set of face indices. `current` is the active
// selection, so {"grow": 2} or {"not": {...}} can build on it.
export function selectFaces(mesh, sel, current = new Set()) {
  if (sel == null || sel === true || sel === "all" || sel === "*") {
    return new Set(mesh.f.map((_, i) => i));
  }
  if (typeof sel === "string") return selectFaces(mesh, { tag: sel }, current);
  if (typeof sel === "number") return new Set([sel]);
  if (Array.isArray(sel)) {
    const out = new Set();
    for (const s of sel) for (const i of selectFaces(mesh, s, current)) out.add(i);
    return out;
  }
  if (sel.all) return new Set(mesh.f.map((_, i) => i));
  if (sel.from) return selectFaces(mesh, sel.from, current);
  if (sel.not) {
    const base = sel.from ? selectFaces(mesh, sel.from, current) : new Set(mesh.f.map((_, i) => i));
    const drop = selectFaces(mesh, sel.not, current);
    for (const i of drop) base.delete(i);
    return base;
  }
  if (sel.and) {
    let out = null;
    for (const s of sel.and) {
      const r = selectFaces(mesh, s, current);
      out = out ? new Set([...out].filter((i) => r.has(i))) : r;
    }
    return out ?? new Set();
  }
  if (sel.or) {
    const out = new Set();
    for (const s of sel.or) for (const i of selectFaces(mesh, s, current)) out.add(i);
    return out;
  }
  if (sel.grow !== undefined) {
    let out = new Set(current.size ? current : []);
    const steps = Math.max(0, sel.grow | 0);
    for (let s = 0; s < steps; s++) out = growFaces(mesh, out);
    return out;
  }
  if (sel.connected !== undefined) {
    const seed = new Set(
      [...(sel.from ? selectFaces(mesh, sel.from, current) : current)].map((i) => i),
    );
    return growFacesAll(mesh, seed);
  }

  let out = new Set();
  const all = mesh.f.map((_, i) => i);
  const cents = new Map();
  const centroid = (i) => {
    if (!cents.has(i)) cents.set(i, mesh.centroid(mesh.f[i]));
    return cents.get(i);
  };
  const normals = new Map();
  const normalOf = (i) => {
    if (!normals.has(i)) normals.set(i, mesh.faceNormal(mesh.f[i]));
    return normals.get(i);
  };

  for (const i of all) {
    let ok = true;
    let tested = false;

    if (sel.tag !== undefined || sel.tags !== undefined) {
      tested = true;
      const tags = [].concat(sel.tag ?? sel.tags);
      ok = ok && tags.includes(mesh.ft[i]);
    }
    if (sel.material !== undefined) {
      tested = true;
      ok = ok && mesh.fm[i] === sel.material;
    }
    if (sel.normal !== undefined) {
      tested = true;
      const n = v3.norm([].concat(sel.normal));
      const dot = v3.dot(normalOf(i), n);
      const tol = sel.tolerance ?? 0.05;
      const limit = sel.angle !== undefined ? Math.cos((sel.angle * Math.PI) / 180) : 1 - tol;
      ok = ok && dot >= limit;
    }
    if (sel.box !== undefined) {
      tested = true;
      const b = sel.box;
      const c = centroid(i);
      ok = ok &&
        c[0] >= b.min[0] && c[0] <= b.max[0] &&
        c[1] >= b.min[1] && c[1] <= b.max[1] &&
        c[2] >= b.min[2] && c[2] <= b.max[2];
    }
    if (sel.plane !== undefined) {
      tested = true;
      const p = sel.plane;
      const d = v3.dot(v3.sub(centroid(i), p.point), v3.norm([].concat(p.normal)));
      ok = ok && Math.abs(d) <= (p.tolerance ?? 0.01);
    }
    if (sel.boundary) {
      tested = true;
      ok = ok && faceHasBoundaryEdge(mesh, i);
    }
    if (sel.index !== undefined) {
      tested = true;
      ok = ok && [].concat(sel.index).includes(i);
    }
    if (sel.random !== undefined) {
      tested = true;
      // Deterministic hash of face index + seed.
      const h = ((i * 2654435761 + (sel.seed ?? 0) * 40503) >>> 0) / 4294967296;
      ok = ok && h < sel.random;
    }
    if (tested && ok) out.add(i);
  }
  return out;
}

export function faceHasBoundaryEdge(mesh, fi) {
  const face = mesh.f[fi];
  const edges = mesh.__edgeCache ?? (mesh.__edgeCache = mesh.edges());
  for (let i = 0; i < face.length; i++) {
    const a = face[i];
    const b = face[(i + 1) % face.length];
    const k = a < b ? a + ":" + b : b + ":" + a;
    const e = edges.get(k);
    if (e && e.faces.length === 1) return true;
  }
  return false;
}

export function faceNeighbors(mesh, fi) {
  const out = new Set();
  const face = mesh.f[fi];
  const edges = mesh.__edgeCache ?? (mesh.__edgeCache = mesh.edges());
  for (let i = 0; i < face.length; i++) {
    const a = face[i];
    const b = face[(i + 1) % face.length];
    const k = a < b ? a + ":" + b : b + ":" + a;
    const e = edges.get(k);
    for (const f of e.faces) if (f !== fi) out.add(f);
  }
  return out;
}

export function growFaces(mesh, set) {
  const out = new Set(set);
  for (const fi of set) for (const fj of faceNeighbors(mesh, fi)) out.add(fj);
  return out;
}

export function growFacesAll(mesh, set) {
  let out = new Set(set);
  const seen = new Set(set);
  const queue = [...set];
  while (queue.length) {
    const fi = queue.pop();
    for (const fj of faceNeighbors(mesh, fi)) {
      if (!seen.has(fj)) {
        seen.add(fj);
        out.add(fj);
        queue.push(fj);
      }
    }
  }
  return out;
}

export function describeSelection(mesh, set) {
  const byTag = {};
  const byMat = {};
  for (const i of set) {
    const t = mesh.ft[i] ?? "(untagged)";
    byTag[t] = (byTag[t] ?? 0) + 1;
    if (mesh.fm[i]) byMat[mesh.fm[i]] = (byMat[mesh.fm[i]] ?? 0) + 1;
  }
  return { faces: set.size, byTag, byMaterial: byMat };
}
