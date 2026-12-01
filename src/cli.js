import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { SCENE_VERSION, buildScene, readScene } from "./scene.js";
import { renderScene, renderToFile } from "./render.js";
import { encodePNG } from "./png.js";
import { exportGLB, exportOBJ, exportSTL, meshToOBJ } from "./exporters.js";
import { describeSelection, selectFaces } from "./select.js";
import {
  bevelMesh,
  deleteFaces,
  extrudeFaces,
  insetFaces,
  mirrorMesh,
  setCrease,
  smoothVertices,
  solidify,
} from "./ops.js";
import { booleanMesh } from "./csg.js";
import { Mesh } from "./mesh.js";
import { PRIMITIVES } from "./primitives.js";
import { mat4RotateY, mat4TransformPoint, v3 } from "./math.js";

const ALIASES = { o: "out", s: "size", ss: "samples", h: "help", v: "version", f: "format" };

export async function main(argv) {
  const [cmd, ...rest] = argv;
  const o = parseArgs(rest);

  if (!cmd || cmd === "help" || cmd === "--help" || o.help) return help();
  switch (cmd) {
    case "version":
    case "--version":
      return console.log(`logic-metals 0.2.0 (${SCENE_VERSION})`);
    case "new":
      return cmdNew(o);
    case "info": {
      const { scene } = load(o, rest);
      return printInfo(scene, o);
    }
    case "build": {
      const { scene, file } = load(o, rest);
      return cmdBuild(scene, file, o);
    }
    case "select": {
      const { scene } = load(o, rest);
      return cmdSelect(scene, o);
    }
    case "op": {
      return cmdOp(o, rest);
    }
    case "render": {
      const { scene, file } = load(o, rest);
      return cmdRender(scene, file, o);
    }
    case "turntable": {
      const { scene, file } = load(o, rest);
      return cmdTurntable(scene, file, o);
    }
    case "watch":
      return cmdWatch(o, rest);
    case "export": {
      const { scene, file } = load(o, rest);
      return cmdExport(scene, file, o);
    }
    case "run": {
      return cmdRun(o, rest);
    }
    case "doctor":
      return doctor();
    case "schema":
      return schema();
    default:
      if (fs.existsSync(cmd) && cmd.endsWith(".json")) {
        const { scene } = load({}, [cmd, ...rest]);
        return printInfo(scene, {});
      }
      throw new Error(`unknown command "${cmd}" (try: lm help)`);
  }
}

// ---------- helpers ----------

function parseArgs(argv) {
  const out = { _: [] };
  const take = (raw) => {
    let name = raw.replace(/^--?/, "");
    name = ALIASES[name] ?? name;
    return name;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("-") && a !== "-") {
      const eq = a.indexOf("=");
      if (eq > 0) {
        out[take(a.slice(0, eq))] = a.slice(eq + 1);
      } else {
        const name = take(a);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          out[name] = next;
          i++;
        } else {
          out[name] = true;
        }
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function load(o, rest, required = true) {
  const file = (o._ && o._[0]) ?? rest.find((x) => x && !x.startsWith("-"));
  if (!file) {
    if (!required) return null;
    throw new Error("no scene given (usage: lm build scene.json)");
  }
  const warnings = [];
  const { json, baseDir } = readScene(file);
  const scene = buildScene(json, { baseDir, warnings });
  return { scene, file: path.resolve(file), baseDir, json, warnings };
}

const pad = (s, n, right = false) => {
  s = String(s);
  return right ? s.padStart(n) : s.padEnd(n);
};
const kb = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + "M" : Math.round(n / 1e3) + "k");
const secs = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

function printWarnings(warnings) {
  for (const w of warnings) console.log(`  ! ${w}`);
}

function printInfo(scene, o) {
  if (o.json) {
    console.log(JSON.stringify({
      name: scene.name,
      objects: scene.objects.map((ob) => ({ id: ob.id, material: ob.material, ...ob.mesh.stats() })),
      stats: scene.stats,
      bounds: scene.bounds,
      cameras: scene.cameras.map((c) => c.id),
      lights: scene.lights.map((l) => `${l.id} (${l.kind})`),
      warnings: scene.warnings,
    }, null, 2));
    return;
  }
  console.log(`\n  ${scene.name}`);
  console.log(`  ${scene.stats.objects} objects · ${scene.stats.vertices} verts · ${scene.stats.faces} faces · ${scene.stats.triangles} tris`);
  console.log("");
  console.log(`  ${pad("object", 18)} ${pad("material", 14)} ${pad("verts", 8, true)} ${pad("faces", 8, true)} ${pad("tris", 8, true)}  watertight`);
  for (const ob of scene.objects) {
    const s = ob.mesh.stats();
    const v = ob.mesh.validate();
    console.log(`  ${pad(ob.id, 18)} ${pad(ob.material, 14)} ${pad(s.vertices, 8, true)} ${pad(s.faces, 8, true)} ${pad(s.triangles, 8, true)}  ${v.watertight ? "yes" : v.closed ? "degenerate" : "open"}`);
  }
  const b = scene.bounds;
  console.log("");
  console.log(`  bounds  x ${b.min[0].toFixed(1)}..${b.max[0].toFixed(1)}  y ${b.min[1].toFixed(1)}..${b.max[1].toFixed(1)}  z ${b.min[2].toFixed(1)}..${b.max[2].toFixed(1)}  (mm)`);
  console.log(`  cameras ${scene.cameras.map((c) => c.id).join(", ")}`);
  console.log(`  lights  ${scene.lights.map((l) => `${l.id}:${l.kind}`).join(", ")}`);
  printWarnings(scene.warnings);
  console.log("");
}

function cmdBuild(scene, file, o) {
  const rows = [];
  let problems = 0;
  for (const ob of scene.objects) {
    const v = ob.mesh.validate();
    const bad = v.nonManifoldEdges > 0 || v.degenerateFaces > 0;
    if (bad) problems++;
    rows.push({ id: ob.id, ...ob.mesh.stats(), ...v, bad });
  }
  if (o.json) {
    console.log(JSON.stringify({ file, objects: rows, stats: scene.stats, warnings: scene.warnings }, null, 2));
  } else {
    console.log(`\n  build ${path.basename(file)}`);
    for (const r of rows) {
      const vol = (r.volume / 1000).toFixed(2);
      const status = r.bad ? "PROBLEM" : r.watertight ? "watertight" : `open (${r.openEdges} edges)`;
      console.log(`  ${pad(r.id, 18)} ${pad(r.triangles + " tris", 12, true)} ${pad(vol + " cm3", 11, true)}  ${status}`);
      for (const issue of r.issues) {
        if (issue.kind === "open-edge") continue;
        console.log(`      ${issue.kind}: ${issue.count}`);
      }
    }
    console.log(`\n  total ${scene.stats.triangles} tris, ${scene.stats.objects} objects`);
    printWarnings(scene.warnings);
    console.log("");
  }
  if (problems) process.exitCode = 2;
  return rows;
}

function cmdSelect(scene, o) {
  const node = o.node ?? o._[1];
  const obj = node ? scene.objects.find((x) => x.id === node) : scene.objects[0];
  if (!obj) throw new Error(node ? `no node "${node}"` : "scene has no objects");
  const where = o.where ?? o.w;
  if (!where) throw new Error("give a selector with --where '<json>'");
  const sel = JSON.parse(typeof where === "string" ? where : JSON.stringify(where));
  const set = selectFaces(obj.mesh, sel);
  const info = describeSelection(obj.mesh, set);
  if (o.json) {
    console.log(JSON.stringify({ node: obj.id, ...info, indices: [...set].slice(0, 200) }, null, 2));
  } else {
    console.log(`  ${obj.id}: ${info.faces} faces selected`);
    for (const [tag, n] of Object.entries(info.byTag)) console.log(`    ${pad(tag, 20)} ${n}`);
    if (set.size && set.size <= 24) console.log(`    indices ${[...set].join(", ")}`);
    if (o.ids) console.log(`    ${[...set].join(" ")}`);
  }
  return set;
}

function cmdOp(o, rest) {
  const [opName, sceneFile] = o._;
  if (!opName || !sceneFile) throw new Error("usage: lm op <extrude|inset|bevel|solidify|mirror|crease|smooth|delete|boolean> scene.json --node id ...");
  const { scene, file, json, baseDir } = load({}, [sceneFile]);
  const nodeId = o.node;
  if (!nodeId) throw new Error("--node <id> is required");
  const obj = scene.objects.find((x) => x.id === nodeId);
  if (!obj) throw new Error(`no node "${nodeId}" (have: ${scene.objects.map((x) => x.id).join(", ")})`);

  let mesh = obj.mesh.clone();
  const where = o.where ? JSON.parse(o.where) : undefined;
  const warnings = [];
  let produced = "all";
  switch (opName) {
    case "extrude": {
      const set = selectFaces(mesh, where ?? "all");
      const dist = Number(o.distance ?? o.d ?? 1);
      const r = extrudeFaces(mesh, set, dist, { tag: o.tag ?? null });
      mesh = r.mesh;
      produced = `${set.size} faces extruded ${dist}mm`;
      break;
    }
    case "inset": {
      const set = selectFaces(mesh, where ?? "all");
      const r = insetFaces(mesh, set, Number(o.amount ?? 0.5));
      mesh = r.mesh;
      produced = `${set.size} faces inset`;
      break;
    }
    case "bevel": {
      const width = Number(o.width ?? o.amount ?? 0.5);
      const segments = Number(o.segments ?? 1);
      mesh = bevelMesh(mesh, width, segments);
      produced = `beveled every edge by ${width}mm${segments > 1 ? ` in ${segments} segments` : ""}`;
      break;
    }
    case "boolean": {
      const withId = o.with ?? o["with-node"] ?? o.b;
      if (!withId) throw new Error("boolean needs --with <node id>");
      const other = scene.objects.find((x) => x.id === withId);
      if (!other) throw new Error(`no node "${withId}" (have: ${scene.objects.map((x) => x.id).join(", ")})`);
      if (other === obj) throw new Error("boolean needs two different nodes");
      const mode = o.mode ?? o.op ?? "subtract";
      const before = mesh.stats().triangles;
      mesh = booleanMesh(mesh, other.mesh, mode);
      produced = `${mode} "${withId}" (${before} tris -> ${mesh.stats().triangles} tris)`;
      break;
    }
    case "solidify":
      mesh = solidify(mesh, Number(o.thickness ?? 0.5));
      produced = `solidified ${o.thickness ?? 0.5}mm`;
      break;
    case "mirror": {
      const before = mesh.stats().triangles;
      const merge = !o["no-merge"];
      mesh = mirrorMesh(mesh, o.axis ?? "x", { merge });
      if (mesh.__mirrorStraddles) {
        warnings.push("mirror: the mesh crosses the mirror plane, so copies overlap; pass a mesh on one side, or use --no-merge to keep both shells");
      }
      produced = `mirrored on ${o.axis ?? "x"} (${before} -> ${mesh.stats().triangles} tris)`;
      break;
    }
    case "crease": {
      const set = selectFaces(mesh, where ?? "all");
      mesh = setCrease(mesh, set, Number(o.value ?? 1));
      produced = `creased ${set.size} faces`;
      break;
    }
    case "smooth": {
      const set = selectFaces(mesh, where ?? "all");
      const it = Number(o.iterations ?? 1);
      for (let i = 0; i < it; i++) mesh = smoothVertices(mesh, set, Number(o.strength ?? 0.5));
      produced = `smoothed ${set.size} faces x${it}`;
      break;
    }
    case "delete": {
      const set = selectFaces(mesh, where ?? "all");
      mesh = deleteFaces(mesh, set);
      produced = `deleted ${set.size} faces`;
      break;
    }
    default:
      throw new Error(`unknown op "${opName}"`);
  }
  const v = mesh.validate();
  if (o.json) {
    console.log(JSON.stringify({ node: nodeId, op: opName, produced, ...mesh.stats(), watertight: v.watertight, warnings }, null, 2));
  } else {
    console.log(`  ${nodeId}: ${produced} · ${mesh.stats().triangles} tris · ${v.watertight ? "watertight" : "open shell"}`);
    printWarnings(warnings);
  }

  if (o.out) {
    // --out is always a mesh file (OBJ text). Swap a .json/.stl/etc. suffix for
    // .obj so nobody saves OBJ data under a scene's .json name; --save writes
    // the scene instead.
    const outFile = /\.obj$/i.test(o.out) ? o.out : o.out.replace(/\.[^.\\/]+$/, "") + ".obj";
    fs.writeFileSync(outFile, meshToOBJ(mesh, nodeId));
    console.log(`  wrote ${outFile} (mesh; use --save to bake into the scene)`);
  }
  if (o.save) {
    const assets = path.join(baseDir, "assets");
    fs.mkdirSync(assets, { recursive: true });
    const name = `${nodeId}-${opName}.obj`;
    const rel = path.join("assets", name);
    fs.writeFileSync(path.join(baseDir, rel), meshToOBJ(mesh, nodeId));
    const node = json.nodes.find((n) => n.id === nodeId);
    node.base = { type: "file", src: rel, translate: [0, 0, 0] };
    delete node.modifiers;
    // The op ran in world space, so the baked mesh already includes the
    // transform. Keeping it would apply the offset twice.
    delete node.transform;
    delete node.at;
    delete node.rotation;
    delete node.scale;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
    console.log(`  baked into ${rel} and saved ${path.basename(file)}`);
  }
}

async function cmdRender(scene, file, o) {
  const sizeFlag = o.size ?? o.width;
  let width = o.width ? Number(o.width) : null;
  let height = o.height ? Number(o.height) : null;
  if (typeof o.size === "string" && o.size.includes("x")) {
    const [w, h] = o.size.split("x").map(Number);
    width = w;
    height = h;
  } else if (o.size && !width) {
    width = height = Number(o.size);
  }
  width = width ?? scene.render.size[0];
  height = height ?? scene.render.size[1];
  const samples = Number(o.samples ?? scene.render.samples);
  const engine = o.engine ?? (o.path ? "path" : scene.render.engine);
  const spp = Number(o.spp ?? scene.render.spp);
  const bounces = Number(o.bounces ?? scene.render.bounces);
  const denoise = o["no-denoise"] ? false : undefined;
  const camera = o.camera ? scene.cameras.find((c) => c.id === o.camera) : scene.cameras[0];
  if (o.camera && !camera) throw new Error(`no camera "${o.camera}" (have: ${scene.cameras.map((c) => c.id).join(", ")})`);
  const out = o.out ?? file.replace(/\.json$/i, ".png");
  const exposure = o.exposure ? Number(o.exposure) : undefined;
  const stats = await renderToFile(scene, out, {
    width, height, samples, engine, spp, bounces, denoise, camera, exposure,
    threads: o.threads === "auto" ? "auto" : o.threads ? Number(o.threads) : undefined,
  });
  if (o.json) {
    console.log(JSON.stringify({ ...stats, file: out, warnings: scene.warnings }, null, 2));
  } else {
    const p = stats.phases;
    const label = stats.engine === "path" ? `${stats.spp} spp` : `${samples}x SS`;
    console.log(`\n  rendered ${width}x${height} (${label}) · ${stats.triangles.toLocaleString()} tris · ${secs(stats.ms)}`);
    console.log(`  ${path.resolve(out)}`);
    if (!o.quiet) {
      if (stats.engine === "path") {
        console.log(`  geometry ${p.geometry}ms · bvh ${p.bvh}ms · trace ${p.trace}ms · denoise ${p.denoise}ms · resolve ${p.resolve}ms\n`);
      } else {
        console.log(`  geometry ${p.geometry}ms · shadow ${p.shadow}ms · raster ${p.raster}ms · resolve ${p.resolve}ms · ${stats.threads} thread${stats.threads === 1 ? "" : "s"}\n`);
      }
    } else {
      console.log("");
    }
  }
  printWarnings(scene.warnings);
  return stats;
}

async function cmdTurntable(scene, file, o) {
  const frames = Number(o.frames ?? 48);
  const width = Number(o.size ?? 640);
  const height = Number(o.height ?? width);
  const samples = Number(o.samples ?? 1);
  const out = o.out ?? file.replace(/\.json$/i, ".mp4");
  const camera = scene.cameras[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lm-turntable-"));
  const target = camera.lookAt;
  const offset = v3.sub(camera.position, target);
  console.log(`\n  turntable: ${frames} frames at ${width}x${height}`);
  for (let i = 0; i < frames; i++) {
    const rot = mat4RotateY((i / frames) * Math.PI * 2);
    const pos = v3.add(target, mat4TransformPoint(rot, offset));
    await renderToFile(scene, path.join(dir, `f${String(i).padStart(4, "0")}.png`), {
      width, height, samples,
      camera: { ...camera, position: pos },
    });
    process.stdout.write(`\r  frame ${i + 1}/${frames}`);
  }
  process.stdout.write("\n");
  const ff = spawnSync("ffmpeg", [
    "-y", "-framerate", "24", "-i", path.join(dir, "f%04d.png"),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-q:v", "3", out,
  ], { encoding: "utf8" });
  if (ff.status !== 0) throw new Error(`ffmpeg failed: ${ff.stderr?.split("\n").slice(-3).join(" ")}`);
  console.log(`  ${path.resolve(out)}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

// Rebuild (and optionally re-render) whenever the scene or one of its assets
// changes. Polling rather than inotify: it also works for files that are
// replaced by an editor's atomic save, which is the common case on Android.
function cmdWatch(o, rest) {
  const file = (o._ && o._[0]) ?? rest.find((x) => x && !x.startsWith("-"));
  if (!file) throw new Error("usage: lm watch scene.json [--render] [--size 640] [--samples 1]");
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`no file "${file}"`);
  const doRender = !!(o.render || o.r);
  const size = Number(o.size ?? 640);
  const samples = Number(o.samples ?? 1);
  const out = o.out ?? path.join(path.dirname(abs), path.basename(abs).replace(/\.json$/i, "") + ".preview.png");
  const watched = new Set();

  for (const f of [abs]) if (!watched.has(f)) { watched.add(f); fs.watchFile(f, { interval: 250 }, schedule); }

  function schedule() {
    clearTimeout(schedule.timer);
    schedule.timer = setTimeout(build, 120);
  }

  function watchFiles(files) {
    for (const f of [abs, ...files]) {
      if (watched.has(f)) continue;
      watched.add(f);
      if (!fs.existsSync(f)) continue;
      fs.watchFile(f, { interval: 250 }, schedule);
    }
  }

  let running = false;
  let queued = false;

  async function build() {
    if (running) { queued = true; return; }
    running = true;
    const started = Date.now();
    try {
      const warnings = [];
      const { json, baseDir } = readScene(abs);
      const scene = buildScene(json, { baseDir, warnings });
      const assets = [];
      for (const n of json.nodes ?? []) {
        if (n.base?.type === "file" && n.base.src) assets.push(path.resolve(baseDir, n.base.src));
      }
      watchFiles(assets);
      const issues = [];
      for (const ob of scene.objects) {
        const v = ob.mesh.validate();
        if (v.nonManifoldEdges) issues.push(`${ob.id}: ${v.nonManifoldEdges} non-manifold edges`);
        else if (!v.watertight) issues.push(`${ob.id}: ${v.openEdges} open edges`);
      }
      let render = null;
      if (doRender) {
        const stats = await renderToFile(scene, out, { width: size, height: size, samples });
        render = { file: out, ms: stats.ms, triangles: stats.triangles };
      }
      const ms = Date.now() - started;
      if (o.json) {
        console.log(JSON.stringify({ file: abs, objects: scene.stats.objects, triangles: scene.stats.triangles, issues, warnings, render, ms }));
      } else {
        const time = new Date().toLocaleTimeString();
        console.log(`\n[${time}] ${scene.stats.objects} objects · ${scene.stats.triangles.toLocaleString()} tris · ${issues.length ? `${issues.length} issue(s)` : "clean"} · ${ms} ms`);
        for (const issue of issues) console.log(`  ! ${issue}`);
        printWarnings(warnings);
        if (render) console.log(`  ${path.resolve(render.file)}`);
      }
    } catch (err) {
      if (o.json) console.log(JSON.stringify({ file: abs, error: err.message }));
      else console.log(`\n[${new Date().toLocaleTimeString()}] error: ${err.message}`);
    } finally {
      running = false;
      if (queued) {
        queued = false;
        setTimeout(build, 60);
      }
    }
  }

  const stop = () => {
    for (const f of watched) fs.unwatchFile(f);
    clearTimeout(schedule.timer);
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.log(`  watching ${path.relative(process.cwd(), abs)}${doRender ? ` -> ${path.relative(process.cwd(), out)}` : ""} (ctrl-c to stop)`);
  build();
  return new Promise(() => {});
}

function cmdExport(scene, file, o) {
  const format = String(o.format ?? "stl").toLowerCase();
  const base = o.out ?? file.replace(/\.json$/i, "");
  const out = format === "obj" ? withExt(base, ".obj") : format === "glb" ? withExt(base, ".glb") : withExt(base, ".stl");
  if (format === "obj") {
    const r = exportOBJ(scene, out);
    if (!o.json) console.log(`  wrote ${out} (+ .mtl) · ${r.objects} objects`);
    else console.log(JSON.stringify(r));
  } else if (format === "stl") {
    const r = exportSTL(scene, out, { ascii: !!o.ascii });
    if (!o.json) console.log(`  wrote ${out} · ${r.triangles.toLocaleString()} triangles`);
    else console.log(JSON.stringify(r));
  } else if (format === "glb" || format === "gltf") {
    const r = exportGLB(scene, out);
    if (!o.json) console.log(`  wrote ${out} · ${r.triangles.toLocaleString()} triangles · ${(r.bytes / 1024).toFixed(0)} kB`);
    else console.log(JSON.stringify(r));
  } else {
    throw new Error(`unknown format "${format}" (obj, stl, glb)`);
  }
}

function withExt(base, ext) {
  return base.toLowerCase().endsWith(ext) ? base : base + ext;
}

async function cmdRun(o, rest) {
  const script = o._[0] ?? rest.find((x) => x && !x.startsWith("-"));
  if (!script) throw new Error("usage: lm run script.js [--out scene.json]");
  const abs = path.resolve(script);
  const mod = await import(pathToFileURL(abs).href + "?t=" + Date.now());
  const api = { Mesh, primitives: PRIMITIVES, ops: { extrudeFaces, insetFaces, solidify, mirrorMesh, setCrease, smoothVertices } };
  const scene = typeof mod.default === "function" ? await mod.default(api) : mod.default;
  if (!scene || typeof scene !== "object") throw new Error("script must export a scene object (or a function returning one)");
  const out = o.out ?? abs.replace(/\.[^./]+$/, "") + ".json";
  fs.writeFileSync(out, JSON.stringify(scene, null, 2) + "\n");
  console.log(`  wrote ${out}`);
  return out;
}

function cmdNew(o) {
  const dir = path.resolve(o._[0] ?? o.name ?? "part");
  const name = o.name ?? path.basename(dir);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  const sceneFile = path.join(dir, "scene.json");
  if (fs.existsSync(sceneFile) && !o.force) throw new Error(`${sceneFile} exists (use --force)`);
  fs.writeFileSync(sceneFile, JSON.stringify(template(name), null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "README.md"), `# ${name}\n\nA logic-metals part.\n\n\`\`\`sh\nlm build scene.json\nlm render scene.json -s 900\nlm export scene.json --format stl\n\`\`\`\n\nUnits are millimetres, Y is up.\n`);
  console.log(`  created ${path.relative(process.cwd(), dir)}/scene.json (+ assets/)`);
  console.log(`  next: lm render ${path.join(path.relative(process.cwd(), dir), "scene.json")}`);
  return sceneFile;
}

function template(name) {
  return {
    version: SCENE_VERSION,
    name,
    materials: [
      { id: "metal", base: "#c9ced6", metallic: 1, roughness: 0.24 },
      { id: "paint", base: "#c8102e", metallic: 0.6, roughness: 0.3, coat: 0.6 },
    ],
    nodes: [
      {
        id: "body", type: "mesh",
        base: { type: "box", size: [40, 24, 40] },
        modifiers: [
          { type: "crease", select: "all", value: 0.75 },
          { type: "subsurf", levels: 2 },
        ],
        material: "metal",
        transform: { location: [0, 18, 0], rotation: [0, 20, 0] },
      },
      {
        id: "cam", type: "camera", lens: 60,
        at: [110, 70, 120], look: "body",
      },
      { id: "key", type: "light", kind: "sun", direction: [-0.5, -1, -0.35], intensity: 3, color: "#fff3e6" },
      { id: "fill", type: "light", kind: "sun", direction: [0.8, -0.2, 0.4], intensity: 0.8, color: "#cfe0ff", castShadow: false },
    ],
    render: { engine: "fast", size: [900, 900], samples: 2, exposure: 1 },
  };
}

function doctor() {
  const ok = (v) => (v ? "+" : "-");
  console.log(`\n  logic-metals doctor\n`);
  console.log(`  ${ok(true)} node ${process.version}`);
  console.log(`  ${ok(true)} ${os.cpus().length} cores · ${Math.round(os.totalmem() / 1e6)} MB RAM (${Math.round(os.freemem() / 1e6)} MB free)`);
  try {
    const s = fs.statfsSync(process.cwd());
    console.log(`  ${ok(s.bavail > 0)} disk ${(s.bavail * s.bsize / 1e9).toFixed(1)} GB free`);
  } catch {}
  const ff = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  console.log(`  ${ok(ff.status === 0)} ffmpeg ${ff.status === 0 ? (ff.stdout.split("\n")[0].match(/[\d.]+/)?.[0] ?? "") : "not found (only needed for turntables)"}`);
  console.log(`  ${ok(true)} renderer: fast rasterizer, ${process.platform}\n`);
}

function schema() {
  console.log(`
  logic-metals scene/1 — quick reference

  primitives   box size:[x,y,z]
               cylinder radius, radiusTop, depth, segments, axis
               sphere radius, segments, rings
               torus major, minor, segments, sides, axis
               plane size:[x,z], segments:[x,z]
               tube path:[[x,y,z]...], radius, segments

  modifiers    mirror axis · array count/offset or count/angle/axis
               solidify thickness · subsurf levels · crease select/value
               bevel width · smooth iterations/strength

  ops          lm op extrude|inset|bevel|solidify|mirror|crease|smooth|delete
               lm op boolean --node a --with b --mode subtract|union|intersect

  selectors    "all" · {tag} · {material} · {normal, tolerance|angle}
               {box:{min,max}} · {plane:{point,normal,tolerance}}
               {boundary:true} · {index:[...]} · {grow:n} · {not:...}
               {and:[...]} · {or:[...]} · {from:...} · {connected:true}

  nodes        mesh (base, modifiers, material, transform)
               camera (at, look, lens, sensor, ortho)
               light (sun: direction/intensity/color | point/area: at/intensity/radius)
               empty

  See docs/FORMAT.md for the full format.
`);
}

function help() {
  console.log(`
  logic-metals — 3D modeling from the terminal

  usage
    lm new <dir>                    scaffold a scene
    lm build <scene.json>           evaluate + validate the scene
    lm info <scene.json>            objects, counts, bounds
    lm select <scene.json> --node id --where '<selector>'
    lm op <op> <scene.json> --node id [--where ...] [--out file.obj|--save]
           boolean:    lm op boolean <scene.json> --node a --with b --mode subtract|union|intersect
           mirror:     lm op mirror <scene.json> --node a [--axis x|y|z] [--no-merge]
           --out writes a mesh .obj; --save bakes into assets/ and rewrites the scene
    lm render <scene.json> [-o out.png] [-s 900] [--samples 2] [--camera id]
                            [--engine fast|path] [--spp 24] [--bounces 5] [--no-denoise]
    lm turntable <scene.json> [--frames 48] [--out spin.mp4]
    lm watch <scene.json> [--render] [--size 640] [--samples 1]
    lm export <scene.json> --format obj|stl|glb [-o file]
    lm run <script.js>              build a scene from JS
    lm doctor                       check the machine
    lm schema                       scene format cheat sheet

  every command takes --json for agent-friendly output.
  units are millimetres, Y is up. see docs/FORMAT.md.
`);
}
