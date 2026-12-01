// A bounding volume hierarchy over the triangle soup produced by
// buildTriangles(). Typed arrays only: a 300k-triangle scene needs ~30 MB, and
// traversal never allocates.
//
//   const bvh = buildBVH(tri);
//   if (intersect(bvh, ox, oy, oz, dx, dy, dz, tMax, out)) { ... }
//
// `out` receives [t, slot, u, v]; slot indexes bvh.order, which maps back to
// the original triangle index.
//
// The tree is split at the median triangle on the widest centroid axis. A full
// SAH build measured ~0.5 s for the 14k-triangle wheel on this phone and made
// the traversal deeper than it needed to be; the median split builds in ~20 ms
// and is flatter (log2 n), which is what matters for a preview renderer.

const MAX_DEPTH = 32;
const MIN_LEAF = 1;

export function buildBVH(tri, opts = {}) {
  const count = tri.count;
  const pos = tri.pos;
  const leafSize = opts.leafSize ?? 3;
  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  if (!count) {
    return {
      nodes: 0, order, bmin: new Float32Array(0), bmax: new Float32Array(0),
      left: new Int32Array(0), right: new Int32Array(0), count: new Int32Array(0),
      v0: new Float32Array(0), e1: new Float32Array(0), e2: new Float32Array(0),
      maxDepth: 0, tris: 0,
    };
  }

  const cx = new Float32Array(count);
  const cy = new Float32Array(count);
  const cz = new Float32Array(count);
  const tmin = new Float32Array(count * 3);
  const tmax = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 9;
    const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
    const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
    const dx = pos[o + 6], dy = pos[o + 7], dz = pos[o + 8];
    const lo0 = ax < bx ? (ax < dx ? ax : dx) : bx < dx ? bx : dx;
    const lo1 = ay < by ? (ay < dy ? ay : dy) : by < dy ? by : dy;
    const lo2 = az < bz ? (az < dz ? az : dz) : bz < dz ? bz : dz;
    const hi0 = ax > bx ? (ax > dx ? ax : dx) : bx > dx ? bx : dx;
    const hi1 = ay > by ? (ay > dy ? ay : dy) : by > dy ? by : dy;
    const hi2 = az > bz ? (az > dz ? az : dz) : bz > dz ? bz : dz;
    tmin[i * 3] = lo0; tmin[i * 3 + 1] = lo1; tmin[i * 3 + 2] = lo2;
    tmax[i * 3] = hi0; tmax[i * 3 + 1] = hi1; tmax[i * 3 + 2] = hi2;
    cx[i] = (lo0 + hi0) * 0.5;
    cy[i] = (lo1 + hi1) * 0.5;
    cz[i] = (lo2 + hi2) * 0.5;
  }

  const cap = Math.max(1, count * 2);
  const bmin = new Float32Array(cap * 3);
  const bmax = new Float32Array(cap * 3);
  const left = new Int32Array(cap).fill(-1);
  const right = new Int32Array(cap).fill(-1);
  const ncount = new Int32Array(cap);

  let nodes = 0;
  let maxDepth = 0;

  function build(lo, hi, depth) {
    if (depth > maxDepth) maxDepth = depth;
    const idx = nodes++;
    let a0 = Infinity, a1 = Infinity, a2 = Infinity;
    let b0 = -Infinity, b1 = -Infinity, b2 = -Infinity;
    let c0 = Infinity, c1 = Infinity, c2 = Infinity;
    let d0 = -Infinity, d1 = -Infinity, d2 = -Infinity;
    for (let i = lo; i < hi; i++) {
      const t = order[i];
      const o = t * 3;
      const x0 = tmin[o], y0 = tmin[o + 1], z0 = tmin[o + 2];
      const x1 = tmax[o], y1 = tmax[o + 1], z1 = tmax[o + 2];
      if (x0 < a0) a0 = x0;
      if (y0 < a1) a1 = y0;
      if (z0 < a2) a2 = z0;
      if (x1 > b0) b0 = x1;
      if (y1 > b1) b1 = y1;
      if (z1 > b2) b2 = z1;
      const mx = cx[t], my = cy[t], mz = cz[t];
      if (mx < c0) c0 = mx; else if (mx > d0) d0 = mx;
      if (my < c1) c1 = my; else if (my > d1) d1 = my;
      if (mz < c2) c2 = mz; else if (mz > d2) d2 = mz;
    }
    const i3 = idx * 3;
    bmin[i3] = a0; bmin[i3 + 1] = a1; bmin[i3 + 2] = a2;
    bmax[i3] = b0; bmax[i3 + 1] = b1; bmax[i3 + 2] = b2;

    const n = hi - lo;
    if (n <= leafSize || depth >= MAX_DEPTH) {
      left[idx] = lo;
      ncount[idx] = n;
      return idx;
    }

    // Widest centroid axis.
    const ex = d0 - c0, ey = d1 - c1, ez = d2 - c2;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const c = axis === 0 ? cx : axis === 1 ? cy : cz;
    const mid = (lo + hi) >> 1;
    select(order, c, lo, hi - 1, mid);
    left[idx] = build(lo, mid, depth + 1);
    right[idx] = build(mid, hi, depth + 1);
    return idx;
  }

  build(0, count, 0);

  // Reorder triangle data into leaf order for cache-friendly intersection.
  const v0 = new Float32Array(count * 3);
  const e1 = new Float32Array(count * 3);
  const e2 = new Float32Array(count * 3);
  for (let slot = 0; slot < count; slot++) {
    const t = order[slot];
    const o = t * 9;
    v0[slot * 3] = pos[o]; v0[slot * 3 + 1] = pos[o + 1]; v0[slot * 3 + 2] = pos[o + 2];
    e1[slot * 3] = pos[o + 3] - pos[o];
    e1[slot * 3 + 1] = pos[o + 4] - pos[o + 1];
    e1[slot * 3 + 2] = pos[o + 5] - pos[o + 2];
    e2[slot * 3] = pos[o + 6] - pos[o];
    e2[slot * 3 + 1] = pos[o + 7] - pos[o + 1];
    e2[slot * 3 + 2] = pos[o + 8] - pos[o + 2];
  }

  return {
    nodes, order,
    bmin: bmin.subarray(0, nodes * 3),
    bmax: bmax.subarray(0, nodes * 3),
    left: left.subarray(0, nodes),
    right: right.subarray(0, nodes),
    count: ncount.subarray(0, nodes),
    v0, e1, e2,
    maxDepth,
    tris: count,
  };
}

// In-place quickselect: order[k] is the k-th smallest by `key[order[i]]`.
function select(order, key, lo, hi, k) {
  while (lo < hi) {
    // Median of three keeps the partition balanced on sorted-ish input.
    const midIdx = (lo + hi) >> 1;
    const ka = key[order[lo]], kb = key[order[midIdx]], kc = key[order[hi]];
    const pv = ka < kb
      ? (kb < kc ? kb : ka < kc ? kc : ka)
      : (ka < kc ? ka : kb < kc ? kc : kb);
    let i = lo, j = hi;
    while (i <= j) {
      while (key[order[i]] < pv) i++;
      while (key[order[j]] > pv) j--;
      if (i <= j) {
        const t = order[i]; order[i] = order[j]; order[j] = t;
        i++; j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return;
  }
}

// Slab test + Möller–Trumbore, iterative. `out` = [t, slot, u, v].
const STACK = new Int32Array(128);

export function intersect(bvh, ox, oy, oz, dx, dy, dz, tMax, out) {
  if (!bvh.nodes) return false;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  const bmin = bvh.bmin, bmax = bvh.bmax;
  const left = bvh.left, right = bvh.right, ncount = bvh.count;
  const v0 = bvh.v0, e1 = bvh.e1, e2 = bvh.e2;
  let bestT = tMax, bestSlot = -1, bestU = 0, bestV = 0;
  let sp = 0;
  STACK[sp++] = 0;
  while (sp > 0) {
    const node = STACK[--sp];
    const o3 = node * 3;
    let tn = (bmin[o3] - ox) * ix, tf = (bmax[o3] - ox) * ix;
    if (tn > tf) { const s = tn; tn = tf; tf = s; }
    let t0 = (bmin[o3 + 1] - oy) * iy, t1 = (bmax[o3 + 1] - oy) * iy;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tn) tn = t0;
    if (t1 < tf) tf = t1;
    t0 = (bmin[o3 + 2] - oz) * iz;
    t1 = (bmax[o3 + 2] - oz) * iz;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tn) tn = t0;
    if (t1 < tf) tf = t1;
    if (tn > tf || tf <= 0 || tn >= bestT) continue;

    const n = ncount[node];
    if (n > 0) {
      const start = left[node];
      for (let s = start; s < start + n; s++) {
        const o = s * 3;
        const px = ox - v0[o], py = oy - v0[o + 1], pz = oz - v0[o + 2];
        const ex = e1[o], ey = e1[o + 1], ez = e1[o + 2];
        const fx = e2[o], fy = e2[o + 1], fz = e2[o + 2];
        const hx = dy * fz - dz * fy;
        const hy = dz * fx - dx * fz;
        const hz = dx * fy - dy * fx;
        const det = ex * hx + ey * hy + ez * hz;
        if (det > -1e-12 && det < 1e-12) continue;
        const inv = 1 / det;
        const u = (px * hx + py * hy + pz * hz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = py * ez - pz * ey;
        const qy = pz * ex - px * ez;
        const qz = px * ey - py * ex;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (fx * qx + fy * qy + fz * qz) * inv;
        if (t <= 1e-6 || t >= bestT) continue;
        bestT = t; bestSlot = s; bestU = u; bestV = v;
      }
    } else {
      // Push the farther child first so the nearer one is popped next.
      const l = left[node], r = right[node];
      const lo3 = l * 3, ro3 = r * 3;
      let lx = (bmin[lo3] - ox) * ix, lX = (bmax[lo3] - ox) * ix;
      if (lx > lX) { const s = lx; lx = lX; lX = s; }
      let ly = (bmin[lo3 + 1] - oy) * iy, lY = (bmax[lo3 + 1] - oy) * iy;
      if (ly > lY) { const s = ly; ly = lY; lY = s; }
      let lz = (bmin[lo3 + 2] - oz) * iz, lZ = (bmax[lo3 + 2] - oz) * iz;
      if (lz > lZ) { const s = lz; lz = lZ; lZ = s; }
      const ltn = Math.max(lx, ly, lz);
      let rx = (bmin[ro3] - ox) * ix, rX = (bmax[ro3] - ox) * ix;
      if (rx > rX) { const s = rx; rx = rX; rX = s; }
      let ry = (bmin[ro3 + 1] - oy) * iy, rY = (bmax[ro3 + 1] - oy) * iy;
      if (ry > rY) { const s = ry; ry = rY; rY = s; }
      let rz = (bmin[ro3 + 2] - oz) * iz, rZ = (bmax[ro3 + 2] - oz) * iz;
      if (rz > rZ) { const s = rz; rz = rZ; rZ = s; }
      const rtn = Math.max(rx, ry, rz);
      if (ltn < rtn) {
        if (sp < STACK.length - 1) STACK[sp++] = r;
        if (sp < STACK.length - 1) STACK[sp++] = l;
      } else {
        if (sp < STACK.length - 1) STACK[sp++] = l;
        if (sp < STACK.length - 1) STACK[sp++] = r;
      }
    }
  }
  if (bestSlot < 0) return false;
  out[0] = bestT;
  out[1] = bestSlot;
  out[2] = bestU;
  out[3] = bestV;
  return true;
}

// Any-hit test for shadow rays.
export function occluded(bvh, ox, oy, oz, dx, dy, dz, tMax) {
  if (!bvh.nodes) return false;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  const bmin = bvh.bmin, bmax = bvh.bmax;
  const left = bvh.left, right = bvh.right, ncount = bvh.count;
  const v0 = bvh.v0, e1 = bvh.e1, e2 = bvh.e2;
  let sp = 0;
  STACK[sp++] = 0;
  while (sp > 0) {
    const node = STACK[--sp];
    const o3 = node * 3;
    let tn = (bmin[o3] - ox) * ix, tf = (bmax[o3] - ox) * ix;
    if (tn > tf) { const s = tn; tn = tf; tf = s; }
    let t0 = (bmin[o3 + 1] - oy) * iy, t1 = (bmax[o3 + 1] - oy) * iy;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tn) tn = t0;
    if (t1 < tf) tf = t1;
    t0 = (bmin[o3 + 2] - oz) * iz;
    t1 = (bmax[o3 + 2] - oz) * iz;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tn) tn = t0;
    if (t1 < tf) tf = t1;
    if (tn > tf || tf <= 0 || tn >= tMax) continue;

    const n = ncount[node];
    if (n > 0) {
      const start = left[node];
      for (let s = start; s < start + n; s++) {
        const o = s * 3;
        const px = ox - v0[o], py = oy - v0[o + 1], pz = oz - v0[o + 2];
        const ex = e1[o], ey = e1[o + 1], ez = e1[o + 2];
        const fx = e2[o], fy = e2[o + 1], fz = e2[o + 2];
        const hx = dy * fz - dz * fy;
        const hy = dz * fx - dx * fz;
        const hz = dx * fy - dy * fx;
        const det = ex * hx + ey * hy + ez * hz;
        if (det > -1e-12 && det < 1e-12) continue;
        const inv = 1 / det;
        const u = (px * hx + py * hy + pz * hz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = py * ez - pz * ey;
        const qy = pz * ex - px * ez;
        const qz = px * ey - py * ex;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (fx * qx + fy * qy + fz * qz) * inv;
        if (t > 1e-4 && t < tMax) return true;
      }
    } else {
      if (sp < STACK.length - 1) STACK[sp++] = left[node];
      if (sp < STACK.length - 1) STACK[sp++] = right[node];
    }
  }
  return false;
}
