// A small persistent pool of render workers.
//
// Why: worker startup and V8 warm-up are one-off costs that dominated short
// renders (a cold worker was measurably slower than no worker at all). Workers
// stay alive for the life of the process, so a turntable pays the cost once.
//
// Bands are pulled dynamically: a finished worker takes the next band, which
// evens out frames whose objects live in one half of the image.
import { Worker } from "node:worker_threads";

const WORKER_URL = new URL("./render-worker.js", import.meta.url);

class Slot {
  constructor(pool, index) {
    this.pool = pool;
    this.index = index;
    this.worker = new Worker(WORKER_URL);
    this.worker.unref?.();
    this.waiting = null;
    this.alive = true;
    this.worker.on("message", (msg) => this.onMessage(msg));
    this.worker.on("error", (err) => this.fail(err));
    this.worker.on("exit", (code) => {
      if (code !== 0 && this.alive) this.fail(new Error(`render worker exited with code ${code}`));
    });
  }

  onMessage(msg) {
    const w = this.waiting;
    this.waiting = null;
    if (msg.type === "error") {
      this.fail(new Error(`render worker: ${msg.message}`));
      return;
    }
    if (w) w.resolve(msg);
  }

  fail(err) {
    this.alive = false;
    const w = this.waiting;
    this.waiting = null;
    if (w) w.reject(err);
    this.pool.fail(err);
  }

  send(msg) {
    if (!this.alive) return Promise.reject(new Error("render worker is gone"));
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.worker.postMessage(msg);
    });
  }

  terminate() {
    this.alive = false;
    return this.worker.terminate();
  }

  ref() {
    this.worker.ref?.();
  }

  unref() {
    this.worker.unref?.();
  }
}

export class RenderPool {
  constructor(size, { warmup = true } = {}) {
    this.size = size;
    this.slots = [];
    this.error = null;
    this.ready = null;
    this.warmup = warmup;
  }

  async start() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const t0 = performance.now();
      for (let i = 0; i < this.size; i++) this.slots.push(new Slot(this, i));
      if (this.warmup) {
        await Promise.all(this.slots.map((s) => s.send({ type: "warmup" })));
      }
      if (process.env.LM_DEBUG) console.error(`pool start ${this.size}: ${(performance.now() - t0).toFixed(0)} ms`);
    })();
    return this.ready;
  }

  fail(err) {
    if (!this.error) this.error = err;
  }

  // Render `bands` of `job` (each `[y0, y1]`) and resolve when all are done.
  async render(job, bands) {
    await this.start();
    if (this.error) throw this.error;
    const count = Math.min(this.size, bands.length);
    const id = ++RenderPool.jobCounter;
    const slots = this.slots.slice(0, count);
    for (const s of slots) s.ref();
    try {
      await Promise.all(slots.map((s) => s.send({ type: "job", id, job })));
      let next = 0;
      let failure = null;
      const t0 = performance.now();
      let totalMs = 0;
      await Promise.all(slots.map(async (s) => {
        while (!failure && next < bands.length) {
          const band = bands[next++];
          try {
            const msg = await s.send({ type: "band", id, y0: band[0], y1: band[1] });
            totalMs += msg.ms;
          } catch (err) {
            failure = err;
          }
        }
      }));
      if (process.env.LM_DEBUG) {
        console.error(`bands ${bands.length} on ${count} workers: wall ${(performance.now() - t0).toFixed(0)} ms, worker sum ${totalMs.toFixed(0)} ms`);
      }
      if (failure) throw failure;
    } finally {
      // Drop the job's references inside the workers (shared buffers are freed
      // when this frame's arrays go away in the parent).
      await Promise.allSettled(slots.map((s) => s.send({ type: "end", id })));
      for (const s of slots) s.unref();
    }
  }

  async close() {
    const slots = this.slots.splice(0);
    await Promise.allSettled(slots.map((s) => s.send({ type: "close" })));
    await Promise.allSettled(slots.map((s) => s.terminate()));
  }
}

RenderPool.jobCounter = 0;

let shared = null;

export function getPool(size, opts) {
  if (!shared || shared.size !== size) {
    if (shared) shared.close();
    shared = new RenderPool(size, opts);
  }
  return shared;
}

export function closePool() {
  if (!shared) return Promise.resolve();
  const p = shared;
  shared = null;
  return p.close();
}
