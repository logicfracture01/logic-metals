// Primitive generators. All return a centred Mesh with per-face tags so
// selectors and materials can address meaningful regions ("side", "cap"...).

import { Mesh } from "./mesh.js";
import { v3, mat4RotateX, mat4RotateZ } from "./math.js";

// Axis handling: generators are built along +Y, then rotated if asked.
function reaxis(mesh, axis = "y") {
  if (axis === "x") mesh.transform(mat4RotateZ(Math.PI / 2));
  else if (axis === "z") mesh.transform(mat4RotateX(Math.PI / 2));
  return mesh;
}

export function box({ size = [1, 1, 1] } = {}) {
  const [sx, sy, sz] = size;
  const x = sx / 2, y = sy / 2, z = sz / 2;
  const m = Mesh.from(
    [
      [-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z],
      [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z],
    ],
    [
      [4, 5, 6, 7], [1, 0, 3, 2], [0, 4, 7, 3],
      [5, 1, 2, 6], [3, 7, 6, 2], [0, 1, 5, 4],
    ],
    ["front", "back", "left", "right", "top", "bottom"],
  );
  return m;
}

// Cylinder/cone along +Y, centred at the origin.
export function cylinder({
  radius = 1,
  radiusTop,
  depth = 1,
  segments = 24,
  cap = true,
  axis = "y",
} = {}) {
  const r0 = radius;
  const r1 = radiusTop ?? radius;
  const h = depth / 2;
  const m = new Mesh();
  const ring = (r, y) => {
    const out = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      out.push(m.addVertex([Math.cos(a) * r, y, Math.sin(a) * r]));
    }
    return out;
  };
  const bot = ring(r0, -h);
  const top = ring(r1, h);
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    m.addFace([bot[i], top[i], top[j], bot[j]], "side");
  }
  if (cap) {
    if (r1 > 1e-9) m.addFace(top.slice().reverse(), r1 === r0 ? "cap-top" : "cap");
    if (r0 > 1e-9) m.addFace(bot.slice(), "cap-bottom");
  }
  return reaxis(m.orient(), axis);
}

// UV sphere.
export function sphere({ radius = 1, segments = 32, rings = 16 } = {}) {
  const m = new Mesh();
  const rows = [];
  for (let r = 1; r < rings; r++) {
    const phi = (r / rings) * Math.PI;
    const y = Math.cos(phi) * radius;
    const rr = Math.sin(phi) * radius;
    const row = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      row.push(m.addVertex([Math.cos(a) * rr, y, Math.sin(a) * rr]));
    }
    rows.push(row);
  }
  const north = m.addVertex([0, radius, 0]);
  const south = m.addVertex([0, -radius, 0]);
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    m.addFace([north, rows[0][j], rows[0][i]], "pole-top");
  }
  for (let r = 0; r + 1 < rows.length; r++) {
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      m.addFace([rows[r][i], rows[r][j], rows[r + 1][j], rows[r + 1][i]], "side");
    }
  }
  const last = rows[rows.length - 1];
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    m.addFace([south, last[i], last[j]], "pole-bottom");
  }
  return m.orient();
}

// Torus with its axis along Y (ring lies in the XZ plane).
export function torus({ major = 1, minor = 0.25, segments = 48, sides = 16, axis = "y" } = {}) {
  const m = new Mesh();
  const grid = [];
  for (let i = 0; i < segments; i++) {
    const u = (i / segments) * Math.PI * 2;
    const row = [];
    for (let j = 0; j < sides; j++) {
      const v = (j / sides) * Math.PI * 2;
      const rr = major + Math.cos(v) * minor;
      row.push(m.addVertex([Math.cos(u) * rr, Math.sin(v) * minor, Math.sin(u) * rr]));
    }
    grid.push(row);
  }
  for (let i = 0; i < segments; i++) {
    const i2 = (i + 1) % segments;
    for (let j = 0; j < sides; j++) {
      const j2 = (j + 1) % sides;
      m.addFace([grid[i][j], grid[i2][j], grid[i2][j2], grid[i][j2]], "side");
    }
  }
  return reaxis(m.orient(), axis);
}

// Flat grid in the XZ plane (normal +Y).
export function plane({ size = [1, 1], segments = [1, 1] } = {}) {
  const [w, d] = size;
  const [sx, sz] = segments;
  const m = new Mesh();
  const ids = [];
  for (let z = 0; z <= sz; z++) {
    const row = [];
    for (let x = 0; x <= sx; x++) {
      row.push(m.addVertex([(x / sx - 0.5) * w, 0, (z / sz - 0.5) * d]));
    }
    ids.push(row);
  }
  for (let z = 0; z < sz; z++) {
    for (let x = 0; x < sx; x++) {
      m.addFace(
        [ids[z][x], ids[z][x + 1], ids[z + 1][x + 1], ids[z + 1][x]].reverse(),
        "surface",
      );
    }
  }
  return m;
}

// Sweep a circle along a polyline using a rotation-minimising frame.
export function tube({ path = [[0, 0, 0], [0, 1, 0]], radius = 0.2, segments = 16, cap = true } = {}) {
  if (!path || path.length < 2) throw new Error("tube: path needs at least 2 points");
  const pts = path.map((p) => [p[0], p[1], p[2]]);
  const n = pts.length;
  const tangents = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    tangents.push(v3.norm(v3.sub(b, a)));
  }
  // Initial frame: any vector perpendicular to the first tangent.
  let ref = Math.abs(tangents[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let nrm = v3.norm(v3.cross(tangents[0], ref));
  const m = new Mesh();
  const rings = [];
  for (let i = 0; i < n; i++) {
    const t = tangents[i];
    // Parallel transport: project the previous normal onto the new plane.
    nrm = v3.norm(v3.sub(nrm, v3.mul(t, v3.dot(nrm, t))));
    if (v3.len2(nrm) < 1e-12) nrm = v3.norm(v3.cross(t, [0, 1, 0]));
    const bin = v3.cross(t, nrm);
    const row = [];
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      const off = v3.add(v3.mul(nrm, Math.cos(a) * radius), v3.mul(bin, Math.sin(a) * radius));
      row.push(m.addVertex(v3.add(pts[i], off)));
    }
    rings.push(row);
  }
  for (let i = 0; i + 1 < n; i++) {
    for (let s = 0; s < segments; s++) {
      const s2 = (s + 1) % segments;
      m.addFace([rings[i][s], rings[i][s2], rings[i + 1][s2], rings[i + 1][s]], "side");
    }
  }
  if (cap) {
    m.addFace(rings[0].slice(), "cap-start");
    m.addFace(rings[n - 1].slice().reverse(), "cap-end");
  }
  return m.orient();
}

export const PRIMITIVES = { box, cylinder, sphere, torus, plane, tube };

export function primitive(type, params = {}) {
  const fn = PRIMITIVES[type];
  if (!fn) throw new Error(`unknown primitive "${type}" (have: ${Object.keys(PRIMITIVES).join(", ")})`);
  return fn(params);
}
