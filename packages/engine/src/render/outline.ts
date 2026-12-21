// Anime-style character outlines (the bold ink line around characters in games like Zenless Zone Zero).
//
// Inverted hull: a back-face copy of each character mesh pushed out along smoothed vertex normals. The push is
// done in clip space, so the line stays a constant pixel width at every distance and resolution (unlike a
// world-space inflation, which vanishes far away and swells up close). Hard edges in the source geometry are
// merged into one averaged outline normal, otherwise the hull breaks apart at UV/material seams.
//
// Outline meshes live as children of the character mesh (or share the instance buffers for InstancedMesh), so
// skinning, morph targets, instance transforms, hit flash, Memory Leak corrosion and the player dissolve all
// follow the character without per-frame syncing. One shared material serves every character: color and width
// scale are read per object from userData (`outlineColor`, `outlineScale`).

import * as THREE from 'three/webgpu';
import {
  cameraProjectionMatrix,
  dot,
  fract,
  modelViewMatrix,
  normalLocal,
  positionLocal,
  screenCoordinate,
  screenSize,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
  viewport,
} from 'three/tsl';
import { safeNormalize } from './safe';

// TSL vector math exceeds TypeScript's union-size limit; keep these nodes loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Live-tunable outline look (MCP tuning_set { look: { outlineWidth } }). */
export const outlineLook = {
  /** Ink line width in 1080p pixels (scales with screen height). */
  widthPx: uniform(2.6),
};

/** Default ink color: deep indigo. */
export const DEFAULT_OUTLINE_COLOR = 0x2e2361;
/** The player's (and her weapon's) ink color: charcoal gray, readable against her dark dress. */
export const PLAYER_OUTLINE_COLOR = 0x4d4f57;

const inkColors = new Map<number, THREE.Color>();
function inkColor(hex: number) {
  let c = inkColors.get(hex);
  if (!c) {
    c = new THREE.Color(hex);
    inkColors.set(hex, c);
  }
  return c;
}

function buildOutlineMaterial(displace?: (position: N) => N): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });

  // Per-object state (plain values in userData, so SkeletonUtils clones keep them).
  const color: N = (uniform(inkColor(DEFAULT_OUTLINE_COLOR)) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) =>
    inkColor((object?.userData.outlineColor as number | undefined) ?? DEFAULT_OUTLINE_COLOR));
  const flash: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.flash as number | undefined) ?? 0);
  const corrupt: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.corrupt as number | undefined) ?? 0);
  const fade: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.fade as number | undefined) ?? 0);
  const widthScale: N = (uniform(1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.outlineScale as number | undefined) ?? 1);

  m.colorNode = color
    .add(vec3(flash, flash, flash).mul(2.2))
    .add(vec3(1.0, 0.1, 0.62).mul(corrupt).mul(1.6));

  // Extrude in screen space: offset clip xy along the view-space normal by a fixed number of pixels (clip space spans
  // the viewport: portal views draw into a part of their target).
  // `displace` mirrors a mesh material's own vertex correction (the skirt's GPU hem spring) on the hull.
  const p: N = displace ? displace(positionLocal) : positionLocal;
  const clip: N = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(p, 1.0)));
  const nView: N = safeNormalize(modelViewMatrix.mul(vec4(normalLocal, 0.0)).xyz);
  const px: N = outlineLook.widthPx.mul(widthScale).mul(screenSize.y.div(1080));
  const offset: N = nView.xy.mul(px.mul(2.0).div(viewport.zw)).mul(clip.w);
  m.vertexNode = vec4(clip.x.add(offset.x), clip.y.add(offset.y), clip.z, clip.w);

  // Same screen-door fade as the character materials (the player's death dissolve fades its outlines).
  const ign: N = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189));
  m.opacityNode = step(fade, ign);
  m.alphaTest = 0.5;
  m.userData.shared = !displace;
  return m;
}

let sharedMaterial: THREE.MeshBasicNodeMaterial | null = null;

/** The single material shared by every character outline (per-object color, flash, corruption and fade). */
export function characterOutlineMaterial(): THREE.MeshBasicNodeMaterial {
  return (sharedMaterial ??= buildOutlineMaterial());
}

/** A one-off outline material whose hull follows a mesh material's TSL position displacement. */
export function displacedCharacterOutlineMaterial(displace: (position: any) => any): THREE.MeshBasicNodeMaterial {
  return buildOutlineMaterial(displace);
}

/** True for the inverted-hull meshes created here (skip them when collecting character model meshes). */
export function isCharacterOutline(o: THREE.Object3D | null | undefined): boolean {
  return o?.userData?.characterOutline === true;
}

const smoothNormals = new WeakMap<THREE.BufferGeometry, THREE.BufferAttribute>();

/**
 * Vertex normals averaged across every vertex sharing the same position: closed corners and UV seams extrude as
 * one continuous hull instead of splitting apart. Falls back to the original normal where opposing faces cancel.
 */
function outlineNormals(src: THREE.BufferGeometry): THREE.BufferAttribute {
  const cached = smoothNormals.get(src);
  if (cached) return cached;
  const pos = src.getAttribute('position');
  const nrm = src.getAttribute('normal');
  const count = pos.count;
  // Quantize positions and group by integer coordinates using an open-addressed hash table. The previous
  // string-keyed Map allocated one string + one array per vertex; a 110k-vertex boss mesh took tens of ms
  // on the frame it loaded/warmed its outline. This stays allocation-light and keeps the same grouping.
  const tableSize = Math.max(4, 1 << Math.ceil(Math.log2(Math.max(2, count * 2))));
  const table = new Int32Array(tableSize).fill(-1);
  const mask = tableSize - 1;
  const groupOf = new Int32Array(count);
  const gx = new Float64Array(count), gy = new Float64Array(count), gz = new Float64Array(count);
  const sums = new Float64Array(count * 3);
  const q = 10000;
  let groups = 0;
  for (let i = 0; i < count; i++) {
    const ix = Math.round(pos.getX(i) * q), iy = Math.round(pos.getY(i) * q), iz = Math.round(pos.getZ(i) * q);
    let h = Math.imul(ix | 0, 73856093) ^ Math.imul(iy | 0, 19349663) ^ Math.imul(iz | 0, 83492791);
    h ^= h >>> 16;
    let slot = h & mask;
    let g = -1;
    for (;;) {
      const cur = table[slot];
      if (cur === -1) {
        g = groups++;
        gx[g] = ix;
        gy[g] = iy;
        gz[g] = iz;
        table[slot] = g;
        break;
      }
      if (gx[cur] === ix && gy[cur] === iy && gz[cur] === iz) {
        g = cur;
        break;
      }
      slot = (slot + 1) & mask;
    }
    groupOf[i] = g;
    const s = g * 3;
    sums[s] += nrm.getX(i);
    sums[s + 1] += nrm.getY(i);
    sums[s + 2] += nrm.getZ(i);
  }
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const s = groupOf[i] * 3;
    const sx = sums[s], sy = sums[s + 1], sz = sums[s + 2];
    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-4) out[i * 3] = sx / len, out[i * 3 + 1] = sy / len, out[i * 3 + 2] = sz / len;
    else {
      const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
      const l = Math.hypot(nx, ny, nz) || 1;
      out[i * 3] = nx / l, out[i * 3 + 1] = ny / l, out[i * 3 + 2] = nz / l;
    }
  }
  const attr = new THREE.BufferAttribute(out, 3);
  smoothNormals.set(src, attr);
  return attr;
}

/** Lightweight geometry for the hull: shares position/index/skin/morph buffers, swaps in smoothed normals. */
export function characterOutlineGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'skinIndex', 'skinWeight', 'tangent', 'hemCoord']) {
    const attr = src.getAttribute(name);
    if (attr) g.setAttribute(name, attr);
  }
  const normal = src.getAttribute('normal');
  if (normal) g.setAttribute('normal', outlineNormals(src));
  if (src.index) g.setIndex(src.index);
  g.morphAttributes = src.morphAttributes;
  g.morphTargetsRelative = src.morphTargetsRelative;
  if (src.boundingSphere) g.boundingSphere = src.boundingSphere.clone();
  return g;
}

function writeOutlineUserData(o: THREE.Mesh, color: number, widthScale: number) {
  o.name = 'character-outline';
  o.userData.characterOutline = true;
  o.userData.outlineColor = color;
  o.userData.outlineScale = widthScale;
  o.raycast = () => {};
}

export interface CharacterOutlineOptions {
  /** Ink color (sRGB hex). */
  color?: number;
  /** Multiplier on outlineLook.widthPx (big characters can use a bolder line). */
  widthScale?: number;
  /** Skip meshes that shouldn't get an outline (e.g. tiny face/eye details where a hull line reads as a stray mark). */
  skip?: (mesh: THREE.Mesh) => boolean;
  /** Optional TSL displacement per mesh, matching a custom positionNode on the mesh's own material. */
  displace?: (mesh: THREE.Mesh) => ((position: any) => any) | undefined;
}

function outlineForMesh(src: THREE.Mesh, color: number, widthScale: number, displace?: (position: any) => any): THREE.Mesh | null {
  const geo = src.geometry;
  if (!geo?.getAttribute('position') || !geo.getAttribute('normal') || geo.getAttribute('position').count === 0) return null;
  const hullGeo = characterOutlineGeometry(geo);
  const material = displace ? displacedCharacterOutlineMaterial(displace) : characterOutlineMaterial();
  const skinned = src as THREE.SkinnedMesh;
  let o: THREE.Mesh;
  if (skinned.isSkinnedMesh && skinned.skeleton) {
    const hull = new THREE.SkinnedMesh(hullGeo, material);
    hull.bindMode = skinned.bindMode;
    hull.bind(skinned.skeleton, skinned.bindMatrix);
    hull.bindMatrix.copy(skinned.bindMatrix);
    hull.bindMatrixInverse.copy(skinned.bindMatrixInverse);
    hull.skeleton = skinned.skeleton;
    if (skinned.morphTargetInfluences) {
      hull.morphTargetInfluences = skinned.morphTargetInfluences; // same array: animation drives both
      hull.morphTargetDictionary = skinned.morphTargetDictionary ?? undefined;
    }
    o = hull;
  } else {
    o = new THREE.Mesh(hullGeo, material);
  }
  writeOutlineUserData(o, color, widthScale);
  o.frustumCulled = src.frustumCulled;
  src.add(o); // identity child: same world matrix as the character mesh
  return o;
}

/**
 * Add inverted-hull outlines to every mesh under `root` (skinned rigs, static meshes, multi-part models).
 * InstancedMesh needs `instancedCharacterOutline` instead. Call after the model's own materials are assigned.
 */
export function addCharacterOutlines(root: THREE.Object3D, opts: CharacterOutlineOptions = {}): THREE.Mesh[] {
  const color = opts.color ?? DEFAULT_OUTLINE_COLOR;
  const widthScale = opts.widthScale ?? 1;
  const targets: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || isCharacterOutline(m) || (m as THREE.InstancedMesh).isInstancedMesh) return;
    if (m.userData.noCharacterOutline === true || opts.skip?.(m)) return;
    targets.push(m);
  });
  const out: THREE.Mesh[] = [];
  for (const mesh of targets) {
    const o = outlineForMesh(mesh, color, widthScale, opts.displace?.(mesh));
    if (o) out.push(o);
  }
  return out;
}

/** Outline companion for an InstancedMesh: shares its instanceMatrix and count, drawn as a sibling. */
export function instancedCharacterOutline(src: THREE.InstancedMesh, opts: CharacterOutlineOptions = {}): THREE.InstancedMesh {
  const o = new THREE.InstancedMesh(characterOutlineGeometry(src.geometry), characterOutlineMaterial(), src.instanceMatrix.count);
  o.instanceMatrix = src.instanceMatrix; // shared: every transform set on the source moves the outline too
  o.count = 0; // synced to the source's count each time it draws
  o.frustumCulled = false;
  writeOutlineUserData(o, opts.color ?? DEFAULT_OUTLINE_COLOR, opts.widthScale ?? 1);
  return o;
}

/** Swap the outline geometry after the source's geometry changes (placeholder → loaded model), keeping buffers shared. */
export function refreshInstancedOutline(outline: THREE.InstancedMesh, src: THREE.InstancedMesh, opts: CharacterOutlineOptions = {}) {
  outline.geometry = characterOutlineGeometry(src.geometry);
  outline.instanceMatrix = src.instanceMatrix;
  outline.userData.outlineColor = opts.color ?? outline.userData.outlineColor ?? DEFAULT_OUTLINE_COLOR;
  outline.userData.outlineScale = opts.widthScale ?? outline.userData.outlineScale ?? 1;
}
