// The `fast` engine: a pure-JS z-buffer rasterizer with one shadow map,
// image-based ambient light, GGX specular, metal reflections and a ground
// plane. Bands are rendered in parallel with worker threads into shared
// buffers; shading itself lives in raster.js.

import fs from "node:fs";
import os from "node:os";
import {
  mat4LookAt,
  mat4Mul,
  mat4Ortho,
  mat4Perspective,
  mat4Transform4,
  v3,
} from "./math.js";
import { SRGB8 } from "./color.js";
import { encodePNG } from "./png.js";
import { prepare, renderBand } from "./raster.js";
import { getPool } from "./worker-pool.js";

const SAB = typeof SharedArrayBuffer === "function" ? SharedArrayBuffer : null;

export async function renderScene(scene, opts = {}) {
  const cfg = scene.render;
  const width = Math.max(16, opts.width ?? cfg.size[0]);
  const height = Math.max(16, opts.height ?? cfg.size[1]);
  const ss = Math.max(1, Math.min(4, opts.samples ?? cfg.samples));
  const W = width * ss;
  const H = height * ss;
  const exposure = opts.exposure ?? cfg.exposure;
  const camera = opts.camera ?? scene.cameras[0];
  if (!camera) throw new Error("no camera to render with");

  const t0 = Date.now();
  const tri = opts.reuse ? cachedTriangles(scene) : buildTriangles(scene);
  const tGeo = Date.now();
  const view = mat4LookAt(camera.position, camera.lookAt, camera.up);
  const aspect = W / H;
  const tanV = Math.tan(fovY(camera.lens, camera.sensor, aspect) / 2);
  const tanH = tanV * aspect;
  const proj = camera.ortho
    ? mat4Ortho(
        -(camera.ortho / 2) * aspect, (camera.ortho / 2) * aspect,
        -camera.ortho / 2, camera.ortho / 2,
        camera.near, camera.far,
      )
    : mat4Perspective(2 * Math.atan(tanV), aspect, camera.near, camera.far);
  const vp = mat4Mul(proj, view);

  const shadow = opts.reuse ? cachedShadow(scene, tri, 1024) : buildShadowMap(scene, tri, 1024);
  const tShadow = Date.now();
  const threads = decideThreads(opts.threads, W, H);

  const colorBuf = allocFloat(W * H * 3);
  const depthBuf = allocFloat(W * H);
  depthBuf.fill(Infinity);

  const job = {
    W, H,
    vp,
    camPos: camera.position,
    tri,
    mats: tri.mats,
    lights: scene.lights,
    env: cfg.env,
    ground: cfg.ground,
    fog: cfg.fog ?? 0,
    shadow: shadow
      ? { vp: shadow.vp, depth: share(shadow.depth), size: shadow.size }
      : null,
    camera: {
      fx: 0, fy: 0, fz: 0,
      rx: 0, ry: 0, rz: 0,
      ux: 0, uy: 0, uz: 0,
      tanH, tanV,
      ox: camera.position[0], oy: camera.position[1], oz: camera.position[2],
      ortho: camera.ortho ?? null,
    },
    colorBuf,
    depthBuf,
  };
  Object.assign(job.camera, cameraBasis(camera));

  if (threads > 1) {
    try {
      await renderInPool(job, threads);
    } catch (err) {
      // A worker failure must not lose the frame: render it here instead.
      if (process.env.LM_DEBUG) console.error(`worker pool failed, falling back: ${err.message}`);
      depthBuf.fill(Infinity);
      const prep = prepare(job);
      renderBand(job, prep, 0, H);
    }
  } else {
    const prep = prepare(job);
    renderBand(job, prep, 0, H);
  }

  const tRaster = Date.now();
  const rgba = new Uint8Array(width * height * 4);
  resolve(job.colorBuf, rgba, W, H, width, height, ss, exposure);
  const tResolve = Date.now();

  const stats = {
    ...tri.stats,
    width,
    height,
    supersamples: ss,
    threads,
    shadowMap: shadow ? shadow.size : 0,
    ms: Date.now() - t0,
    phases: {
      geometry: tGeo - t0,
      shadow: tShadow - tGeo,
      raster: tRaster - tShadow,
      resolve: tResolve - tRaster,
    },
  };
  return { rgba, width, height, stats };
}

export async function renderToFile(scene, file, opts = {}) {
  const { rgba, width, height, stats } = await renderScene(scene, opts);
  fs.writeFileSync(file, encodePNG(width, height, rgba));
  return stats;
}

function fovY(lens = 50, sensor = 36, aspect = 1) {
  const tanHalfSensor = sensor / 2 / lens;
  const tanHalfV = aspect >= 1 ? tanHalfSensor / aspect : tanHalfSensor;
  return 2 * Math.atan(tanHalfV);
}

function cameraBasis(camera) {
  const f = v3.norm(v3.sub(camera.lookAt, camera.position));
  let right = v3.norm(v3.cross(f, camera.up));
  if (v3.len2(right) < 1e-9) right = v3.norm(v3.cross(f, [0, 0, 1]));
  const up = v3.cross(right, f);
  return {
    fx: f[0], fy: f[1], fz: f[2],
    rx: right[0], ry: right[1], rz: right[2],
    ux: up[0], uy: up[1], uz: up[2],
  };
}

function decideThreads(requested, W, H) {
  if (!SAB) return 1;
  const env = Number(process.env.LM_THREADS ?? 0);
  // Worker isolates are expensive to start and, on a phone, often get a
  // smaller CPU share than the main thread. Parallel rendering is therefore
  // opt-in (`--threads N`, `--threads auto`, or LM_THREADS) rather than the
  // default; the single-threaded path is the reference.
  const want = requested === "auto"
    ? Math.min(8, os.cpus().length)
    : requested ?? (env > 0 ? env : 1);
  const cap = Math.min(16, Math.max(1, os.cpus().length));
  const n = Math.max(1, Math.min(cap, Number(want) | 0));
  // Worker startup costs more than it saves on small frames.
  if (W * H < 400_000) return 1;
  const maxBands = Math.max(1, Math.floor(H / 32));
  return Math.min(n, maxBands);
}

async function renderInPool(job, threads) {
  const H = job.H;
  // Several bands per worker: cheap to move, and it evens out frames where one
  // object occupies most of the screen.
  const bandRows = Math.max(8, Math.ceil(H / (threads * 4)));
  const bands = [];
  for (let y = 0; y < H; y += bandRows) bands.push([y, Math.min(H, y + bandRows)]);
  const pool = getPool(threads);
  await pool.render(job, bands);
}

// ---------- geometry ----------

// Turntables and animation call the renderer with the same scene object many
// times. Geometry and the shadow map do not depend on the camera, so they can
// be reused; pass { reuse: true } and keep the scene immutable between frames.
const triCache = new WeakMap();
const shadowCache = new WeakMap();

function cachedTriangles(scene) {
  let t = triCache.get(scene);
  if (!t) {
    t = buildTriangles(scene);
    triCache.set(scene, t);
  }
  return t;
}

function cachedShadow(scene, tri, size) {
  const hit = shadowCache.get(scene);
  if (hit && hit.size === size && hit.tri === tri) return hit.shadow;
  const shadow = buildShadowMap(scene, tri, size);
  shadowCache.set(scene, { tri, size, shadow });
  return shadow;
}

export function buildTriangles(scene) {
  const positions = [];
  const normals = [];
  const matIds = [];
  const mats = [];
  const matIndex = new Map();
  const matId = (name) => {
    if (!matIndex.has(name)) {
      matIndex.set(name, mats.length);
      mats.push(scene.materials.get(name) ?? scene.materials.get("default"));
    }
    return matIndex.get(name);
  };
  for (const obj of scene.objects) {
    const soup = obj.mesh.triangulate({ smooth: true });
    const objectMat = matId(obj.material);
    for (let i = 0; i < soup.triangleCount; i++) {
      const override = obj.mesh.fm[soup.triFace[i]];
      matIds.push(override ? matId(override) : objectMat);
    }
    positions.push(soup.positions);
    normals.push(soup.normals);
  }
  const total = positions.reduce((a, p) => a + p.length, 0);
  const pos = new Float32Array(total);
  const nrm = new Float32Array(total);
  let off = 0;
  for (let i = 0; i < positions.length; i++) {
    pos.set(positions[i], off);
    nrm.set(normals[i], off);
    off += positions[i].length;
  }
  return {
    pos,
    nrm,
    matIds: Int32Array.from(matIds),
    mats,
    count: matIds.length,
    stats: {
      triangles: matIds.length,
      materials: mats.length,
      objects: scene.objects.length,
    },
  };
}

// ---------- shadows ----------

export function buildShadowMap(scene, tri, size, opts = {}) {
  const light = scene.lights.find((l) => l.kind === "sun" && l.castShadow);
  if (!light) return null;
  const { min, max } = scene.bounds;
  const center = [0, 1, 2].map((i) => (min[i] + max[i]) / 2);
  const radius = Math.max(
    1e-3,
    0.5 * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
  );
  const L = v3.norm(v3.mul(light.direction, -1));
  const eye = v3.add(center, v3.mul(L, radius * 3));
  const view = mat4LookAt(eye, center, [0, 1, 0]);
  const proj = mat4Ortho(-radius * 1.9, radius * 1.9, -radius * 1.9, radius * 1.9, 0.01, radius * 9);
  const vp = mat4Mul(proj, view);
  const depth = new Float32Array(size * size).fill(Infinity);
  const pos = tri.pos;
  for (let t = 0; t < tri.count; t++) {
    const i9 = t * 9;
    // Cull triangles facing away from the light: they cannot occlude anything
    // closer than their own front face.
    const e1x = pos[i9 + 3] - pos[i9], e1y = pos[i9 + 4] - pos[i9 + 1], e1z = pos[i9 + 5] - pos[i9 + 2];
    const e2x = pos[i9 + 6] - pos[i9], e2y = pos[i9 + 7] - pos[i9 + 1], e2z = pos[i9 + 8] - pos[i9 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * L[0] + ny * L[1] + nz * L[2] <= 0) continue;

    const p = [];
    let ok = true;
    for (let k = 0; k < 3; k++) {
      const c = mat4Transform4(vp, pos[i9 + k * 3], pos[i9 + k * 3 + 1], pos[i9 + k * 3 + 2]);
      if (c[3] <= 1e-6) { ok = false; break; }
      p.push([(c[0] / c[3] * 0.5 + 0.5) * size, (0.5 - c[1] / c[3] * 0.5) * size, c[2] / c[3]]);
    }
    if (!ok) continue;
    const area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
    if (Math.abs(area) < 1e-9) continue;
    const minX = Math.max(0, Math.floor(Math.min(p[0][0], p[1][0], p[2][0])));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(p[0][0], p[1][0], p[2][0])));
    const minY = Math.max(0, Math.floor(Math.min(p[0][1], p[1][1], p[2][1])));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(p[0][1], p[1][1], p[2][1])));
    const inv = 1 / area;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const row = y * size;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((p[1][0] - px) * (p[2][1] - py) - (p[1][1] - py) * (p[2][0] - px)) * inv;
        if (w0 < 0) continue;
        const w1 = ((p[2][0] - px) * (p[0][1] - py) - (p[2][1] - py) * (p[0][0] - px)) * inv;
        if (w1 < 0) continue;
        const w2 = 1 - w0 - w1;
        if (w2 < 0) continue;
        const z = w0 * p[0][2] + w1 * p[1][2] + w2 * p[2][2];
        const idx = row + x;
        if (z < depth[idx]) depth[idx] = z;
      }
    }
  }
  return { depth, size, vp };
}

// ---------- buffers ----------

function allocFloat(n) {
  if (SAB) return new Float32Array(new SAB(n * 4));
  return new Float32Array(n);
}

function share(arr) {
  if (!SAB) return arr;
  const out = new Float32Array(new SAB(arr.byteLength));
  out.set(arr);
  return out;
}

// ---------- resolve ----------

function resolve(colorBuf, rgba, W, H, width, height, ss, exposure) {
  const inv = 1 / (ss * ss);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < ss; sy++) {
        const row = (y * ss + sy) * W;
        for (let sx = 0; sx < ss; sx++) {
          const k = (row + x * ss + sx) * 3;
          r += colorBuf[k];
          g += colorBuf[k + 1];
          b += colorBuf[k + 2];
        }
      }
      r *= inv; g *= inv; b *= inv;
      const o = (y * width + x) * 4;
      // Narkowicz ACES + sRGB, inlined: this loop runs three times per output
      // pixel, and a function call with a division or pow is measurable.
      let v = r * exposure;
      if (v < 0) v = 0;
      let t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
      rgba[o] = t >= 1 ? 255 : t <= 0 ? 0 : SRGB8[(t * 4096) | 0];
      v = g * exposure;
      if (v < 0) v = 0;
      t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
      rgba[o + 1] = t >= 1 ? 255 : t <= 0 ? 0 : SRGB8[(t * 4096) | 0];
      v = b * exposure;
      if (v < 0) v = 0;
      t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
      rgba[o + 2] = t >= 1 ? 255 : t <= 0 ? 0 : SRGB8[(t * 4096) | 0];
      rgba[o + 3] = 255;
    }
  }
}
