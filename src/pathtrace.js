// The `path` engine: a CPU path tracer over the same triangle soup as the
// rasterizer. It is deliberately modest — Lambert + GGX, sun/point next-event
// estimation, environment lighting, cosine/GGX importance sampling with a
// one-sample lobe mixture, Russian roulette and an edge-aware denoise. On a
// phone it is a preview renderer, not a final-frame one: 320–480 px is where
// it is comfortable.
//
// Memory is bounded by typed arrays: BVH + color + a first-hit G-buffer.

import { buildTriangles } from "./geometry.js";
import { buildBVH, intersect, occluded } from "./bvh.js";
import { makeEnv, makeTexture } from "./raster.js";
import { SRGB8 } from "./color.js";

const PI = Math.PI;
const TAU = Math.PI * 2;
const HIT = new Float64Array(4);
const ENV = new Float64Array(3);
const FIRST = new Float64Array(4);
const COLOR = new Float64Array(3);
const SUNS = [];

export function renderPath(scene, opts = {}) {
  const cfg = scene.render;
  const width = Math.max(8, opts.width ?? cfg.size[0]);
  const height = Math.max(8, opts.height ?? cfg.size[1]);
  const spp = Math.max(1, Math.min(4096, opts.spp ?? cfg.spp ?? 24));
  const maxBounces = Math.max(1, Math.min(32, opts.bounces ?? cfg.bounces ?? 5));
  const neeBounces = Math.max(0, Math.min(maxBounces, opts.neeBounces ?? cfg.neeBounces ?? 2));
  const exposure = opts.exposure ?? cfg.exposure;
  const camera = opts.camera ?? scene.cameras[0];
  if (!camera) throw new Error("no camera to render with");
  const seed = (opts.seed ?? cfg.seed ?? 1) >>> 0;

  const t0 = Date.now();
  const tri = opts.reuse && opts.triangles ? opts.triangles : buildTriangles(scene);
  const tGeo = Date.now();
  const bvh = buildBVH(tri);
  const tBvh = Date.now();

  const envAt = makeEnv(cfg.env);
  const mats = tri.mats.map(preparePathMaterial);
  const ground = cfg.ground
    ? preparePathMaterial({
        base: cfg.ground.color,
        metallic: cfg.ground.metallic,
        roughness: cfg.ground.roughness,
        texture: cfg.ground.texture,
      })
    : null;

  SUNS.length = 0;
  const points = [];
  for (const l of scene.lights) {
    if (l.kind === "sun") {
      const dx = -l.direction[0], dy = -l.direction[1], dz = -l.direction[2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      SUNS.push({
        lx: dx / len, ly: dy / len, lz: dz / len,
        r: l.color[0] * l.intensity,
        g: l.color[1] * l.intensity,
        b: l.color[2] * l.intensity,
        shadow: !!l.castShadow,
      });
    } else {
      points.push({
        x: l.position[0], y: l.position[1], z: l.position[2],
        r: l.color[0] * l.intensity,
        g: l.color[1] * l.intensity,
        b: l.color[2] * l.intensity,
      });
    }
  }

  const basis = cameraBasis(camera);
  const aspect = width / height;
  const tanHalfSensor = camera.sensor / 2 / camera.lens;
  const tanV = aspect >= 1 ? tanHalfSensor / aspect : tanHalfSensor;
  const tanH = tanV * aspect;

  const color = new Float32Array(width * height * 3);
  const depth = new Float32Array(width * height).fill(Infinity);
  const nrm = new Float32Array(width * height * 3);

  const ctx = { tri, bvh, mats, ground, maxBounces, neeBounces, envAt, points };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      const rand = mulberry32((seed ^ Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca6b)) >>> 0);
      for (let s = 0; s < spp; s++) {
        const jx = ((x + rand()) / width) * 2 - 1;
        const jy = 1 - ((y + rand()) / height) * 2;
        let dx = basis.fx + basis.rx * jx * tanH + basis.ux * jy * tanV;
        let dy = basis.fy + basis.ry * jx * tanH + basis.uy * jy * tanV;
        let dz = basis.fz + basis.rz * jx * tanH + basis.uz * jy * tanV;
        const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
        dx *= inv; dy *= inv; dz *= inv;
        FIRST[0] = Infinity;
        trace(ctx, camera.position[0], camera.position[1], camera.position[2], dx, dy, dz, rand, COLOR);
        r += COLOR[0]; g += COLOR[1]; b += COLOR[2];
      }
      const o = (y * width + x) * 3;
      color[o] = r / spp;
      color[o + 1] = g / spp;
      color[o + 2] = b / spp;
      const p = y * width + x;
      depth[p] = FIRST[0];
      nrm[p * 3] = FIRST[1]; nrm[p * 3 + 1] = FIRST[2]; nrm[p * 3 + 2] = FIRST[3];
    }
  }
  const tTrace = Date.now();

  if (opts.denoise !== false && cfg.denoise !== false) {
    denoise(color, depth, nrm, width, height);
  }
  const tDenoise = Date.now();

  const rgba = new Uint8Array(width * height * 4);
  resolve(color, rgba, width, height, exposure);
  const tResolve = Date.now();

  return {
    rgba,
    width,
    height,
    stats: {
      ...tri.stats,
      width,
      height,
      spp,
      bounces: maxBounces,
      samples: spp,
      engine: "path",
      threads: 1,
      ms: Date.now() - t0,
      bvh: { nodes: bvh.nodes, depth: bvh.maxDepth },
      phases: {
        geometry: tGeo - t0,
        bvh: tBvh - tGeo,
        trace: tTrace - tBvh,
        denoise: tDenoise - tTrace,
        resolve: tResolve - tDenoise,
      },
    },
  };
}

// ---------- materials ----------

function preparePathMaterial(m) {
  const metal = Math.max(0, Math.min(1, m.metallic ?? 0));
  const rough = Math.max(0.02, Math.min(1, m.roughness ?? 0.5));
  const alpha = rough * rough;
  const base = m.base ?? [0.5, 0.5, 0.5];
  const em = m.emission ?? [0, 0, 0];
  const es = m.emissionStrength ?? 0;
  return {
    base,
    metal,
    rough,
    alpha,
    a2: alpha * alpha,
    f0r: 0.04 + (base[0] - 0.04) * metal,
    f0g: 0.04 + (base[1] - 0.04) * metal,
    f0b: 0.04 + (base[2] - 0.04) * metal,
    dr: base[0] * (1 - metal),
    dg: base[1] * (1 - metal),
    db: base[2] * (1 - metal),
    er: em[0] * es,
    eg: em[1] * es,
    eb: em[2] * es,
    tex: m.texture ? makeTexture(m.texture) : null,
    texColor: m.texture?.color ?? [0, 0, 0],
    texAmount: m.texture?.amount ?? 1,
    specProb: Math.max(0.05, Math.min(0.92, 0.08 + 0.84 * metal + (1 - rough) * 0.25)),
  };
}

// Per-hit material terms, mixing a procedural texture into the base colour.
// Writes [dr,dg,db,f0r,f0g,f0b] into `out` and returns the material.
function materialTerms(mat, px, py, pz, out) {
  let dr = mat.dr, dg = mat.dg, db = mat.db;
  let f0r = mat.f0r, f0g = mat.f0g, f0b = mat.f0b;
  if (mat.tex) {
    const t = mat.tex(px, py, pz) * mat.texAmount;
    if (t > 0) {
      const br = mat.base[0] + (mat.texColor[0] - mat.base[0]) * t;
      const bg = mat.base[1] + (mat.texColor[1] - mat.base[1]) * t;
      const bb = mat.base[2] + (mat.texColor[2] - mat.base[2]) * t;
      const metal = mat.metal;
      dr = br * (1 - metal); dg = bg * (1 - metal); db = bb * (1 - metal);
      f0r = 0.04 + (br - 0.04) * metal;
      f0g = 0.04 + (bg - 0.04) * metal;
      f0b = 0.04 + (bb - 0.04) * metal;
    }
  }
  out[0] = dr; out[1] = dg; out[2] = db;
  out[3] = f0r; out[4] = f0g; out[5] = f0b;
  return mat;
}

const TERMS = new Float64Array(6);

// ---------- tracing ----------

// One camera path. Writes linear radiance into COLOR.
function trace(ctx, ox, oy, oz, dx, dy, dz, rand, out) {
  const bvh = ctx.bvh;
  const tri = ctx.tri;
  let tr = 1, tg = 1, tb = 1;
  let r = 0, g = 0, b = 0;
  let bounces = 0;
  let firstHit = true;

  while (bounces < ctx.maxBounces) {
    // --- find the surface ---
    let tHit, slot = -1, uu = 0, vv = 0, groundHit = false;
    if (intersect(bvh, ox, oy, oz, dx, dy, dz, 1e30, HIT)) {
      tHit = HIT[0]; slot = HIT[1]; uu = HIT[2]; vv = HIT[3];
    } else if (ctx.ground && dy < -1e-4) {
      const gt = -oy / dy;
      if (gt > 1e-4) {
        tHit = gt;
        groundHit = true;
      } else break;
    } else {
      ctx.envAt(dx, dy, dz, ENV);
      r += tr * ENV[0];
      g += tg * ENV[1];
      b += tb * ENV[2];
      break;
    }

    const px = ox + dx * tHit, py = oy + dy * tHit, pz = oz + dz * tHit;

    // --- normal and material ---
    let nx, ny, nz;
    let mat;
    if (groundHit) {
      nx = 0; ny = 1; nz = 0;
      mat = ctx.ground;
    } else {
      const orig = bvh.order[slot];
      const n9 = orig * 9;
      const w = 1 - uu - vv;
      let ax = tri.nrm[n9], ay = tri.nrm[n9 + 1], az = tri.nrm[n9 + 2];
      let bx = tri.nrm[n9 + 3], by = tri.nrm[n9 + 4], bz = tri.nrm[n9 + 5];
      let cx2 = tri.nrm[n9 + 6], cy2 = tri.nrm[n9 + 7], cz2 = tri.nrm[n9 + 8];
      nx = ax * w + bx * uu + cx2 * vv;
      ny = ay * w + by * uu + cy2 * vv;
      nz = az * w + bz * uu + cz2 * vv;
      const nl = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      nx *= nl; ny *= nl; nz *= nl;
      mat = ctx.mats[tri.matIds[orig]];
    }

    // Face the ray.
    const vx = -dx, vy = -dy, vz = -dz;
    if (nx * vx + ny * vy + nz * vz < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }
    const NdotV = Math.max(1e-4, nx * vx + ny * vy + nz * vz);

    if (firstHit) {
      FIRST[0] = tHit;
      FIRST[1] = nx; FIRST[2] = ny; FIRST[3] = nz;
      firstHit = false;
    }

    materialTerms(mat, px, py, pz, TERMS);
    const dr = TERMS[0], dg = TERMS[1], db = TERMS[2];
    const f0r = TERMS[3], f0g = TERMS[4], f0b = TERMS[5];

    // Emitted light.
    if (mat.er > 0 || mat.eg > 0 || mat.eb > 0) {
      r += tr * mat.er;
      g += tg * mat.eg;
      b += tb * mat.eb;
    }

    // Offset along the shading normal to avoid self-shadow acne.
    const eps = 0.02;
    const sx = px + nx * eps, sy = py + ny * eps, sz = pz + nz * eps;

    const a2 = mat.a2;
    const kk = ((mat.alpha + 1) * (mat.alpha + 1)) / 8;
    const gvDen = NdotV * (1 - kk) + kk;

    // --- next-event estimation: the sun ---
    const nee = bounces <= ctx.neeBounces;
    for (let i = 0; nee && i < SUNS.length; i++) {
      const s = SUNS[i];
      const NL = nx * s.lx + ny * s.ly + nz * s.lz;
      if (NL <= 0) continue;
      if (s.shadow && occluded(bvh, sx, sy, sz, s.lx, s.ly, s.lz, 1e30)) continue;
      let hx = s.lx + vx, hy = s.ly + vy, hz = s.lz + vz;
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
      hx /= hl; hy /= hl; hz /= hl;
      const NH = nx * hx + ny * hy + nz * hz;
      const VH = Math.max(0, vx * hx + vy * hy + vz * hz);
      const dd = NH * NH * (a2 - 1) + 1;
      const D = a2 / (PI * dd * dd + 1e-9);
      const spec = D / (4 * gvDen * (NL * (1 - kk) + kk));
      const fc = pow5(1 - VH);
      const diff = 1 / PI;
      const f = (dr * diff + spec * (f0r + (1 - f0r) * fc)) * NL;
      const fg = (dg * diff + spec * (f0g + (1 - f0g) * fc)) * NL;
      const fb = (db * diff + spec * (f0b + (1 - f0b) * fc)) * NL;
      r += tr * f * s.r;
      g += tg * fg * s.g;
      b += tb * fb * s.b;
    }

    // --- next-event estimation: point lights ---
    for (let i = 0; nee && i < ctx.points.length; i++) {
      const p = ctx.points[i];
      let lx = p.x - sx, ly = p.y - sy, lz = p.z - sz;
      const d2 = lx * lx + ly * ly + lz * lz;
      const dist = Math.sqrt(d2);
      if (dist < 1e-3) continue;
      lx /= dist; ly /= dist; lz /= dist;
      const NL = nx * lx + ny * ly + nz * lz;
      if (NL <= 0) continue;
      if (occluded(bvh, sx, sy, sz, lx, ly, lz, dist - 0.05)) continue;
      const atten = (d2 > 0.05 ? 0.25 / d2 : 5);
      let hx = lx + vx, hy = ly + vy, hz = lz + vz;
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
      hx /= hl; hy /= hl; hz /= hl;
      const NH = nx * hx + ny * hy + nz * hz;
      const VH = Math.max(0, vx * hx + vy * hy + vz * hz);
      const dd = NH * NH * (a2 - 1) + 1;
      const D = a2 / (PI * dd * dd + 1e-9);
      const spec = D / (4 * gvDen * (NL * (1 - kk) + kk));
      const fc = pow5(1 - VH);
      const diff = 1 / PI;
      r += tr * (dr * diff + spec * (f0r + (1 - f0r) * fc)) * NL * atten * p.r;
      g += tg * (dg * diff + spec * (f0g + (1 - f0g) * fc)) * NL * atten * p.g;
      b += tb * (db * diff + spec * (f0b + (1 - f0b) * fc)) * NL * atten * p.b;
    }

    // --- sample a new direction from the mixed diffuse/specular lobe ---
    let wx, wy, wz, pdf, isSpec;
    if (rand() < mat.specProb) {
      isSpec = true;
      // Sample the GGX half-vector.
      const u1 = rand(), u2 = rand();
      const phi = TAU * u1;
      let ct = Math.sqrt((1 - u2) / (1 + (a2 - 1) * u2));
      const st = Math.sqrt(Math.max(0, 1 - ct * ct));
      // Orthonormal basis around N.
      let tx, ty, tz;
      if (Math.abs(nz) < 0.999) {
        const il = 1 / Math.sqrt(nx * nx + ny * ny);
        tx = -ny * il; ty = nx * il; tz = 0;
      } else {
        tx = 1; ty = 0; tz = 0;
      }
      const bx2 = ny * tz - nz * ty;
      const by2 = nz * tx - nx * tz;
      const bz2 = nx * ty - ny * tx;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      let hx = tx * (st * cp) + bx2 * (st * sp) + nx * ct;
      let hy = ty * (st * cp) + by2 * (st * sp) + ny * ct;
      let hz = tz * (st * cp) + bz2 * (st * sp) + nz * ct;
      const hl = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
      hx *= hl; hy *= hl; hz *= hl;
      const VH = vx * hx + vy * hy + vz * hz;
      if (VH <= 0) break;
      wx = 2 * VH * hx - vx;
      wy = 2 * VH * hy - vy;
      wz = 2 * VH * hz - vz;
      const NL = nx * wx + ny * wy + nz * wz;
      if (NL <= 0) break;
      const NH = Math.max(1e-4, hx * nx + hy * ny + hz * nz);
      const dd = NH * NH * (a2 - 1) + 1;
      const D = a2 / (PI * dd * dd + 1e-9);
      const pdfH = D * NH;
      pdf = (mat.specProb * pdfH) / (4 * VH);
    } else {
      isSpec = false;
      const u1 = rand(), u2 = rand();
      const rr = Math.sqrt(u1);
      const phi = TAU * u2;
      let tx, ty, tz;
      if (Math.abs(nz) < 0.999) {
        const il = 1 / Math.sqrt(nx * nx + ny * ny);
        tx = -ny * il; ty = nx * il; tz = 0;
      } else {
        tx = 1; ty = 0; tz = 0;
      }
      const bx2 = ny * tz - nz * ty;
      const by2 = nz * tx - nx * tz;
      const bz2 = nx * ty - ny * tx;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      const lx = rr * cp, ly = rr * sp, lz = Math.sqrt(Math.max(0, 1 - u1));
      wx = tx * lx + bx2 * ly + nx * lz;
      wy = ty * lx + by2 * ly + ny * lz;
      wz = tz * lx + bz2 * ly + nz * lz;
      const NL = nx * wx + ny * wy + nz * wz;
      if (NL <= 0) break;
      pdf = (1 - mat.specProb) * (NL / PI);
    }

    // Evaluate the full BRDF for the sampled direction.
    const NL = nx * wx + ny * wy + nz * wz;
    if (NL <= 0 || pdf <= 0) break;
    let hx = wx + vx, hy = wy + vy, hz = wz + vz;
    const hl = 1 / (Math.sqrt(hx * hx + hy * hy + hz * hz) || 1);
    hx *= hl; hy *= hl; hz *= hl;
    const NH = Math.max(1e-4, nx * hx + ny * hy + nz * hz);
    const VH = Math.max(0, vx * hx + vy * hy + vz * hz);
    const dd = NH * NH * (a2 - 1) + 1;
    const D = a2 / (PI * dd * dd + 1e-9);
    const gv2 = NdotV * (1 - kk) + kk;
    const gl2 = NL * (1 - kk) + kk;
    const specScale = (D * NL) / (4 * gv2 * gl2);
    const fc = pow5(1 - VH);
    const specR = specScale * (f0r + (1 - f0r) * fc);
    const specG = specScale * (f0g + (1 - f0g) * fc);
    const specB = specScale * (f0b + (1 - f0b) * fc);
    const diffW = NL / PI;
    const wr = (dr * diffW + specR) / pdf;
    const wg = (dg * diffW + specG) / pdf;
    const wb = (db * diffW + specB) / pdf;

    tr *= wr; tg *= wg; tb *= wb;

    // Firefly guard.
    if (tr > 32) tr = 32;
    if (tg > 32) tg = 32;
    if (tb > 32) tb = 32;

    ox = px + nx * eps; oy = py + ny * eps; oz = pz + nz * eps;
    dx = wx; dy = wy; dz = wz;
    bounces++;

    // Russian roulette after a few bounces.
    if (bounces >= 3) {
      const p = Math.min(0.92, Math.max(tr, Math.max(tg, tb)));
      if (rand() > p) break;
      const invp = 1 / p;
      tr *= invp; tg *= invp; tb *= invp;
    }
  }

  out[0] = r;
  out[1] = g;
  out[2] = b;
}

function pow5(x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const x2 = x * x;
  return x2 * x2 * x;
}

// ---------- camera ----------

function cameraBasis(camera) {
  const f = norm(sub(camera.lookAt, camera.position));
  let right = cross(f, camera.up);
  if (len2(right) < 1e-9) right = norm(cross(f, [0, 0, 1]));
  else right = norm(right);
  const up = cross(right, f);
  return {
    fx: f[0], fy: f[1], fz: f[2],
    rx: right[0], ry: right[1], rz: right[2],
    ux: up[0], uy: up[1], uz: up[2],
  };
}

const norm = (v) => {
  const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len2 = (v) => v[0] * v[0] + v[1] * v[1] + v[2] * v[2];

// ---------- denoise ----------

// Edge-aware 3x3 filter on the first-hit G-buffer. Cheap, and it turns a
// 24-spp frame from "obviously noisy" into "preview".
function denoise(color, depth, nrm, w, h) {
  const src = color.slice();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const d0 = depth[p];
      const o0 = p * 3;
      const c0r = src[o0], c0g = src[o0 + 1], c0b = src[o0 + 2];
      if (!(d0 < Infinity)) continue;
      const n0x = nrm[o0], n0y = nrm[o0 + 1], n0z = nrm[o0 + 2];
      let sr = c0r * 2, sg = c0g * 2, sb = c0b * 2, sw = 2;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < h - 1 ? y + 1 : h - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < w - 1 ? x + 1 : w - 1;
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          if (xx === x && yy === y) continue;
          const q = yy * w + xx;
          const d1 = depth[q];
          if (!(d1 < Infinity)) continue;
          // Depth and normal similarity.
          const rel = Math.abs(d1 - d0) / (d0 + 1e-3);
          if (rel > 0.03) continue;
          const q3 = q * 3;
          const ndot = n0x * nrm[q3] + n0y * nrm[q3 + 1] + n0z * nrm[q3 + 2];
          if (ndot < 0.9) continue;
          const wgt = 1 / ((xx - x) * (xx - x) + (yy - y) * (yy - y) + 1);
          sr += src[q3] * wgt;
          sg += src[q3 + 1] * wgt;
          sb += src[q3 + 2] * wgt;
          sw += wgt;
        }
      }
      const o = p * 3;
      color[o] = sr / sw;
      color[o + 1] = sg / sw;
      color[o + 2] = sb / sw;
    }
  }
}

// ---------- output ----------

function resolve(color, rgba, width, height, exposure) {
  for (let p = 0; p < width * height; p++) {
    const i = p * 3;
    const o = p * 4;
    let v = color[i] * exposure;
    if (!(v >= 0)) v = 0;
    let t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    rgba[o] = t >= 1 ? 255 : t <= 0 ? 0 : SRGB8[(t * 4096) | 0];
    v = color[i + 1] * exposure;
    if (!(v >= 0)) v = 0;
    t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    rgba[o + 1] = t >= 1 ? 255 : t <= 0 ? 0 : SRGB8[(t * 4096) | 0];
    v = color[i + 2] * exposure;
    if (!(v >= 0)) v = 0;
    t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    rgba[o + 2] = t >= 1 ? 255 : t <= 0 ? 0 : SRGB8[(t * 4096) | 0];
    rgba[o + 3] = 255;
  }
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
