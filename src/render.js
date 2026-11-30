// The `fast` engine: a pure-JS z-buffer rasterizer with one shadow map,
// image-based ambient light, GGX specular, metal reflections and a ground
// plane. Seconds per frame at preview sizes, no GPU, no dependencies.

import fs from "node:fs";
import {
  mat4LookAt,
  mat4Mul,
  mat4Ortho,
  mat4Perspective,
  mat4Transform4,
  v3,
  clamp,
  smoothstep,
} from "./math.js";
import { tonemap } from "./color.js";
import { encodePNG } from "./png.js";

export function renderScene(scene, opts = {}) {
  const cfg = scene.render;
  const width = opts.width ?? cfg.size[0];
  const height = opts.height ?? cfg.size[1];
  const ss = Math.max(1, Math.min(4, opts.samples ?? cfg.samples));
  const W = width * ss;
  const H = height * ss;
  const exposure = opts.exposure ?? cfg.exposure;
  const camera = opts.camera ?? scene.cameras[0];
  if (!camera) throw new Error("no camera to render with");

  const t0 = Date.now();
  const tri = buildTriangles(scene);
  const view = mat4LookAt(camera.position, camera.lookAt, camera.up);
  const aspect = W / H;
  let proj;
  const tanHalfV = Math.tan(fovY(camera.lens, camera.sensor, aspect) / 2);
  if (camera.ortho) {
    const halfH = camera.ortho / 2;
    const halfW = halfH * aspect;
    proj = mat4Ortho(-halfW, halfW, -halfH, halfH, camera.near, camera.far);
  } else {
    proj = mat4Perspective(2 * Math.atan(tanHalfV), aspect, camera.near, camera.far);
  }
  const vp = mat4Mul(proj, view);

  const shadow = buildShadowMap(scene, tri, 1024);

  const colorBuf = new Float32Array(W * H * 3);
  const depthBuf = new Float32Array(W * H).fill(Infinity);
  const env = makeEnv(cfg.env);

  rasterize({
    tri, vp, W, H, colorBuf, depthBuf,
    scene, env, shadow,
    cameraPos: camera.position,
  });

  // Background: analytic ground plane and environment, with the same lights.
  const rays = makeRays(camera, W, H, tanHalfV, aspect);
  shadeBackground({
    W, H, colorBuf, depthBuf, rays, scene, env, shadow, cfg,
  });

  const rgba = new Uint8Array(width * height * 4);
  resolve(colorBuf, rgba, W, H, width, height, ss, exposure, cfg.tonemap);

  const stats = {
    ...tri.stats,
    width,
    height,
    supersamples: ss,
    shadowMap: shadow ? shadow.size : 0,
    ms: Date.now() - t0,
  };
  return { rgba, width, height, stats };
}

export function renderToFile(scene, file, opts = {}) {
  const { rgba, width, height, stats } = renderScene(scene, opts);
  fs.writeFileSync(file, encodePNG(width, height, rgba));
  return stats;
}

function fovY(lens = 50, sensor = 36, aspect = 1) {
  const tanHalfSensor = sensor / 2 / lens;
  const tanHalfV = aspect >= 1 ? tanHalfSensor / aspect : tanHalfSensor;
  return 2 * Math.atan(tanHalfV);
}

// ---------- geometry ----------

function buildTriangles(scene) {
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
      const fi = soup.triFace[i];
      const override = obj.mesh.fm[fi];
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

function buildShadowMap(scene, tri, size) {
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
    const p = [];
    let ok = true;
    for (let k = 0; k < 3; k++) {
      const x = pos[i9 + k * 3], y = pos[i9 + k * 3 + 1], z = pos[i9 + k * 3 + 2];
      const c = mat4Transform4(vp, x, y, z);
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
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const w0 = ((p[1][0] - px) * (p[2][1] - py) - (p[1][1] - py) * (p[2][0] - px)) * inv;
        const w1 = ((p[2][0] - px) * (p[0][1] - py) - (p[2][1] - py) * (p[0][0] - px)) * inv;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * p[0][2] + w1 * p[1][2] + w2 * p[2][2];
        const idx = y * size + x;
        if (z < depth[idx]) depth[idx] = z;
      }
    }
  }
  return { depth, size, vp, lightDir: L };
}

function shadowFactor(shadow, P, normal) {
  if (!shadow) return 1;
  const { depth, size, vp } = shadow;
  const c = mat4Transform4(vp, P[0] + normal[0] * 0.01, P[1] + normal[1] * 0.01, P[2] + normal[2] * 0.01);
  if (c[3] <= 1e-6) return 1;
  const u = c[0] / c[3] * 0.5 + 0.5;
  const v = 0.5 - c[1] / c[3] * 1.0 * 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return 1;
  const z = c[2] / c[3] - 0.0015;
  const px = u * size;
  const py = v * size;
  let lit = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = Math.min(size - 1, Math.max(0, Math.floor(px + dx)));
      const y = Math.min(size - 1, Math.max(0, Math.floor(py + dy)));
      if (z <= depth[y * size + x]) lit++;
    }
  }
  return lit / 9;
}

// ---------- environment ----------

function makeEnv(env) {
  const boxes = env.softboxes.map((b) => ({
    dir: v3.norm(b.dir),
    size: b.size,
    intensity: b.intensity,
    color: b.color,
  }));
  return function envColor(d) {
    const y = d[1];
    let r, g, bl;
    if (y >= 0) {
      const t = smoothstep(y);
      r = env.horizon[0] + (env.top[0] - env.horizon[0]) * t;
      g = env.horizon[1] + (env.top[1] - env.horizon[1]) * t;
      bl = env.horizon[2] + (env.top[2] - env.horizon[2]) * t;
    } else {
      const t = smoothstep(-y);
      r = env.horizon[0] + (env.bottom[0] - env.horizon[0]) * t;
      g = env.horizon[1] + (env.bottom[1] - env.horizon[1]) * t;
      bl = env.horizon[2] + (env.bottom[2] - env.horizon[2]) * t;
    }
    for (const b of boxes) {
      const d0 = v3.dot(d, b.dir);
      if (d0 <= 0) continue;
      const ang = Math.acos(Math.min(1, d0));
      const falloff = Math.exp(-(ang * ang) / (2 * b.size * b.size));
      if (falloff < 0.002) continue;
      r += b.color[0] * b.intensity * falloff;
      g += b.color[1] * b.intensity * falloff;
      bl += b.color[2] * b.intensity * falloff;
    }
    return [r * env.strength, g * env.strength, bl * env.strength];
  };
}

// ---------- shading ----------

function shadeSurface(mat, P, N, V, scene, env, shadow) {
  let nx = N[0], ny = N[1], nz = N[2];
  const nv = nx * V[0] + ny * V[1] + nz * V[2];
  if (nv < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const NdotV = Math.max(1e-4, nx * V[0] + ny * V[1] + nz * V[2]);

  const metal = mat.metallic;
  const rough = Math.max(0.02, mat.roughness);
  const F0 = [
    0.04 + (mat.base[0] - 0.04) * metal,
    0.04 + (mat.base[1] - 0.04) * metal,
    0.04 + (mat.base[2] - 0.04) * metal,
  ];
  const diffuse = [mat.base[0] * (1 - metal), mat.base[1] * (1 - metal), mat.base[2] * (1 - metal)];

  let r = 0, g = 0, b = 0;

  // Ambient: hemisphere environment as a cheap IBL.
  const amb = env([nx, ny, nz]);
  r += diffuse[0] * amb[0] * 0.85 + F0[0] * 0.06 * amb[0];
  g += diffuse[1] * amb[1] * 0.85 + F0[1] * 0.06 * amb[1];
  b += diffuse[2] * amb[2] * 0.85 + F0[2] * 0.06 * amb[2];

  // Sun lights.
  for (const light of scene.lights) {
    if (light.kind !== "sun") continue;
    const L = v3.norm(v3.mul(light.direction, -1));
    const NdotL = nx * L[0] + ny * L[1] + nz * L[2];
    if (NdotL <= 0) continue;
    const vis = light.castShadow ? shadowFactor(shadow, P, [nx, ny, nz]) : 1;
    if (vis <= 0) continue;
    const H = v3.norm([L[0] + V[0], L[1] + V[1], L[2] + V[2]]);
    const NdotH = Math.max(0, nx * H[0] + ny * H[1] + nz * H[2]);
    const VdotH = Math.max(0, V[0] * H[0] + V[1] * H[1] + V[2] * H[2]);
    const [Dr, Dg, Db] = ggx(F0, rough, NdotH, NdotL, NdotV, VdotH);
    const k = NdotL * light.intensity * vis;
    r += (diffuse[0] + Dr) * light.color[0] * k;
    g += (diffuse[1] + Dg) * light.color[1] * k;
    b += (diffuse[2] + Db) * light.color[2] * k;
  }

  // Point lights.
  for (const light of scene.lights) {
    if (light.kind === "sun") continue;
    const d = v3.sub(light.position, P);
    const dist2 = Math.max(0.05, v3.len2(d));
    const L = v3.mul(d, 1 / Math.sqrt(dist2));
    const NdotL = nx * L[0] + ny * L[1] + nz * L[2];
    if (NdotL <= 0) continue;
    const atten = light.intensity / (dist2 * 4);
    const H = v3.norm([L[0] + V[0], L[1] + V[1], L[2] + V[2]]);
    const NdotH = Math.max(0, nx * H[0] + ny * H[1] + nz * H[2]);
    const VdotH = Math.max(0, V[0] * H[0] + V[1] * H[1] + V[2] * H[2]);
    const [Dr, Dg, Db] = ggx(F0, rough, NdotH, NdotL, NdotV, VdotH);
    const k = NdotL * atten;
    r += (diffuse[0] + Dr) * light.color[0] * k;
    g += (diffuse[1] + Dg) * light.color[1] * k;
    b += (diffuse[2] + Db) * light.color[2] * k;
  }

  // Environment reflection (what sells metal).
  const R = [
    2 * NdotV * nx - V[0],
    2 * NdotV * ny - V[1],
    2 * NdotV * nz - V[2],
  ];
  const refl = env(R);
  const fres = 0.04 + 0.96 * Math.pow(1 - NdotV, 5);
  const gloss = 1 - rough;
  const specGain = (metal ? 1 : 0.35) * (0.25 + 0.75 * gloss) * fres;
  r += refl[0] * specGain * (metal ? mat.base[0] * 0.9 + 0.1 : 1);
  g += refl[1] * specGain * (metal ? mat.base[1] * 0.9 + 0.1 : 1);
  b += refl[2] * specGain * (metal ? mat.base[2] * 0.9 + 0.1 : 1);

  // Coat: an extra sharp reflection layer.
  if (mat.coat > 0) {
    const c = mat.coat * 0.5 * Math.pow(1 - NdotV, 3) + mat.coat * 0.08;
    r += refl[0] * c;
    g += refl[1] * c;
    b += refl[2] * c;
  }

  // Emission.
  r += mat.emission[0] * mat.emissionStrength;
  g += mat.emission[1] * mat.emissionStrength;
  b += mat.emission[2] * mat.emissionStrength;

  return [r, g, b];
}

// GGX specular (D*G*F / (4 NdotL NdotV)), returned per channel.
function ggx(F0, rough, NdotH, NdotL, NdotV, VdotH) {
  const a = rough * rough;
  const a2 = a * a;
  const d = NdotH * NdotH * (a2 - 1) + 1;
  const D = a2 / (Math.PI * d * d + 1e-7);
  const k = (rough + 1) ** 2 / 8;
  const G = (NdotL / (NdotL * (1 - k) + k)) * (NdotV / (NdotV * (1 - k) + k));
  const Fc = Math.pow(1 - Math.min(1, VdotH), 5);
  const denom = 4 * NdotL * NdotV + 1e-5;
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = ((D * G) / denom) * (F0[i] + (1 - F0[i]) * Fc);
  return out;
}

// ---------- rasterizer ----------

function rasterize({ tri, vp, W, H, colorBuf, depthBuf, scene, env, shadow, cameraPos }) {
  const { pos, nrm, matIds, mats, count } = tri;
  for (let t = 0; t < count; t++) {
    const i9 = t * 9;
    const clip = new Float64Array(12);
    let ok = true;
    for (let k = 0; k < 3; k++) {
      const x = pos[i9 + k * 3], y = pos[i9 + k * 3 + 1], z = pos[i9 + k * 3 + 2];
      const c = mat4Transform4(vp, x, y, z);
      if (c[3] <= 1e-5) { ok = false; break; }
      clip[k * 4] = (c[0] / c[3] * 0.5 + 0.5) * W;
      clip[k * 4 + 1] = (0.5 - c[1] / c[3] * 0.5) * H;
      clip[k * 4 + 2] = c[2] / c[3];
      clip[k * 4 + 3] = c[3];
    }
    if (!ok) continue;
    const x0 = clip[0], y0 = clip[1], x1 = clip[4], y1 = clip[5], x2 = clip[8], y2 = clip[9];
    let area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (area === 0) continue;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minX > maxX || minY > maxY) continue;

    const iw0 = 1 / clip[3], iw1 = 1 / clip[7], iw2 = 1 / clip[11];
    const z0 = clip[2], z1 = clip[6], z2 = clip[10];
    const mat = mats[matIds[t]];
    const invArea = 1 / area;

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const b0 = ((x1 - cx) * (y2 - cy) - (y1 - cy) * (x2 - cx)) * invArea;
        const b1 = ((x2 - cx) * (y0 - cy) - (y2 - cy) * (x0 - cx)) * invArea;
        const b2 = 1 - b0 - b1;
        if (b0 < 0 || b1 < 0 || b2 < 0) continue;
        const z = b0 * z0 + b1 * z1 + b2 * z2;
        const idx = py * W + px;
        if (z >= depthBuf[idx]) continue;
        depthBuf[idx] = z;

        const wsum = b0 * iw0 + b1 * iw1 + b2 * iw2;
        const w0 = (b0 * iw0) / wsum, w1 = (b1 * iw1) / wsum, w2 = (b2 * iw2) / wsum;
        const j = i9;
        const wx = w0 * pos[j] + w1 * pos[j + 3] + w2 * pos[j + 6];
        const wy = w0 * pos[j + 1] + w1 * pos[j + 4] + w2 * pos[j + 7];
        const wz = w0 * pos[j + 2] + w1 * pos[j + 5] + w2 * pos[j + 8];
        let nx = w0 * nrm[j] + w1 * nrm[j + 3] + w2 * nrm[j + 6];
        let ny = w0 * nrm[j + 1] + w1 * nrm[j + 4] + w2 * nrm[j + 7];
        let nz = w0 * nrm[j + 2] + w1 * nrm[j + 5] + w2 * nrm[j + 8];
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const V = [cameraPos[0] - wx, cameraPos[1] - wy, cameraPos[2] - wz];
        const vl = Math.hypot(V[0], V[1], V[2]) || 1;
        V[0] /= vl; V[1] /= vl; V[2] /= vl;
        const c = shadeSurface(mat, [wx, wy, wz], [nx, ny, nz], V, scene, env, shadow);
        const k = idx * 3;
        colorBuf[k] = c[0];
        colorBuf[k + 1] = c[1];
        colorBuf[k + 2] = c[2];
      }
    }
  }
}

// ---------- background ----------

function makeRays(camera, W, H, tanHalfV, aspect) {
  const f = v3.norm(v3.sub(camera.lookAt, camera.position));
  let right = v3.norm(v3.cross(f, camera.up));
  if (v3.len2(right) < 1e-9) right = v3.norm(v3.cross(f, [0, 0, 1]));
  const up = v3.cross(right, f);
  const tanHalfH = tanHalfV * aspect;
  return { f, right, up, tanHalfH, tanHalfV, origin: camera.position, ortho: camera.ortho };
}

function rayDir(rays, px, py, W, H) {
  const x = (2 * (px + 0.5)) / W - 1;
  const y = 1 - (2 * (py + 0.5)) / H;
  if (rays.ortho) {
    const halfH = rays.ortho / 2;
    const halfW = halfH * (W / H);
    const o = [
      rays.origin[0] + rays.right[0] * x * halfW + rays.up[0] * y * halfH,
      rays.origin[1] + rays.right[1] * x * halfW + rays.up[1] * y * halfH,
      rays.origin[2] + rays.right[2] * x * halfW + rays.up[2] * y * halfH,
    ];
    return { o, d: rays.f };
  }
  const d = v3.norm([
    rays.f[0] + rays.right[0] * x * rays.tanHalfH + rays.up[0] * y * rays.tanHalfV,
    rays.f[1] + rays.right[1] * x * rays.tanHalfH + rays.up[1] * y * rays.tanHalfV,
    rays.f[2] + rays.right[2] * x * rays.tanHalfH + rays.up[2] * y * rays.tanHalfV,
  ]);
  return { o: rays.origin, d };
}

function shadeBackground({ W, H, colorBuf, depthBuf, rays, scene, env, shadow, cfg }) {
  const ground = cfg.ground;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const idx = py * W + px;
      if (depthBuf[idx] !== Infinity) continue;
      const { o, d } = rayDir(rays, px, py, W, H);
      let c;
      if (ground && d[1] < -1e-4) {
        const t = -o[1] / d[1];
        if (t > 0 && t < 1e7) {
          const P = [o[0] + d[0] * t, 0, o[2] + d[2] * t];
          const N = [0, 1, 0];
          const V = v3.mul(d, -1);
          const mat = {
            base: ground.color,
            metallic: ground.metallic,
            roughness: ground.roughness,
            emission: [0, 0, 0],
            emissionStrength: 0,
            coat: 0,
          };
          c = shadeSurface(mat, P, N, V, scene, env, shadow);
          if (cfg.fog > 0) {
            const fog = 1 - Math.exp(-t * cfg.fog);
            const bg = env(d);
            c = [c[0] * (1 - fog) + bg[0] * fog, c[1] * (1 - fog) + bg[1] * fog, c[2] * (1 - fog) + bg[2] * fog];
          }
        }
      }
      if (!c) c = env(d);
      const k = idx * 3;
      colorBuf[k] = c[0];
      colorBuf[k + 1] = c[1];
      colorBuf[k + 2] = c[2];
    }
  }
}

// ---------- resolve ----------

function resolve(colorBuf, rgba, W, H, width, height, ss, exposure, tonemapMode) {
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
      rgba[o] = Math.round(tonemap(r, exposure) * 255);
      rgba[o + 1] = Math.round(tonemap(g, exposure) * 255);
      rgba[o + 2] = Math.round(tonemap(b, exposure) * 255);
      rgba[o + 3] = 255;
    }
  }
}
