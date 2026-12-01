import test from "node:test";
import assert from "node:assert/strict";
import { buildScene } from "../src/scene.js";
import { renderPath } from "../src/pathtrace.js";
import { renderScene } from "../src/render.js";

function roomScene() {
  return buildScene({
    version: "logic-metals/scene/1",
    name: "path-smoke",
    materials: [
      { id: "white", base: "#d8d8d8", roughness: 0.8 },
      { id: "red", base: "#c03030", roughness: 0.35, metallic: 0.2 },
    ],
    nodes: [
      {
        id: "ball", type: "mesh", material: "red",
        base: { type: "sphere", radius: 8, segments: 20, rings: 12 },
        transform: { location: [0, 8, 0] },
      },
      {
        id: "slab", type: "mesh", material: "white",
        base: { type: "box", size: [40, 2, 40] },
        transform: { location: [0, -1, 0] },
      },
      { id: "cam", type: "camera", at: [14, 14, 34], look: [0, 6, 0], lens: 45 },
      { id: "key", type: "light", kind: "sun", direction: [-0.4, -1, -0.3], intensity: 3 },
    ],
    render: {
      engine: "path", size: [64, 64], samples: 1, exposure: 1,
      env: { top: "#aab4c4", horizon: "#7f8794", bottom: "#202228", strength: 0.9 },
      ground: true,
    },
  });
}

const same = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

test("the path engine renders a deterministic, non-trivial image", () => {
  const scene = roomScene();
  const a = renderPath(scene, { width: 64, height: 64, spp: 4, bounces: 2, seed: 7 });
  const b = renderPath(scene, { width: 64, height: 64, spp: 4, bounces: 2, seed: 7 });
  assert.equal(a.width, 64);
  assert.equal(a.stats.engine, "path");
  assert.equal(a.stats.spp, 4);
  assert.ok(a.stats.bvh.nodes > 10);
  assert.ok(a.rgba.some((v, i) => i % 4 !== 3 && v > 40), "should not be black");
  assert.equal(same(a.rgba, b.rgba), true, "the same seed must reproduce the frame");

  const c = renderPath(scene, { width: 64, height: 64, spp: 4, bounces: 2, seed: 8 });
  assert.equal(same(a.rgba, c.rgba), false, "a different seed should change the noise");
});

test("more samples reduce noise", () => {
  const scene = roomScene();
  const mse = (x, y) => {
    let sum = 0, n = 0;
    for (let i = 0; i < x.rgba.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const d = x.rgba[i + c] - y.rgba[i + c];
        sum += d * d;
        n++;
      }
    }
    return sum / n;
  };
  const a4 = renderPath(scene, { width: 56, height: 56, spp: 4, bounces: 2, seed: 1, denoise: false });
  const b4 = renderPath(scene, { width: 56, height: 56, spp: 4, bounces: 2, seed: 2, denoise: false });
  const a16 = renderPath(scene, { width: 56, height: 56, spp: 16, bounces: 2, seed: 1, denoise: false });
  const b16 = renderPath(scene, { width: 56, height: 56, spp: 16, bounces: 2, seed: 2, denoise: false });
  const n4 = mse(a4, b4);
  const n16 = mse(a16, b16);
  assert.ok(n16 < n4 * 0.6, `16 spp should be much cleaner (${n4.toFixed(1)} -> ${n16.toFixed(1)})`);
});

test("renderScene dispatches to the path engine from the scene", async () => {
  const scene = roomScene();
  const out = await renderScene(scene, { width: 48, height: 48, spp: 2 });
  assert.equal(out.stats.engine, "path");
  assert.equal(out.stats.spp, 2);
  assert.equal(out.width, 48);
  assert.ok(out.stats.phases.trace >= 0);
  assert.equal(out.rgba[3], 255);
});

test("the path engine rejects a scene with no camera", () => {
  const scene = roomScene();
  scene.cameras = [];
  assert.throws(() => renderPath(scene, { width: 16, height: 16, spp: 1 }), /no camera/);
});
