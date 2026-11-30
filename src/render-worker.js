// Worker entry point: renders horizontal bands into shared buffers.
//
// A worker keeps the last job it was given, so a multi-band render pays the
// structured-clone cost once per frame, not once per band. `warmup` runs the
// rasterizer on a tiny frame so V8 optimises the hot loops before the real
// frame arrives: a cold worker used to spend most of its time in the
// interpreter and was slower than rendering on the main thread alone.
import { parentPort } from "node:worker_threads";
import { prepare, renderBand } from "./raster.js";

let job = null;
let prep = null;
let jobId = 0;

function warmup() {
  const W = 32, H = 32;
  const pos = new Float32Array([
    -1, -1, 0, 1, -1, 0, 0, 1, 0,
    1, -1, 0, 1, 1, 0, 0, 1, 0,
  ]);
  const nrm = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, 1, 0, 0, 1, 0, 0, 1,
  ]);
  const wjob = {
    W, H,
    vp: new Float64Array([0.8, 0, 0, 0, 0, 0.8, 0, 0, 0, 0, 1, 0, 0, 0, 0.5, 1]),
    camPos: [0, 0, 3],
    tri: { pos, nrm, matIds: new Int32Array([0, 0]), mats: [], count: 2 },
    mats: [],
    lights: [{ kind: "sun", direction: [-0.4, -1, -0.3], color: [1, 1, 1], intensity: 3, castShadow: false }],
    env: {
      top: [1, 1, 1], horizon: [0.5, 0.5, 0.5], bottom: [0.1, 0.1, 0.1], strength: 1,
      softboxes: [{ dir: [0.4, 0.8, 0.6], size: 0.2, intensity: 4, color: [1, 1, 1] }],
    },
    ground: { color: [0.2, 0.2, 0.2], roughness: 0.6, metallic: 0 },
    fog: 0,
    shadow: null,
    camera: {
      fx: 0, fy: 0, fz: 1, rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0,
      tanH: 0.55, tanV: 0.55, ox: 0, oy: 0, oz: 3, ortho: null,
    },
    colorBuf: new Float32Array(W * H * 3),
    depthBuf: new Float32Array(W * H),
  };
  const m = {
    base: [0.7, 0.7, 0.72], metallic: 1, roughness: 0.2, coat: 0.3,
    emission: [0, 0, 0], emissionStrength: 0,
  };
  wjob.mats = [m, m];
  const wprep = prepare(wjob);
  for (let i = 0; i < 8; i++) {
    wjob.depthBuf.fill(Infinity);
    renderBand(wjob, wprep, 0, H);
  }
}

parentPort.on("message", (msg) => {
  try {
    switch (msg.type) {
      case "warmup":
        warmup();
        parentPort.postMessage({ type: "ready" });
        break;
      case "job":
        job = msg.job;
        jobId = msg.id;
        prep = prepare(job);
        parentPort.postMessage({ type: "job-ready", id: jobId });
        break;
      case "band": {
        const t0 = performance.now();
        renderBand(job, prep, msg.y0, msg.y1);
        parentPort.postMessage({
          type: "band-done", id: jobId, y0: msg.y0, y1: msg.y1,
          ms: performance.now() - t0,
        });
        break;
      }
      case "end":
        job = null;
        prep = null;
        parentPort.postMessage({ type: "ended", id: jobId });
        break;
      case "close":
        job = null;
        prep = null;
        parentPort.close();
        break;
      default:
        break;
    }
  } catch (err) {
    parentPort.postMessage({
      type: "error", id: jobId, message: err?.message ?? String(err), stack: err?.stack,
    });
  }
});
