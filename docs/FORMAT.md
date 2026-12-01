# Scene format — `logic-metals/scene/1`

Everything is millimetres, **Y is up**, right-handed, and one file describes one
scene. Coordinates are world coordinates; an object's `transform` is applied
after its modifier stack, the way a modelling app applies object transforms last.

```json
{
  "version": "logic-metals/scene/1",
  "name": "part",
  "materials": [ ... ],
  "nodes": [ ... ],
  "render": { ... }
}
```

Optional top-level keys: `collections` (reserved), `animation` (reserved for
v0.4). Unknown keys are ignored; unknown node types and modifiers produce a
warning, not a crash.

---

## Nodes

Every node needs a unique `id`. `type` is one of `mesh`, `camera`, `light`,
`empty` (reference point only). `visible: false` skips a node.

```json
{
  "id": "body",
  "type": "mesh",
  "base": { "type": "box", "size": [40, 24, 40] },
  "modifiers": [ ... ],
  "material": "paint",
  "transform": { "location": [0, 18, 0], "rotation": [0, 20, 0], "scale": [1, 1, 1] }
}
```

- `location` / `at`: translation in mm.
- `rotation`: Euler XYZ in **degrees**, applied X then Y then Z.
- `scale`: per-axis scale. Non-uniform scale is applied to geometry before
  normals are recomputed, so shading stays correct.

`at` is an alias for `transform.location` on cameras, lights and nodes.

---

## Base meshes

`base` is either `{ "type": "<primitive>", ...params }` or
`{ "type": "file", "src": "assets/part.obj" }`.

| Primitive | Parameters |
| --- | --- |
| `box` | `size: [x, y, z]` |
| `cylinder` | `radius`, `radiusTop` (cone), `depth`, `segments`, `cap`, `axis` |
| `sphere` | `radius`, `segments`, `rings` |
| `torus` | `major`, `minor`, `segments`, `sides`, `axis` |
| `plane` | `size: [x, z]`, `segments: [x, z]` (open surface) |
| `tube` | `path: [[x,y,z], ...]`, `radius`, `segments`, `cap` |

- `axis` is `"x"`, `"y"` (default) or `"z"`; it rotates the generator so a
  cylinder/torus points along that axis.
- Any base accepts `translate: [x, y, z]`, applied to the generated mesh before
  modifiers. This is how you place a spoke off-centre before a radial array.
- All primitives except `plane` are closed, outward-facing shells. Face tags
  (`side`, `cap-top`, `cap-bottom`, `top`, `front`, ...) are preserved so
  selectors can address meaningful regions.

Imported files: `.obj` and `.stl` (binary and ASCII). Faces are welded at 1 µm.
Paths are relative to the scene file.

---

## Modifiers

The stack is evaluated top to bottom, then the object transform is applied.

| Modifier | Fields | Notes |
| --- | --- | --- |
| `mirror` | `axis` | Mirrors across the plane through the origin and welds the seam |
| `array` | `count`, `offset: [x,y,z]` **or** `count`, `angle`, `axis` | Linear or radial (around the axis through the origin) |
| `solidify` | `thickness` | Gives an open surface thickness; closed shells are untouched |
| `bevel` | `width`, `segments` | Chamfers every edge of a closed shell. `segments: 1` (default) is a single chamfer; `2–8` follows the tangent circle for a round edge. Skipped with a warning on open meshes. |
| `subsurf` | `levels` (0–5) | Catmull-Clark, edge creases respected |
| `crease` | `select`, `value` (0–1) | Sets creases on selected faces' edges |
| `smooth` | `select`, `iterations`, `strength` | Laplacian smoothing of selected vertices |
| `triangulate` | — | No-op; export and rendering triangulate anyway |


Crease matters: `subsurf` alone shrinks a cube (side 2 → volume ≈ 3.33 after one
level). Add `crease: 1` on the edges you want to stay sharp, or bevel the edge.

---

## Booleans

Booleans are an edit op, not a modifier, and they run in **world space** on two
evaluated nodes:

```sh
lm op boolean scene.json --node body --with bore --mode subtract --save
```

| Field | Values | Notes |
| --- | --- | --- |
| `--node` | node id | the mesh that is kept |
| `--with` | node id | the operand; must be a closed shell |
| `--mode` | `subtract` (default), `union`, `intersect` | |
| `--save` | flag | bake the result to `assets/` and rewrite the scene |

Without `--save` the result is only printed/reported; use `--out file.obj` to
export it. With `--save`, the node's `transform`, `at`, `rotation` and `scale`
are removed because the baked vertices already include them, and its modifier
stack is cleared. The operand node remains in the scene — set
`"visible": false` so it does not render.

The BSP output is welded and T-junction stitched to stay manifold on ordinary
box/cylinder cuts. Expect a second or two for simple parts and ~12 s for a
6k-triangle tire; keep operands in the hundreds-to-thousands of triangles.
Coplanar or exactly touching faces are the fragile case — offset by 0.1 mm if a
cut looks wrong.

---

## Selectors

A selector is JSON. Ops and `lm select` resolve it to a set of faces.

| Selector | Meaning |
| --- | --- |
| `"all"`, `{ "all": true }` | every face |
| `{ "tag": "cap" }` | faces with that face tag |
| `{ "material": "rim" }` | faces with that material override |
| `{ "normal": [0,1,0], "tolerance": 0.05 }` | `dot(normal) >= 1 - tolerance` |
| `{ "normal": [0,1,0], "angle": 25 }` | within 25° of the direction |
| `{ "box": { "min": [..], "max": [..] } }` | face centroid inside an AABB |
| `{ "plane": { "point": [..], "normal": [..], "tolerance": 0.1 } }` | centroid within tolerance of a plane |
| `{ "boundary": true }` | faces touching an open edge |
| `{ "index": [3, 4] }` | explicit face indices |
| `{ "random": 0.2, "seed": 7 }` | deterministic face sample |
| `{ "grow": 2 }` | grow the current selection n ring(s) |
| `{ "connected": true }` | flood-fill from the seed selection |
| `{ "not": <selector> }` | complement of a selector |
| `{ "and": [..] }`, `{ "or": [..] }` | combinatorics |
| `{ "from": <selector> }` | evaluate that selector instead |

`lm select scene.json --node id --where '{...}'` prints the count, tags and (with
`--ids`) the indices. Do that before an op that depends on a selection.

---

## Materials

```json
{ "id": "rim", "type": "principled", "base": "#d5d9df", "metallic": 1,
  "roughness": 0.11, "coat": 0.4, "emission": "#000000", "emissionStrength": 0 }
```

| Field | Default | Meaning |
| --- | --- | --- |
| `base` | `#b8b8bc` | sRGB albedo; also the metal tint when `metallic: 1` |
| `metallic` | 0 | 0 dielectric, 1 metal |
| `roughness` | 0.5 | 0–1, clamped to ≥ 0.02 |
| `coat` | 0 | extra sharp reflection layer |
| `emission`, `emissionStrength` | off | added to the shaded result |
| `alpha`, `ior`, `transmission` | — | stored for v0.2; transmission is not rendered yet |
| `type` | `principled` | `toon` quantises the sun into `steps` bands and adds a hard highlight plus a rim |
| `steps` | 3 | toon bands (1–12) |
| `texture` | off | procedural, world-space; see below |

### Procedural textures

A texture is evaluated in world space, so it needs no UV unwrap — the right
trade for an agent writing JSON. It mixes the material's `base` toward
`texture.color` by a 0–1 mask, and the metalness/roughness terms are rebuilt from
the mixed colour. The `fast` renderer and the ground plane support all of them.

```json
{ "id": "checkermetal", "base": "#cfd4da", "metallic": 1, "roughness": 0.18,
  "texture": { "type": "checker", "scale": 9, "color": "#2f6fa8" } }
```

| `texture.type` | Mask |
| --- | --- |
| `checker` | 3D checkerboard, `scale` is the cell size in mm |
| `stripes` | alternating bands along `axis` (`x`, `y`, `z`) |
| `gradient` | 0 at `offset[axis]`, 1 at `offset[axis] + scale` |
| `noise` | value noise, `scale` is the lattice cell |
| `fbm` | 3–5 octaves of value noise (`octaves`) |

`amount` (0–1) fades the texture back toward the base colour.

Faces can override the object material with `fm`, but the scene format does not
expose that yet; use separate objects.

---

## Cameras

```json
{ "id": "cam", "type": "camera", "lens": 52, "at": [78, 52, 84], "look": [0, 28, 0] }
```

| Field | Default | Meaning |
| --- | --- | --- |
| `at` | `[0,0,0]` | camera position |
| `look` | origin | `[x,y,z]` point or the **id of another node** |
| `lens`, `sensor` | 50, 36 | millimetres; vertical FOV is derived from aspect |
| `ortho` | off | orthographic scale (world mm across the larger image dimension) |
| `near`, `far` | 0.05, 5000 | clipping |
| `up` | `[0,1,0]` | camera up |

If a scene has no camera, one is auto-framed from the scene bounds and a warning
is printed.

## Lights

| Kind | Fields |
| --- | --- |
| `sun` | `direction` (direction the light travels), `intensity`, `color`, `castShadow` |
| `point` | `at`, `intensity` (or `power`), `color`, `radius` |
| `area` | `at`, `size`, `intensity`, `color` — treated as a point with radius in v0.1 |

`intensity` is a linear multiplier, not watts. Sun intensity 3 is a bright key.

---

## Render settings

```json
"render": {
  "engine": "fast",
  "size": [900, 900],
  "samples": 2,
  "exposure": 1.1,
  "env": { "top": "#f4f6fa", "horizon": "#b9bec6", "bottom": "#2b2d32", "strength": 1.2,
           "softboxes": [ { "dir": [0.25,0.95,0.2], "size": 0.42, "intensity": 4.5 } ] },
  "ground": { "color": "#2b2d31", "roughness": 0.55, "metallic": 0 },
  "fog": 0.0018
}
```

- `samples` is supersampling for the `fast` engine: 2 means 4 samples per
  output pixel. The `path` engine ignores it (it jitters every sample instead).
- `env.softboxes[].size` is the angular width in radians (Gaussian falloff);
  `dir` need not be normalised. These are what produce metal streaks.
- `ground: false` disables the analytic floor.
- `fog` fades surfaces toward the environment with distance.
- `engine`: `fast` (default) or `path`.
- `spp` — samples per pixel for `path`, default 24. This is the quality knob:
  noise falls as `1/sqrt(spp)`.
- `bounces` — maximum path length for `path`, default 5. 2–3 is enough for
  previews; 6+ only matters for interiors.
- `denoise` — default `true`; an edge-aware 3×3 filter guided by the first-hit
  depth and normal. Turn it off with `--no-denoise` to see raw noise.
- `seed` — default 1. The same seed reproduces a frame exactly.

The `path` engine is a physically based CPU path tracer: GGX + Lambert, sun and
point next-event estimation, environment lighting, Russian roulette and a
denoiser. It is 20–50× slower than `fast` on a phone, so use it for stills at
320–480 px, not for turnarounds. It renders toon materials with the same
physically based model (the step quantisation is a `fast`-engine stylisation).

Overrides on the CLI: `-s/--size`, `--samples`, `--exposure`, `--camera`, `-o/--out`,
`--engine fast|path`, `--spp N`, `--bounces N`, `--no-denoise`, and `--threads N`
(band rendering on worker threads; 1 is the default, `fast` only).

---

## Units, orientation, and sanity rules

- 1 unit = 1 mm. A 40 mm cube is `size: [40, 40, 40]`.
- Y is up. The ground plane is `y = 0`.
- The renderer's camera auto-exposes nothing — tune `exposure` or light intensity.
- A closed shell must have every edge shared by exactly two faces. `lm build`
  prints open edges and non-manifold edges with counts; exit code 2 means
  something is structurally broken (non-manifold or degenerate).
- Volumes are signed; `orient()` flips a closed shell that came out inside-out.
