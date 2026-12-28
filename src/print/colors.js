import { colorDistance, hexToRgb, rgbToHex } from './meshUtils';

const NAMED = [
  ['White', '#F5F5F5'],
  ['Black', '#1A1A1A'],
  ['Gray', '#8A8A8A'],
  ['Silver', '#A6A9AD'],
  ['Red', '#E53935'],
  ['Orange', '#FB8C00'],
  ['Gold', '#D4A017'],
  ['Yellow', '#FDD835'],
  ['Green', '#43A047'],
  ['Teal', '#00897B'],
  ['Blue', '#2979FF'],
  ['Purple', '#8E24AA'],
  ['Pink', '#EC407A'],
  ['Brown', '#8B5A2B'],
  ['Ice Blue', '#A8D8EA'],
];

export function nearestColorName(hex) {
  let best = NAMED[0];
  let bestD = Infinity;
  NAMED.forEach((entry) => {
    const d = colorDistance(hex, entry[1]);
    if (d < bestD) {
      bestD = d;
      best = entry;
    }
  });
  return best[0];
}

function averageHex(hexes) {
  if (!hexes.length) return '#CCCCCC';
  const acc = [0, 0, 0];
  hexes.forEach((hex) => {
    const rgb = hexToRgb(hex);
    acc[0] += rgb[0];
    acc[1] += rgb[1];
    acc[2] += rgb[2];
  });
  return rgbToHex(acc[0] / hexes.length, acc[1] / hexes.length, acc[2] / hexes.length);
}

export function clusterTraitColors(parts, slotCount) {
  const items = parts.map((p) => ({
    name: p.name,
    hex: p.color,
    assembly: p.assembly,
  }));
  if (!items.length) {
    return {
      slots: [{ slot: 1, name: 'White', hex: '#F5F5F5', traits: [] }],
      assignments: {},
    };
  }

  const unique = [];
  items.forEach((item) => {
    if (!unique.some((u) => colorDistance(u, item.hex) < 180)) unique.push(item.hex);
  });

  const k = Math.max(1, Math.min(slotCount, unique.length, items.length));
  let centroids = unique.slice(0, k);
  if (centroids.length < k) {
    items.forEach((item) => {
      if (centroids.length < k) centroids.push(item.hex);
    });
  }

  for (let iter = 0; iter < 8; iter += 1) {
    const groups = Array.from({ length: centroids.length }, () => []);
    items.forEach((item) => {
      let best = 0;
      let bestD = Infinity;
      centroids.forEach((c, i) => {
        const d = colorDistance(item.hex, c);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      groups[best].push(item.hex);
    });
    centroids = groups.map((g, i) => (g.length ? averageHex(g) : centroids[i]));
  }

  const slots = centroids.map((hex, i) => ({
    slot: i + 1,
    name: nearestColorName(hex),
    hex,
    traits: [],
  }));

  const assignments = {};
  items.forEach((item) => {
    let best = 0;
    let bestD = Infinity;
    slots.forEach((slot, i) => {
      const d = colorDistance(item.hex, slot.hex);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    assignments[item.name] = best + 1;
    slots[best].traits.push(item.name);
  });

  slots.forEach((slot) => {
    if (slot.traits.length) {
      slot.hex = averageHex(slot.traits.map((name) => items.find((it) => it.name === name).hex));
      slot.name = nearestColorName(slot.hex);
    }
  });

  return { slots, assignments };
}

export function previewPaletteFromMeshes(meshes, slotCount) {
  return clusterTraitColors(
    meshes.map((m) => ({ name: m.name, color: m.color, assembly: m.role })),
    slotCount,
  );
}
