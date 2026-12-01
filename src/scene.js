// Scene loading and evaluation: JSON nodes -> evaluated world-space meshes,
// plus cameras, lights and render settings.

import fs from "node:fs";
import path from "node:path";
import { Mesh } from "./mesh.js";
import { primitive } from "./primitives.js";
import { applyModifiers } from "./modifiers.js";
import { mat4FromTRS, mat4Translate, mat4TransformPoint } from "./math.js";
import { hexLinear } from "./color.js";
import { importMesh } from "./importers.js";

export const SCENE_VERSION = "logic-metals/scene/1";

const MATERIAL_DEFAULTS = {
  type: "principled",
  base: "#b8b8bc",
  metallic: 0,
  roughness: 0.5,
  emission: null,
  emissionStrength: 0,
  alpha: 1,
  ior: 1.45,
  coat: 0,
  transmission: 0,
};

export function readScene(file) {
  const abs = path.resolve(file);
  let json;
  try {
    json = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (err) {
    throw new Error(`cannot read scene "${file}": ${err.message}`);
  }
  return { json, file: abs, baseDir: path.dirname(abs) };
}

export function resolveMaterials(json) {
  const out = new Map();
  for (const m of json.materials ?? []) {
    if (!m.id) throw new Error("material is missing an id");
    out.set(m.id, materialFrom(m));
  }
  if (!out.size) out.set("default", materialFrom({ id: "default" }));
  return out;
}

export function materialFrom(m) {
  const base = hexLinear(m.base ?? MATERIAL_DEFAULTS.base);
  return {
    id: m.id,
    type: m.type ?? "principled",
    base,
    metallic: m.metallic ?? 0,
    roughness: Math.max(0.02, m.roughness ?? 0.5),
    emission: m.emission ? hexLinear(m.emission) : [0, 0, 0],
    emissionStrength: m.emissionStrength ?? 0,
    alpha: m.alpha ?? 1,
    ior: m.ior ?? 1.45,
    coat: m.coat ?? 0,
    transmission: m.transmission ?? 0,
    toon: m.type === "toon",
    outline: m.outline ?? null,
    toonSteps: m.steps ?? m.toonSteps ?? 3,
    texture: m.texture ? {
      type: m.texture.type ?? "checker",
      scale: m.texture.scale ?? 10,
      color: m.texture.color ? hexLinear(m.texture.color) : [1, 1, 1],
      axis: m.texture.axis ?? "y",
      offset: m.texture.offset ?? [0, 0, 0],
      amount: m.texture.amount ?? 1,
    } : null,
  };
}

export function buildScene(json, { baseDir = process.cwd(), warnings = [] } = {}) {
  const warn = (msg) => warnings.push(msg);
  if (json.version && json.version !== SCENE_VERSION && !String(json.version).startsWith("logic-metals/")) {
    warn(`unknown scene version "${json.version}" (expected ${SCENE_VERSION})`);
  }
  const materials = resolveMaterials(json);
  const nodes = json.nodes ?? [];
  if (!nodes.length) throw new Error("scene has no nodes");

  const byId = new Map();
  for (const n of nodes) {
    if (!n.id) throw new Error("every node needs an id");
    if (byId.has(n.id)) throw new Error(`duplicate node id "${n.id}"`);
    byId.set(n.id, n);
  }

  const objects = [];
  const cameras = [];
  const lights = [];

  for (const node of nodes) {
    if (node.visible === false) continue;
    const transform = mat4FromTRS(
      node.transform?.location ?? node.at ?? [0, 0, 0],
      node.transform?.rotation ?? node.rotation ?? [0, 0, 0],
      node.transform?.scale ?? node.scale ?? [1, 1, 1],
    );

    if (node.type === "mesh" || node.type === "curve") {
      let mesh = buildBase(node, { baseDir, warn, material: node.material });
      if (!mesh.f.length) {
        warn(`node "${node.id}" has no faces; skipped`);
        continue;
      }
      mesh = applyModifiers(mesh, node.modifiers ?? [], { warn });
      mesh = mesh.clone();
      mesh.transform(transform);
      mesh.__edgeCache = null;
      objects.push({
        id: node.id,
        mesh,
        material: node.material ?? "default",
        node,
        transform,
        visible: true,
      });
    } else if (node.type === "camera") {
      cameras.push(resolveCamera(node, transform, byId));
    } else if (node.type === "light") {
      lights.push(resolveLight(node, transform));
    } else if (node.type === "empty") {
      // reference point only
    } else {
      warn(`unknown node type "${node.type}" on "${node.id}"`);
    }
  }

  if (!objects.length) throw new Error("scene has no visible mesh objects");
  if (!cameras.length) {
    const box = sceneBounds(objects);
    const c = center(box);
    const dist = Math.max(1e-3, size(box)) * 1.9;
    cameras.push({
      id: "(auto)",
      position: [c[0] + dist * 0.8, c[1] + dist * 0.55, c[2] + dist * 0.9],
      lookAt: c,
      lens: 50,
      sensor: 36,
      ortho: null,
      near: 0.01,
      far: dist * 40,
    });
    warn("no camera node: using an auto camera");
  }
  if (!lights.length) {
    lights.push({ id: "(auto-sun)", kind: "sun", direction: [-0.5, -1, -0.6], color: [1, 0.97, 0.92], intensity: 3.2, castShadow: true });
    lights.push({ id: "(auto-fill)", kind: "sun", direction: [0.8, -0.2, 0.5], color: [0.65, 0.75, 1], intensity: 0.9, castShadow: false });
    warn("no light nodes: using a default two-light rig");
  }

  const graph = objects.map((o) => o.mesh);
  const validation = graph.map((m, i) => ({ id: objects[i].id, ...m.validate() }));
  const stats = {
    objects: objects.length,
    vertices: graph.reduce((a, m) => a + m.v.length, 0),
    faces: graph.reduce((a, m) => a + m.f.length, 0),
    triangles: graph.reduce((a, m) => a + m.stats().triangles, 0),
  };

  return {
    name: json.name ?? "scene",
    objects,
    cameras,
    lights,
    materials,
    render: resolveRender(json.render),
    bounds: sceneBounds(objects),
    validation,
    stats,
    warnings,
    json,
  };
}

function buildBase(node, { baseDir, warn }) {
  const base = node.base ?? node.mesh;
  if (!base) throw new Error(`node "${node.id}" has no base mesh`);
  if (typeof base === "string") return primitive(base, {});
  const type = String(base.type ?? base.primitive ?? "");
  if (!type) throw new Error(`node "${node.id}": base needs a type`);
  if (type === "file" || type === "mesh.file") {
    const src = path.resolve(baseDir, base.src);
    return importMesh(src, { warn });
  }
  if (type === "empty") return new Mesh();
  const params = { ...base };
  delete params.type;
  const offset = params.translate ?? params.offset ?? null;
  delete params.translate;
  delete params.offset;
  const mesh = primitive(type.replace(/^primitives?\./, ""), params);
  if (offset) mesh.transform(mat4Translate(offset[0] ?? 0, offset[1] ?? 0, offset[2] ?? 0));
  return mesh;
}

function resolveCamera(node, transform, byId) {
  const position = mat4TransformPoint(transform, [0, 0, 0]);
  let lookAt = [0, 0, 0];
  if (Array.isArray(node.look)) {
    lookAt = node.look;
  } else if (typeof node.look === "string") {
    const target = byId.get(node.look);
    if (!target) throw new Error(`camera "${node.id}" looks at unknown node "${node.look}"`);
    lookAt = target.transform?.location ?? target.at ?? [0, 0, 0];
  } else if (Array.isArray(node.lookAt)) {
    lookAt = node.lookAt;
  }
  return {
    id: node.id,
    position,
    lookAt,
    lens: node.lens ?? 50,
    sensor: node.sensor ?? 36,
    ortho: node.ortho ?? null,
    near: node.near ?? 0.05,
    far: node.far ?? 5000,
    up: node.up ?? [0, 1, 0],
    fstop: node.fstop ?? null,
    focus: node.focus ?? null,
  };
}

function resolveLight(node, transform) {
  const position = mat4TransformPoint(transform, [0, 0, 0]);
  const kind = node.kind ?? node.lightType ?? "sun";
  const color = node.color ? hexLinear(node.color) : [1, 1, 1];
  if (kind === "sun" || kind === "directional") {
    const dir = node.direction ?? [0, -1, 0];
    return {
      id: node.id,
      kind: "sun",
      direction: dir,
      color,
      intensity: node.intensity ?? 3,
      castShadow: node.castShadow ?? true,
      angle: node.angle ?? 0.02,
    };
  }
  return {
    id: node.id,
    kind: kind === "area" ? "area" : "point",
    position,
    color,
    intensity: node.intensity ?? node.power ?? 500,
    radius: node.radius ?? node.size ?? 0.5,
    castShadow: node.castShadow ?? kind !== "point",
  };
}

export function resolveRender(r = {}) {
  return {
    engine: r.engine ?? "fast",
    size: r.size ?? [900, 900],
    samples: r.samples ?? 2,
    spp: r.spp ?? 24,
    bounces: r.bounces ?? 5,
    denoise: r.denoise ?? true,
    seed: r.seed ?? 1,
    exposure: r.exposure ?? 1,
    tonemap: r.tonemap ?? "aces",
    background: r.background ?? null,
    env: {
      top: hexLinear(r.env?.top ?? "#e8eef7"),
      horizon: hexLinear(r.env?.horizon ?? "#9aa2ad"),
      bottom: hexLinear(r.env?.bottom ?? "#23252a"),
      strength: r.env?.strength ?? 1,
      softboxes: (r.env?.softboxes ?? [
        { dir: [0.6, 0.7, 0.4], size: 0.12, intensity: 8 },
        { dir: [-0.5, 0.45, -0.5], size: 0.18, intensity: 4 },
      ]).map((b) => ({ dir: b.dir, size: b.size ?? 0.15, intensity: b.intensity ?? 4, color: b.color ? hexLinear(b.color) : [1, 1, 1] })),
    },
    ground: r.ground === false || r.ground?.enabled === false
      ? null
      : {
          color: hexLinear(r.ground?.color ?? "#232529"),
          roughness: r.ground?.roughness ?? 0.85,
          metallic: r.ground?.metallic ?? 0,
          texture: r.ground?.texture ?? null,
        },
    fog: r.fog ?? 0,
  };
}

export function sceneBounds(objects) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const o of objects) {
    const b = o.mesh.bbox();
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  return { min, max };
}

const center = (b) => [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
const size = (b) => Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);

export { center, size };
