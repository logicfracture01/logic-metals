// Boolean ops: the BSP is exact on axis-aligned boxes, so those give us real
// numbers to assert. Curved cuts only get a tolerance.

import test from "node:test";
import assert from "node:assert/strict";
import { box, cylinder } from "../src/primitives.js";
import { booleanMesh } from "../src/csg.js";
import { mat4Translate } from "../src/math.js";

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

// The BSP welds at 1e-5 mm, so expect a little drift on big volumes.
const approx = (a, b, tol) => Math.abs(a - b) <= tol;

function boxAt(size, at) {
  const b = box({ size });
  b.transform(mat4Translate(at[0], at[1], at[2]));
  return b;
}

test("subtracting a box leaves a closed shell with the right volume", () => {
  const outer = box({ size: [10, 10, 10] });
  const inner = boxAt([4, 4, 4], [0, 0, 0]);
  const r = booleanMesh(outer, inner, "subtract");
  const v = r.validate();
  assert.equal(v.watertight, true);
  assert.equal(v.openEdges, 0);
  assert.equal(v.nonManifoldEdges, 0);
  assert.ok(near(v.volume, 1000 - 64), `volume was ${v.volume}`);
});

test("union and intersect agree on the same boxes", () => {
  const a = box({ size: [10, 10, 10] });
  const b = boxAt([4, 4, 4], [0, 0, 0]);

  const u = booleanMesh(a, b, "union");
  assert.equal(u.validate().watertight, true);
  assert.ok(near(u.validate().volume, 1000), "union of nested boxes is the outer one");

  const i = booleanMesh(a, b, "intersect");
  assert.equal(i.validate().watertight, true);
  assert.ok(near(i.validate().volume, 64));
});

test("a cylinder drill makes a manifold plate with the expected volume", () => {
  const plate = box({ size: [20, 20, 20] });
  const drill = cylinder({ radius: 3, depth: 40, segments: 24 });
  const r = booleanMesh(plate, drill, "subtract");
  const v = r.validate();
  assert.equal(v.watertight, true, `open ${v.openEdges}, non-manifold ${v.nonManifoldEdges}`);
  // 24-gon area is a little smaller than the circle: 2.5 * 24 * 9 * sin(15deg).
  const hole = 0.5 * 24 * 9 * Math.sin((2 * Math.PI) / 24) * 20;
  assert.ok(approx(v.volume, 8000 - hole, 1), `volume was ${v.volume}, expected ${8000 - hole}`);
});

test("booleans on shapes that do not overlap skip the BSP", () => {
  const a = box({ size: [2, 2, 2] });
  const b = boxAt([2, 2, 2], [10, 0, 0]);

  const u = booleanMesh(a, b, "union");
  assert.equal(u.f.length, 12, "both shells survive a union");
  assert.equal(u.validate().watertight, true);

  const s = booleanMesh(a, b, "subtract");
  assert.equal(s.f.length, 6, "nothing to cut, the first mesh comes back as is");

  const i = booleanMesh(a, b, "intersect");
  assert.equal(i.f.length, 0, "empty intersection is an empty mesh");
});

test("boolean rejects bad input and unknown modes", () => {
  const a = box({ size: [2, 2, 2] });
  assert.throws(() => booleanMesh(a, box({ size: [2, 2, 2] }), "smoosh"), /unknown mode/);
  assert.throws(() => booleanMesh(a, new (a.constructor)(), "union"), /no faces/);
});

test("boolean output is stable enough to weld and re-run", () => {
  const plate = box({ size: [12, 12, 12] });
  const once = booleanMesh(plate, boxAt([3, 30, 3], [0, 0, 0]), "subtract");
  const twice = booleanMesh(once, boxAt([3, 3, 30], [0, 0, 0]), "subtract");
  const v = twice.validate();
  assert.equal(v.watertight, true);
  assert.ok(v.volume < once.validate().volume + 1e-6);
});
