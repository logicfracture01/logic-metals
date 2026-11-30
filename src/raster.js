// Hot rendering core, shared by the single-threaded path and worker threads.
// Everything here is allocation-free per pixel: shading writes into `out`.
//
// A "job" is plain, serialisable data (typed arrays may be SharedArrayBuffer
// backed) so the same code runs in a worker without importing scene.js.

// ---------- environment ----------

// Softboxes are evaluated through a small dot-product LUT. The old code ran
// acos() + exp() per box per pixel, which was more than a third of the whole
// render. The LUT is built once per render and linearly interpolated.
const LUT_N = 256;

export function makeEnv(env) {
  const boxes = (env.softboxes ?? []).map((b) => {
    const l = Math.sqrt(b.dir[0] * b.dir[0] + b.dir[1] * b.dir[1] + b.dir[2] * b.dir[2]) || 1;
    const s = b.size ?? 0.15;
    const lut = new Float32Array(LUT_N + 1);
    const denom = 2 * s * s;
    for (let i = 0; i <= LUT_N; i++) {
      const ang = Math.acos(i / LUT_N);
      lut[i] = Math.exp(-(ang * ang) / denom);
    }
    return {
      x: b.dir[0] / l,
      y: b.dir[1] / l,
      z: b.dir[2] / l,
      i: b.intensity ?? 4,
      cr: (b.color?.[0] ?? 1) * (b.intensity ?? 4),
      cg: (b.color?.[1] ?? 1) * (b.intensity ?? 4),
      cb: (b.color?.[2] ?? 1) * (b.intensity ?? 4),
      lut,
    };
  });
  const top = env.top, hor = env.horizon, bot = env.bottom, strength = env.strength ?? 1;
  const tr = top[0] - hor[0], tg = top[1] - hor[1], tb = top[2] - hor[2];
  const br = bot[0] - hor[0], bg = bot[1] - hor[1], bb = bot[2] - hor[2];
  const h0 = hor[0] * strength, h1 = hor[1] * strength, h2 = hor[2] * strength;
  const s0 = strength, s1 = strength, s2 = strength;
  const n = boxes.length;

  return function envAt(dx, dy, dz, out) {
    let r = h0, g = h1, b = h2;
    if (dy >= 0) {
      const t = dy * dy * (3 - 2 * dy);
      r += tr * t * s0;
      g += tg * t * s1;
      b += tb * t * s2;
    } else {
      const t = dy > -1 ? -dy : 1;
      const tt = t * t * (3 - 2 * t);
      r += br * tt * s0;
      g += bg * tt * s1;
      b += bb * tt * s2;
    }
    for (let i = 0; i < n; i++) {
      const bx = boxes[i];
      let d = dx * bx.x + dy * bx.y + dz * bx.z;
      if (d <= 0) continue;
      if (d > 1) d = 1;
      const pos = d * LUT_N;
      const j = pos | 0;
      const k = pos - j;
      const a = bx.lut[j];
      const f = a + (bx.lut[j + 1] - a) * k;
      if (f < 0.002) continue;
      r += bx.cr * f;
      g += bx.cg * f;
      b += bx.cb * f;
    }
    out[0] = r;
    out[1] = g;
    out[2] = b;
  };
}

// ---------- procedural textures ----------
//
// Textures are evaluated in world space. They return a 0..1 mask that mixes
// the material's base colour toward `texture.color`, so a checkerboard still
// keeps the material's metalness/roughness. No images, no UVs: this is what a
// JSON scene can express without an unwrap step.

const axisIndex = (axis) => (axis === "x" ? 0 : axis === "z" ? 2 : 1);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

function hash3(i, j, k) {
  let h = (i * 374761393 + j * 668265263 + k * 2147483647) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function noise3(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const fx = x - i, fy = y - j, fz = z - k;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  const c000 = hash3(i, j, k), c100 = hash3(i + 1, j, k);
  const c010 = hash3(i, j + 1, k), c110 = hash3(i + 1, j + 1, k);
  const c001 = hash3(i, j, k + 1), c101 = hash3(i + 1, j, k + 1);
  const c011 = hash3(i, j + 1, k + 1), c111 = hash3(i + 1, j + 1, k + 1);
  const x00 = c000 + (c100 - c000) * sx;
  const x10 = c010 + (c110 - c010) * sx;
  const x01 = c001 + (c101 - c001) * sx;
  const x11 = c011 + (c111 - c011) * sx;
  const y0 = x00 + (x10 - x00) * sy;
  const y1 = x01 + (x11 - x01) * sy;
  return y0 + (y1 - y0) * sz;
}

export function makeTexture(t) {
  if (!t || !t.type || t.type === "none") return null;
  const size = Math.max(1e-4, t.scale ?? 10);
  switch (t.type) {
    case "checker":
      return (x, y, z) => (Math.floor(x / size) + Math.floor(y / size) + Math.floor(z / size)) & 1;
    case "stripes": {
      const ai = axisIndex(t.axis);
      return (x, y, z) => {
        const c = ai === 0 ? x : ai === 2 ? z : y;
        return Math.floor(c / size) & 1;
      };
    }
    case "gradient": {
      const ai = axisIndex(t.axis);
      const lo = t.offset?.[ai] ?? 0;
      return (x, y, z) => {
        const c = ai === 0 ? x : ai === 2 ? z : y;
        return clamp01((c - lo) / size);
      };
    }
    case "noise":
      return (x, y, z) => noise3(x / size, y / size, z / size);
    case "fbm": {
      const octaves = Math.max(1, Math.min(5, t.octaves ?? 3));
      return (x, y, z) => {
        let sum = 0, amp = 1, norm = 0, f = 1;
        for (let o = 0; o < octaves; o++) {
          sum += noise3((x / size) * f, (y / size) * f, (z / size) * f) * amp;
          norm += amp;
          amp *= 0.5;
          f *= 2;
        }
        return sum / norm;
      };
    }
    default:
      return null;
  }
}

// ---------- materials and lights ----------

export function prepareMaterial(m) {
  const metal = m.metallic ?? 0;
  const f0r = 0.04 + (m.base[0] - 0.04) * metal;
  const f0g = 0.04 + (m.base[1] - 0.04) * metal;
  const f0b = 0.04 + (m.base[2] - 0.04) * metal;
  return {
    base: m.base,
    metallic: metal,
    roughness: Math.max(0.02, m.roughness ?? 0.5),
    f0r, f0g, f0b,
    omf0r: 1 - f0r, omf0g: 1 - f0g, omf0b: 1 - f0b,
    dr: m.base[0] * (1 - metal),
    dg: m.base[1] * (1 - metal),
    db: m.base[2] * (1 - metal),
    emr: (m.emission?.[0] ?? 0) * (m.emissionStrength ?? 0),
    emg: (m.emission?.[1] ?? 0) * (m.emissionStrength ?? 0),
    emb: (m.emission?.[2] ?? 0) * (m.emissionStrength ?? 0),
    coat: m.coat ?? 0,
    toon: m.toon ?? false,
    steps: Math.max(1, Math.min(12, m.toonSteps ?? 3)),
    tex: m.texture ? makeTexture(m.texture) : null,
    texColor: m.texture?.color ?? [0, 0, 0],
    texAmount: m.texture?.amount ?? 1,
  };
}

export function prepare(job) {
  const env = makeEnv(job.env);
  const suns = [];
  const points = [];
  for (const l of job.lights) {
    if (l.kind === "sun") {
      const dx = -l.direction[0], dy = -l.direction[1], dz = -l.direction[2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      suns.push({
        lx: dx / len, ly: dy / len, lz: dz / len,
        cr: l.color[0] * l.intensity,
        cg: l.color[1] * l.intensity,
        cb: l.color[2] * l.intensity,
        shadow: !!l.castShadow,
      });
    } else {
      points.push({
        px: l.position[0], py: l.position[1], pz: l.position[2],
        cr: l.color[0] * l.intensity,
        cg: l.color[1] * l.intensity,
        cb: l.color[2] * l.intensity,
        i: l.intensity,
      });
    }
  }
  return {
    env,
    suns,
    points,
    mats: job.mats.map(prepareMaterial),
    ground: job.ground
      ? prepareMaterial({
          base: job.ground.color,
          metallic: job.ground.metallic ?? 0,
          roughness: job.ground.roughness ?? 0.8,
          emission: [0, 0, 0],
          emissionStrength: 0,
          texture: job.ground.texture,
        })
      : null,
  };
}

// ---------- shadow map ----------

function shadowFactor(prep, sx, sy, sz, nx, ny, nz) {
  const sh = prep.shadow;
  if (!sh) return 1;
  const m = sh.vp;
  const x = sx + nx * 0.01, y = sy + ny * 0.01, z = sz + nz * 0.01;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (w <= 1e-6) return 1;
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  if (cx < -w || cx > w || cy < -w || cy > w) return 1;
  const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const u = (cx / w) * 0.5 + 0.5;
  const v = 0.5 - (cy / w) * 0.5;
  const zz = cz / w - 0.0015;
  const size = sh.size;
  const px = u * size - 0.5;
  const py = v * size - 0.5;
  const x0 = px | 0, y0 = py | 0;
  const fx = px - x0, fy = py - y0;
  const depth = sh.depth;
  const row0 = y0 * size;
  const row1 = row0 + size;
  const y1ok = y0 + 1 < size;
  let lit = 0;
  let n = 0;
  for (let j = 0; j < 2; j++) {
    if (j === 1 && !y1ok) break;
    const row = j === 0 ? row0 : row1;
    const wy = j === 0 ? 1 - fy : fy;
    if (wy <= 0) continue;
    const xx0 = x0;
    const xx1 = x0 + 1;
    if (xx0 >= 0 && xx0 < size) {
      const wt = wy * (1 - fx);
      lit += (zz <= depth[row + xx0]) * wt;
      n += wt;
    }
    if (xx1 >= 0 && xx1 < size) {
      const wt = wy * fx;
      lit += (zz <= depth[row + xx1]) * wt;
      n += wt;
    }
  }
  return n > 0 ? lit / n : 1;
}

// ---------- shading ----------

function pow5(x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const x2 = x * x;
  return x2 * x2 * x;
}

export function shadeScalar(prep, mat, px, py, pz, nx, ny, nz, vx, vy, vz, out) {
  let NX = nx, NY = ny, NZ = nz;
  let nv = NX * vx + NY * vy + NZ * vz;
  if (nv < 0) { NX = -NX; NY = -NY; NZ = -NZ; nv = -nv; }
  const NdotV = nv < 1e-4 ? 1e-4 : nv;
  const rough = mat.roughness;
  const metal = mat.metallic;

  // Texture: mix the base colour toward the texture colour, then rebuild the
  // terms derived from it for this pixel. Materials without a texture use the
  // precomputed constants.
  let dr = mat.dr, dg = mat.dg, db = mat.db;
  let f0r = mat.f0r, f0g = mat.f0g, f0b = mat.f0b;
  let omf0r = mat.omf0r, omf0g = mat.omf0g, omf0b = mat.omf0b;
  if (mat.tex) {
    const t = mat.tex(px, py, pz) * mat.texAmount;
    if (t > 0) {
      const br = mat.base[0] + (mat.texColor[0] - mat.base[0]) * t;
      const bg = mat.base[1] + (mat.texColor[1] - mat.base[1]) * t;
      const bb = mat.base[2] + (mat.texColor[2] - mat.base[2]) * t;
      dr = br * (1 - metal); dg = bg * (1 - metal); db = bb * (1 - metal);
      f0r = 0.04 + (br - 0.04) * metal;
      f0g = 0.04 + (bg - 0.04) * metal;
      f0b = 0.04 + (bb - 0.04) * metal;
      omf0r = 1 - f0r; omf0g = 1 - f0g; omf0b = 1 - f0b;
    }
  }

  // Toon materials: quantised light, hard highlight, rim. Cheap on purpose.
  if (mat.toon) {
    const steps = mat.steps;
    let tr = dr * 0.32, tg = dg * 0.32, tb = db * 0.32;
    const sunsT = prep.suns;
    for (let i = 0; i < sunsT.length; i++) {
      const sl = sunsT[i];
      const NdotL = NX * sl.lx + NY * sl.ly + NZ * sl.lz;
      if (NdotL <= 0) continue;
      let vis = 1;
      if (sl.shadow) {
        vis = shadowFactor(prep, px, py, pz, NX, NY, NZ);
        if (vis <= 0) continue;
      }
      const q = (Math.ceil(NdotL * steps) / steps) * vis;
      tr += dr * sl.cr * q;
      tg += dg * sl.cg * q;
      tb += db * sl.cb * q;
      const hl = Math.sqrt((sl.lx + vx) ** 2 + (sl.ly + vy) ** 2 + (sl.lz + vz) ** 2) || 1;
      const NdotH = (NX * (sl.lx + vx) + NY * (sl.ly + vy) + NZ * (sl.lz + vz)) / hl;
      if (NdotH > 0.965) {
        const k = 0.85 * vis;
        tr += sl.cr * k; tg += sl.cg * k; tb += sl.cb * k;
      }
    }
    const rim = (1 - NdotV) * (1 - NdotV) * (1 - NdotV);
    tr += (dr * 0.6 + 0.1) * rim * 0.5;
    tg += (dg * 0.6 + 0.1) * rim * 0.5;
    tb += (db * 0.6 + 0.1) * rim * 0.5;
    out[0] = tr + mat.emr;
    out[1] = tg + mat.emg;
    out[2] = tb + mat.emb;
    return;
  }

  let r = 0, g = 0, b = 0;

  // Image-based ambient: diffuse hemisphere + a touch of env specular.
  const e = ENV;
  prep.env(NX, NY, NZ, e);
  r += dr * e[0] * 0.85 + f0r * 0.06 * e[0];
  g += dg * e[1] * 0.85 + f0g * 0.06 * e[1];
  b += db * e[2] * 0.85 + f0b * 0.06 * e[2];

  const a = rough * rough;
  const a2 = a * a;
  const kk = ((rough + 1) * (rough + 1)) / 8;
  // GGX visibility, folded: with Smith G and the 1/(4 NdotL NdotV) denominator
  // the NdotV cancels, leaving one reciprocal for the whole pixel and one
  // division per light. Divisions are ~78 ns each on a phone, so this was a
  // measurable part of the renderer.
  const gvInv = 0.25 / (NdotV * (1 - kk) + kk);

  // Direct sun lights.
  const suns = prep.suns;
  for (let i = 0; i < suns.length; i++) {
    const s = suns[i];
    const NdotL = NX * s.lx + NY * s.ly + NZ * s.lz;
    if (NdotL <= 0) continue;
    let vis = 1;
    if (s.shadow) {
      vis = shadowFactor(prep, px, py, pz, NX, NY, NZ);
      if (vis <= 0) continue;
    }
    let hx = s.lx + vx, hy = s.ly + vy, hz = s.lz + vz;
    const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    hx /= hl; hy /= hl; hz /= hl;
    const NdotH = NX * hx + NY * hy + NZ * hz;
    if (NdotH <= 0) continue;
    const VdotH = vx * hx + vy * hy + vz * hz;
    const dd = NdotH * NdotH * (a2 - 1) + 1;
    const den = (Math.PI * dd * dd + 1e-7) * (NdotL * (1 - kk) + kk);
    const k = NdotL * vis;
    const sk = (k * a2 * gvInv) / den;
    const Fc = pow5(1 - (VdotH > 1 ? 1 : VdotH));
    r += (dr * k + sk * (f0r + omf0r * Fc)) * s.cr;
    g += (dg * k + sk * (f0g + omf0g * Fc)) * s.cg;
    b += (db * k + sk * (f0b + omf0b * Fc)) * s.cb;
  }

  // Point lights.
  const points = prep.points;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let lx = p.px - px, ly = p.py - py, lz = p.pz - pz;
    const d2 = lx * lx + ly * ly + lz * lz;
    const il = 1 / Math.sqrt(d2);
    const NdotL = (NX * lx + NY * ly + NZ * lz) * il;
    if (NdotL <= 0) continue;
    lx *= il; ly *= il; lz *= il;
    let hx = lx + vx, hy = ly + vy, hz = lz + vz;
    const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
    hx /= hl; hy /= hl; hz /= hl;
    const NdotH = NX * hx + NY * hy + NZ * hz;
    if (NdotH <= 0) continue;
    const VdotH = vx * hx + vy * hy + vz * hz;
    const dd = NdotH * NdotH * (a2 - 1) + 1;
    const den = (Math.PI * dd * dd + 1e-7) * (NdotL * (1 - kk) + kk);
    const atten = (d2 > 0.05 ? 0.25 / d2 : 5);
    const k = NdotL * atten;
    const sk = (k * a2 * gvInv) / den;
    const Fc = pow5(1 - (VdotH > 1 ? 1 : VdotH));
    r += (dr * k + sk * (f0r + omf0r * Fc)) * p.cr;
    g += (dg * k + sk * (f0g + omf0g * Fc)) * p.cg;
    b += (db * k + sk * (f0b + omf0b * Fc)) * p.cb;
  }

  // Environment reflection: what sells metal.
  const fres = 0.04 + 0.96 * pow5(1 - NdotV);
  const gain = (metal ? 1 : 0.35) * (0.25 + 0.75 * (1 - rough)) * fres;
  // A rough dielectric reflects almost nothing; skip the second environment
  // lookup (three softbox tests) when it cannot be seen.
  if (gain > 0.012) {
    const rx = 2 * NdotV * NX - vx;
    const ry = 2 * NdotV * NY - vy;
    const rz = 2 * NdotV * NZ - vz;
    prep.env(rx, ry, rz, e);
    if (metal) {
      r += e[0] * gain * (mat.base[0] * 0.9 + 0.1);
      g += e[1] * gain * (mat.base[1] * 0.9 + 0.1);
      b += e[2] * gain * (mat.base[2] * 0.9 + 0.1);
    } else {
      r += e[0] * gain;
      g += e[1] * gain;
      b += e[2] * gain;
    }
  }

  if (mat.coat > 0) {
    const c = mat.coat * 0.5 * (1 - NdotV) * (1 - NdotV) * (1 - NdotV) + mat.coat * 0.08;
    r += e[0] * c;
    g += e[1] * c;
    b += e[2] * c;
  }

  out[0] = r + mat.emr;
  out[1] = g + mat.emg;
  out[2] = b + mat.emb;
}

// A cheaper path for the analytic floor: no streaks, no second env lookup,
// no coat. It still receives the shadow map, which is what the floor is for.
export function shadeGround(prep, mat, px, py, pz, nx, ny, nz, vx, vy, vz, out) {
  const NdotV = Math.min(1, Math.max(1e-4, nx * vx + ny * vy + nz * vz));
  const rough = mat.roughness;
  let r = 0, g = 0, b = 0;

  let dr = mat.dr, dg = mat.dg, db = mat.db;
  let f0r = mat.f0r, f0g = mat.f0g, f0b = mat.f0b;
  if (mat.tex) {
    const t = mat.tex(px, py, pz) * mat.texAmount;
    if (t > 0) {
      const metal = mat.metallic;
      const br = mat.base[0] + (mat.texColor[0] - mat.base[0]) * t;
      const bg = mat.base[1] + (mat.texColor[1] - mat.base[1]) * t;
      const bb = mat.base[2] + (mat.texColor[2] - mat.base[2]) * t;
      dr = br * (1 - metal); dg = bg * (1 - metal); db = bb * (1 - metal);
      f0r = 0.04 + (br - 0.04) * metal;
      f0g = 0.04 + (bg - 0.04) * metal;
      f0b = 0.04 + (bb - 0.04) * metal;
    }
  }

  const e = ENV;
  prep.env(nx, ny, nz, e);
  r += dr * e[0] * 0.85;
  g += dg * e[1] * 0.85;
  b += db * e[2] * 0.85;

  const a = rough * rough, a2 = a * a;
  const kk = ((rough + 1) * (rough + 1)) / 8;
  const gvInv = 0.25 / (NdotV * (1 - kk) + kk);
  const suns = prep.suns;
  for (let i = 0; i < suns.length; i++) {
    const s = suns[i];
    const NdotL = nx * s.lx + ny * s.ly + nz * s.lz;
    if (NdotL <= 0) continue;
    let vis = 1;
    if (s.shadow) {
      vis = shadowFactor(prep, px, py, pz, nx, ny, nz);
      if (vis <= 0) continue;
    }
    const NdotH = nx * (s.lx + vx) + ny * (s.ly + vy) + nz * (s.lz + vz);
    const nh = NdotH < 0 ? 0 : NdotH;
    const dd = nh * nh * (a2 - 1) + 1;
    const den = (Math.PI * dd * dd + 1e-7) * (NdotL * (1 - kk) + kk);
    const k = NdotL * vis;
    const sk = (k * a2 * gvInv) / den;
    r += (dr * k + sk * f0r) * s.cr;
    g += (dg * k + sk * f0g) * s.cg;
    b += (db * k + sk * f0b) * s.cb;
  }

  const points = prep.points;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const lx = p.px - px, ly = p.py - py, lz = p.pz - pz;
    const d2 = lx * lx + ly * ly + lz * lz;
    const il = 1 / Math.sqrt(d2);
    const NdotL = (nx * lx + ny * ly + nz * lz) * il;
    if (NdotL <= 0) continue;
    const atten = (d2 > 0.05 ? 1 / d2 : 20) * 0.25;
    const k = NdotL * atten;
    r += dr * p.cr * k;
    g += dg * p.cg * k;
    b += db * p.cb * k;
  }

  const fres = 0.04 + 0.96 * pow5(1 - NdotV);
  const gain = 0.35 * (0.25 + 0.75 * (1 - rough)) * fres;
  r += e[0] * gain;
  g += e[1] * gain;
  b += e[2] * gain;

  out[0] = r + mat.emr;
  out[1] = g + mat.emg;
  out[2] = b + mat.emb;
}

// Scratch buffer for the environment lookup (single-threaded per process).
const ENV = new Float64Array(3);
const OUT = new Float64Array(3);

// ---------- raster ----------

export function rasterizeBand(job, prep, y0, y1) {
  prep.shadow = job.shadow ? { vp: job.shadow.vp, depth: job.shadow.depth, size: job.shadow.size } : null;
  const { pos, nrm, matIds, count } = job.tri;
  const W = job.W, H = job.H;
  const colorBuf = job.colorBuf;
  const depthBuf = job.depthBuf;
  const vp = job.vp;
  const m0 = vp[0], m1 = vp[1], m2 = vp[2], m3 = vp[3];
  const m4 = vp[4], m5 = vp[5], m6 = vp[6], m7 = vp[7];
  const m8 = vp[8], m9 = vp[9], m10 = vp[10], m11 = vp[11];
  const m12 = vp[12], m13 = vp[13], m14 = vp[14], m15 = vp[15];
  const cpx = job.camPos[0], cpy = job.camPos[1], cpz = job.camPos[2];
  const mats = prep.mats;

  for (let t = 0; t < count; t++) {
    const i9 = t * 9;
    const p0x = pos[i9], p0y = pos[i9 + 1], p0z = pos[i9 + 2];
    const p1x = pos[i9 + 3], p1y = pos[i9 + 4], p1z = pos[i9 + 5];
    const p2x = pos[i9 + 6], p2y = pos[i9 + 7], p2z = pos[i9 + 8];

    // Backface culling in world space (meshes are outward-oriented).
    const e1x = p1x - p0x, e1y = p1y - p0y, e1z = p1z - p0z;
    const e2x = p2x - p0x, e2y = p2y - p0y, e2z = p2z - p0z;
    const gnx = e1y * e2z - e1z * e2y;
    const gny = e1z * e2x - e1x * e2z;
    const gnz = e1x * e2y - e1y * e2x;
    if (gnx * (cpx - p0x) + gny * (cpy - p0y) + gnz * (cpz - p0z) <= 0) continue;

    const cw0 = m3 * p0x + m7 * p0y + m11 * p0z + m15;
    if (cw0 <= 1e-5) continue;
    const cw1 = m3 * p1x + m7 * p1y + m11 * p1z + m15;
    if (cw1 <= 1e-5) continue;
    const cw2 = m3 * p2x + m7 * p2y + m11 * p2z + m15;
    if (cw2 <= 1e-5) continue;
    const cx0 = m0 * p0x + m4 * p0y + m8 * p0z + m12;
    const cy0 = m1 * p0x + m5 * p0y + m9 * p0z + m13;
    const cz0 = m2 * p0x + m6 * p0y + m10 * p0z + m14;
    const cx1 = m0 * p1x + m4 * p1y + m8 * p1z + m12;
    const cy1 = m1 * p1x + m5 * p1y + m9 * p1z + m13;
    const cz1 = m2 * p1x + m6 * p1y + m10 * p1z + m14;
    const cx2 = m0 * p2x + m4 * p2y + m8 * p2z + m12;
    const cy2 = m1 * p2x + m5 * p2y + m9 * p2z + m13;
    const cz2 = m2 * p2x + m6 * p2y + m10 * p2z + m14;

    const x0 = (cx0 / cw0 * 0.5 + 0.5) * W;
    const y0p = (0.5 - cy0 / cw0 * 0.5) * H;
    const x1 = (cx1 / cw1 * 0.5 + 0.5) * W;
    const y1p = (0.5 - cy1 / cw1 * 0.5) * H;
    const x2 = (cx2 / cw2 * 0.5 + 0.5) * W;
    const y2p = (0.5 - cy2 / cw2 * 0.5) * H;

    let minX = Math.floor(x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2));
    let maxX = Math.ceil(x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2));
    let minY = Math.floor(y0p < y1p ? (y0p < y2p ? y0p : y2p) : (y1p < y2p ? y1p : y2p));
    let maxY = Math.ceil(y0p > y1p ? (y0p > y2p ? y0p : y2p) : (y1p > y2p ? y1p : y2p));
    if (minX < 0) minX = 0;
    if (maxX > W - 1) maxX = W - 1;
    if (minY < y0) minY = y0;
    if (maxY > y1 - 1) maxY = y1 - 1;
    if (minX > maxX || minY > maxY) continue;

    const area = (x1 - x0) * (y2p - y0p) - (y1p - y0p) * (x2 - x0);
    if (area === 0) continue;
    const invArea = 1 / area;
    const iw0 = 1 / cw0, iw1 = 1 / cw1, iw2 = 1 / cw2;
    const z0 = cz0 / cw0, z1 = cz1 / cw1, z2 = cz2 / cw2;
    const mat = mats[matIds[t]];

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      const row = py * W;
      const dy1 = y1p - cy, dy2 = y2p - cy, dy0 = y0p - cy;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const b0 = ((x1 - cx) * dy2 - dy1 * (x2 - cx)) * invArea;
        if (b0 < 0) continue;
        const b1 = ((x2 - cx) * dy0 - dy2 * (x0 - cx)) * invArea;
        if (b1 < 0) continue;
        const b2 = 1 - b0 - b1;
        if (b2 < 0) continue;
        const idx = row + px;
        const z = b0 * z0 + b1 * z1 + b2 * z2;
        if (z >= depthBuf[idx]) continue;

        const w0 = b0 * iw0, w1 = b1 * iw1, w2 = b2 * iw2;
        const wsum = 1 / (w0 + w1 + w2);
        const wa = w0 * wsum, wb = w1 * wsum, wc = w2 * wsum;
        const wx = wa * p0x + wb * p1x + wc * p2x;
        const wy = wa * p0y + wb * p1y + wc * p2y;
        const wz = wa * p0z + wb * p1z + wc * p2z;
        let nx = wa * nrm[i9] + wb * nrm[i9 + 3] + wc * nrm[i9 + 6];
        let ny = wa * nrm[i9 + 1] + wb * nrm[i9 + 4] + wc * nrm[i9 + 7];
        let nz = wa * nrm[i9 + 2] + wb * nrm[i9 + 5] + wc * nrm[i9 + 8];
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        let vx = cpx - wx, vy = cpy - wy, vz = cpz - wz;
        const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
        vx /= vl; vy /= vl; vz /= vl;

        depthBuf[idx] = z;
        shadeScalar(prep, mat, wx, wy, wz, nx, ny, nz, vx, vy, vz, OUT);
        const k = idx * 3;
        colorBuf[k] = OUT[0];
        colorBuf[k + 1] = OUT[1];
        colorBuf[k + 2] = OUT[2];
      }
    }
  }
}

// ---------- background ----------

export function backgroundBand(job, prep, y0, y1) {
  const W = job.W;
  const colorBuf = job.colorBuf;
  const depthBuf = job.depthBuf;
  const c = job.camera;
  const { fx, fy, fz, rx, ry, rz, ux, uy, uz, tanH, tanV, ox, oy, oz, ortho } = c;
  const ground = prep.ground;
  const fog = job.fog || 0;
  const env = prep.env;
  const gb = new Float64Array(3);
  const out = new Float64Array(3);

  for (let py = y0; py < y1; py++) {
    const row = py * W;
    const ny = 1 - (2 * (py + 0.5)) / job.H;
    for (let px = 0; px < W; px++) {
      const idx = row + px;
      if (depthBuf[idx] !== Infinity) continue;
      const nx = (2 * (px + 0.5)) / W - 1;
      let dx, dy, dz, o0 = ox, o1 = oy, o2 = oz;

      if (ortho) {
        const halfH = ortho / 2;
        const halfW = halfH * (W / job.H);
        o0 = ox + rx * nx * halfW + ux * ny * halfH;
        o1 = oy + ry * nx * halfW + uy * ny * halfH;
        o2 = oz + rz * nx * halfW + uz * ny * halfH;
        dx = fx; dy = fy; dz = fz;
      } else {
        dx = fx + rx * nx * tanH + ux * ny * tanV;
        dy = fy + ry * nx * tanH + uy * ny * tanV;
        dz = fz + rz * nx * tanH + uz * ny * tanV;
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        dx /= l; dy /= l; dz /= l;
      }

      let r, g, b;
      let shaded = false;
      if (ground && dy < -1e-4) {
        const t = -o1 / dy;
        if (t > 0 && t < 1e7) {
          const hx = o0 + dx * t, hz = o2 + dz * t;
          shadeGround(prep, ground, hx, 0, hz, 0, 1, 0, -dx, -dy, -dz, out);
          r = out[0]; g = out[1]; b = out[2];
          if (fog > 0) {
            const f = 1 - Math.exp(-t * fog);
            env(dx, dy, dz, gb);
            r = r * (1 - f) + gb[0] * f;
            g = g * (1 - f) + gb[1] * f;
            b = b * (1 - f) + gb[2] * f;
          }
          shaded = true;
        }
      }
      if (!shaded) {
        env(dx, dy, dz, out);
        r = out[0]; g = out[1]; b = out[2];
      }
      const k = idx * 3;
      colorBuf[k] = r;
      colorBuf[k + 1] = g;
      colorBuf[k + 2] = b;
    }
  }
}

export function renderBand(job, prep, y0, y1) {
  rasterizeBand(job, prep, y0, y1);
  backgroundBand(job, prep, y0, y1);
}
