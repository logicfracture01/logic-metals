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
