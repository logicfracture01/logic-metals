// Builds a 1:1 (millimetre) Lamborghini Aventador–styled supercar.
//
//   lm run examples/aventador/build.mjs --out examples/aventador/scene.json
//
// The main body is a lofted hull of rounded-rectangle cross-sections, so the
// wedge, the haunches and the nose taper are all one watertight shell. The
// cabin is a second (glass) loft sitting on it, and the wheels, aero, lights
// and mirrors are primitives placed in world space. Nothing here pretends to be
// a scan of the real car — it is a from-origin approximation at true scale.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Mesh } from "../../src/mesh.js";
import { meshToOBJ } from "../../src/exporters.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// ---- lofting ---------------------------------------------------------------

// One cross-section as a superellipse: `n` controls how square it is. Points run
// counter-clockwise (viewed from +z), so lofting +z gives outward faces.
function section(z, b, t, w, n = 3.4, count = 56) {
  const yc = (b + t) / 2;
  const hh = (t - b) / 2;
  const pts = [];
  for (let i = 0; i < count; i++) {
    const th = (2 * Math.PI * i) / count;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const x = w * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const y = yc + hh * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    pts.push([x, y, z]);
  }
  return pts;
}

function loft(stations, tag = "body") {
  const m = new Mesh();
  const N = stations[0].length;
  const rings = stations.map((pts) => pts.map((p) => m.addVertex(p)));
  for (let r = 0; r + 1 < rings.length; r++) {
    const A = rings[r];
    const B = rings[r + 1];
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      m.addFace([A[i], A[j], B[j], B[i]], tag);
    }
  }
  m.addFace(rings[0].slice().reverse(), tag);
  m.addFace(rings[rings.length - 1].slice(), tag);
  m.weld(1e-6);
  m.orient();
  return m;
}

// ---- body ------------------------------------------------------------------

// (z, bottomY, topY, halfWidth) at key stations, rear -> front.
const BODY = [
  [-2390, 320, 780, 600],
  [-2280, 300, 860, 770],
  [-2050, 282, 900, 930],
  [-1700, 266, 916, 1000],
  [-1350, 258, 912, 1015],
  [-1000, 254, 906, 996],
  [-600, 250, 900, 976],
  [-150, 248, 906, 982],
  [400, 250, 892, 992],
  [900, 255, 822, 1012],
  [1350, 260, 792, 1000],
  [1800, 268, 736, 950],
  [2150, 280, 668, 820],
  [2390, 300, 604, 610],
];
const bodyMesh = loft(BODY.map(([z, b, t, w]) => section(z, b, t, w)));
fs.mkdirSync(path.join(here, "assets"), { recursive: true });
fs.writeFileSync(path.join(here, "assets/aventador-body.obj"), meshToOBJ(bodyMesh, "aventador-body"));

// Cabin / greenhouse: narrower and taller, its bottom buried in the body.
const CABIN = [
  [-840, 800, 904, 300],
  [-520, 790, 1030, 470],
  [-120, 780, 1136, 544],
  [240, 780, 1122, 548],
  [600, 792, 1010, 500],
  [860, 824, 904, 400],
];
const cabinMesh = loft(CABIN.map(([z, b, t, w]) => section(z, b, t, w, 2.6, 48)));
fs.writeFileSync(path.join(here, "assets/aventador-cabin.obj"), meshToOBJ(cabinMesh, "aventador-cabin"));

// ---- wheels ----------------------------------------------------------------

const AXLE_R = -1350;
const AXLE_F = 1350;
const TRACK = 830;

function makeWheel(prefix, cx, cz, radius, width, rimR) {
  const nodes = [];
  const hub = { x: 0, y: radius, z: cz, loc: [cx, radius, cz] };
  const push = (id, material, base, modifiers) =>
    nodes.push({
      id: prefix + "-" + id, type: "mesh", material, base,
      ...(modifiers ? { modifiers } : {}),
      transform: { location: hub.loc },
    });

  push("tire", "rubber", { type: "cylinder", radius, depth: width, segments: 64, axis: "x" });

  for (const side of [-1, 1]) {
    const faceX = side * (width / 2 - 4);
    const face = side > 0 ? "out" : "in";
    // Rim lip ring.
    push("lip-" + face, "rim", {
      type: "torus", major: rimR - 12, minor: 14, segments: 64, sides: 12, axis: "x",
      translate: [faceX, 0, 0],
    });
    // Hub.
    push("hub-" + face, "chrome", {
      type: "cylinder", radius: rimR * 0.3, depth: 26, segments: 32, axis: "x",
      translate: [faceX + side * 6, 0, 0],
    });
    // Five spokes, arrayed around the axle.
    const len = rimR - rimR * 0.32;
    push("spokes-" + face, "rim", {
      type: "box", size: [24, len, rimR * 0.22],
      translate: [faceX + side * 2, rimR * 0.32 + len / 2, 0],
    }, [{ type: "array", count: 5, angle: 72, axis: "x" }]);
  }

  push("disc", "brake", {
    type: "cylinder", radius: rimR * 0.82, depth: 26, segments: 40, axis: "x",
  });
  return nodes;
}

// ---- materials -------------------------------------------------------------

const materials = [
  { id: "paint", base: "#f4611a", metallic: 0.55, roughness: 0.28, coat: 0.9 },
  { id: "glass", base: "#0a0d12", metallic: 0.0, roughness: 0.08, coat: 1.0 },
  { id: "carbon", base: "#15171b", metallic: 0.35, roughness: 0.42 },
  { id: "rubber", base: "#0b0b0d", metallic: 0.0, roughness: 0.9 },
  { id: "rim", base: "#c9ced6", metallic: 1.0, roughness: 0.16 },
  { id: "chrome", base: "#e8ebef", metallic: 1.0, roughness: 0.08 },
  { id: "brake", base: "#565b63", metallic: 1.0, roughness: 0.45 },
  { id: "light-red", base: "#200000", emission: "#ff1a10", emissionStrength: 2.2, roughness: 0.3 },
  { id: "light-white", base: "#202020", emission: "#eaf2ff", emissionStrength: 2.6, roughness: 0.2 },
];

// ---- assembly --------------------------------------------------------------

const nodes = [
  { id: "body", type: "mesh", material: "paint", base: { type: "file", src: "assets/aventador-body.obj" } },
  { id: "cabin", type: "mesh", material: "glass", base: { type: "file", src: "assets/aventador-cabin.obj" } },

  // Front splitter and canards.
  { id: "splitter", type: "mesh", material: "carbon",
    base: { type: "box", size: [1860, 34, 420] }, transform: { location: [0, 300, 2210] } },
  { id: "canard-l", type: "mesh", material: "carbon",
    base: { type: "box", size: [150, 40, 300] }, transform: { location: [-900, 360, 2230], rotation: [0, -8, 0] } },
  { id: "canard-r", type: "mesh", material: "carbon",
    base: { type: "box", size: [150, 40, 300] }, transform: { location: [900, 360, 2230], rotation: [0, 8, 0] } },

  // Side skirts.
  { id: "skirt-l", type: "mesh", material: "carbon",
    base: { type: "box", size: [70, 120, 2200] }, transform: { location: [-1000, 300, 0] } },
  { id: "skirt-r", type: "mesh", material: "carbon",
    base: { type: "box", size: [70, 120, 2200] }, transform: { location: [1000, 300, 0] } },

  // Rear diffuser + fins, exhausts, wing.
  { id: "diffuser", type: "mesh", material: "carbon",
    base: { type: "box", size: [1700, 60, 520] }, transform: { location: [0, 330, -2260] } },
  { id: "wing", type: "mesh", material: "carbon",
    base: { type: "box", size: [1500, 50, 320] }, transform: { location: [0, 1120, -2180], rotation: [-6, 0, 0] } },
  { id: "wing-post-l", type: "mesh", material: "carbon",
    base: { type: "box", size: [40, 240, 60] }, transform: { location: [-560, 1000, -2190] } },
  { id: "wing-post-r", type: "mesh", material: "carbon",
    base: { type: "box", size: [40, 240, 60] }, transform: { location: [560, 1000, -2190] } },
];
for (const i of [-1, 1]) {
  nodes.push({
    id: "diffuser-fin-" + (i < 0 ? "l" : "r"), type: "mesh", material: "carbon",
    base: { type: "box", size: [26, 200, 460] }, transform: { location: [i * 420, 430, -2270] },
  });
  nodes.push({
    id: "exhaust-" + (i < 0 ? "l" : "r"), type: "mesh", material: "chrome",
    base: { type: "cylinder", radius: 62, depth: 120, segments: 24, axis: "z" },
    transform: { location: [i * 200, 560, -2330] },
  });
}

// Headlights and taillights.
for (const i of [-1, 1]) {
  const s = i < 0 ? "l" : "r";
  nodes.push({
    id: "headlight-" + s, type: "mesh", material: "light-white",
    base: { type: "box", size: [250, 70, 120] },
    transform: { location: [i * 720, 690, 2230], rotation: [0, 0, i * -12] },
  });
  nodes.push({
    id: "taillight-" + s, type: "mesh", material: "light-red",
    base: { type: "box", size: [300, 60, 40] },
    transform: { location: [i * 620, 820, -2380] },
  });
  // Mirrors on a short stalk.
  nodes.push({
    id: "mirror-" + s, type: "mesh", material: "carbon",
    base: { type: "box", size: [120, 60, 200] },
    transform: { location: [i * 690, 900, 420], rotation: [0, i * 12, 0] },
  });
  // Side intake blade.
  nodes.push({
    id: "intake-" + s, type: "mesh", material: "carbon",
    base: { type: "box", size: [40, 180, 520] },
    transform: { location: [i * 1010, 600, -620], rotation: [0, i * 6, 0] },
  });
}

// Four wheels. Front a touch smaller than the rear, as on the real car.
nodes.push(...makeWheel("wheel-fl", -TRACK, AXLE_F, 345, 255, 260));
nodes.push(...makeWheel("wheel-fr", TRACK, AXLE_F, 345, 255, 260));
nodes.push(...makeWheel("wheel-rl", -TRACK, AXLE_R, 355, 355, 272));
nodes.push(...makeWheel("wheel-rr", TRACK, AXLE_R, 355, 355, 272));

// Camera: front three-quarter, near headlight height.
nodes.push({
  id: "cam", type: "camera", lens: 50,
  at: [4650, 1420, 5350], look: [-40, 520, 60],
});
nodes.push({
  id: "key", type: "light", kind: "sun",
  direction: [-0.45, -0.85, -0.4], intensity: 3.4, color: "#fff3e2",
});
nodes.push({
  id: "fill", type: "light", kind: "sun",
  direction: [0.8, -0.35, 0.45], intensity: 0.7, color: "#c8d8ff",
});
nodes.push({
  id: "rim", type: "light", kind: "sun",
  direction: [0.25, -0.3, -1], intensity: 2.0, color: "#ffffff",
});

export default {
  version: "logic-metals/scene/1",
  name: "aventador",
  materials,
  nodes,
  render: {
    engine: "fast",
    size: [1280, 720],
    samples: 2,
    exposure: 1.0,
    env: {
      top: "#20242c", horizon: "#333842", bottom: "#0b0d11", strength: 0.35,
      softboxes: [
        { dir: [0.15, 0.9, 0.35], size: 0.30, intensity: 3.2 },
        { dir: [-0.6, 0.45, -0.4], size: 0.26, intensity: 1.6 },
        { dir: [0.35, 0.25, -0.9], size: 0.22, intensity: 1.5 },
      ],
    },
    ground: { color: "#0a0b0e", roughness: 0.5, metallic: 0.15 },
    fog: 0.0003,
  },
};