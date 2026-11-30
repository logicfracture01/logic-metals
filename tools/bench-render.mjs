// Temporary benchmark: where does a render spend its time?
import { readScene, buildScene } from "../src/scene.js";
import { buildShadowMap, buildTriangles } from "../src/render.js";
import { prepare, renderBand } from "../src/raster.js";
import { mat4LookAt, mat4Mul, mat4Perspective } from "../src/math.js";

const file = process.argv[2] ?? "examples/wheel/scene.json";
const W = Number(process.argv[3] ?? 900);
const src = readScene(file);
const scene = buildScene(src.json, { baseDir: src.baseDir });

let t = Date.now();
const tri = buildTriangles(scene);
console.log(`triangles ${tri.count}  ${Date.now() - t} ms`);

t = Date.now();
const shadow = buildShadowMap(scene, tri, 1024);
console.log(`shadow    ${Date.now() - t} ms`);

const camera = scene.cameras[0];
const view = mat4LookAt(camera.position, camera.lookAt, camera.up);
const proj = mat4Perspective(1.0, 1, camera.near, camera.far);
const vp = mat4Mul(proj, view);
const H = W;
const job = {
  W, H, vp,
  camPos: camera.position,
  tri,
  mats: tri.mats,
  lights: scene.lights,
  env: scene.render.env,
  ground: scene.render.ground,
  fog: scene.render.fog ?? 0,
  shadow: shadow ? { vp: shadow.vp, depth: shadow.depth, size: shadow.size } : null,
  camera: {
    fx: 0, fy: 0, fz: 1, rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0,
    tanH: 0.5, tanV: 0.5,
    ox: camera.position[0], oy: camera.position[1], oz: camera.position[2],
    ortho: null,
  },
  colorBuf: new Float32Array(W * H * 3),
  depthBuf: new Float32Array(W * H).fill(Infinity),
};

t = Date.now();
const prep = prepare(job);
console.log(`prepare   ${Date.now() - t} ms`);

for (let i = 0; i < 2; i++) {
  job.depthBuf.fill(Infinity);
  t = Date.now();
  renderBand(job, prep, 0, H);
  console.log(`band      ${Date.now() - t} ms (${W}x${H})`);
}
