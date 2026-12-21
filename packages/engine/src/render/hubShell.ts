// Visual skin for the hub's original box colliders. Local +Z faces the arena.
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  abs, cameraPosition, clamp, distance, dot, exp, float, floor, fract, fwidth, max, min, mix, Fn, If,
  normalWorld, normalWorldGeometry, positionLocal, positionWorld, smoothstep, step, texture3D, uniform, vec2,
  vec3,
} from 'three/tsl';
import type { Entity } from '../zone/schema';
import { loopTime } from './clock';
import { hashCell2 } from './hash';
import { bakedNoise, smoothBakedNoise } from './noise';
import { hubMetalColor, sharedHubFloorSurface } from './hubMetal';
import { safeNormalize } from './safe';

type Box = Extract<Entity, { type: 'box' }>;
// TSL swizzles on computed nodes exceed TypeScript's union size limit.
type N = any;

const tileWidth = 3.6;
const railZ = 0.36;
const grainClock = loopTime(4);
export const shieldObserver = uniform(new THREE.Vector3());
export const shieldPulse = uniform(0);

/** Shell walls (hub, union "shell", over 100 m tall): drawn as the fence, or invisible walls with a separate `fence`. */
export function isShield(def: Entity): boolean {
  return def.type === 'box' && def.union === 'shell' && def.size[1] > 100;
}

/** Stone wall/floor tiles, projected onto the face's own plane. */
function stoneColor(): N {
  // Tiles run in the plane of each face (floors xz, walls xy or zy), so walls and steps don't streak.
  const n: N = abs(normalWorldGeometry);
  const p: N = mix(mix(positionWorld.xy, positionWorld.zy, step(n.z, n.x)), positionWorld.xz, step(max(n.x, n.z), n.y));
  const tile: N = p.div(tileWidth);
  const cell: N = floor(tile);
  const variation: N = hashCell2(cell.x, cell.y);
  const edge: N = abs(fract(tile.add(0.5)).sub(0.5)).mul(tileWidth);
  const d: N = min(edge.x, edge.y);
  const aa: N = max(fwidth(p), vec2(0.002));
  const joint: N = max(float(1).sub(smoothstep(0.006, aa.x.mul(0.8).add(0.017), edge.x)),
    float(1).sub(smoothstep(0.006, aa.y.mul(0.8).add(0.017), edge.y)));
  const fade: N = float(1).sub(smoothstep(0.06, 0.55, max(aa.x, aa.y)));
  const bevel: N = float(1).sub(smoothstep(0, 0.035, abs(d.sub(0.038))));
  const pores: N = bakedNoise(p.mul(40)).mul(0.17).mul(float(1).sub(smoothstep(0.01, 0.09, max(aa.x, aa.y))));
  const stone: N = bakedNoise(p.mul(1.6)).mul(0.13).add(smoothBakedNoise(p.mul(0.24)).mul(0.19));
  // Small recessed fasteners just inside each joint, fading before they alias.
  const bolt: N = float(1).sub(smoothstep(0.021, 0.037, edge.sub(0.145).length()))
    .mul(float(1).sub(smoothstep(0.015, 0.06, max(aa.x, aa.y))));
  const tone: N = variation.mul(0.19).add(0.81).add(stone).add(pores).sub(bolt.mul(0.4))
    .mul(float(1).add(bevel.mul(0.32).sub(joint.mul(0.76)).mul(fade)));
  const view: N = abs(safeNormalize(cameraPosition.sub(positionWorld)).y);
  const sheen: N = float(1).sub(view).pow(4).mul(0.42);
  return vec3(0.072, 0.109, 0.136).mul(tone.add(sheen))
    .mul(abs(normalWorld.y).mul(0.68).add(0.32));
}

function concrete() {
  const m = new THREE.MeshBasicNodeMaterial();
  // Horizontal tops (building roofs, gate/door tops, platforms): dark reflective metal decking. Downward faces
  // (the underside of the hub): pure black, no texture. Each face computes only the look it shows.
  m.colorNode = Fn(() => {
    const up: N = smoothstep(0.45, 0.8, normalWorldGeometry.y);
    const down: N = smoothstep(0.15, 0.55, normalWorldGeometry.y.negate());
    const col: N = vec3(0, 0, 0).toVar();
    If(up.lessThan(1).and(down.lessThan(1)), () => {
      col.addAssign(stoneColor().mul(float(1).sub(up)));
    });
    If(up.greaterThan(0), () => {
      col.addAssign(hubMetalColor().mul(up));
    });
    return col.mul(float(1).sub(down));
  })();
  m.userData.shared = true;
  return m;
}

// Hub outline: a triangle (apex south) centered on (500, 99.1) with its corners cut off.
// Wall centerlines sit HUB_SIDE from the center, the cut corner faces (doors) HUB_CUT.
const HUB_X = 500, HUB_Z = 99.1, HUB_SIDE = 64.8, HUB_CUT = 88.8;
/** Top of the raised hub perimeter lip: the perimeter fence sits on this level. */
const HUB_FLOOR = 2;
// Half-width at world z: |x - 500| <= SIDE_0 + z/√3 (diagonal walls) and <= CUT_0 - z/√3 (cut faces).
const SIDE_0 = (HUB_SIDE - HUB_Z / 2) / (Math.sqrt(3) / 2);
const CUT_0 = (HUB_CUT + HUB_Z / 2) / (Math.sqrt(3) / 2);

// Trim the oversized rectangular floor strips at the centerlines of the
// diagonal walls and the cut corners. The two slopes meet partway through a strip.
function deck(def: Box) {
  const [x, , z] = def.position;
  const [, h, depth] = def.size;
  const lo = z - depth / 2;
  const hi = z + depth / 2;
  const turn = (CUT_0 - SIDE_0) * Math.sqrt(3) / 2;
  const cuts = [lo, ...(lo < turn && turn < hi ? [turn] : []), hi];
  const point = (at: number, side: number) => {
    const half = Math.min(SIDE_0 + at / Math.sqrt(3), CUT_0 - at / Math.sqrt(3));
    return new THREE.Vector2(HUB_X - x + side * half, z - at);
  };
  const shape = new THREE.Shape([...cuts.map(t => point(t, 1)), ...cuts.reverse().map(t => point(t, -1))]);
  return new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false })
    .rotateX(-Math.PI / 2).translate(0, -h / 2, 0);
}

// One shared 512 KiB volume. The third axis interpolates eight frames, including
// the last-to-first transition. Blur each slice once with a wrapped Gaussian.
function grainVolume() {
  const size = 256, frames = 8;
  const pixels = new Uint8Array(size * size * frames);
  const raw = new Uint8Array(size * size);
  const row = new Uint16Array(raw.length);
  let seed = 8731;
  for (let frame = 0; frame < frames; frame++) {
    for (let i = 0; i < raw.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      raw[i] = seed >>> 24;
    }
    for (let i = 0; i < raw.length; i++) {
      const x = i % size;
      row[i] = raw[x ? i - 1 : i + size - 1] + 6 * raw[i] + raw[x === size - 1 ? i - size + 1 : i + 1];
    }
    for (let i = 0; i < raw.length; i++) {
      const up = (i + raw.length - size) % raw.length;
      const down = (i + size) % raw.length;
      pixels[frame * raw.length + i] = (row[up] + 6 * row[i] + row[down]) >> 6;
    }
  }
  const volume = new THREE.Data3DTexture(pixels, size, size, frames);
  volume.format = THREE.RedFormat;
  volume.wrapS = volume.wrapT = volume.wrapR = THREE.RepeatWrapping;
  volume.minFilter = volume.magFilter = THREE.LinearFilter;
  volume.needsUpdate = true;
  return volume;
}

function field() {
  const m = new THREE.MeshBasicNodeMaterial();
  // Extend above the highest playable point in the vertex shader only. The CPU
  // geometry ends at the original ceiling so zone bounds and picking stay local.
  m.positionNode = positionLocal.mul(vec3(1, 3, 1));
  const y: N = positionLocal.y;
  // Measure from the player to the inside edge of the ledge, not the
  // shoulder camera or the filament set back from the collision face.
  const edge: N = positionWorld.add(normalWorldGeometry.mul(1 - railZ));
  const range: N = distance(shieldObserver.xz, edge.xz);
  // Approach distance controls strength. Only the small oval opposite the
  // player lights up, even when they are high above the emitter.
  const delta: N = edge.sub(shieldObserver);
  const tangent: N = vec2(normalWorld.z, normalWorld.x.negate());
  const along: N = dot(delta.xz, tangent);
  const radius: N = vec2(along.div(1.35), delta.y.div(2.25)).length();
  // A normal jump rises ~1.4 m and tucking adds 0.9 m to the feet.
  // With the observer 0.19 m above the rail at rest, clear both before blending.
  const aboveRail: N = shieldObserver.y.sub(positionWorld.y.sub(y));
  const near: N = float(1).sub(smoothstep(tileWidth / 4, tileWidth, range))
    .mul(smoothstep(2.7, 4.5, aboveRail))
    .mul(float(1).sub(smoothstep(0.34, 1.25, radius)));
  // Keep the filament and its immediate glow bright. The additive body
  // contributes half as much light up close, and less across the arena.
  const far: N = smoothstep(20, 120, range);
  const corona: N = exp(y.mul(-11 / 2.25)).mul(0.42);
  const height: N = far.mul(0.75).add(2.25);
  const rise: N = y.div(height);
  const veil: N = exp(rise.mul(-2.6)).mul(float(1).sub(smoothstep(0.7, 2.4, rise)));
  const intensity: N = float(0.5).sub(far.mul(0.15));

  // Stretch each grain fourteenfold along the field's local up axis.
  const coords: N = positionLocal.xy.div(vec2(2.24, 2.24 * 14));
  const footprint: N = fwidth(coords).mul(256);
  const detail: N = float(1).sub(smoothstep(0.8, 2.4, max(footprint.x, footprint.y)));
  // 8 slices at 2 slices/s: the volume wraps every 4 s, so wrap the clock to loop seamlessly.
  const frame: N = grainClock.mul(2);
  const sample: N = texture3D(grainVolume(), vec3(coords, frame.add(0.5).div(8))).r;
  // Preserve contrast halfway between independent slices to avoid a visible pulse.
  const f: N = fract(frame);
  const rms: N = f.mul(f).add(float(1).sub(f).pow(2)).sqrt();
  // Only the emitter haze fades with height. Contact grain follows the player.
  const grainFade: N = float(1).sub(smoothstep(0.35, 1.45, rise));
  const grain: N = clamp(sample.sub(0.5).div(rms).mul(1.75).mul(detail).add(0.5), 0, 1);
  // Share the contact streaks across the curtain. Blend back to the smooth
  // veil once individual streaks are too small to resolve.
  const streak: N = grain.sub(0.5).mul(0.52).add(1).mul(0.072).add(grain.pow(5).mul(0.46));
  const body: N = veil.mul(mix(float(0.20), streak.mul(1.8), grainFade.mul(detail)));
  const energy: N = corona.add(body.add(near.mul(streak)).mul(intensity));
  // Keep the same upright footprint, with depth falloff for other fence spans.
  const pulseRadius: N = vec2(range.div(1.35), delta.y.div(2.25)).length();
  const pulse: N = float(1).sub(smoothstep(0.56, 1.25, pulseRadius)).mul(shieldPulse);
  // Keep the source visible at subpixel distances without an overbright rail.
  const filament: N = float(1).sub(smoothstep(0, max(fwidth(y), 0.038), y));
  m.colorNode = vec3(0.014, 0.85, 1).mul(energy)
    .add(vec3(0.18, 1.05, 1.18).mul(filament))
    .add(vec3(0.008, 0.29, 0.43).mul(pulse).mul(grain.mul(0.65).add(0.52)));
  m.opacityNode = pulse;
  m.side = THREE.DoubleSide;
  m.forceSinglePass = true;
  m.transparent = true;
  m.depthWrite = false;
  // Add emitted light as usual, attenuating the destination only during a hit.
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.fog = false;
  m.userData.shared = true;
  return m;
}

let slab: THREE.MeshBasicNodeMaterial | undefined;
/** Door groups whose doorway is now a gate building (no fence posts). */
const gateDoors = new Set(['door-s']);
let shield: THREE.MeshBasicNodeMaterial | undefined;
const metal = new THREE.MeshBasicMaterial({ vertexColors: true });
metal.userData.shared = true;

/** A `fence` box: the fence drawn at the box's bottom (no collider of its own). */
export function fenceBox(def: Box) {
  return fence(def);
}

/** Curtain height of a `fence` box (fixed, like the rail's profile: only the box's length, local X, changes the fence). */
const FENCE_CURTAIN = 3.088;

/**
 * The fence along a box's +Z face: a rail (one mesh, `userData.fenceRail`, merged per zone in the game, see
 * ZoneRuntime.refreshRails) and its curtain. Always the same profile: the box's depth and (for `fence` boxes) height
 * don't change it. Shell walls (tall colliders) carry the curtain up to their top.
 */
function fence(def: Box) {
  const [width, height, boxDepth] = def.size;
  const header = def.id.endsWith('-top');
  // Shell walls sit on the raised hub floor top (y 2) unless their box starts higher; `fence` boxes start at their bottom.
  const bottom = header || def.fence ? -height / 2 : Math.max(-height / 2, -def.position[1] + HUB_FLOOR);
  // Everything is laid out from the box's inner (+Z) face, so a thin wall keeps the fence where a thick one had it.
  const depth = 2; // the rail's profile was designed on a 2 m deep box
  const shift = boxDepth / 2 - depth / 2;
  const parts: THREE.BoxGeometry[] = [];
  const piece = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, power = 1, taper = 0) => {
    z += shift;
    const geo = new THREE.BoxGeometry(w, h, d).translate(x, bottom + y, z);
    if (taper) {
      const panel = geo.getAttribute('position');
      for (let i = 0; i < panel.count; i++) {
        if (panel.getY(i) > bottom + y) panel.setZ(i, z + Math.sign(panel.getZ(i) - z) * (d / 2 - taper));
      }
      geo.computeVertexNormals();
    }
    const n = geo.getAttribute('normal');
    const colors = new THREE.BufferAttribute(new Float32Array(n.count * 3), 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n.count; i++) {
      const k = power * (0.8 + n.getY(i) * 0.35 + n.getX(i) * 0.15);
      colors.setXYZ(i, c.r * k, c.g * k, c.b * k);
    }
    geo.setAttribute('color', colors);
    parts.push(geo);
  };
  // Segmented sloping armor over a dark continuous plinth. The recessed
  // strip and the field share the same centerline along each span.
  const railHeight = 0.912;
  const panelBase = 0.12;
  const panelTop = railHeight - 0.02;
  // Mirror the arena-facing profile about the filament, keeping the inner edge fixed.
  const baseDepth = 2 * (depth / 2 - railZ);
  const taper = 0.28;
  const capDepth = baseDepth - 2 * taper;
  piece(0, panelTop / 2, railZ, width, panelTop, capDepth - 0.04, 0x101722);
  piece(0, 0.078, railZ, width, 0.156, baseDepth - 0.04, 0x141e2c);
  const count = Math.max(1, Math.round(width / tileWidth));
  const pitch = width / count;
  for (let i = 0; i < count; i++) {
    const x = (i + 0.5) * pitch - width / 2;
    const w = pitch - 0.018;
    const shade = 0.96 + Math.sin(i * 31.7) * 0.055;
    piece(x, (panelTop + panelBase) / 2, railZ, w, panelTop - panelBase, baseDepth, 0x303e50, shade, taper);
    piece(x, panelTop + 0.008, railZ, w, 0.016, capDepth, 0x34465a, shade);
    for (const side of [-1, 1]) {
      piece(x, panelTop + 0.001, railZ + side * capDepth / 2, w, 0.016, 0.018, 0x81a1b6);
    }
  }
  piece(0, railHeight, railZ, width, 0.024, 0.045, 0x48edff, 1.6);
  // Door posts end the fence at an open doorway; at a gate building (gate-* group) it meets the wall instead.
  if (def.id.startsWith('door-') && !header && !def.fence && !gateDoors.has(def.group ?? '')) {
    const sign = def.id.endsWith('-l') ? 1 : -1;
    const h = def.group === 'door-s' ? 12 : 8;
    piece(sign * (width / 2 - 0.44), h / 2, 0, 0.88, h, depth, 0x384a5b);
  }
  const rail = new THREE.Mesh(mergeGeometries(parts), metal);
  rail.userData.fenceRail = true;
  for (const g of parts) g.dispose();
  const rise = def.fence ? FENCE_CURTAIN : height / 2 - bottom - railHeight;
  const plane = new THREE.PlaneGeometry(width, rise).translate(0, rise / 2, 0);
  const curtain = new THREE.Mesh(plane, shield ??= field());
  curtain.position.set(0, bottom + railHeight, railZ + shift);
  const group = new THREE.Group();
  group.userData.fenceRail = rail;
  group.add(rail, curtain);
  return group;
}

/** Gate building cylinders/prisms and the hub perimeter lip/stairs in the hub concrete, faceted. */
export function hubCylinder(def: Extract<Entity, { type: 'cylinder' | 'prism' }>, geo: THREE.BufferGeometry) {
  if (!(def.group?.startsWith('gate-') || def.group === 'hub-lip') || def.glow > 0 || ('glass' in def && def.glass)) return undefined;
  if (!geo.index) return new THREE.Mesh(geo, slab ??= concrete());
  const flat = geo.toNonIndexed();
  geo.dispose();
  flat.computeVertexNormals();
  return new THREE.Mesh(flat, slab ??= concrete());
}

export function hubShell(def: Box, geo: THREE.BoxGeometry) {
  if (def.group === 'ceiling') return new THREE.Group();
  if (isShield(def)) return fence(def);
  if (def.group === 'floor') return new THREE.Mesh(deck(def), sharedHubFloorSurface());
  // Gate buildings: platform, stairs, building (not their light strips). Hub perimeter lip and its stair steps.
  if ((def.group?.startsWith('gate-') || def.group === 'hub-lip') && def.glow === 0 && !def.facade) return new THREE.Mesh(geo, slab ??= concrete());
  if (def.group === 'entry' || def.id.endsWith('-sill') || /^door-\w+-(floor|wall-l|wall-r|roof|end)$/.test(def.id)) {
    return new THREE.Mesh(geo, slab ??= concrete());
  }
  return undefined;
}
