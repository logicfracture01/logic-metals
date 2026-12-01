# Progress / resume state

Working repo: `logic-metals` (branch `main`, pushed to GitHub).

## Done (commit 26538f9 "honesty pass ...")
- package.json description/keywords match shipped v0.2 subset (no sculpt/rigging/pcb/gerber/mcp).
- README "not yet" list expanded; I/O row corrected (OBJ import ignores MTL).
- README/PLAN/FORMAT/AGENTS kept in sync; duplicate paragraphs from crashed runs removed.
- GLB export reports total triangles across all meshes (sums SCALAR accessors) + object count; test parses GLB.
- `lm op --out` derives `.obj` suffix (was writing OBJ into `.json`); docs distinguish `--out` vs `--save`.
- `mirrorMesh` welds only the seam, drops the internal wall, warns on straddle; `--no-merge` supported; tests added.
- Multi-segment bevel (1–8) wired through `lm op bevel --segments`, bevel modifier `segments`, docs, tests.
- 52 tests passing, render determinism verified, fast + path engines smoke-tested.

## Next (v0.2 remaining, if continuing)
- Curve / text objects.
- Image textures (currently only procedural world-space).
- HDR studio environment.
- Decals via projection.
- `lm anim-render`.
- N-gon boolean quality on very dense coplanar inputs (still slow ~12 s on 6k-tri tire).

## Notes
- Run `node --test` (~8 s) and `node bin/logic-metals.js build examples/wheel/scene.json` before committing.
- Keep memory under ~200 MB; path tracer is typed arrays only.