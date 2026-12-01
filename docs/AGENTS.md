# Working with logic-metals (for agents)

Read this before writing a scene. The kernel is small; the rules below prevent
most bad output.

## The loop

```sh
lm watch scene.json --render --size 480   # rebuild + preview on every save
lm build scene.json                 # does it evaluate? is it watertight?
lm select scene.json --node id --where '{"tag":"top"}'   # what will my op hit?
lm op extrude scene.json --node id --where '...' --distance 4 --save
lm op boolean scene.json --node body --with bore --mode subtract --save
lm build scene.json
lm render scene.json -s 640 --samples 1 -o check.png
lm render scene.json -s 384 --engine path --spp 16 -o still.png  # final look
```

`--json` on any command gives machine-readable output. Exit code 2 from
`lm build` means non-manifold or degenerate geometry: fix it, do not render it.

## Hard rules

1. **Millimetres, Y up, right-handed.** A 40 mm cube is `size: [40, 40, 40]`.
   Ground is `y = 0`. Camera `look` can be a node id.
2. **Rotations are Euler XYZ in degrees**, applied X then Y then Z.
3. **Object transforms are world-space and independent.** There is no parenting
   in v0.1, so an assembly offset must be repeated in every node's
   `transform.location` (the wheel repeats `[0, 34, 0]` for every part).
4. **`base.translate` happens before modifiers.** This is how you move a box
   off-centre and then radial-array it around the origin. `transform` happens
   after the stack, so it cannot do that.
5. **`axis` points primitives along X/Y/Z.** Cylinders and tori are built along
   Y unless told otherwise; a wheel axle wants `"axis": "x"`.
6. **Subsurf shrinks.** Catmull-Clark on a 2 mm cube gives ≈ 3.33 mm³, not 8.
   Add `crease` (0.8–1) on the edges that must stay sharp, or compensate the
   dimensions. Do not subsurf a part whose exact size matters without checking
   `lm build` afterwards.
7. **Crease is per-face-edge.** `{ "type": "crease", "select": "all", "value": 1 }`
   creases every edge of the selection. For a box that means all 12 edges.
8. **Tags survive ops.** Extruding a `cap-top` face keeps the tag; new walls
   inherit the face tag too. Name your tags early if later ops depend on them.
9. **Selectors are predicates, not clicks.** `{"normal":[0,1,0],"tolerance":0.05}`
   means `dot >= 0.95`. Prefer `tag`, `material` and `box` over normals for
   anything that must be stable after an edit.
10. **One material per object** in the scene format. Split the part into several
    nodes when regions need different materials.
11. **Booleans run in world space on two evaluated nodes.** Use
    `lm op boolean --node a --with b --mode subtract|union|intersect --save`.
    The result is baked and the node's transform is dropped (the vertices
    already include it), so do not re-apply the location afterwards. Hide the
    operand with `"visible": false`; it stays in the scene. The cut is only as
    clean as the inputs: keep both closed and avoid exactly coplanar faces.

## Recipes

**Hard-surface part (car body, enclosure, bracket).**
Primitive or extruded profile → `bevel` the sharp edges (0.5–2 mm) → `subsurf`
2 → optional `mirror` for symmetry → inspect volume and silhouette in a 640 px
render. Keep the render camera at 35–60 mm; 20 mm distorts, 100 mm flattens.
`bevel` is a chamfer: it needs a closed shell, and a `subsurf` after it turns the
chamfer into a rounded edge. Do not bevel a plane.

**Hole or recess (bolt hole, vent, port).**
Make a closed cutter sized 0.1 mm over the hole (a cylinder for round, a box for
square), put it in the scene as its own node, then
`lm op boolean --node body --with cutter --mode subtract --save`. The cut is
world-space: both nodes are evaluated with their transforms first, so place the
cutter where the hole goes. Hide the cutter (`"visible": false`) after baking.
Use `union` to fuse two parts, `intersect` to keep the shared volume. Keep
operands below a few thousand triangles; check `lm build` for watertightness.

**Turned part (wheel, flange, vase).**
`cylinder` with `axis`, or a `tube` path for a profile sweep. Subsurf 1 with
crease 0.8 keeps the rim edge; add small tori for lips and rings.

**Assembly (wheel).**
Build in local space around the origin, then give every node the same
`transform.location`. Radial patterns come from
`{ "type": "array", "count": 5, "angle": 72, "axis": "x" }` plus
`base.translate` to offset the seed part.

**Character bust (v0.1 approximation).**
`sphere` → `subsurf` 2 → `smooth` selected regions → separate nodes for hair and
eyes. Sculpt brushes and rigs are v0.3; do not promise them yet.
`material: { "type": "toon", "steps": 3 }` now gets banded sun light, a hard
highlight and a rim in the `fast` engine; the `path` engine shades it physically.

**Product shot.**
Three-light studio: one shadow-casting sun, one cool fill, environment softboxes
as strip lights (they are what make metal read as metal). Matte ground, exposure
1.0–1.2, 900 px at 2× SS.

## What this version cannot do

No UV unwrapping, image textures, transparency, sculpting, rigging, animation,
physics, PCB, GLB import, or FBX. Bevel supports `segments` 1–8. If a task needs
one of those, say so and use the closest primitive-based approximation. Booleans
exist but are an edit op (`lm op boolean`), not a live modifier.

The path tracer is for stills: 320–480 px is comfortable, 900 px takes minutes.
Use `fast` while modelling.

## Extending the code

- Primitives: `src/primitives.js` (`PRIMITIVES`), return a `Mesh`, keep faces
  tagged.
- Ops: `src/ops.js`, take `(mesh, ...args)`, return a new `Mesh`
  (or `{mesh, faces}`), and reset `mesh.__edgeCache = null`.
- Modifiers: `src/modifiers.js`, add a case to the switch.
- Selectors: `src/select.js`, extend `selectFaces`.
- Renderers: `src/raster.js` (fast), `src/pathtrace.js` + `src/bvh.js` (path);
  both share `src/geometry.js`. Materials live in `src/scene.js`.
- Every new behavior needs a test in `test/` (`npm test`).
