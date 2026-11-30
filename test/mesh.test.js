import test from "node:test";
import assert from "node:assert/strict";
import { Mesh } from "../src/mesh.js";
import { box, cylinder, plane, sphere, torus, tube } from "../src/primitives.js";
import { selectFaces } from "../src/select.js";
import { mat4RotateZ, mat4Translate } from "../src/math.js";

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

test("primitives are closed and outward", () => {
  const cases = {
    box: box({ size: [2, 2, 2] }),
    cylinder: cylinder({ radius: 1, depth: 2, segments: 16 }),
    sphere: sphere({ radius: 1, segments: 16, rings: 8 }),
    torus: torus({ major: 2, minor: 0.5, segments: 16, sides: 8 }),
    tube: tube({ path: [[0, 0, 0], [0, 2, 0]], radius: 0.3, segments: 8 }),
  };
  for (const [name, m] of Object.entries(cases)) {
    const v = m.validate();
    assert.equal(v.watertight, true, `${name} should be watertight`);
    assert.ok(v.volume > 0, `${name} volume should be positive, got ${v.volume}`);
  }
  const p = plane({ size: [2, 2] });
  assert.equal(p.validate().closed, false, "a plane is an open surface");
});

test("primitive volumes match the analytic formulas", () => {
  const b = box({ size: [2, 3, 4] });
  assert.ok(near(b.validate().volume, 24, 1e-9));
  const c = cylinder({ radius: 2, depth: 5, segments: 256 });
  assert.ok(near(c.validate().volume, Math.PI * 4 * 5, 1e-3));
  const s = sphere({ radius: 2, segments: 64, rings: 32 });
  assert.ok(near(s.validate().volume, (4 / 3) * Math.PI * 8, 1e-2));
  const t = torus({ major: 3, minor: 1, segments: 96, sides: 48 });
  assert.ok(near(t.validate().volume, 2 * Math.PI ** 2 * 3, 2e-2));
});

test("axis parameter rotates a cylinder without breaking it", () => {
  const y = cylinder({ radius: 1, depth: 4, segments: 32 });
  const x = cylinder({ radius: 1, depth: 4, segments: 32, axis: "x" });
  assert.ok(near(y.validate().volume, x.validate().volume));
  const bx = x.bbox();
  assert.ok(near(bx.max[0], 2, 1e-9), "axis x should span 4 in X");
  assert.ok(near(bx.max[1], 1, 1e-9), "and radius 1 in Y");
});

test("weld reconnects a mesh split into per-face vertices", () => {
  const b = box({ size: [2, 2, 2] });
  const split = new Mesh();
  for (let fi = 0; fi < b.f.length; fi++) {
    const loop = b.f[fi].map((vi) => split.addVertex(b.v[vi]));
    split.addFace(loop, b.ft[fi]);
  }
  assert.equal(split.v.length, 24, "every face owns its corners");
  assert.notEqual(split.validate().openEdges, 0);
  split.weld(1e-7);
  const v = split.validate();
  assert.equal(v.watertight, true);
  assert.ok(near(v.volume, 8, 1e-9));
});

test("selectors address faces by normal, tag, box and index", () => {
  const b = box({ size: [2, 2, 2] });
  const top = selectFaces(b, { normal: [0, 1, 0], tolerance: 0.01 });
  assert.equal(top.size, 1);
  assert.equal(b.ft[[...top][0]], "top");

  const sides = selectFaces(b, { tag: "top" });
  assert.equal(sides.size, 1);

  const inBox = selectFaces(b, { box: { min: [0.5, -3, -3], max: [3, 3, 3] } });
  assert.equal(inBox.size, 1, "only the +x face centroid is inside");
  assert.equal(b.ft[[...inBox][0]], "right");

  const idx = selectFaces(b, { index: [0, 2] });
  assert.deepEqual([...idx], [0, 2]);

  const notTop = selectFaces(b, { not: { tag: "top" } });
  assert.equal(notTop.size, 5);

  assert.equal(selectFaces(b, { all: true }).size, 6);
});

test("grow expands a selection over shared edges", () => {
  const b = box({ size: [2, 2, 2] });
  const top = selectFaces(b, { tag: "top" });
  const grown = selectFaces(b, { grow: 1 }, top);
  assert.equal(grown.size, 5, "the top face plus its four neighbours");
});

test("mesh transform and volume orientation", () => {
  const b = box({ size: [2, 2, 2] });
  b.transform(mat4RotateZ(Math.PI / 6));
  assert.ok(near(b.validate().volume, 8, 1e-9));
  b.flip();
  assert.ok(b.validate().volume < 0, "flipping inverts the signed volume");
  b.orient();
  assert.ok(b.validate().volume > 0);
});

test("triangulation covers every face", () => {
  const m = new Mesh();
  m.v = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  m.f = [[0, 1, 2, 3]];
  m.ft = [null];
  m.fm = [null];
  const soup = m.triangulate();
  assert.equal(soup.triangleCount, 2);
  assert.equal(soup.positions.length, 18);
  assert.equal(soup.normals.length, 18);
});
