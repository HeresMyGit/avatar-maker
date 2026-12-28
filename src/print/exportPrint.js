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
} from './meshUtils';
import {
  makeDPeg,
  makeDisplayBase,
  manifoldToMesh,
  toManifold,
  trimBelow,
  tryBoolean,
} from './manifoldOps';
import { build3mfFiles } from './write3mf';
import { meshToBinaryStl } from './writeStl';

const TPOSE_GLB_URL = 'https://sfo3.digitaloceanspaces.com/cybermfers/cybermfers/builders/mfermashup-t.glb';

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
  if (!solid) return { mesh, solid: null };
  return { mesh: manifoldToMesh(solid), solid };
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
  const bounds = mergeBounds(parts.map((p) => meshBounds(p.mesh)));
  const dx = -(bounds.min[0] + bounds.max[0]) / 2;
  const dy = -(bounds.min[1] + bounds.max[1]) / 2;
  const dz = -bounds.min[2];
  parts.forEach((p) => {
    p.mesh = translateMesh(p.mesh, dx, dy, dz);
  });
  return mergeBounds(parts.map((p) => meshBounds(p.mesh)));
}

function packAssemblies(assemblies, bed) {
  const margin = Math.max(4, Math.min(bed.x, bed.y) * 0.04);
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
  const gltf = await loadGltf(TPOSE_GLB_URL);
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

  const palette = clusterTraitColors(
    [...headParts, ...bodyParts].map((p) => ({ name: p.name, color: p.color, assembly: p.assembly })),
    options.colorCount,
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
      positions: yUpToZUp(part.positions),
    };
    const repaired = solidOrMesh(wasm, converted);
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

  const bodyForFeet = concatMeshes(bodySolids.map((p) => p.mesh));
  const flattenedBody = bodySolids.map((part) => {
    if (!/^body/.test(part.name) && !part.name.includes('type_') && !part.name.includes('accessories_')) {
      return part;
    }
    return { ...part, mesh: flattenFeet(part.mesh, 0.35 * pegScale) };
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
    extruder: options.colorCount === 1 ? 1 : Math.min(2, options.colorCount),
    hex: '#1A1A1A',
    mesh: baseMesh,
  }];

  normalizeAssembly(bodyPrint);
  normalizeAssembly(headPrint);
  normalizeAssembly(basePrint);

  const assemblies = [
    { name: 'mfer_body_flat', kind: 'body', parts: bodyPrint, plateOffset: [0, 0, 0] },
    { name: 'mfer_head_upright', kind: 'head', parts: headPrint, plateOffset: [0, 0, 0] },
    { name: 'mfer_display_base', kind: 'base', parts: basePrint, plateOffset: [0, 0, 0] },
  ];

  const packed = splitIfNeeded(assemblies, bed);
  packed.plates.forEach((plate) => {
    plate.forEach((asm) => {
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
        const merged = concatMeshes(asm.parts.map((p) => {
          const [ox, oy, oz] = asm.plateOffset || [0, 0, 0];
          return { positions: translatePositions(p.mesh.positions, ox, oy, oz), indices: p.mesh.indices };
        }));
        const prefix = plates.length > 1 ? `plate${plateIndex + 1}_` : '';
        const filename = `${prefix}${asm.kind}.stl`;
        zip.file(filename, meshToBinaryStl(merged, asm.kind));
      });
    });
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const filename = `mfer-print-${options.brand}-${options.bed}-${stamp}-stl.zip`;
    downloadBlob(blob, filename);
    return { filename, kind: 'stl-zip', bed: built.bed, palette: built.palette, packed: built.packed };
  }

  onProgress?.('Writing 3MF…');
  if (built.packed.plates.length === 1) {
    const files = build3mfFiles({
      assemblies: built.packed.plates[0],
      slots,
      title,
      brand: options.brand,
    });
    const blob = await zipFiles(files);
    const filename = `mfer-print-${options.brand}-${options.bed}-${stamp}.3mf`;
    downloadBlob(blob, filename);
    return { filename, kind: '3mf', bed: built.bed, palette: built.palette, packed: built.packed };
  }

  const outer = new JSZip();
  for (let i = 0; i < built.packed.plates.length; i += 1) {
    const files = build3mfFiles({
      assemblies: built.packed.plates[i],
      slots,
      title: `${title} plate ${i + 1}`,
      brand: options.brand,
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
