import { convexHull2D } from './meshUtils';

function meshFromTriangles(wasm, positions, indices) {
  const mesh = new wasm.Mesh({
    numProp: 3,
    vertProperties: positions instanceof Float32Array ? positions : new Float32Array(positions),
    triVerts: indices instanceof Uint32Array ? indices : new Uint32Array(indices),
  });
  return mesh;
}

export function toManifold(wasm, positions, indices) {
  const tolerances = [0, 1e-4, 1e-3, 0.01, 0.03, 0.06, 0.12];
  for (const tol of tolerances) {
    try {
      let mesh = meshFromTriangles(wasm, positions, indices);
      mesh = mesh.merge(tol);
      const solid = new wasm.Manifold(mesh);
      if (solid.status() === 'NoError' && solid.numTri() > 0 && solid.volume() > 0) {
        return solid;
      }
      solid.delete?.();
    } catch {
      // try a slightly larger merge tolerance
    }
  }
  return null;
}

export function manifoldToMesh(solid) {
  const mesh = solid.getMesh();
  const numProp = mesh.numProp || 3;
  const src = mesh.vertProperties;
  const vertCount = src.length / numProp;
  const positions = new Float32Array(vertCount * 3);
  for (let i = 0; i < vertCount; i += 1) {
    positions[i * 3] = src[i * numProp];
    positions[i * 3 + 1] = src[i * numProp + 1];
    positions[i * 3 + 2] = src[i * numProp + 2];
  }
  return {
    positions,
    indices: new Uint32Array(mesh.triVerts),
  };
}

export function tryBoolean(fn) {
  try {
    const result = fn();
    if (result && result.status() === 'NoError' && result.numTri() > 0) return result;
    result?.delete?.();
  } catch {
    // keep the unrepaired mesh if CSG fails
  }
  return null;
}

export function makeDPeg(wasm, nx, ny, zBase, zCut, zTop, radius, dFlatOffset, chamfer) {
  const cylH = Math.max(0.2, (zTop - chamfer) - zBase);
  let peg = wasm.Manifold.cylinder(cylH, radius, radius, 48).translate([nx, ny, zBase]);
  if (chamfer > 0) {
    const tip = wasm.Manifold.cylinder(chamfer, radius, Math.max(0.4, radius - chamfer), 48)
      .translate([nx, ny, zTop - chamfer]);
    peg = peg.add(tip);
  }
  const keyBox = wasm.Manifold.cube([radius * 4, radius * 4, (zTop - zCut) + 3], false)
    .translate([nx - radius * 2, ny + dFlatOffset, zCut - 0.5]);
  return peg.subtract(keyBox);
}

function footComponents(mesh, zMax) {
  const { positions, indices } = mesh;
  const n = positions.length / 3;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (a) => {
    let x = a;
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a, b) => {
    const pa = find(a);
    const pb = find(b);
    if (pa !== pb) parent[pb] = pa;
  };
  for (let i = 0; i < indices.length; i += 3) {
    unite(indices[i], indices[i + 1]);
    unite(indices[i + 1], indices[i + 2]);
  }
  const groups = new Map();
  for (let i = 0; i < n; i += 1) {
    if (positions[i * 3 + 2] > zMax) continue;
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push([positions[i * 3], positions[i * 3 + 1]]);
  }
  return [...groups.values()].filter((g) => g.length >= 8);
}

export function makeDisplayBase(wasm, feetMesh, scale) {
  const thickness = 4.0 * scale;
  const chamfer = 0.8 * scale;
  const radius = 27.0 * scale;
  const pocketDepth = 1.8 * scale;
  const clearance = 0.45 * scale;

  const disc1 = wasm.Manifold.cylinder(thickness - chamfer, radius, radius, 72);
  const disc2 = wasm.Manifold.cylinder(chamfer, radius, Math.max(1, radius - chamfer), 72)
    .translate([0, 0, thickness - chamfer]);
  let disc = disc1.add(disc2);

  const zFootMax = 3.2 * scale;
  const components = feetMesh ? footComponents(feetMesh, zFootMax) : [];
  components.forEach((pts) => {
    let cx = 0;
    let cy = 0;
    pts.forEach((p) => {
      cx += p[0];
      cy += p[1];
    });
    cx /= pts.length;
    cy /= pts.length;
    const expanded = pts.map(([x, y]) => {
      const dx = x - cx;
      const dy = y - cy;
      const n = Math.hypot(dx, dy) || 1;
      return [x + (dx / n) * clearance, y + (dy / n) * clearance];
    });
    const hull = convexHull2D(expanded);
    if (hull.length < 3) return;
    try {
      const pocket = wasm.Manifold.extrude([hull], pocketDepth + 2 * scale)
        .translate([0, 0, thickness - pocketDepth]);
      const next = tryBoolean(() => disc.subtract(pocket));
      if (next) disc = next;
    } catch {
      // skip a pocket if the hull is degenerate
    }
  });

  return disc;
}

export function trimBelow(wasm, solid, zCut) {
  const box = wasm.Manifold.cube([400, 400, 200], false).translate([-200, -200, zCut]);
  return tryBoolean(() => solid.subtract(box)) || solid;
}

export function trimAbove(wasm, solid, zCut) {
  const box = wasm.Manifold.cube([400, 400, 200], false).translate([-200, -200, zCut - 200]);
  return tryBoolean(() => solid.subtract(box)) || solid;
}

export function unionSolids(solids) {
  const valid = solids.filter(Boolean);
  if (!valid.length) return null;
  let acc = valid[0];
  for (let i = 1; i < valid.length; i += 1) {
    const next = tryBoolean(() => acc.add(valid[i]));
    if (!next) return null;
    acc = next;
  }
  return acc;
}

export function hullFromMesh(wasm, positions) {
  try {
    const pts = [];
    for (let i = 0; i < positions.length; i += 3) {
      pts.push([positions[i], positions[i + 1], positions[i + 2]]);
    }
    const solid = wasm.Manifold.hull(pts);
    if (solid && solid.status() === 'NoError' && solid.numTri() > 0 && solid.volume() > 0) return solid;
  } catch {
    // leave the original mesh if a hull cannot be built
  }
  return null;
}

export function intersectBox(wasm, solid, min, max) {
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const box = wasm.Manifold.cube(size, false).translate(min);
  return tryBoolean(() => solid.intersect(box));
}
