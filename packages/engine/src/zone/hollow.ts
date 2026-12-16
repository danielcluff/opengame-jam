// Hollow boxes (`box.hollow`): a room in one entity. `size` is the outside; the inside is `wall` m in from every face.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Entity } from './schema';

type Size = [number, number, number];

/** Full size of the empty inside, or null for a solid box (not hollow, too thin for its walls, or a special look). */
export function hollowInner(def: Extract<Entity, { type: 'box' }>): Size | null {
  if (!def.hollow || def.fence || def.facade || def.hologram) return null;
  const inner = def.size.map((n) => n - def.wall * 2) as Size;
  return inner.every((n) => n > 0.01) ? inner : null;
}

/** The outside facing out plus the inside facing in. */
export function hollowGeometry(size: Size, inner: Size): THREE.BufferGeometry {
  const outside = new THREE.BoxGeometry(...size);
  const inside = new THREE.BoxGeometry(...inner);
  const index = inside.index!.array;
  for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  const normal = inside.getAttribute('normal').array as Float32Array;
  for (let i = 0; i < normal.length; i++) normal[i] *= -1;
  const geo = mergeGeometries([outside, inside])!;
  geo.clearGroups();
  outside.dispose();
  inside.dispose();
  return geo;
}

/** Floor, ceiling and four walls as non-overlapping boxes (the colliders). */
export function hollowSlabs(size: Size, inner: Size): { center: Size; size: Size }[] {
  const [w, h, d] = size;
  const [iw, ih, id] = inner;
  const t = (w - iw) / 2;
  const at = (n: number) => (n - t) / 2;
  return [
    { center: [0, -at(h), 0], size: [w, t, d] },
    { center: [0, at(h), 0], size: [w, t, d] },
    { center: [-at(w), 0, 0], size: [t, ih, d] },
    { center: [at(w), 0, 0], size: [t, ih, d] },
    { center: [0, 0, -at(d)], size: [iw, ih, t] },
    { center: [0, 0, at(d)], size: [iw, ih, t] },
  ];
}
