# Logic Metals

**A 3D creation suite for machines that think.** Blender's capability menu, as a
CLI: a scene is JSON plus a script, geometry is quad/n-gon meshes with a modifier
stack, and everything renders through a software rasterizer or a CPU path tracer.
Characters, cars, products, PCBs — no GUI, no binary project file, no npm
dependencies.

```
  ┌──────────────────────────────────────────┐
  │  L O G I C   M E T A L S                 │
  │  mesh · sculpt · rig · render · pcb      │
  └──────────────────────────────────────────┘
```

Sibling of [`logic-motion`](https://github.com/logicfracture01/logic-motion)
(video), `logic-edit` (editing) and `logic-audio` (sound). Same rules: plain
Node ≥18, text files you can diff and generate, deterministic output,
agent-readable docs and `--json` on every command.

- **Quad/n-gon kernel.** Geometry is polygons with half-edge adjacency, not
  triangle soup. Subdivision, extrusion, inset, solidify, bevel and n-gon
  booleans need real topology, so that is what the kernel stores.
- **Non-destructive.** An object is a base mesh plus a modifier stack. The base
  is never destroyed; edits are lines in `scene.json`.
- **Selectors, not clicks.** A terminal cannot hit a face, so every operation
  addresses geometry by predicate: `{"faces":{"normal":[0,1,0],"tolerance":0.05}}`.
  Every op returns a named selection later ops can reuse.
- **Zero dependencies.** Only Node. PNG is written with `node:zlib`; even the
  renderer is plain JavaScript.

## Status: v0.2 in progress — hard surface and final look

Implemented and tested in this build:

| Area | What works |
| --- | --- |
| Kernel | n-gon mesh, half-edge adjacency, weld, auto-smooth normals, manifold/orientation checks, signed volume |
| Primitives | box, cylinder/cone, sphere, torus, plane, tube (swept path), axis option, local offsets |
| Ops | extrude region, inset, bevel every edge (1–8 segments), solidify, mirror (seam-weld), radial/linear array, crease, smooth, delete, boolean (union/subtract/intersect) |
| Modifiers | mirror, array, solidify, bevel (chamfer/round, `segments`), subsurf (Catmull-Clark, creases), crease, smooth |
| Selection | by tag, material, normal, box, plane, boundary, index, random, grow, connected, not/and/or |
| Materials | Principled-style base/metallic/roughness/coat/emission, **procedural world-space textures** (checker, stripes, gradient, noise, fbm), **toon shading** with steps/highlight/rim |
| Render | `fast`: z-buffer, 2x SSAA, shadow map, GGX sun + point lights, IBL ambient and metal reflections, analytic ground, ACES tonemap, PNG |
| Render | `path`: CPU path tracer — GGX + Lambert, BVH, sun/point next-event estimation, environment light, Russian roulette, edge-aware denoise |
| Scene | nodes, transforms (TRS), cameras (perspective/ortho, look-at), sun/point/area lights, environment softboxes |
| I/O | OBJ + MTL export, OBJ import (geometry only — `usemtl`/MTL are ignored), binary+ASCII STL export/import, GLB export |
| CLI | `new build info select op render turntable watch export run doctor schema` |

Deliberately **not** in this version yet (see the roadmap): sculpt/dyntopo,
rigging and skinning, animation, PCB/Gerber, GLB import, FBX, UV unwrap and
image/normal/roughness texture maps, instancing, `lm mcp`, `lm diff` and
plugins. `lm build` reports unknown node types as skipped rather than
pretending.

A `bevel` is a chamfer by default (the classic bevel-then-subdivide workflow);
pass `segments` (op: `--segments N`, modifier: `"segments": N`, 1–8) to round
the edge in place. It needs a closed shell; an open surface is left untouched
with a warning instead of being torn apart.

Booleans are BSP-based and operate in world space on two evaluated nodes:

```sh
lm op boolean scene.json --node body --with bore --mode subtract --save
```

`--mode` is `subtract` (default), `union` or `intersect`. The operand keeps its
place in the scene, so hide it with `"visible": false` after baking. Results are
welded and T-junction stitched, which keeps them manifold for box/cylinder
cuts; very dense or coplanar inputs can still need cleanup. Prefer a few
hundred to a few thousand triangles per operand — cutting the 6k-triangle tire
takes ~12 s on this phone.

`lm op mirror` reflects a mesh across an axis plane through the origin and welds
only the vertices that sit on that plane, so a half-model touching the plane
becomes one closed shell while two disjoint copies stay separate. If the source
*crosses* the plane the copies would overlap; the op keeps both shells intact and
warns instead of welding them into a non-manifold mess. Build symmetric parts from
a half on one side, or pass `--no-merge` to skip the seam weld on purpose.

`--out` always writes a mesh file (the suffix becomes `.obj`). To bake a result
back into the scene instead, use `--save`.

Two engines render the same scene. `fast` is the modelling viewport: ~1 µs per
pixel and 8 s for the 900 px wheel. `path` is for the final look: physically
based, 20–50× slower, so run it at 320–480 px.

```sh
lm render examples/wheel/scene.json --engine path -s 384 --spp 16 -o still.png
```

## Install

```sh
git clone <your-repo> logic-metals
cd logic-metals
npm link          # puts `logic-metals` and `lm` on your PATH

lm doctor         # node version, cores, RAM, disk, ffmpeg
```

Node ≥18 is the only requirement. `ffmpeg` is optional (turntables only).

## Quick start

```sh
lm new bracket                 # scene.json + assets/
lm build bracket/scene.json    # evaluate, validate, report volumes
lm render bracket/scene.json   # -> bracket/scene.png
lm export bracket/scene.json --format stl
```

The shipped demo is a car wheel — 8 objects, 14k triangles, one shadow map:

```sh
lm build examples/wheel/scene.json   # 8 objects, all watertight
lm render examples/wheel/scene.json -o examples/wheel.png -s 900
lm turntable examples/wheel/scene.json --frames 48 --out wheel-spin.mp4
lm watch examples/wheel/scene.json --render --size 480
```

![car wheel](examples/wheel.png)

A second demo exercises the modelling and material breadth — a bevel+subsurf
cube with a checker-metal texture, a striped torus, a noise sphere and toon
materials:

```sh
lm render examples/showcase/scene.json -o examples/showcase.png -s 900
```

![showcase](examples/showcase.png)

## Scene format, in one screen

Units are **millimetres**, **Y is up**, right-handed. One file = one scene.

```json
{
  "version": "logic-metals/scene/1",
  "name": "wheel",
  "materials": [
    { "id": "rim", "base": "#d5d9df", "metallic": 1, "roughness": 0.11, "coat": 0.4 }
  ],
  "nodes": [
    {
      "id": "spokes", "type": "mesh", "material": "rim",
      "base": { "type": "box", "size": [3.4, 15.5, 3], "translate": [0, 11, 0] },
      "modifiers": [
        { "type": "array", "count": 5, "angle": 72, "axis": "x" },
        { "type": "crease", "select": "all", "value": 0.9 },
        { "type": "subsurf", "levels": 2 }
      ],
      "transform": { "location": [0, 34, 0] }
    },
    { "id": "cam", "type": "camera", "lens": 52, "at": [78, 52, 84], "look": [0, 28, 0] },
    { "id": "key", "type": "light", "kind": "sun", "direction": [-0.45, -1, -0.35],
      "intensity": 3.4, "color": "#fff6e8" }
  ],
  "render": { "engine": "fast", "size": [900, 900], "samples": 2, "exposure": 1.1 }
}
```

Full reference: [docs/FORMAT.md](docs/FORMAT.md). Modelling recipes and pitfalls:
[docs/AGENTS.md](docs/AGENTS.md).

## Commands

| Command | What it does |
| --- | --- |
| `lm new <dir>` | Scaffold a scene with a rounded cube, camera and two lights |
| `lm info <scene>` | Objects, verts/faces/tris, bounds, materials, cameras |
| `lm build <scene>` | Evaluate the stack, check watertightness, volume, issues (exit 2 on broken geometry) |
| `lm select <scene> --node id --where '<selector>'` | Inspect what a selector hits before you use it |
| `lm op <op> <scene> --node id [--where ...] [--out f.obj \| --save]` | One modeling operation; `--out` writes a mesh file (`.obj`), `--save` bakes into `assets/` and rewrites the scene JSON |
| `lm render <scene> [-s 900] [--samples 2] [-o f.png] [--threads N]` | Fast render |
| `lm render <scene> --engine path [--spp 24] [--bounces 5]` | CPU path tracer |
| `lm turntable <scene> [--frames 48]` | Orbit render → mp4 via ffmpeg |
| `lm watch <scene> [--render]` | Rebuild (and repaint a preview) whenever the scene or an asset changes |
| `lm export <scene> --format obj\|stl\|glb` | Export (OBJ also writes the MTL) |
| `lm run script.js` | Build a scene from a JS module (default export = scene or function) |
| `lm doctor` | Machine check |
| `lm schema` | Cheat sheet for the file format |

Every command accepts `--json`.

### Selector cheat sheet

```json
"all"
{ "tag": "cap-top" }
{ "material": "rim" }
{ "normal": [0, 1, 0], "tolerance": 0.05 }       // or "angle": 25
{ "box": { "min": [0, 0, 0], "max": [10, 10, 10] } }
{ "plane": { "point": [0, 0, 0], "normal": [0, 1, 0], "tolerance": 0.1 } }
{ "boundary": true }
{ "index": [3, 4] }
{ "grow": 1 }                                     // from the current selection
{ "not": { "tag": "top" } }
{ "or": [ ... ] }  { "and": [ ... ] }
```

## How the renderer works

Everything is software, on purpose — no GPU, no browser, no native module.

1. Every object is evaluated and flattened into world-space triangles.
2. A 1024² shadow map is rendered from the strongest shadow-casting sun.
3. Triangles are rasterized with a z-buffer at `samples`× (2× = 4× the pixels),
   with perspective-correct world position and normals per pixel. Shading is
   allocation-free and folds the GGX terms so a pixel costs one reciprocal
   instead of four; softbox reflections are looked up in a dot-product table.
   `--threads N` renders bands on worker threads (opt-in: workers cost ~1 s to
   start on a phone, so the single-threaded path is the default).
4. Shading: sun and point lights with GGX specular, image-based ambient light
   from a gradient environment plus softboxes, a reflection term that gives
   metals their streaks, optional coat, emission.
5. Pixels with no geometry get an analytic ground plane (with shadows) or the
   environment gradient.
6. Resolve: box downsample, ACES filmic tonemap, sRGB, PNG via `node:zlib`.

Try `node tools/ascii.js render.png` to inspect a render as ASCII in a terminal —
useful for agents that cannot view images.

## Measured limits on this machine

8 slow cores, ~1.7 GB RAM, ~2 GB disk: the 14k-triangle wheel at 900×900 with
2× SS takes ~8 s single-threaded (it was ~29 s before the shading pass), and
`lm render` now prints a geometry/shadow/raster/resolve breakdown. Keep working
previews at 512–640 and 1× SS; keep scenes under ~300k triangles. Geometry and
the shadow map are cached across `turntable` frames, which are camera-only.

Worker threads are opt-in (`--threads N`) because this phone gives background
threads a fraction of the CPU and worker isolates take ~1 s to start.

The path tracer builds a median-split BVH (~0.2 s for the wheel) and costs
roughly 15 µs per camera path here: 320×320 at 12 spp is ~20 s, 480×480 at 24 spp
is ~2 min. It allocates only typed arrays, so a 14k-triangle scene stays far
below the 200 MB ceiling.

## Roadmap

- **v0.2** hard surface + shading: multi-segment bevel, curve objects and text,
  image textures, HDR studio env, decals, `lm anim-render`. Shipped early from
  this list: procedural textures, toon shading, the CPU path tracer and its
  denoiser, and n-gon booleans.
- **v0.3** characters: sculpt brushes + dyntopo, hair curves, armature, auto and
  painted skin weights, FK/IK, shape keys, toon shading with outlines.
- **v0.4** animation + interchange: keyframes and easing, expression drivers, NLA,
  constraints, GLB skin/animation export and import.
- **v0.5** PCB: board object, footprint library, traces/vias/zones, DRC, Gerber +
  Excellon export, 3D board render.
- **v1.0** `lm mcp` server, asset library, instancing, `lm diff`, plugins.

Details and risks: [PLAN.md](PLAN.md).

## Tests

```sh
npm test
```

52 tests cover primitive volumes against analytic formulas, manifold checks,
extrude/inset/solidify/mirror/array, Catmull-Clark with creases, selectors,
STL/OBJ round-trips, GLB container validity, scene evaluation and the renderer.

## License

MIT.
