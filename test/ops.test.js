import test from "node:test";
import assert from "node:assert/strict";
import { box, cylinder, plane } from "../src/primitives.js";
import { selectFaces } from "../src/select.js";
import {
  arrayRadial,
  bevelMesh,
  extrudeFaces,
  insetFaces,
  mirrorMesh,
  setCrease,
  solidify,
  subdivideCC,
} from "../src/ops.js";
import { applyModifiers } from "../src/modifiers.js";
import { mat4Translate } from "../src/math.js";

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

test("extrude grows a box by area x distance", () => {
  const b = box({ size: [10, 10, 10] });
  const top = selectFaces(b, { tag: "top" });
  const { mesh, faces } = extrudeFaces(b, top, 5);
  assert.equal(mesh.validate().watertight, true);
  assert.ok(near(mesh.validate().volume, 1500, 1e-6));
  assert.equal(faces.size, 1);
  assert.equal(mesh.ft[[...faces][0]], "top", "the moved face keeps its tag");
});

test("extruding a multi-face region walls only its boundary", () => {
  const c = cylinder({ radius: 2, depth: 4, segments: 32 });
  const cap = selectFaces(c, { tag: "cap-top" });
  const { mesh } = extrudeFaces(c, cap, 2);
  const before = c.f.length;
  assert.equal(mesh.f.length, before + 32, "one wall per boundary edge, not per face");
  assert.equal(mesh.validate().watertight, true);
});

test("inset keeps a shell closed and preserves its volume", () => {
  const b = box({ size: [4, 4, 4] });
  const top = selectFaces(b, { tag: "top" });
  const { mesh } = insetFaces(b, top, 1);
  assert.equal(mesh.validate().watertight, true);
  assert.ok(near(mesh.validate().volume, 64, 1e-6), "coplanar inset must not change volume");
});

test("solidify gives an open plane thickness and closes it", () => {
  const p = plane({ size: [10, 10], segments: [2, 2] });
  const s = solidify(p, 1);
  const v = s.validate();
  assert.equal(v.closed, true);
  assert.ok(near(v.volume, 100, 1e-6), `expected 100 mm3, got ${v.volume}`);
});

test("mirror duplicates a solid and keeps both watertight", () => {
  const b = box({ size: [2, 2, 2] });
  b.transform(mat4Translate(3, 0, 0));
  const m = mirrorMesh(b, "x");
  const v = m.validate();
  assert.equal(v.watertight, true);
  assert.ok(near(v.volume, 16, 1e-9));
  assert.equal(m.v.length, 16, "no vertices merged at the plane");
});

test("array radial repeats around an axis", () => {
  const b = box({ size: [1, 1, 1] });
  b.transform(mat4Translate(0, 5, 0));
  const m = arrayRadial(b, 5, 72, "x");
  assert.ok(near(m.validate().volume, 5, 1e-9));
  assert.equal(m.validate().watertight, true);
});

test("Catmull-Clark shrinks toward a limit surface and stays closed", () => {
  const b = box({ size: [2, 2, 2] });
  const s1 = subdivideCC(b, 1);
  assert.equal(s1.validate().watertight, true);
  const v1 = s1.validate().volume;
  assert.ok(v1 > 2 && v1 < 4, `level 1 volume ${v1}`);
  const s2 = subdivideCC(b, 2);
  assert.ok(s2.f.length > s1.f.length);
  assert.ok(Math.abs(s2.validate().volume - v1) < 1, "converging, not collapsing");
});

test("creases hold the limit surface near the original edges", () => {
  const b = box({ size: [2, 2, 2] });
  const creased = setCrease(b, selectFaces(b, "all"), 1);
  const s = subdivideCC(creased, 2);
  assert.ok(near(s.validate().volume, 8, 0.02), `crease 1 should keep the cube, got ${s.validate().volume}`);
});

test("subsurf on an open surface keeps its boundary", () => {
  const p = plane({ size: [4, 4], segments: [2, 2] });
  const s = subdivideCC(p, 2);
  assert.equal(s.validate().closed, false);
  assert.equal(s.validate().openEdges, 32);
});

test("modifier stack runs in order and warns for unknown entries", () => {
  const warnings = [];
  const b = box({ size: [2, 2, 2] });
  b.transform(mat4Translate(3, 0, 0));
  const m = applyModifiers(b, [
    { type: "mirror", axis: "x" },
    { type: "subsurf", levels: 1 },
    { type: "wave" },
  ], { warn: (x) => warnings.push(x) });
  assert.equal(m.validate().watertight, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /wave/);
});

test("bevel chamfers every edge of a closed box", () => {
  const b = box({ size: [2, 2, 2] });
  const beveled = bevelMesh(b, 0.2);
  const v = beveled.validate();
  assert.equal(v.watertight, true);
  assert.equal(beveled.f.length, 26, "6 inset faces + 12 edge quads + 8 corner caps");
  assert.ok(beveled.volume() < 8 && beveled.volume() > 7.4, `volume ${beveled.volume()}`);
  assert.ok(beveled.f.some((f) => beveled.ft[beveled.f.indexOf(f)] === "bevel"));
});

test("bevel keeps curved shells closed", () => {
  const c = cylinder({ radius: 4, depth: 10, segments: 12 });
  const beveled = bevelMesh(c, 0.3);
  assert.equal(beveled.validate().watertight, true);
  assert.ok(beveled.volume() < c.volume() && beveled.volume() > c.volume() * 0.95);
});

test("bevel modifier rounds a box once subsurf follows it", () => {
  const warnings = [];
  const m = applyModifiers(box({ size: [10, 10, 10] }), [
    { type: "bevel", width: 1 },
    { type: "subsurf", levels: 2 },
  ], { warn: (x) => warnings.push(x) });
  assert.equal(warnings.length, 0);
  assert.equal(m.validate().watertight, true);
  assert.ok(m.volume() > 700, `volume ${m.volume()}`);
});

test("bevel modifier refuses an open surface instead of tearing it", () => {
  const warnings = [];
  const p = plane({ size: [4, 4], segments: [2, 2] });
  const m = applyModifiers(p, [{ type: "bevel", width: 0.5 }], { warn: (x) => warnings.push(x) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /closed shell/);
  assert.equal(m.f.length, p.f.length);
});