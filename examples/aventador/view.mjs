// Diagnostic ortho views of the car: flat materials, black background, no
// softboxes, so the ASCII inspector shows the pure silhouette and panel breaks.
//
//   node examples/aventador/view.mjs && lm render examples/aventador/view-side.json ...
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(fs.readFileSync(path.join(here, "scene.json"), "utf8"));

const views = {
  // ortho is the *vertical* extent in mm; width follows the image aspect.
  side: { at: [14000, 750, 0], look: [0, 750, 0], ortho: 1800, w: 300, h: 110, near: 1, far: 40000 },
  top: { at: [0, 16000, 0], look: [0, 0, 0], ortho: 5000, up: [0, 0, -1], w: 95, h: 200, near: 1, far: 40000 },
  front: { at: [0, 700, 16000], look: [0, 700, 0], ortho: 1500, w: 110, h: 80, near: 1, far: 40000 },
  rear: { at: [0, 700, -16000], look: [0, 700, 0], ortho: 1500, w: 110, h: 80, near: 1, far: 40000 },
};

for (const [name, cam] of Object.entries(views)) {
  const s = JSON.parse(JSON.stringify(base));
  s.nodes = s.nodes.filter((n) => n.type !== "camera" && n.type !== "light");
  s.nodes.push({ id: "cam", type: "camera", lens: 50, ...cam });
  // One flat sun from the camera side so the silhouette fills with mid grey.
  s.nodes.push({ id: "flat", type: "light", kind: "sun", direction: [0.25, -0.9, 0.15], intensity: 2.2 });
  s.nodes.push({ id: "side", type: "light", kind: "sun", direction: [0.6, -0.3, 0.2], intensity: 1.1 });
  s.render = {
    ...s.render, engine: "fast", samples: 1, exposure: 1.0,
    env: { top: "#000000", horizon: "#000000", bottom: "#000000", strength: 0, softboxes: [] },
    ground: false, fog: 0,
  };
  s.materials = s.materials.map((m) => ({
    ...m, base: "#c0c6cc", metallic: 0, roughness: 0.8, coat: 0,
    emission: "#000000", emissionStrength: 0,
  }));
  fs.writeFileSync(path.join(here, `view-${name}.json`), JSON.stringify(s, null, 2));
  console.log(`view-${name}.json  → lm render … --size ${cam.w}x${cam.h}`);
}
console.log("wrote view-{side,top,front,rear}.json");