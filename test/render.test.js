import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildScene } from "../src/scene.js";
import { renderScene, renderToFile } from "../src/render.js";

function studioScene() {
  return buildScene({
    version: "logic-metals/scene/1",
    name: "smoke",
    materials: [
      { id: "chrome", base: "#c0c4cc", metallic: 1, roughness: 0.15 },
      { id: "red", base: "#c02020", metallic: 0, roughness: 0.5 },
    ],
    nodes: [
      {
        id: "ball", type: "mesh", material: "chrome",
        base: { type: "sphere", radius: 10, segments: 24, rings: 12 },
        transform: { location: [0, 10, 0] },
      },
      { id: "cam", type: "camera", at: [0, 14, 42], look: [0, 10, 0], lens: 50 },
      { id: "key", type: "light", kind: "sun", direction: [-0.5, -1, -0.4], intensity: 3 },
    ],
    render: { engine: "fast", size: [160, 120], samples: 1, exposure: 1, ground: false },
  });
}

test("the fast renderer produces a non-trivial PNG", async () => {
  const scene = studioScene();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-render-"));
  const file = path.join(dir, "smoke.png");
  const stats = await renderToFile(scene, file, { width: 160, height: 120, samples: 1 });
  assert.equal(stats.triangles > 100, true);
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt32BE(0), 0x89504e47, "PNG signature");
  assert.equal(buf.readUInt32BE(16), 160, "declared width");
  assert.equal(buf.readUInt32BE(20), 120, "declared height");
  assert.ok(stats.ms >= 0);
});

test("the renderer shades: centre of frame differs from a corner", async () => {
  const scene = studioScene();
  const { rgba, width, height } = await renderScene(scene, { width: 96, height: 96, samples: 1 });
  const px = (x, y) => {
    const i = (y * width + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2]];
  };
  const centre = px(width >> 1, height >> 1);
  const corner = px(2, 2);
  const diff = Math.abs(centre[0] - corner[0]) + Math.abs(centre[1] - corner[1]) + Math.abs(centre[2] - corner[2]);
  assert.ok(diff > 20, `expected a visible object, centre ${centre} corner ${corner}`);
  const colours = new Set();
  for (let i = 0; i < rgba.length; i += 4) colours.add(rgba[i] << 16 | rgba[i + 1] << 8 | rgba[i + 2]);
  assert.ok(colours.size > 50, "shading should produce gradients, not flat colour");
});

test("renderer rejects a scene with no camera", async () => {
  const scene = studioScene();
  scene.cameras = [];
  await assert.rejects(() => renderScene(scene, { width: 16, height: 16 }), /no camera/);
});

test("supersampling changes edge pixels but not the size", async () => {
  const scene = studioScene();
  const a = await renderScene(scene, { width: 64, height: 64, samples: 1 });
  const b = await renderScene(scene, { width: 64, height: 64, samples: 2 });
  assert.equal(a.width, 64);
  assert.equal(b.width, 64);
  assert.equal(a.rgba.length, b.rgba.length);
  let different = 0;
  for (let i = 0; i < a.rgba.length; i += 4) if (a.rgba[i] !== b.rgba[i]) different++;
  assert.ok(different > 0, "SSAA should change something");
});

function flatScene(material, extra = {}, shape = { type: "box", size: [60, 6, 60] }) {
  return buildScene({
    version: "logic-metals/scene/1",
    name: "texture-smoke",
    materials: [material],
    nodes: [
      {
        id: "slab", type: "mesh", material: material.id,
        base: shape,
        transform: { location: [0, shape.type === "sphere" ? 8 : -3, 0] },
      },
      { id: "cam", type: "camera", at: [0, shape.type === "sphere" ? 12 : 30, 60], look: [0, shape.type === "sphere" ? 8 : 0, 0], lens: 40 },
      { id: "key", type: "light", kind: "sun", direction: [-0.4, -1, -0.3], intensity: 2.5 },
    ],
    render: { engine: "fast", size: [96, 96], samples: 1, exposure: 1, ground: false, ...extra },
  });
}

test("a procedural texture breaks a flat surface into a pattern", async () => {
  const plain = await renderScene(flatScene({ id: "m", base: "#c8ccd2", roughness: 0.6 }), { width: 96, height: 96 });
  const checked = await renderScene(flatScene({
    id: "m", base: "#c8ccd2", roughness: 0.6,
    texture: { type: "checker", scale: 8, color: "#203040" },
  }), { width: 96, height: 96 });
  const unique = (r) => {
    const s = new Set();
    for (let i = 0; i < r.rgba.length; i += 4) s.add(r.rgba[i] << 16 | r.rgba[i + 1] << 8 | r.rgba[i + 2]);
    return s.size;
  };
  assert.ok(unique(checked) > unique(plain) * 1.3, `texture should add colours (${unique(plain)} -> ${unique(checked)})`);
});

test("a toon material quantises light into flat bands", async () => {
  const ball = { type: "sphere", radius: 14, segments: 32, rings: 20 };
  const smooth = await renderScene(flatScene({ id: "m", base: "#d8a0a8", roughness: 0.5 }, {}, ball), { width: 96, height: 96 });
  const toon = await renderScene(flatScene({ id: "m", type: "toon", base: "#d8a0a8", steps: 2 }, {}, ball), { width: 96, height: 96 });
  const unique = (r) => {
    const s = new Set();
    for (let i = 0; i < r.rgba.length; i += 4) s.add(r.rgba[i] << 16 | r.rgba[i + 1] << 8 | r.rgba[i + 2]);
    return s.size;
  };
  assert.ok(unique(toon) < unique(smooth), `toon should band (${unique(smooth)} -> ${unique(toon)})`);
});

test("the showcase scene builds and renders", async () => {
  const json = JSON.parse(fs.readFileSync(new URL("../examples/showcase/scene.json", import.meta.url)));
  const scene = buildScene(json);
  const { width } = await renderScene(scene, { width: 120, height: 120, samples: 1 });
  assert.equal(scene.objects.length, 5);
  assert.equal(width, 120);
});
