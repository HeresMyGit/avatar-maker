import * as THREE from 'three';

const HEAD_PREFIXES = [
  'type_',
  'eyes_',
  'mouth_',
  'hat_',
  'hair_',
  'headphones_',
  'headband_',
  'cap_',
  'beard',
  'smoke',
  'shirt_hoodie_up_',
  'larmf',
  'larva',
  'heres_my_signature',
];

export function classifyMeshName(name) {
  if (!name) return 'body';
  if (name.startsWith('type_')) return 'split';
  if (HEAD_PREFIXES.some((p) => name === p || name.startsWith(p))) return 'head';
  return 'body';
}

function materialList(material) {
  if (!material) return [];
  return Array.isArray(material) ? material : [material];
}

function sampleTextureColor(texture) {
  const image = texture?.image;
  if (!image || !image.width || !image.height) return null;
  try {
    const canvas = document.createElement('canvas');
    const size = 16;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 16) continue;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
    if (!n) return null;
    return `#${[r / n, g / n, b / n].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  } catch {
    return null;
  }
}

export function sampleMeshColor(mesh) {
  const mats = materialList(mesh.material);
  for (const mat of mats) {
    const sampled = sampleTextureColor(mat.map);
    if (sampled) return sampled;
    if (mat.color) return `#${mat.color.getHexString()}`.toUpperCase();
  }
  return '#CCCCCC';
}

function bakeMeshGeometry(mesh) {
  mesh.updateMatrixWorld(true);
  if (mesh.skeleton) mesh.skeleton.update();
  const geom = mesh.geometry;
  const pos = geom.attributes.position;
  const index = geom.index;
  const vertex = new THREE.Vector3();
  const positions = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    if (mesh.isSkinnedMesh && mesh.getVertexPosition) {
      mesh.getVertexPosition(i, vertex);
    } else {
      vertex.fromBufferAttribute(pos, i);
    }
    vertex.applyMatrix4(mesh.matrixWorld);
    positions[i * 3] = vertex.x;
    positions[i * 3 + 1] = vertex.y;
    positions[i * 3 + 2] = vertex.z;
  }
  let indices;
  if (index) {
    indices = new Uint32Array(index.count);
    for (let i = 0; i < index.count; i += 1) indices[i] = index.getX(i);
  } else {
    indices = new Uint32Array(pos.count);
    for (let i = 0; i < pos.count; i += 1) indices[i] = i;
  }
  return { positions, indices };
}

export function findNeckFrame(root) {
  const neck = { x: 0.02, y: 0.81, z: 0 };
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (obj.isBone && /neck/i.test(obj.name.replace(':', ''))) {
      const p = new THREE.Vector3();
      obj.getWorldPosition(p);
      neck.x = p.x;
      neck.y = p.y;
      neck.z = p.z;
    }
  });
  return neck;
}

export function extractVisibleMeshes(root) {
  const meshes = [];
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.visible) return;
    if (obj.name === 'tongue' || obj.userData?.mferAttachmentReference) return;
    if (!obj.geometry?.attributes?.position) return;
    const baked = bakeMeshGeometry(obj);
    if (baked.indices.length < 3) return;
    meshes.push({
      name: obj.name || `mesh_${meshes.length}`,
      positions: baked.positions,
      indices: baked.indices,
      color: sampleMeshColor(obj),
      role: classifyMeshName(obj.name || ''),
    });
  });
  return meshes;
}

export function collectVisibleNames(root) {
  const names = new Set();
  root.traverse((obj) => {
    if (obj.isMesh && obj.visible && obj.name !== 'tongue' && !obj.userData?.mferAttachmentReference) {
      names.add(obj.name);
    }
  });
  return names;
}

export function applyVisibility(root, visibleNames) {
  root.traverse((obj) => {
    if (obj.isMesh) obj.visible = visibleNames.has(obj.name);
  });
}

const TRAIT_COLOR_HINTS = [
  [/type_plain|type_based/, '#F4F0E6'],
  [/type_charcoal/, '#3A3A3A'],
  [/type_alien/, '#A8D8EA'],
  [/type_zombie/, '#8FBC6A'],
  [/type_metal/, '#A6A9AD'],
  [/type_ape/, '#8B5A2B'],
  [/headphones_red|shirt_.*red|hat_.*red|mohawk_red|messy_red/, '#E53935'],
  [/headphones_gold|chain_gold|watch_oyster_gold|watch_sub_strap_gold/, '#D4A017'],
  [/headphones_blue|shirt_.*blue|hat_.*blue|mohawk_blue/, '#2979FF'],
  [/headphones_green|shirt_.*green|mohawk_green/, '#43A047'],
  [/headphones_pink|shirt_.*pink|mohawk_pink/, '#EC407A'],
  [/headphones_white|shirt_.*white/, '#F5F5F5'],
  [/headphones_black|smoke_cig_black|watch_argo_black/, '#1A1A1A'],
  [/body/, '#F2E6D8'],
  [/eyes_/, '#F7F7F7'],
  [/mouth_/, '#1A1A1A'],
];

export function hintColorForName(name, sampled) {
  if (sampled && sampled !== '#CCCCCC' && sampled !== '#FFFFFF') return sampled;
  const hit = TRAIT_COLOR_HINTS.find(([re]) => re.test(name));
  return hit ? hit[1] : sampled || '#CCCCCC';
}
