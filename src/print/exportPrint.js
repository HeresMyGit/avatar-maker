import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader';
import JSZip from 'jszip';
import { loadManifold } from './loadManifold';
import {
  applyVisibility,
  collectVisibleNames,
  extractVisibleMeshes,
  findNeckFrame,
  hintColorForName,
} from './extractMeshes';
import { clusterTraitColors, previewPaletteFromMeshes } from './colors';
import {
  concatMeshes,
  downloadBlob,
  mergeBounds,
  meshBounds,
  rotateXNeg90,
  scalePositions,
  translatePositions,
  yUpToZUp,
  clipMeshByCentroid,
  solidifyOpenShell,
  inflateMesh,
  meshArea,
  meshVolume,
} from './meshUtils';
import {
  hullFromMesh,
  makeDPeg,
  makeDisplayBase,
  manifoldToMesh,
  toManifold,
  trimBelow,
  tryBoolean,
  unionSolids,
} from './manifoldOps';
import { build3mfFiles } from './write3mf';
import { meshToBinaryStl } from './writeStl';

const MODEL_GLB_URL = `${import.meta.env.BASE_URL}__cursor/assets/avatar/mfermashup.glb`;

export const BED_PRESETS = {
  bambu: {
    standard: { x: 256, y: 256, z: 256, label: '256 × 256 mm' },
    mini: { x: 180, y: 180, z: 180, label: '180 × 180 mm' },
    micro: { x: 120, y: 120, z: 120, label: '120 × 120 mm' },
  },
  prusa: {
    standard: { x: 250, y: 210, z: 210, label: '250 × 210 mm' },
    mini: { x: 180, y: 180, z: 180, label: '180 × 180 mm' },
    micro: { x: 120, y: 120, z: 120, label: '120 × 120 mm' },
  },
  generic: {
    standard: { x: 220, y: 220, z: 250, label: '220 × 220 mm' },
    mini: { x: 180, y: 180, z: 180, label: '180 × 180 mm' },
    micro: { x: 120, y: 120, z: 120, label: '120 × 120 mm' },
  },
};

const TARGET_HEIGHT = {
  standard: 100,
  mini: 80,
  micro: 54,
};

function loadGltf(url) {
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => {
    loader.load(url, resolve, undefined, reject);
  });
}

function scaleMesh(mesh, s) {
  return { ...mesh, positions: scalePositions(mesh.positions, s) };
}

function xformMesh(mesh, fn) {
  return { ...mesh, positions: fn(mesh.positions) };
}

function translateMesh(mesh, dx, dy, dz) {
  return { ...mesh, positions: translatePositions(mesh.positions, dx, dy, dz) };
}

function solidOrMesh(wasm, mesh) {
  const solid = toManifold(wasm, mesh.positions, mesh.indices);
  if (solid) return { mesh: manifoldToMesh(solid), solid };
  const thickened = solidifyOpenShell(mesh, 0.8);
  const thickSolid = toManifold(wasm, thickened.positions, thickened.indices);
  if (thickSolid) return { mesh: manifoldToMesh(thickSolid), solid: thickSolid };
  const hull = hullFromMesh(wasm, mesh.positions);
  if (hull) return { mesh: manifoldToMesh(hull), solid: hull };
  return { mesh, solid: null };
}

function dropPartsToBed(parts) {
  parts.forEach((part) => {
    const z = meshBounds(part.mesh).min[2];
    if (z > 0.02) part.mesh = translateMesh(part.mesh, 0, 0, -z);
  });
  return parts;
}

function carveHeadClearance(wasm, parts) {
  const head = parts.find((part) => /type_|_head|hoodie_up/.test(part.name));
  if (!head) return parts;
  let solid = toManifold(wasm, head.mesh.positions, head.mesh.indices);
  if (!solid) return parts;
  parts.forEach((part) => {
    if (part === head) return;
    if (isEyewear(part.name)) return;
    const other = toManifold(wasm, part.mesh.positions, part.mesh.indices);
    if (!other) return;
    const cut = tryBoolean(() => solid.subtract(other));
    if (cut) solid = cut;
  });
  head.solid = solid;
  head.mesh = manifoldToMesh(solid);
  return parts;
}

function separateOverlaps(wasm, parts) {
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i + 1; j < parts.length; j += 1) {
      if (isEyewear(parts[i].name) || isEyewear(parts[j].name)) continue;
      const a = toManifold(wasm, parts[i].mesh.positions, parts[i].mesh.indices);
      const b = toManifold(wasm, parts[j].mesh.positions, parts[j].mesh.indices);
      if (!a || !b) continue;
      const hit = tryBoolean(() => a.intersect(b));
      if (!hit || hit.volume() < 0.2) continue;
      const trimmed = tryBoolean(() => b.subtract(a));
      if (!trimmed) continue;
      parts[j] = { ...parts[j], solid: trimmed, mesh: manifoldToMesh(trimmed) };
      parts[i] = { ...parts[i], solid: a, mesh: parts[i].mesh };
    }
  }
  return parts;
}

function minVertexGap(a, b) {
  let best = Infinity;
  const stepA = Math.max(1, Math.floor(a.length / 3 / 180));
  const stepB = Math.max(1, Math.floor(b.length / 3 / 220));
  for (let i = 0; i < a.length; i += 3 * stepA) {
    for (let j = 0; j < b.length; j += 3 * stepB) {
      const dx = a[i] - b[j];
      const dy = a[i + 1] - b[j + 1];
      const dz = a[i + 2] - b[j + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d < best) best = d;
    }
  }
  return best;
}

function snapAssemblyParts(parts) {
  if (parts.length < 2) return parts;
  const grounded = new Set();
  parts.forEach((part, idx) => {
    if (meshBounds(part.mesh).min[2] <= 0.25) grounded.add(idx);
  });
  if (!grounded.size) grounded.add(0);
  for (let pass = 0; pass < 4; pass += 1) {
    parts.forEach((part, idx) => {
      if (grounded.has(idx)) return;
      let best = null;
      parts.forEach((other, j) => {
        if (j === idx) return;
        if (!grounded.has(j) && meshBounds(other.mesh).min[2] > 0.4) return;
        const gap = minVertexGap(part.mesh.positions, other.mesh.positions);
        if (!best || gap < best.gap) best = { j, gap, other };
      });
      if (!best || best.gap <= 0.08) {
        if (best && best.gap <= 0.35) grounded.add(idx);
        return;
      }
      const a = meshBounds(part.mesh);
      const b = meshBounds(best.other.mesh);
      const ac = [(a.min[0] + a.max[0]) / 2, (a.min[1] + a.max[1]) / 2, (a.min[2] + a.max[2]) / 2];
      const bc = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      const vx = bc[0] - ac[0];
      const vy = bc[1] - ac[1];
      const vz = bc[2] - ac[2];
      const len = Math.hypot(vx, vy, vz) || 1;
      const travel = Math.min(best.gap + 0.35, 8);
      part.mesh = translateMesh(part.mesh, (vx / len) * travel, (vy / len) * travel, (vz / len) * travel);
      grounded.add(idx);
    });
  }
  return parts;
}

const EYEWEAR = /glass|glases|shade|nerd|trippy|matrix|visor|(^|_)vr($|_)|eyes_3d|eye_mask/;

function isEyewear(name = '') {
  return EYEWEAR.test(name);
}

function extruderNumber(value) {
  const n = Number.parseInt(String(value ?? 1), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function unionPartsByExtruder(wasm, parts) {
  const groups = new Map();
  parts.forEach((part) => {
    const key = `${extruderNumber(part.extruder)}:${part.name}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(part);
  });
  const merged = [];
  groups.forEach((group) => {
    const solids = group.map((part) => part.solid || toManifold(wasm, part.mesh.positions, part.mesh.indices));
    const united = unionSolids(solids);
    if (united) {
      merged.push({
        name: group.map((p) => p.name).join('+'),
        extruder: extruderNumber(group[0].extruder),
        hex: group[0].hex,
        mesh: manifoldToMesh(united),
        solid: united,
      });
    } else {
      merged.push(...group.map((part) => ({ ...part, extruder: extruderNumber(part.extruder) })));
    }
  });
  return merged;
}

function rayThickness(mesh, samples = 70) {
  const p = mesh.positions;
  const idx = mesh.indices;
  const triCount = idx.length / 3;
  if (triCount < 4) return 0;
  const step = Math.max(1, Math.floor(triCount / samples));
  const hits = [];
  const hit = (ox, oy, oz, dx, dy, dz) => {
    let best = Infinity;
    for (let i = 0; i < idx.length; i += 3) {
      const ax = p[idx[i] * 3]; const ay = p[idx[i] * 3 + 1]; const az = p[idx[i] * 3 + 2];
      const bx = p[idx[i + 1] * 3]; const by = p[idx[i + 1] * 3 + 1]; const bz = p[idx[i + 1] * 3 + 2];
      const cx = p[idx[i + 2] * 3]; const cy = p[idx[i + 2] * 3 + 1]; const cz = p[idx[i + 2] * 3 + 2];
      const e1x = bx - ax; const e1y = by - ay; const e1z = bz - az;
      const e2x = cx - ax; const e2y = cy - ay; const e2z = cz - az;
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-8) continue;
      const inv = 1 / det;
      const tx = ox - ax; const ty = oy - ay; const tz = oz - az;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > 0.04 && t < best) best = t;
    }
    return best;
  };
  for (let t = 0; t < triCount; t += step) {
    const i = t * 3;
    const ax = p[idx[i] * 3]; const ay = p[idx[i] * 3 + 1]; const az = p[idx[i] * 3 + 2];
    const bx = p[idx[i + 1] * 3]; const by = p[idx[i + 1] * 3 + 1]; const bz = p[idx[i + 1] * 3 + 2];
    const cx = p[idx[i + 2] * 3]; const cy = p[idx[i + 2] * 3 + 1]; const cz = p[idx[i + 2] * 3 + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len = Math.hypot(nx, ny, nz) || 1;
    const ox = (ax + bx + cx) / 3 - (nx / len) * 0.03;
    const oy = (ay + by + cy) / 3 - (ny / len) * 0.03;
    const oz = (az + bz + cz) / 3 - (nz / len) * 0.03;
    const dist = hit(ox, oy, oz, -nx / len, -ny / len, -nz / len);
    if (dist > 0.05 && dist < 6) hits.push(dist);
  }
  if (!hits.length) {
    const area = meshArea(mesh);
    return area > 0 ? (2 * meshVolume(mesh)) / area : 0;
  }
  hits.sort((a, b) => a - b);
  return hits[Math.floor(hits.length * 0.35)];
}

function solidifyEyewear(wasm, mesh) {
  const solid = toManifold(wasm, mesh.positions, mesh.indices);
  if (solid) return { mesh: manifoldToMesh(solid), solid };
  const shell = solidifyOpenShell(mesh, 1.0);
  const thickSolid = toManifold(wasm, shell.positions, shell.indices);
  if (thickSolid) return { mesh: manifoldToMesh(thickSolid), solid: thickSolid };
  return { mesh, solid: null };
}

function thickenEyewear(wasm, part) {
  let solid = part.solid;
  let mesh = part.mesh;
  if (!solid) {
    const repaired = solidifyEyewear(wasm, mesh);
    solid = repaired.solid;
    mesh = repaired.mesh;
  }
  if (!solid) return { ...part, mesh, solid };
  let width = rayThickness(mesh);
  // Grow only until the frame is printable. Stop at 1.5 mm so lens openings stay open.
  for (let pass = 0; pass < 2 && width < 0.8; pass += 1) {
    const radius = Math.min(0.32, Math.max(0.12, (1.15 - width) / 2));
    const ball = wasm.Manifold.sphere(radius, 16);
    const thick = tryBoolean(() => solid.minkowskiSum(ball));
    ball.delete?.();
    if (!thick) break;
    solid = thick;
    mesh = manifoldToMesh(solid);
    width = rayThickness(mesh);
  }
  return { ...part, solid, mesh, frameWidth: width };
}

function nearestToward(partMesh, hostMesh) {
  const pv = partMesh.positions;
  const hv = hostMesh.positions;
  let best = null;
  const pStep = Math.max(1, Math.floor(pv.length / 3 / 120));
  const hStep = Math.max(1, Math.floor(hv.length / 3 / 180));
  for (let i = 0; i < pv.length; i += 3 * pStep) {
    for (let j = 0; j < hv.length; j += 3 * hStep) {
      const dx = hv[j] - pv[i];
      const dy = hv[j + 1] - pv[i + 1];
      const dz = hv[j + 2] - pv[i + 2];
      const d = Math.hypot(dx, dy, dz);
      if (!best || d < best.d) {
        best = { d, dx, dy, dz, px: pv[i], py: pv[i + 1], pz: pv[i + 2], hx: hv[j], hy: hv[j + 1], hz: hv[j + 2] };
      }
    }
  }
  return best;
}

function overlapVolume(wasm, a, b) {
  if (!a || !b) return 0;
  const hit = tryBoolean(() => a.intersect(b));
  if (!hit) return 0;
  const volume = hit.volume();
  hit.delete?.();
  return volume;
}

function bridgeSolid(wasm, from, to, radius = 0.55) {
  const a = wasm.Manifold.sphere(radius, 12).translate(from);
  const b = wasm.Manifold.sphere(radius, 12).translate(to);
  return wasm.Manifold.hull([a, b]);
}

function fuseEyewearToHead(wasm, parts) {
  const head = parts.find((part) => /type_|_head|hoodie_up/.test(part.name) && (part.solid || part.mesh));
  if (!head) return parts;
  if (!head.solid) head.solid = toManifold(wasm, head.mesh.positions, head.mesh.indices);
  if (!head.solid) return parts;
  return parts.map((part) => {
    if (!isEyewear(part.name)) return part;
    let solid = part.solid || toManifold(wasm, part.mesh.positions, part.mesh.indices);
    if (!solid) return part;
    for (let step = 0; step < 6; step += 1) {
      if (overlapVolume(wasm, solid, head.solid) > 0.12) break;
      const near = nearestToward(manifoldToMesh(solid), manifoldToMesh(head.solid));
      if (!near) break;
      const len = Math.hypot(near.dx, near.dy, near.dz) || 1;
      const travel = Math.min(near.d + 0.45, 2.4);
      let dx = (near.dx / len) * travel;
      let dy = (near.dy / len) * travel;
      let dz = (near.dz / len) * travel;
      // Seat the frames into the face without sliding them off the eyes.
      const lateral = Math.hypot(dx, dz);
      if (lateral > 0.8) {
        const scale = 0.8 / lateral;
        dx *= scale;
        dz *= scale;
      }
      solid = solid.translate([dx, dy, dz]);
    }
    if (overlapVolume(wasm, solid, head.solid) < 0.12) {
      const near = nearestToward(manifoldToMesh(solid), manifoldToMesh(head.solid));
      if (near) {
        const bridge = bridgeSolid(
          wasm,
          [near.px, near.py, near.pz],
          [near.hx, near.hy, near.hz],
          0.55,
        );
        const joined = tryBoolean(() => solid.add(bridge));
        if (joined) solid = joined;
      }
    }
    return { ...part, solid, mesh: manifoldToMesh(solid) };
  });
}

function unionEyewearIntoHead(wasm, parts) {
  const head = parts.find((part) => /type_|_head|hoodie_up/.test(part.name));
  if (!head) return parts;
  let solid = head.solid || toManifold(wasm, head.mesh.positions, head.mesh.indices);
  if (!solid) return parts;
  const kept = [];
  parts.forEach((part) => {
    if (part === head || !isEyewear(part.name)) {
      if (part !== head) kept.push(part);
      return;
    }
    const eye = part.solid || toManifold(wasm, part.mesh.positions, part.mesh.indices);
    const fused = eye ? tryBoolean(() => solid.add(eye)) : null;
    if (fused) {
      solid = fused;
      head.name = `${head.name}+${part.name}`;
    } else {
      kept.push(part);
    }
  });
  head.solid = solid;
  head.mesh = manifoldToMesh(solid);
  return [head, ...kept];
}

function unionAssemblySolid(wasm, parts) {
  const solids = parts.map((part) => toManifold(wasm, part.mesh.positions, part.mesh.indices)).filter(Boolean);
  const united = unionSolids(solids);
  if (!united) return parts;
  return [{
    name: parts.map((part) => part.name).join('+'),
    extruder: 1,
    hex: parts[0]?.hex || '#F5F5F5',
    mesh: manifoldToMesh(united),
    solid: united,
  }];
}

function thickenThinMesh(mesh, name = '') {
  if (isEyewear(name)) return mesh;
  const area = meshArea(mesh);
  const volume = meshVolume(mesh);
  const meanThickness = area > 0 ? (2 * volume) / area : 1;
  const delicate = /watch|eye|mouth|hat|smoke|signature|headphone/.test(name);
  if (meanThickness >= 0.8 && !delicate) return mesh;
  const grow = delicate ? 0.5 : Math.min(0.55, Math.max(0.22, (0.9 - meanThickness) / 2));
  return inflateMesh(mesh, grow);
}

function bedContactArea(mesh, tol = 0.28) {
  const z0 = meshBounds(mesh).min[2];
  const p = mesh.positions;
  const idx = mesh.indices;
  let area = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const zs = [p[idx[i] * 3 + 2], p[idx[i + 1] * 3 + 2], p[idx[i + 2] * 3 + 2]];
    if (Math.max(...zs) > z0 + tol) continue;
    const ax = p[idx[i] * 3];
    const ay = p[idx[i] * 3 + 1];
    const bx = p[idx[i + 1] * 3];
    const by = p[idx[i + 1] * 3 + 1];
    const cx = p[idx[i + 2] * 3];
    const cy = p[idx[i + 2] * 3 + 1];
    area += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
  }
  return area;
}

function mouseEarMesh(cx, cy, radius = 4.2, height = 0.7) {
  const segments = 16;
  const positions = [cx, cy, 0, cx, cy, height];
  const indices = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    positions.push(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, 0);
    positions.push(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, height);
  }
  for (let i = 0; i < segments; i += 1) {
    const b0 = 2 + i * 2;
    const t0 = b0 + 1;
    const b1 = 2 + ((i + 1) % segments) * 2;
    const t1 = b1 + 1;
    indices.push(0, b1, b0, 1, t0, t1);
    indices.push(b0, b1, t1, b0, t1, t0);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

function addMouseEars(wasm, parts) {
  parts.forEach((part) => {
    if (meshBounds(part.mesh).min[2] > 0.35) return;
    if (bedContactArea(part.mesh) >= 40) return;
    const b = meshBounds(part.mesh);
    const ears = [];
    const spots = [
      [b.min[0] - 1.5, (b.min[1] + b.max[1]) / 2],
      [b.max[0] + 1.5, (b.min[1] + b.max[1]) / 2],
      [(b.min[0] + b.max[0]) / 2, b.min[1] - 1.5],
      [(b.min[0] + b.max[0]) / 2, b.max[1] + 1.5],
    ];
    spots.forEach(([x, y]) => ears.push(mouseEarMesh(x, y)));
    const merged = concatMeshes([part.mesh, ...ears]);
    const repaired = solidOrMesh(wasm, merged);
    part.mesh = repaired.mesh;
    part.solid = repaired.solid;
  });
  return parts;
}

function applyColorMode(parts, mode) {
  if (mode === 'single') {
    parts.forEach((part) => {
      part.extruder = 1;
    });
    return parts;
  }
  if (mode !== 'part' || parts.length < 2) return parts;
  const ranked = [...parts].sort((a, b) => meshVolume(b.mesh) - meshVolume(a.mesh));
  const host = ranked[0];
  parts.forEach((part) => {
    if (part === host) return;
    const tiny = /eye|mouth|smoke|signature|watch/.test(part.name) || meshVolume(part.mesh) < 25;
    const major = /hat|glass|headphone|body|head|base/.test(part.name);
    if (tiny && !major) {
      part.extruder = host.extruder;
      part.hex = host.hex;
    }
  });
  return parts;
}

function flattenFeet(mesh, zEps) {
  const b = meshBounds(mesh);
  const floor = b.min[2] + zEps;
  const positions = new Float32Array(mesh.positions);
  for (let i = 2; i < positions.length; i += 3) {
    if (positions[i] < floor) positions[i] = b.min[2];
  }
  return { ...mesh, positions };
}

function normalizeAssembly(parts) {
  if (!parts.length) return { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] };
  const bounds = mergeBounds(parts.map((p) => meshBounds(p.mesh)));
  const dx = -(bounds.min[0] + bounds.max[0]) / 2;
  const dy = -(bounds.min[1] + bounds.max[1]) / 2;
  const dz = -bounds.min[2];
  parts.forEach((p) => {
    p.mesh = translateMesh(p.mesh, dx, dy, dz);
    if (p.solid) p.solid = p.solid.translate([dx, dy, dz]);
  });
  return mergeBounds(parts.map((p) => meshBounds(p.mesh)));
}

function packAssemblies(assemblies, bed) {
  const margin = Math.max(8, Math.min(bed.x, bed.y) * 0.05);
  const gap = Math.max(3, margin * 0.6);
  const sizes = assemblies.map((asm) => {
    const b = mergeBounds(asm.parts.map((p) => meshBounds(p.mesh)));
    return { w: b.size[0], d: b.size[1], h: b.size[2] };
  });

  const fits = (scale) => {
    const placed = [];
    let x = margin;
    let y = margin;
    let rowH = 0;
    for (let i = 0; i < sizes.length; i += 1) {
      const w = sizes[i].w * scale;
      const d = sizes[i].d * scale;
      const h = sizes[i].h * scale;
      if (h > bed.z - 0.2) return null;
      if (x + w > bed.x - margin) {
        x = margin;
        y += rowH + gap;
        rowH = 0;
      }
      if (y + d > bed.y - margin) return null;
      placed.push({ x: x + w / 2, y: y + d / 2, z: 0, w, d, h });
      x += w + gap;
      rowH = Math.max(rowH, d);
    }
    return placed;
  };

  let scale = 1;
  let placed = fits(1);
  while (!placed && scale > 0.35) {
    scale *= 0.92;
    placed = fits(scale);
  }
  if (!placed) {
    return { fits: false, scale: 1, plates: [assemblies] };
  }
  if (scale !== 1) {
    assemblies.forEach((asm) => {
      asm.parts.forEach((p) => {
        p.mesh = scaleMesh(p.mesh, scale);
      });
      normalizeAssembly(asm.parts);
    });
    placed = fits(1);
    if (!placed) return { fits: false, scale: 1, plates: [assemblies] };
  }
  assemblies.forEach((asm, i) => {
    asm.plateOffset = [placed[i].x, placed[i].y, placed[i].z];
  });
  return { fits: true, scale, plates: [assemblies], placed };
}

function splitIfNeeded(assemblies, bed) {
  const packed = packAssemblies(assemblies, bed);
  if (packed.fits) return packed;
  const body = assemblies.filter((a) => a.kind !== 'head');
  const head = assemblies.filter((a) => a.kind === 'head');
  const plateA = packAssemblies(body, bed);
  const plateB = packAssemblies(head, bed);
  return {
    fits: plateA.fits && plateB.fits,
    scale: Math.min(plateA.scale || 1, plateB.scale || 1),
    plates: [body, head],
    split: true,
  };
}

function worldBoundsOfAssemblies(assemblies) {
  const boxes = [];
  assemblies.forEach((asm) => {
    const [ox, oy, oz] = asm.plateOffset;
    asm.parts.forEach((part) => {
      const b = meshBounds(part.mesh);
      boxes.push({
        min: [b.min[0] + ox, b.min[1] + oy, b.min[2] + oz],
        max: [b.max[0] + ox, b.max[1] + oy, b.max[2] + oz],
      });
    });
  });
  return mergeBounds(boxes);
}

export async function preparePrintMeshes(liveRoot) {
  const visible = collectVisibleNames(liveRoot);
  const gltf = await loadGltf(MODEL_GLB_URL);
  const root = gltf.scene;
  applyVisibility(root, visible);
  root.updateMatrixWorld(true);
  const neck = findNeckFrame(root);
  const meshes = extractVisibleMeshes(root).map((m) => ({
    ...m,
    color: hintColorForName(m.name, m.color),
  }));
  return { meshes, neck };
}

export function previewPrintPalette(meshes, colorCount) {
  return previewPaletteFromMeshes(meshes, colorCount);
}

export async function buildPrintExport({ liveRoot, options, onProgress }) {
  const progress = (msg) => onProgress?.(msg);
  progress('Loading print geometry…');
  const wasm = await loadManifold();
  const { meshes, neck } = await preparePrintMeshes(liveRoot);
  if (!meshes.length) throw new Error('No visible avatar meshes to export.');

  const standing = mergeBounds(meshes.map((m) => meshBounds({ positions: m.positions })));
  const heightUnits = Math.max(0.2, standing.size[1]);
  const bed = BED_PRESETS[options.brand][options.bed];
  const targetH = TARGET_HEIGHT[options.bed] || 100;
  let mmPerUnit = targetH / heightUnits;

  progress('Scaling and splitting head / body…');
  const scaled = meshes.map((m) => scaleMesh(m, mmPerUnit));
  const neckMm = {
    x: neck.x * mmPerUnit,
    y: neck.y * mmPerUnit,
    z: neck.z * mmPerUnit,
  };

  const headParts = [];
  const bodyParts = [];
  scaled.forEach((mesh) => {
    if (mesh.role === 'head') {
      headParts.push({ ...mesh, assembly: 'head' });
    } else if (mesh.role === 'split') {
      const headClip = clipMeshByCentroid(
        mesh,
        (x, y) => y >= neckMm.y - 1.6 && Math.abs(x - neckMm.x) < 18,
      );
      const bodyClip = clipMeshByCentroid(
        mesh,
        (x, y) => !(y >= neckMm.y - 1.6 && Math.abs(x - neckMm.x) < 18),
      );
      if (headClip) headParts.push({ ...mesh, ...headClip, name: `${mesh.name}_head`, assembly: 'head' });
      if (bodyClip) bodyParts.push({ ...mesh, ...bodyClip, name: `${mesh.name}_body`, assembly: 'body' });
    } else {
      bodyParts.push({ ...mesh, assembly: 'body' });
    }
  });

  const colorMode = options.colorMode || 'part';
  const colorCount = colorMode === 'single' ? 1 : options.colorCount;
  const palette = clusterTraitColors(
    [...headParts, ...bodyParts].map((p) => ({ name: p.name, color: p.color, assembly: p.assembly })),
    colorCount,
  );

  const pegScale = Math.max(0.64, targetH / 100);
  const pegR = 2.5 * pegScale;
  const sockR = 2.7 * pegScale;
  const pegLen = 9.0 * pegScale;
  const sockDepth = 9.6 * pegScale;

  progress('Building D-keyed neck joint and display base…');

  const processPart = (part) => {
    const converted = {
      ...part,
      positions: yUpToZUp(thickenThinMesh({ positions: part.positions, indices: part.indices }, part.name).positions),
    };
    const repaired = isEyewear(part.name) ? solidifyEyewear(wasm, converted) : solidOrMesh(wasm, converted);
    return {
      ...part,
      mesh: repaired.mesh,
      solid: repaired.solid,
      extruder: palette.assignments[part.name] || 1,
    };
  };

  let headSolids = headParts.map(processPart);
  let bodySolids = bodyParts.map(processPart);

  const neckZ = neckMm.y;
  const peg = makeDPeg(
    wasm,
    neckMm.x,
    -neckMm.z,
    neckZ - 4.0 * pegScale,
    neckZ,
    neckZ + pegLen,
    pegR,
    1.85 * pegScale,
    0.8 * pegScale,
  );
  const socket = makeDPeg(
    wasm,
    neckMm.x,
    -neckMm.z,
    neckZ - 3.0 * pegScale,
    neckZ,
    neckZ + sockDepth,
    sockR,
    2.05 * pegScale,
    0,
  );

  bodySolids = bodySolids.map((part) => {
    if (!/^body/.test(part.name) && !part.name.startsWith('body')) return part;
    if (!part.solid) {
      const pegMesh = manifoldToMesh(peg);
      return { ...part, mesh: concatMeshes([part.mesh, pegMesh]) };
    }
    const trimmed = trimBelow(wasm, part.solid, neckZ + 0.15);
    const joined = tryBoolean(() => trimmed.add(peg));
    if (!joined) return part;
    return { ...part, solid: joined, mesh: manifoldToMesh(joined) };
  });

  const cutSocket = (part) => {
    if (!part.solid) return part;
    const cut = tryBoolean(() => part.solid.subtract(socket));
    if (!cut) return part;
    return { ...part, solid: cut, mesh: manifoldToMesh(cut) };
  };

  headSolids = headSolids.map((part) => {
    if (part.name.includes('hoodie_up') || part.name.includes('type_') || part.name.endsWith('_head')) {
      return cutSocket(part);
    }
    return part;
  });

  headSolids = headSolids.map((part) => (isEyewear(part.name) ? thickenEyewear(wasm, part) : part));
  headSolids = fuseEyewearToHead(wasm, headSolids);

  const bodyForFeet = concatMeshes(bodySolids.map((p) => p.mesh));
  const flattenedBody = bodySolids.map((part) => {
    if (!/^body/.test(part.name) && !part.name.includes('type_') && !part.name.includes('accessories_')) {
      return part;
    }
    return { ...part, mesh: flattenFeet(part.mesh, 0.9 * pegScale) };
  });

  const feetMesh = flattenFeet(bodyForFeet, 0.2);
  const baseSolid = makeDisplayBase(wasm, feetMesh, Math.max(0.7, targetH / 100));
  const baseMesh = manifoldToMesh(baseSolid);

  progress('Orienting parts for the build plate…');

  const bodyPrint = flattenedBody.map((part) => ({
    name: part.name,
    extruder: part.extruder,
    hex: part.color,
    mesh: xformMesh(part.mesh, rotateXNeg90),
  }));
  const headPrint = headSolids.map((part) => ({
    name: part.name,
    extruder: part.extruder,
    hex: part.color,
    mesh: part.mesh,
  }));
  const basePrint = [{
    name: 'display_base',
    extruder: colorCount === 1 ? 1 : Math.min(2, colorCount),
    hex: '#1A1A1A',
    mesh: baseMesh,
  }];

  const bodyReady = unionPartsByExtruder(wasm, applyColorMode(snapAssemblyParts(bodyPrint.map((part) => {
    const repaired = solidOrMesh(wasm, part.mesh);
    return { ...part, mesh: repaired.mesh, solid: repaired.solid };
  })), colorMode));
  let headReady = unionPartsByExtruder(wasm, applyColorMode(headPrint.map((part) => {
    const repaired = isEyewear(part.name) ? solidifyEyewear(wasm, part.mesh) : solidOrMesh(wasm, part.mesh);
    return { ...part, mesh: repaired.mesh, solid: repaired.solid };
  }), colorMode));
  headReady = fuseEyewearToHead(wasm, headReady);
  if (colorMode === 'single') headReady = unionEyewearIntoHead(wasm, headReady);
  const baseReady = basePrint.map((part) => {
    const repaired = solidOrMesh(wasm, part.mesh);
    return { ...part, mesh: repaired.mesh, solid: repaired.solid };
  });

  dropPartsToBed(bodyReady);
  separateOverlaps(wasm, bodyReady);
  separateOverlaps(wasm, headReady);
  carveHeadClearance(wasm, headReady);
  // Keep the small signature printable by fusing it into the head solid.
  const headMain = headReady.find((part) => /type_|_head|hoodie_up/.test(part.name));
  const signature = headReady.find((part) => part.name.includes('signature'));
  if (headMain?.solid && signature && signature !== headMain) {
    const sigSolid = signature.solid || toManifold(wasm, signature.mesh.positions, signature.mesh.indices);
    const fused = sigSolid ? tryBoolean(() => headMain.solid.add(sigSolid)) : null;
    if (fused) {
      headMain.solid = fused;
      headMain.mesh = manifoldToMesh(fused);
      headMain.name = `${headMain.name}+${signature.name}`;
      headReady.splice(headReady.indexOf(signature), 1);
    }
  }
  normalizeAssembly(bodyReady);
  normalizeAssembly(headReady);
  normalizeAssembly(baseReady);
  dropPartsToBed(bodyReady);
  addMouseEars(wasm, bodyReady);
  addMouseEars(wasm, headReady);
  normalizeAssembly(bodyReady);
  normalizeAssembly(headReady);

  const assemblies = [
    { name: 'mfer_body_flat', kind: 'body', parts: bodyReady, plateOffset: [0, 0, 0] },
    { name: 'mfer_head_upright', kind: 'head', parts: headReady, plateOffset: [0, 0, 0] },
    { name: 'mfer_display_base', kind: 'base', parts: baseReady, plateOffset: [0, 0, 0] },
  ];

  const packed = splitIfNeeded(assemblies, bed);
  packed.plates.forEach((plate) => {
    plate.forEach((asm) => {
      if (asm.kind === 'body') {
        dropPartsToBed(asm.parts);
        separateOverlaps(wasm, asm.parts);
        dropPartsToBed(asm.parts);
      }
      if (!asm.plateOffset) asm.plateOffset = [bed.x / 2, bed.y / 2, 0];
    });
  });

  return {
    wasm,
    palette,
    bed,
    packed,
    assemblies: packed.plates[0],
    mmPerUnit,
    neckMm,
  };
}

async function zipFiles(files) {
  const zip = new JSZip();
  Object.entries(files).forEach(([path, content]) => {
    zip.file(path, content);
  });
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

export async function exportPrintFiles({ liveRoot, options, onProgress }) {
  const built = await buildPrintExport({ liveRoot, options, onProgress });
  const title = `mfer ${options.brand} ${options.bed}`;
  const slots = built.palette.slots;
  const stamp = new Date().toISOString().slice(0, 10);

  if (options.format === 'stl') {
    onProgress?.('Writing STL zip…');
    const zip = new JSZip();
    const plates = built.packed.plates;
    plates.forEach((plate, plateIndex) => {
      plate.forEach((asm) => {
        const united = unionAssemblySolid(built.wasm, asm.parts);
        const merged = concatMeshes(united.map((p) => {
          const [ox, oy, oz] = asm.plateOffset || [0, 0, 0];
          return { positions: translatePositions(p.mesh.positions, ox, oy, oz), indices: p.mesh.indices };
        }));
        const prefix = plates.length > 1 ? `plate${plateIndex + 1}_` : '';
        const filename = `${prefix}${asm.kind}.stl`;
        zip.file(filename, meshToBinaryStl(merged, asm.kind));
      });
    });
    zip.file('README.txt', [
      'mfer print STLs',
      'Print each part flat side down.',
      'Head and body include mouse-ear pads for bed adhesion. A 4 mm brim is also fine.',
      'Neck peg is 5.0 mm and the matching socket is 5.4 mm at full size.',
      'Micro parts are scaled to fit a 120 x 120 x 120 mm bed.',
      '',
    ].join('\n'));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const filename = `mfer-print-${options.brand}-${options.bed}-${stamp}-stl.zip`;
    downloadBlob(blob, filename);
    return { filename, kind: 'stl-zip', bed: built.bed, palette: built.palette, packed: built.packed };
  }

  onProgress?.('Writing 3MF…');
  const printablePlates = options.brand === 'prusa' || options.colorMode === 'single'
    ? built.packed.plates.map((plate) => plate.map((asm) => ({
      ...asm,
      parts: (() => {
        const united = unionAssemblySolid(built.wasm, asm.parts);
        if (united.length === 1) {
          return [{ ...united[0], name: asm.name, extruder: 1 }];
        }
        return [{
          name: asm.name,
          extruder: 1,
          hex: asm.parts[0]?.hex || '#F5F5F5',
          mesh: concatMeshes(asm.parts.map((part) => part.mesh)),
        }];
      })(),
    })))
    : built.packed.plates;
  if (printablePlates.length === 1) {
    const files = build3mfFiles({
      assemblies: printablePlates[0],
      slots,
      title,
      brand: options.brand,
      bed: built.bed,
    });
    const blob = await zipFiles(files);
    const filename = `mfer-print-${options.brand}-${options.bed}-${stamp}.3mf`;
    downloadBlob(blob, filename);
    return { filename, kind: '3mf', bed: built.bed, palette: built.palette, packed: built.packed };
  }

  const outer = new JSZip();
  for (let i = 0; i < printablePlates.length; i += 1) {
      const files = build3mfFiles({
        assemblies: printablePlates[i],
        slots,
        title: `${title} plate ${i + 1}`,
        brand: options.brand,
        bed: built.bed,
      });
    const inner = await zipFiles(files);
    outer.file(`mfer-print-${options.brand}-${options.bed}-plate${i + 1}.3mf`, inner);
  }
  const blob = await outer.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const filename = `mfer-print-${options.brand}-${options.bed}-${stamp}-plates.zip`;
  downloadBlob(blob, filename);
  return { filename, kind: '3mf-zip', bed: built.bed, palette: built.palette, packed: built.packed };
}

export function inspectPackedBounds(packed) {
  return packed.plates.map((plate) => worldBoundsOfAssemblies(plate));
}
