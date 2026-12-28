export function boundsOf(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      const v = positions[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

export function mergeBounds(list) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  list.forEach((b) => {
    for (let a = 0; a < 3; a += 1) {
      min[a] = Math.min(min[a], b.min[a]);
      max[a] = Math.max(max[a], b.max[a]);
    }
  });
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

export function transformPositions(positions, fn) {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const p = fn(positions[i], positions[i + 1], positions[i + 2]);
    out[i] = p[0];
    out[i + 1] = p[1];
    out[i + 2] = p[2];
  }
  return out;
}

export function translatePositions(positions, dx, dy, dz) {
  return transformPositions(positions, (x, y, z) => [x + dx, y + dy, z + dz]);
}

export function scalePositions(positions, s) {
  return transformPositions(positions, (x, y, z) => [x * s, y * s, z * s]);
}

export function yUpToZUp(positions) {
  return transformPositions(positions, (x, y, z) => [x, -z, y]);
}

export function rotateXNeg90(positions) {
  // (x, y, z) -> (x, z, -y)
  return transformPositions(positions, (x, y, z) => [x, z, -y]);
}

export function cloneMesh(mesh) {
  return {
    ...mesh,
    positions: new Float32Array(mesh.positions),
    indices: new Uint32Array(mesh.indices),
  };
}

export function meshBounds(mesh) {
  return boundsOf(mesh.positions);
}

export function concatMeshes(meshes) {
  let vertCount = 0;
  let indexCount = 0;
  meshes.forEach((m) => {
    vertCount += m.positions.length / 3;
    indexCount += m.indices.length;
  });
  const positions = new Float32Array(vertCount * 3);
  const indices = new Uint32Array(indexCount);
  let vOff = 0;
  let iOff = 0;
  let vBase = 0;
  meshes.forEach((m) => {
    positions.set(m.positions, vOff);
    for (let i = 0; i < m.indices.length; i += 1) {
      indices[iOff + i] = m.indices[i] + vBase;
    }
    vOff += m.positions.length;
    iOff += m.indices.length;
    vBase += m.positions.length / 3;
  });
  return { positions, indices };
}

export function clipMeshByCentroid(mesh, predicate) {
  const { positions, indices } = mesh;
  const kept = [];
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const cx = (positions[ia] + positions[ib] + positions[ic]) / 3;
    const cy = (positions[ia + 1] + positions[ib + 1] + positions[ic + 1]) / 3;
    const cz = (positions[ia + 2] + positions[ib + 2] + positions[ic + 2]) / 3;
    if (predicate(cx, cy, cz)) kept.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  if (!kept.length) return null;
  return compactMesh(positions, kept);
}

function compactMesh(positions, keptIndices) {
  const remap = new Map();
  const nextPos = [];
  const nextIdx = new Uint32Array(keptIndices.length);
  keptIndices.forEach((old, i) => {
    if (!remap.has(old)) {
      remap.set(old, remap.size);
      const o = old * 3;
      nextPos.push(positions[o], positions[o + 1], positions[o + 2]);
    }
    nextIdx[i] = remap.get(old);
  });
  return { positions: new Float32Array(nextPos), indices: nextIdx };
}

export function convexHull2D(points) {
  const pts = points
    .map((p) => [p[0], p[1]])
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  if (pts.length <= 2) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  pts.forEach((p) => {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  });
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

export function rgbToHex(r, g, b) {
  const to = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

export function colorDistance(a, b) {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return (ar - br) ** 2 + (ag - bg) ** 2 + (ab - bb) ** 2;
}

export function solidifyOpenShell(mesh, thickness = 0.8) {
  const src = mesh.positions;
  const idx = mesh.indices;
  const weld = new Map();
  const remap = new Int32Array(src.length / 3);
  const welded = [];
  const quant = 0.02;
  for (let i = 0; i < src.length / 3; i += 1) {
    const key = `${Math.round(src[i * 3] / quant)}_${Math.round(src[i * 3 + 1] / quant)}_${Math.round(src[i * 3 + 2] / quant)}`;
    if (!weld.has(key)) {
      weld.set(key, welded.length / 3);
      welded.push(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
    }
    remap[i] = weld.get(key);
  }
  const faces = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = remap[idx[i]];
    const b = remap[idx[i + 1]];
    const c = remap[idx[i + 2]];
    if (a === b || b === c || a === c) continue;
    faces.push(a, b, c);
  }
  const vertCount = welded.length / 3;
  const normals = new Float32Array(vertCount * 3);
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i];
    const b = faces[i + 1];
    const c = faces[i + 2];
    const ax = welded[a * 3]; const ay = welded[a * 3 + 1]; const az = welded[a * 3 + 2];
    const bx = welded[b * 3]; const by = welded[b * 3 + 1]; const bz = welded[b * 3 + 2];
    const cx = welded[c * 3]; const cy = welded[c * 3 + 1]; const cz = welded[c * 3 + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    normals[a * 3] += nx; normals[a * 3 + 1] += ny; normals[a * 3 + 2] += nz;
    normals[b * 3] += nx; normals[b * 3 + 1] += ny; normals[b * 3 + 2] += nz;
    normals[c * 3] += nx; normals[c * 3 + 1] += ny; normals[c * 3 + 2] += nz;
  }
  const outer = welded.slice();
  const inner = new Array(vertCount * 3);
  for (let i = 0; i < vertCount; i += 1) {
    const nx = normals[i * 3]; const ny = normals[i * 3 + 1]; const nz = normals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    inner[i * 3] = welded[i * 3] - (nx / len) * thickness;
    inner[i * 3 + 1] = welded[i * 3 + 1] - (ny / len) * thickness;
    inner[i * 3 + 2] = welded[i * 3 + 2] - (nz / len) * thickness;
  }
  const positions = new Float32Array(outer.length + inner.length);
  positions.set(outer, 0);
  positions.set(inner, outer.length);
  const outFaces = [];
  for (let i = 0; i < faces.length; i += 3) {
    outFaces.push(faces[i], faces[i + 1], faces[i + 2]);
    outFaces.push(faces[i + 2] + vertCount, faces[i + 1] + vertCount, faces[i] + vertCount);
  }
  const edgeUse = new Map();
  for (let i = 0; i < faces.length; i += 3) {
    [[faces[i], faces[i + 1]], [faces[i + 1], faces[i + 2]], [faces[i + 2], faces[i]]].forEach(([a, b]) => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      edgeUse.set(key, (edgeUse.get(key) || 0) + 1);
    });
  }
  for (let i = 0; i < faces.length; i += 3) {
    [[faces[i], faces[i + 1]], [faces[i + 1], faces[i + 2]], [faces[i + 2], faces[i]]].forEach(([a, b]) => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      if (edgeUse.get(key) !== 1) return;
      outFaces.push(a, b, b + vertCount);
      outFaces.push(a, b + vertCount, a + vertCount);
    });
  }
  return { positions, indices: new Uint32Array(outFaces) };
}

export function meshVolume(mesh) {
  let volume = 0;
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    volume += (
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
      - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
      + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    ) / 6;
  }
  return Math.abs(volume);
}

export function meshArea(mesh) {
  let area = 0;
  const p = mesh.positions;
  const idx = mesh.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    const abx = p[b] - p[a];
    const aby = p[b + 1] - p[a + 1];
    const abz = p[b + 2] - p[a + 2];
    const acx = p[c] - p[a];
    const acy = p[c + 1] - p[a + 1];
    const acz = p[c + 2] - p[a + 2];
    area += Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) / 2;
  }
  return area;
}

export function inflateMesh(mesh, distance) {
  if (!(distance > 0)) return mesh;
  const src = mesh.positions;
  const idx = mesh.indices;
  const normals = new Float32Array(src.length);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    const abx = src[b] - src[a];
    const aby = src[b + 1] - src[a + 1];
    const abz = src[b + 2] - src[a + 2];
    const acx = src[c] - src[a];
    const acy = src[c + 1] - src[a + 1];
    const acz = src[c + 2] - src[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    positions[i] = src[i] + (normals[i] / len) * distance;
    positions[i + 1] = src[i + 1] + (normals[i + 1] / len) * distance;
    positions[i + 2] = src[i + 2] + (normals[i + 2] / len) * distance;
  }
  return { ...mesh, positions };
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
