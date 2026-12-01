// Exporters: OBJ (+MTL), binary STL, GLB (glTF 2.0, meshes only in v0.1).

import fs from "node:fs";
import { v3 } from "./math.js";
import { vertexNormals } from "./ops.js";
import { linearToSrgb } from "./color.js";

export function meshToOBJ(mesh, name = "mesh") {
  const nrm = vertexNormals(mesh);
  const lines = [`o ${name}`];
  for (const p of mesh.v) lines.push(`v ${fmt(p[0])} ${fmt(p[1])} ${fmt(p[2])}`);
  for (const n of nrm) lines.push(`vn ${fmt(n[0])} ${fmt(n[1])} ${fmt(n[2])}`);
  for (const face of mesh.f) {
    lines.push("f " + face.map((i) => `${i + 1}//${i + 1}`).join(" "));
  }
  return lines.join("\n") + "\n";
}

export function exportOBJ(scene, outFile) {
  const lines = ["# logic-metals export", `mtllib ${baseName(outFile)}.mtl`];
  let vertexOffset = 0;
  for (const obj of scene.objects) {
    const nrm = vertexNormals(obj.mesh);
    lines.push(`o ${obj.id}`, `usemtl ${obj.material}`);
    for (const p of obj.mesh.v) lines.push(`v ${fmt(p[0])} ${fmt(p[1])} ${fmt(p[2])}`);
    for (const n of nrm) lines.push(`vn ${fmt(n[0])} ${fmt(n[1])} ${fmt(n[2])}`);
    for (let fi = 0; fi < obj.mesh.f.length; fi++) {
      const mat = obj.mesh.fm[fi] ?? obj.material;
      lines.push(`usemtl ${mat}`);
      lines.push("f " + obj.mesh.f[fi].map((i) => `${vertexOffset + i + 1}//${vertexOffset + i + 1}`).join(" "));
    }
    vertexOffset += obj.mesh.v.length;
  }
  fs.writeFileSync(outFile, lines.join("\n") + "\n");
  fs.writeFileSync(outFile.replace(/\.obj$/i, ".mtl"), exportMTL(scene));
  return { file: outFile, objects: scene.objects.length };
}

export function exportMTL(scene) {
  const out = ["# logic-metals materials"];
  for (const [id, m] of scene.materials) {
    const c = m.base.map((x) => linearToSrgb(x).toFixed(4));
    out.push(`newmtl ${id}`, `Kd ${c.join(" ")}`, `Ks ${(0.04 + m.metallic * 0.5).toFixed(4)} ${(0.04 + m.metallic * 0.5).toFixed(4)} ${(0.04 + m.metallic * 0.5).toFixed(4)}`, `Ns ${Math.round((1 - m.roughness) * 500)}`, `Ke ${m.emission.map((x) => x.toFixed(4)).join(" ")}`, "");
  }
  return out.join("\n");
}

export function exportSTL(scene, outFile, { ascii = false } = {}) {
  const tris = [];
  for (const obj of scene.objects) {
    const soup = obj.mesh.triangulate({ smooth: false });
    for (let i = 0; i < soup.triangleCount; i++) tris.push(soup.positions.slice(i * 9, i * 9 + 9));
  }
  if (ascii) {
    const out = ["solid logic-metals"];
    for (const t of tris) {
      const n = v3.norm(v3.cross(
        [t[3] - t[0], t[4] - t[1], t[5] - t[2]],
        [t[6] - t[0], t[7] - t[1], t[8] - t[2]],
      ));
      out.push(`  facet normal ${fmt(n[0])} ${fmt(n[1])} ${fmt(n[2])}`, "    outer loop");
      for (let k = 0; k < 3; k++) out.push(`      vertex ${fmt(t[k * 3])} ${fmt(t[k * 3 + 1])} ${fmt(t[k * 3 + 2])}`);
      out.push("    endloop", "  endfacet");
    }
    out.push("endsolid logic-metals");
    fs.writeFileSync(outFile, out.join("\n") + "\n");
  } else {
    const buf = Buffer.alloc(84 + tris.length * 50);
    buf.write("logic-metals binary STL", 0, "ascii");
    buf.writeUInt32LE(tris.length, 80);
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      const n = v3.norm(v3.cross(
        [t[3] - t[0], t[4] - t[1], t[5] - t[2]],
        [t[6] - t[0], t[7] - t[1], t[8] - t[2]],
      ));
      let off = 84 + i * 50;
      for (let k = 0; k < 3; k++) buf.writeFloatLE(n[k], off + k * 4);
      off += 12;
      for (let k = 0; k < 9; k++) buf.writeFloatLE(t[k], off + k * 4);
    }
    fs.writeFileSync(outFile, buf);
  }
  return { file: outFile, triangles: tris.length };
}

export function exportGLB(scene, outFile) {
  const chunks = [];
  let byteOffset = 0;
  const json = {
    asset: { version: "2.0", generator: "logic-metals 0.1" },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    buffers: [{ byteLength: 0 }],
    bufferViews: [],
    accessors: [],
  };

  const addView = (buf, target) => {
    while (byteOffset % 4) {
      chunks.push(Buffer.alloc(1));
      byteOffset++;
    }
    const view = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target) view.target = target;
    chunks.push(buf);
    byteOffset += buf.length;
    json.bufferViews.push(view);
    return json.bufferViews.length - 1;
  };

  const matIndex = new Map();
  for (const [id, m] of scene.materials) {
    matIndex.set(id, json.materials.length);
    json.materials.push({
      name: id,
      pbrMetallicRoughness: {
        baseColorFactor: [...m.base, 1],
        metallicFactor: m.metallic,
        roughnessFactor: m.roughness,
      },
      emissiveFactor: m.emission.map((v) => v * Math.min(1, m.emissionStrength)),
      doubleSided: true,
    });
  }

  for (const obj of scene.objects) {
    const soup = obj.mesh.triangulate({ smooth: true });
    const pos = Buffer.from(soup.positions.buffer, soup.positions.byteOffset, soup.positions.byteLength);
    const nrm = Buffer.from(soup.normals.buffer, soup.normals.byteOffset, soup.normals.byteLength);
    const idxArr = new Uint32Array(soup.triangleCount * 3);
    for (let i = 0; i < idxArr.length; i++) idxArr[i] = i;
    const idx = Buffer.from(idxArr.buffer);

    const pv = addView(pos, 34962);
    const nv = addView(nrm, 34962);
    const iv = addView(idx, 34963);

    const bboxMin = [Infinity, Infinity, Infinity];
    const bboxMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < soup.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        bboxMin[k] = Math.min(bboxMin[k], soup.positions[i + k]);
        bboxMax[k] = Math.max(bboxMax[k], soup.positions[i + k]);
      }
    }

    const posAcc = json.accessors.length;
    json.accessors.push({ bufferView: pv, componentType: 5126, count: soup.positions.length / 3, type: "VEC3", min: bboxMin, max: bboxMax });
    const nrmAcc = json.accessors.length;
    json.accessors.push({ bufferView: nv, componentType: 5126, count: soup.normals.length / 3, type: "VEC3" });
    const idxAcc = json.accessors.length;
    json.accessors.push({ bufferView: iv, componentType: 5125, count: idxArr.length, type: "SCALAR" });

    const matIdx = matIndex.get(obj.material) ?? 0;
    json.meshes.push({
      name: obj.id,
      primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc }, indices: idxAcc, material: matIdx, mode: 4 }],
    });
    json.nodes.push({ name: obj.id, mesh: json.meshes.length - 1 });
    json.scenes[0].nodes.push(json.nodes.length - 1);
  }

  while (byteOffset % 4) {
    chunks.push(Buffer.alloc(1));
    byteOffset++;
  }
  json.buffers[0].byteLength = byteOffset;

  const jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binBuf = Buffer.concat(chunks);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binBuf.length, 8);
  const jLen = Buffer.alloc(4);
  jLen.writeUInt32LE(jsonChunk.length, 0);
  const bLen = Buffer.alloc(4);
  bLen.writeUInt32LE(binBuf.length, 0);
  const glb = Buffer.concat([
    header,
    jLen,
    Buffer.from("JSON", "ascii"),
    jsonChunk,
    bLen,
    Buffer.from("BIN\0", "ascii"),
    binBuf,
  ]);
  fs.writeFileSync(outFile, glb);
  // Sum every index accessor, not just the first mesh's; the GLB holds one
  // primitive per object, so accessor[2] alone undercounts a multi-object scene.
  let triangles = 0;
  for (const acc of json.accessors) if (acc.type === "SCALAR") triangles += acc.count / 3;
  return { file: outFile, triangles, objects: scene.objects.length, bytes: glb.length };
}

const fmt = (x) => (Math.abs(x) < 1e-9 ? "0" : Number(x.toFixed(6)).toString());
const baseName = (f) => f.split("/").pop().replace(/\.[^.]+$/, "");
