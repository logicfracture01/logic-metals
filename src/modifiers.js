// The modifier stack: base mesh in, evaluated mesh out. This is where the
// scene stays non-destructive — the base is never modified.

import {
  arrayLinear,
  arrayRadial,
  mirrorMesh,
  setCrease,
  solidify,
  subdivideCC,
  smoothVertices,
} from "./ops.js";
import { selectFaces } from "./select.js";

export function applyModifiers(mesh, modifiers = [], ctx = {}) {
  let m = mesh;
  for (const mod of modifiers) {
    const type = mod.type;
    switch (type) {
      case "mirror":
        m = mirrorMesh(m, mod.axis ?? "x");
        break;
      case "array":
        m = mod.angle !== undefined
          ? arrayRadial(m, mod.count ?? 2, mod.angle, mod.axis ?? "y")
          : arrayLinear(m, mod.count ?? 2, mod.offset ?? [1, 0, 0]);
        break;
      case "solidify":
        m = solidify(m, mod.thickness ?? 0.2);
        break;
      case "subsurf": {
        const levels = Math.max(0, Math.min(5, mod.levels ?? 1));
        if (levels > 0) {
          if (mod.crease !== undefined) {
            m = setCrease(m, selectFaces(m, mod.select ?? "all"), mod.crease);
          }
          m = subdivideCC(m, levels);
        }
        break;
      }
      case "crease":
        m = setCrease(m, selectFaces(m, mod.select ?? "all"), mod.value ?? 1);
        break;
      case "smooth": {
        const iterations = Math.min(50, mod.iterations ?? 1);
        const faces = selectFaces(m, mod.select ?? "all");
        for (let i = 0; i < iterations; i++) m = smoothVertices(m, faces, mod.strength ?? 0.5);
        break;
      }
      case "bevel":
        ctx.warn?.(`modifier "bevel" is not implemented yet (v0.2); skipped`);
        break;
      case "triangulate":
        break; // exports and the renderer triangulate anyway
      default:
        ctx.warn?.(`unknown modifier "${type}" skipped`);
    }
  }
  m.__edgeCache = null;
  return m;
}
