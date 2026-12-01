# Logic Metals — design plan v1 (general 3D, for approval)

> **Status 2026-11-30:** v0.1 (the kernel + fast renderer + wheel demo) is built
> and tested — see README.md for the exact subset that shipped. A second pass
> that night made the renderer ~3x faster (folded GGX, softbox lookup table,
> allocation-free pixel path), added the `bevel` modifier and `lm watch`, and
> made worker-thread rendering opt-in. This document remains the roadmap.

**A 3D creation suite for machines that think.** Blender's capability menu, as a
CLI: a scene is JSON + script, geometry is quad/n-gon meshes with a modifier
stack, characters get sculpting and rigs, cars get hard-surface tools and studio
lighting, PCBs get a board object that exports Gerber, and everything renders
through a software rasterizer (seconds) or a CPU path tracer (minutes).

Zero npm dependencies. Plain Node ≥18. Text files you can diff, commit, and
generate from code. Sibling of `logic-motion`, `logic-edit`, `logic-audio`.

```
  ┌──────────────────────────────────────────┐
  │  L O G I C   M E T A L S                 │
  │  mesh · sculpt · rig · render · pcb      │
  └──────────────────────────────────────────┘
```

Honest framing up front: Blender is ~30 years and millions of lines. This targets
the *same menu of capabilities* delivered in layers — a credible subset you can
drive from a terminal, adding depth every milestone. Section 8 says exactly what
will be missing, and section 9 says what the phone can physically do.

---

## 1. Capability map (Blender → logic-metals)

| Blender area | logic-metals | Milestone |
| --- | --- | --- |
| Object mode, collections, parenting | Scene graph, node paths, instancing | v0.1 |
| Edit mode: extrude, inset, bevel, loop cut, bridge, knife | Selection DSL + mesh ops | v0.1–v0.2 |
| Modifiers (Subsurf, Mirror, Solidify, Bevel, Array, Boolean, Displace) | JSON modifier stack, non-destructive | v0.1–v0.2 |
| Sculpt mode | Brush engine + dyntopo + multires deltas | v0.3 |
| Curves, text, hair | Bezier curves, text→mesh, hair strands | v0.2–v0.3 |
| Armature, weights, IK, shape keys | Rig JSON, auto+manual weights, FK/IK, shape keys | v0.3 |
| Shading: Principled, node graphs, textures | PBR + procedural node graph; toon mode | v0.2–v0.3 |
| EEVEE (fast preview) | `fast`: z-buffer rasterizer w/ shadows, AO, toon | v0.1 |
| Cycles (final) | `path`: CPU path tracer, BVH, MIS, denoise, HDR env | v0.2 |
| Animation: F-curves, NLA, drivers | Keyframe channels, expressions, NLA strips | v0.4 |
| Render output: PNG/EXR/video | PNG, Radiance HDR, mp4 via ffmpeg | v0.1 |
| Import/export | OBJ, STL, PLY, GLB/glTF 2.0 (meshes + skins + anims) | v0.1–v0.4 |
| Cars | hard surface = bevel/crease/subdiv + studio env + decals | v0.2 |
| Anime characters | toon shading + inverted-hull outline, hair curves, shape keys | v0.3 |
| PCB design | `board` object → Gerber + drill + 3D render | v0.5 |
| Addons / UI | `lm run script.js` JS API + `lm mcp` tools | v0.1 / v1.0 |

---

## 2. Kernel decisions (the parts that are expensive to change later)

**Polygon meshes, not triangle soup.** `Mesh` = vertices, n-gon polygons, per-loop
attributes (UV, normal, color, crease, bevel weight), vertex groups (skin
weights), face material slots, shape keys. Adjacency (half-edge) is derived and
cached. Triangles exist only at render/export time. Catmull-Clark subdivision,
bevel, dissolve, loop cut and ngon booleans all need real topology — starting
with triangles would mean rewriting at v0.2.

**Non-destructive stack.** An object = `base` (primitive / imported mesh /
generator) + `modifiers[]`, evaluated top-down, then baked. Matches the family
rule (logic-edit never touches sources; here, features never destroy the base).

**Selectors, not indices.** A CLI cannot click a face, so every op addresses
geometry by predicate. This is the single most important UX decision:

```json
{ "op": "extrude", "select": { "faces": { "normal": [0,1,0], "tolerance": 0.2,
                                          "connected": true } }, "distance": 12 }
```

Selector vocabulary: `byTag`, `byMaterial`, `byNormal`, `byPlane`, `byBox`,
`byCone`, `boundary`, `nonManifold`, `connected`, `grow`, `shrink`, `linkedFlat`,
`sharp`, `random(seed,n)`, `index`. Every op returns a named selection it
produced (`"out": "rim"`), so later ops can address it: `{"byTag":"rim"}`.

**Stable ids.** Every object, modifier, material, bone and shape key has a
string id. Files are hand-editable and mergeable.

**Determinism.** Fixed RNG seeds, sorted exports, stable JSON key order, no
timestamps in binaries. Same scene → byte-identical PNG/GLB.

---

## 3. Scene format

One `scene.json` (+ optional `assets/` for images, imported meshes, sculpt
layers) per project. Millimetres, Y-up, right-handed for modeling; camera and
render settings live in the same file.

```json
{
  "$schema": "logic-metals/scene/1",
  "name": "bike",
  "collections": { "body": ["frame", "tank"] },
  "materials": [
    { "id": "paint", "type": "principled", "base": "#c8102e", "metallic": 0.9,
      "roughness": 0.25, "coat": 1.0,
      "graph": ["bump", ["noise", { "scale": 40 }], 0.02] },
    { "id": "toon-skin", "type": "toon", "base": "#ffe0d0", "ramp": [[0.3,"#c99"], 1.0],
      "outline": { "color": "#2a1a1a", "width": 1.2 } }
  ],
  "nodes": [
    { "id": "frame", "type": "mesh", "base": { "type": "primitives.tube",
        "path": [[0,0,0],[0,40,10]], "radius": 3, "segments": 24 },
      "modifiers": [
        { "type": "mirror", "axis": "x" },
        { "type": "bevel", "width": 0.8, "segments": 3, "angle": 30 },
        { "type": "subsurf", "levels": 2, "render": 3, "creases": true }
      ],
      "material": "paint" },
    { "id": "rig", "type": "armature", "bones": [
        { "name": "hips", "head": [0,52,0], "tail": [0,60,0] },
        { "name": "spine", "parent": "hips", "head": [0,60,0], "tail": [0,72,0] } ] },
    { "id": "hero", "type": "mesh", "base": { "type": "file", "src": "assets/hero.glb" },
      "skinning": { "rig": "rig", "weights": "auto" },
      "shapeKeys": { "smile": { "src": "assets/smile.json" } } },
    { "id": "cam", "type": "camera", "lens": 50, "at": [3,1.6,4], "look": "hero",
      "dof": { "focus": "hero", "fstop": 2.0 } },
    { "id": "key", "type": "light", "kind": "area", "size": 4, "power": 800,
      "color": "#fff4e0", "at": [2,4,2] }
  ],
  "render": { "engine": "fast", "size": [1280,1280], "samples": 64,
              "env": { "hdri": "assets/studio.hdr", "strength": 1 },
              "frames": { "fps": 24, "range": [1, 120] } },
  "animation": { "channels": [
    { "target": "cam", "path": "location", "keys": [[1,[3,1.6,4]], [120,[0,2,6]]] } ] }
}
```

`lm run script.js` builds/edits this file through a JS API (`scene.add({...})`,
`lm.mesh.extrude(sel, 12)`, `lm.render("out.png")`) for anything too repetitive
to type.

---

## 4. Module map

```
bin/logic-metals.js       CLI entry (lm)
src/schema.js             validator, migrations, great error messages
src/math/                 vec2/3/4, mat4, quat, euler, ray, aabb, rng, noise
src/mesh/                 Mesh (ngon+halfedge), attrs, weld, triangulate, normals
src/ops/                  extrude, inset, bevel, loopcut, bridge, spin, subdivide,
                          solidify, mirror, knife, merge, dissolve, smooth
src/modifiers/            stack evaluator: subsurf, bevel, mirror, solidify, array,
                          boolean, displace, lattice, weighted normals, decimate
src/curve.js              beziers, arc/helix, curve→mesh, text→mesh, hair strands
src/sculpt.js             brushes (grab/smooth/inflate/flatten/pinch/crease),
                          dyntopo subdiv, multires delta layer
src/rig.js                bones, auto weights, FK/IK, constraints, shape keys
src/anim.js               channels, interpolation, expressions, NLA, drivers
src/shade/                node graph eval: principled, toon, procedural textures,
                          image sampling, normal/bump, emission, transmission
src/rt/                   BVH, ray/path integrator, sampling, lights, denoise
src/raster/               z-buffer preview: shadows, AO, toon, outlines, sections
src/image/                PNG encode/decode (zlib), HDR read/write, EXR via ffmpeg
src/export/               OBJ, STL, PLY, GLB/glTF (+skins, anims), USDZ later
src/import/               OBJ, STL, PLY, GLB, SVG curves, images
src/board/                PCB: footprints, traces, vias, zones, silk, Gerber,
                          Excellon drill, 3D assembly render
src/scene.js              graph, collections, instancing, evaluation, bake
src/render.js             engine orchestration, tiles, workers, video out
src/cli.js                commands, pretty output, --json everywhere
src/mcp.js                stdio MCP server (build/select/render/export tools)
docs/FORMAT.md            the schema, exhaustively
docs/AGENTS.md            how to model well: recipes for car / character / PCB
docs/RECIPES/             car body, anime head, rigging, product shot, board
examples/                 runnable scenes + expected renders for tests
```

---

## 5. CLI

```
lm new <name>                 scaffold scene.json + assets/
lm info                       objects, polycount, bounds, materials, memory
lm select <selector>          print matching faces/verts (ids + counts)
lm op <op> [flags]            edit the active object (--json for agents)
lm sculpt <brush> --where ... one stroke or a scripted stroke list
lm rig init/auto-weights/pose
lm anim key/set/eval
lm build                      evaluate stack, report non-manifold/open edges
lm render [-e fast|path] [-s 1280] [--frame 12] [-o out.png]
lm anim-render                frames -> mp4 (ffmpeg)
lm export obj|stl|ply|glb
lm board ...                  PCB: add-footprint, trace, via, zone, gerber, render
lm run script.js              JS API
lm mcp                        MCP server for agents
lm doctor                     node, ffmpeg, memory, cores, disk
```

Every command supports `--json` and exits 2 on invalid geometry. `lm build`
never silently produces garbage: open edges, flipped normals, degenerate faces
and (opt-in) self-intersections are reported with coordinates.

---

## 6. Rendering

**`fast` engine (v0.1).** Supersampled z-buffer rasterizer in pure JS: PBR-ish
metal/roughness, procedural and image textures, soft shadows from one or two
lights, SSAO, screen-space reflections on metallic surfaces, toon ramp +
inverted-hull outline, depth of field (accumulation), fisheye/ortho cameras,
section planes. Seconds at 720p. This is the workhorse for previews.

**`path` engine (v0.2).** CPU path tracer, 8 threads via `worker_threads`:
BVH with SAH, stratified/blue-noise sampling, next-event estimation, MIS,
multiple importance for environment, transmission/rough glass, thin-film-ish
metallic tint, hair/curve intersections, simple denoiser (bilateral + albedo
guide). Progressive tiles: see it refine, cancel anytime. 1080p at 128 samples:
minutes on this phone, not seconds — stated plainly, not promised otherwise.

Output: 8/16-bit PNG, Radiance `.hdr`, and frame sequences to mp4 via ffmpeg.

---

## 7. Milestones

**v0.1 — kernel + fast renderer (first build).**
Scene graph, validator, Mesh (ngon + halfedge), primitives, selection DSL,
extrude/inset/bevel/mirror/solidify/loopcut, modifier stack with subsurf,
materials (principled + a few procedurals), `fast` renderer with shadows and
AO, cameras/lights, PNG out, OBJ/STL/PLY/GLB import+export, `new/info/build/
render/export/run/doctor`, tests, and one hard-surface demo (a car wheel or a
drone shell) with a committed render.

**v0.2 — hard surface, shading, path tracing.**
Boolean (ngon BSP + cleanup), array/displace/lattice/weighted-normal, curve
objects + text, full procedural node graph, image textures, HDR environment,
path tracer + denoiser, studio lighting rigs, decals via projection, panel
gaps, bevel/crease workflow, `lm anim-render`. Demo: car body panel with a
studio hero shot. *Shipped so far:* the CPU path tracer + denoiser, procedural
textures, toon shading, single-segment bevel, and n-gon booleans (union,
subtract, intersect) with T-junction stitching. *Still open:* multi-segment
bevel, curve/text objects, image textures, HDR env, decals, `lm anim-render`.

**v0.3 — characters.**
Sculpt brushes + dyntopo + multires deltas, curves for hair, armature + auto
weights + manual weight ops + FK/IK, shape keys, toon material with outlines,
facial expression library. Demo: anime head/character bust, rigged, posed,
toon-rendered.

**v0.4 — animation + interchange.**
Keyframes with easing, expression drivers, NLA strips, constraints (track-to,
copy, limit), camera rigs, motion blur, GLB skin+animation export, glTF
animation import. Demo: turntable + a short rigged animation to mp4.

**v0.5 — PCB.**
Board object (outline, layers, mounting holes), footprint library (0402/0603/
0805, SOT-23, SOIC, QFP, headers), traces/vias/zones, silkscreen text, DRC
(min trace width, clearance, hole fit), Gerber RS-274X + Excellon drill output,
3D board render with components. Demo: a real 2-layer board, opened in a Gerber
viewer, rendered assembled.

**v1.0 — suite.**
`lm mcp` server, asset library, scene templates, instancing/collections polish,
docs + recipes, performance pass, `lm diff` (geometry/scene diff), USDZ/glTF
variants, plugin hook (`lm.plugin()`).

---

## 8. What will be missing (deliberately)

- NURBS/STEP/CAD interchange, precise CSG tolerances, FBX, USD, VDB volumes.
- Physics: cloth, fluid, rigid-body sim (v1+ maybe; not promised).
- GPU rendering, EEVEE-quality realtime, video-texture compositing.
- Addon ecosystem, asset store, GUI, viewport navigation.
- Hair/particle *simulation* (strands are authored, not simulated, until later).
- Retopology automation, UV unwrapping solver (UVs are authored/projected or
  imported; smart-project via box/cylindrical/planar projection only).

## 9. What this phone can actually do (measured limits)

This machine: 8 cores, ~1.7 GB RAM total, ~340 MB free, 2.0 GB disk free.
Therefore: keep scenes under ~300k triangles for `fast`, ~50k for `path`;
render at 512–1024 px in working previews, 1280–1920 for finals; sculpt meshes
under ~150k tris; keep assets lightweight. Node heap will be capped and the CLI
will refuse obviously impossible jobs with a suggestion (decimate, lower
samples, smaller frame) instead of dying.

---

## 10. Risks

| Risk | Handling |
| --- | --- |
| ngon booleans corrupt topology | Cleanup pass (merge by distance, dissolve degenerate, fix winding), manifold report; booleans flagged "best effort" until v0.2 tests pass; voxel remesh fallback for sculpt use. |
| CPU path tracing too slow to be fun | `fast` is the default engine; path is progressive with tiles and cancel; resolution/sample presets tuned to device. |
| Memory ceiling on phone | typed arrays everywhere, stream tiles, dispose intermediate buffers, hard caps with clear errors. |
| Auto skin weights are poor | distance+geodesic heuristic, then `lm rig weight` brush-style ops and per-bone falloff overrides; document the manual path. |
| PCB scope explosion | It's a *generator + exporter*, not a router: no autorouting, no schematic editor, no netlist capture in v0.5 (footprints + traces + DRC only). |
| Two renderers to maintain | They share the `shade/` module and camera/scene code by design; only the integrator differs. |
| Scope creep | This milestone list is the contract; anything past v0.5 is "later". |

---

## 11. Decisions I need from you

1. **Start v0.1 now?** (recommended: kernel + fast renderer, so you can see a
   render this session)
2. **First demo scene** — car wheel/body panel, anime head bust, or a PCB?
   (It only changes the example, not the kernel.)
3. **Renderer priority** — `fast` first (recommended) or path tracer first?
