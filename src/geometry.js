// Shared geometry for the render engines: flatten a scene into one triangle
// soup (positions, smooth normals, a material id per triangle). Both the
// rasterizer and the path tracer consume this.

export function buildTriangles(scene) {
  const positions = [];
  const normals = [];
  const matIds = [];
  const mats = [];
  const matIndex = new Map();
  const matId = (name) => {
    if (!matIndex.has(name)) {
      matIndex.set(name, mats.length);
      mats.push(scene.materials.get(name) ?? scene.materials.get("default"));
    }
    return matIndex.get(name);
  };
  for (const obj of scene.objects) {
    const soup = obj.mesh.triangulate({ smooth: true });
    const objectMat = matId(obj.material);
    for (let i = 0; i < soup.triangleCount; i++) {
      const override = obj.mesh.fm[soup.triFace[i]];
      matIds.push(override ? matId(override) : objectMat);
    }
    positions.push(soup.positions);
    normals.push(soup.normals);
  }
  const total = positions.reduce((a, p) => a + p.length, 0);
  const pos = new Float32Array(total);
  const nrm = new Float32Array(total);
  let off = 0;
  for (let i = 0; i < positions.length; i++) {
    pos.set(positions[i], off);
    nrm.set(normals[i], off);
    off += positions[i].length;
  }
  return {
    pos,
    nrm,
    matIds: Int32Array.from(matIds),
    mats,
    count: matIds.length,
    stats: {
      triangles: matIds.length,
      materials: mats.length,
      objects: scene.objects.length,
    },
  };
}
