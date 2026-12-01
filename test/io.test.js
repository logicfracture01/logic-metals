import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildScene } from "../src/scene.js";
import { box } from "../src/primitives.js";
import { exportGLB, exportOBJ, exportSTL } from "../src/exporters.js";
import { importMesh } from "../src/importers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lm-io-"));

function sceneOf(mesh, material = "m") {
  const json = {
    version: "logic-metals/scene/1",
    name: "io-test",
    materials: [{ id: material, base: "#888888", metallic: 0.5, roughness: 0.4 }],
    nodes: [
      {
        id: "part", type: "mesh", material,
        base: { type: "box", size: [10, 10, 10] },
      },
      { id: "cam", type: "camera", at: [30, 20, 30], look: [0, 0, 0] },
      { id: "key", type: "light", kind: "sun", direction: [-1, -1, -1], intensity: 3 },
    ],
  };
  if (mesh) json.nodes[0] = mesh;
  return buildScene(json);
}

test("STL binary round-trips geometry and volume", () => {
  const dir = tmp();
  const scene = sceneOf();
  const file = path.join(dir, "part.stl");
  const r = exportSTL(scene, file);
  assert.equal(r.triangles, 12);
  const back = importMesh(file);
  assert.equal(back.validate().watertight, true);
  assert.ok(Math.abs(back.validate().volume - 1000) < 1, `volume ${back.validate().volume}`);
});

test("STL ascii export is parseable", () => {
  const dir = tmp();
  const scene = sceneOf();
  const file = path.join(dir, "part-ascii.stl");
  exportSTL(scene, file, { ascii: true });
  assert.ok(fs.readFileSync(file, "utf8").startsWith("solid logic-metals"));
  const back = importMesh(file);
  assert.ok(Math.abs(back.validate().volume - 1000) < 1);
});

test("OBJ export and import preserve the mesh", () => {
  const dir = tmp();
  const scene = sceneOf();
  const obj = path.join(dir, "part.obj");
  exportOBJ(scene, obj);
  assert.ok(fs.existsSync(path.join(dir, "part.mtl")));
  const back = importMesh(obj);
  assert.ok(back.f.length >= 6, "six quad faces survived");
  assert.ok(Math.abs(back.validate().volume - 1000) < 0.001);
});

test("GLB export writes a valid container", () => {
  const dir = tmp();
  const scene = sceneOf();
  const file = path.join(dir, "part.glb");
  const r = exportGLB(scene, file);
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt32LE(0), 0x46546c67, "glTF magic");
  assert.equal(buf.readUInt32LE(4), 2, "version 2");
  assert.equal(buf.readUInt32LE(8), buf.length, "declared length matches");
  assert.equal(buf.toString("ascii", 16, 20), "JSON");
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
  assert.equal(gltf.asset.version, "2.0");
  assert.equal(gltf.meshes.length, 1);
  assert.equal(gltf.accessors[0].count, 36);
  assert.ok(r.triangles === 12);
});

test("GLB multi-object export reports the total triangle count", () => {
  const dir = tmp();
  const scene = buildScene({
    version: "logic-metals/scene/1",
    name: "multi",
    materials: [{ id: "m", base: "#888888" }],
    nodes: [
      { id: "a", type: "mesh", material: "m", base: { type: "box", size: [2, 2, 2] } },
      { id: "b", type: "mesh", material: "m", base: { type: "box", size: [2, 2, 2] }, transform: { location: [5, 0, 0] } },
      { id: "c", type: "mesh", material: "m", base: { type: "box", size: [2, 2, 2] }, transform: { location: [0, 5, 0] } },
    ],
  });
  const file = path.join(dir, "multi.glb");
  const r = exportGLB(scene, file);
  assert.equal(r.objects, 3);
  assert.equal(r.triangles, 36, "12 triangles per box, summed over all meshes");

  // Parse the container and sum the index accessors ourselves.
  const buf = fs.readFileSync(file);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
  assert.equal(gltf.meshes.length, 3);
  const total = gltf.accessors
    .filter((a) => a.type === "SCALAR")
    .reduce((n, a) => n + a.count / 3, 0);
  assert.equal(total, 36);
});

test("importing an unknown format fails clearly", () => {
  assert.throws(() => importMesh("/tmp/x.fbx"), /unsupported mesh format/);
});

test("scene evaluation applies modifiers, materials and auto-rigging", () => {
  const scene = buildScene({
    version: "logic-metals/scene/1",
    name: "t",
    materials: [
      { id: "steel", base: "#cccccc", metallic: 1, roughness: 0.2 },
      { id: "toon", type: "toon", base: "#ffccaa", outline: { color: "#000", width: 1 } },
    ],
    nodes: [
      {
        id: "cube", type: "mesh", material: "steel",
        base: { type: "box", size: [20, 20, 20] },
        modifiers: [{ type: "subsurf", levels: 2 }],
        transform: { location: [0, 10, 0] },
      },
    ],
  });
  assert.equal(scene.objects.length, 1);
  assert.ok(scene.objects[0].mesh.v.length > 8, "subsurf ran");
  assert.equal(scene.materials.get("steel").metallic, 1);
  assert.equal(scene.materials.get("toon").toon, true);
  assert.equal(scene.cameras[0].id, "(auto)");
  assert.ok(scene.lights.length >= 2);
  assert.ok(scene.bounds.max[1] > 15, "transform applied to world space");
  assert.equal(scene.stats.objects, 1);
});

test("scene validation catches duplicate ids and missing meshes", () => {
  assert.throws(() => buildScene({
    nodes: [
      { id: "a", type: "mesh", base: { type: "box" } },
      { id: "a", type: "mesh", base: { type: "box" } },
    ],
  }), /duplicate node id/);
  assert.throws(() => buildScene({ nodes: [] }), /no nodes/);
});
