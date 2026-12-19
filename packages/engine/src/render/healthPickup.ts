// Health pickup looks: eight procedural, minimal-synthwave takes on the classic plus sign. They are
// intentionally abstract (glass, light, hologram, pixels, signal, orbit, crystal, sunset) and built from shared
// cached geometry + TSL materials, so pickups and drops stay cheap and need no downloaded art.
//
// The selected look is **Heartbeat** (`pulse`): dark glass plus, pink neon outline, live ECG trace. It shares its
// visual language with armor (Shieldline) and ammo (Surge Cell) in render/pickupFamily.ts. The other seven
// studies remain selectable through `?healthPickup=<id>`; /pickup-lab.html shows the selected family.

import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  abs,
  attribute,
  cameraPosition,
  cos,
  dot,
  exp,
  float,
  fract,
  length,
  max,
  mix,
  normalLocal,
  normalWorld,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { cycleTime, oscTime } from './clock';
import { edgeLines, fresnel, objectTint, setGlow, setTint, sharedGlowSurface } from './materials';
import { safeNormalize } from './safe';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const TAU = Math.PI * 2;

/** Descending smoothstep helper (1 for x <= low, 0 for x >= high); TSL's smoothstep needs low < high. */
const fadeDown = (low: N, high: N, x: N): N => float(1).sub(smoothstep(low, high, x));

export const HEALTH_PICKUP_VARIANTS = [
  {
    id: 'prism',
    name: 'Prism Vital',
    blurb: 'A neon plus suspended in a glass orb, with a comet-lit orbit.',
    palette: ['#ff4fb0', '#59f3ff'],
  },
  {
    id: 'halo',
    name: 'Halo Cross',
    blurb: 'A glossy gel cross framed by two tilted light halos.',
    palette: ['#ff3da6', '#7df7ff'],
  },
  {
    id: 'holo',
    name: 'Holo Uplink',
    blurb: 'A scanlined projection hovering over a compact uplink plinth.',
    palette: ['#ff52bd', '#4eeaff'],
  },
  {
    id: 'pixel',
    name: 'Bit Cross',
    blurb: 'Nine floating data cubes that snap together into a plus.',
    palette: ['#4eeaff', '#ff4fb8'],
  },
  {
    id: 'pulse',
    name: 'Heartbeat',
    blurb: 'A dark glass plus traced in neon, crossed by a live pulse line.',
    palette: ['#ff4f9e', '#62f5ff'],
  },
  {
    id: 'orbit',
    name: 'Orbital',
    blurb: 'A bright core with three elliptical orbits and racing beads.',
    palette: ['#ff5cba', '#52eaff'],
  },
  {
    id: 'crystal',
    name: 'Crystal Shard',
    blurb: 'A faceted, iridescent prism plus shedding smaller shards.',
    palette: ['#ff6ad5', '#7ff6ff'],
  },
  {
    id: 'sunset',
    name: 'Sunset Sign',
    blurb: 'A gradient synthwave plus in front of a striped neon sun.',
    palette: ['#ffb347', '#ff3d9a'],
  },
] as const;

export type HealthPickupVariant = (typeof HEALTH_PICKUP_VARIANTS)[number]['id'];

export const HEALTH_PICKUP_VARIANT_IDS: readonly HealthPickupVariant[] = HEALTH_PICKUP_VARIANTS.map((v) => v.id);

/** Which look health pickups use in play (set from `?healthPickup=<id>`; default: pulse = Heartbeat). */
export const healthPickupTuning: { variant: HealthPickupVariant } = { variant: 'pulse' };

/** Choose the health pickup look for everything built afterwards. Returns false (and changes nothing) for an unknown id. */
export function setHealthPickupVariant(id: string | null | undefined): boolean {
  if (!id) return false;
  const hit = HEALTH_PICKUP_VARIANTS.find((v) => v.id === id);
  if (!hit) return false;
  healthPickupTuning.variant = hit.id;
  return true;
}

/** Linear-space palette (three Color parses hex as sRGB and stores linear values). */
function rgb(hex: number) {
  const c = new THREE.Color(hex);
  return vec3(c.r, c.g, c.b);
}

const COLORS = {
  pink: rgb(0xff3da6),
  hotPink: rgb(0xff5cbe),
  magenta: rgb(0xd61fff),
  coral: rgb(0xff4f8a),
  cyan: rgb(0x4eeaff),
  ice: rgb(0xc8f7ff),
  white: rgb(0xffffff),
  violet: rgb(0x7b4cff),
  indigo: rgb(0x16082e),
  deep: rgb(0x080414),
  amber: rgb(0xffb347),
  orange: rgb(0xff7a3d),
} as const;

/** Smooth double-thump heartbeat, 0..1.55, repeating every 0.86 s. */
function heartbeat(clock: N): N {
  const p: N = fract(clock);
  return exp(p.mul(-9.0)).add(exp(max(p.sub(0.2), 0).mul(-10.0)).mul(0.58));
}

// ---------------------------------------------------------------------------------------------
// Geometry (cached)

const geoCache = new Map<string, THREE.BufferGeometry>();

function cachedGeo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) geoCache.set(key, (g = make()));
  return g;
}

/**
 * The classic plus sign as a beveled extrusion. `height` is the full tip-to-tip length, `arm` the bar
 * thickness, `depth` the core thickness before the bevel adds `bevel` on each face. Centred on the origin.
 */
function plusGeometry(height: number, arm: number, depth: number, bevel: number, bevelSegments = 2) {
  return cachedGeo(`plus:${height}:${arm}:${depth}:${bevel}:${bevelSegments}`, () => {
    const h = height / 2;
    const a = arm / 2;
    const s = new THREE.Shape();
    const pts: [number, number][] = [
      [-a, h], [a, h], [a, a], [h, a], [h, -a], [a, -a],
      [a, -h], [-a, -h], [-a, -a], [-h, -a], [-h, a], [-a, a],
    ];
    s.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, {
      depth,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments,
      curveSegments: 2,
      steps: 1,
    });
    g.translate(0, 0, -depth / 2);
    g.computeVertexNormals();
    return g;
  });
}

function torus(r: number, tube: number, tubular = 72) {
  return cachedGeo(`torus:${r}:${tube}:${tubular}`, () => new THREE.TorusGeometry(r, tube, 8, tubular));
}

/** Torus in the XZ plane (ring around the vertical axis) for horizon rings. */
function flatTorus(r: number, tube: number, tubular = 72) {
  return cachedGeo(`flatTorus:${r}:${tube}:${tubular}`, () => new THREE.TorusGeometry(r, tube, 8, tubular).rotateX(Math.PI / 2));
}

// ---------------------------------------------------------------------------------------------
// Shared TSL materials

/** Shared shape: dark gel body with a bright view-dependent rim and a subtle vertical light pulse. */
let coreMat: THREE.MeshBasicNodeMaterial | null = null;
function vitalCoreMaterial() {
  if (coreMat) return coreMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const tint: N = objectTint();
  const clock = cycleTime(1 / 0.86);
  const beat = heartbeat(clock);
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const facing: N = abs(dot(safeNormalize(normalWorld), view));
  const rim: N = pow(float(1).sub(facing), 2.4);
  const hot: N = pow(float(1).sub(facing), 6.0);
  const sheen: N = pow(facing, 10.0).mul(0.14);
  const scan: N = sin(positionLocal.y.mul(34).sub(oscTime(3.2))).mul(0.5).add(0.5);
  m.colorNode = tint
    .mul(rim.mul(0.9).add(0.46).add(sheen).add(scan.mul(0.05)).mul(beat.mul(0.32).add(0.68)))
    .add(tint.mul(hot.mul(0.28)))
    .add(COLORS.ice.mul(hot.mul(0.16)));
  m.userData.shared = true;
  coreMat = m;
  return m;
}

/**
 * Light ring in the XY plane with a bright head chasing around it (clock-driven). Per-mesh colour and
 * brightness through setGlow (`userData.tint`). Works for any ring-shaped geometry in XY.
 */
let sweepMat: THREE.MeshBasicNodeMaterial | null = null;
function sweepRingMaterial() {
  if (sweepMat) return sweepMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const tint: N = objectTint();
  const clock = cycleTime(0.42);
  const dir: N = vec2(cos(clock.mul(TAU)), sin(clock.mul(TAU)));
  const p: N = positionLocal.xy;
  const along: N = dot(p, dir).div(max(length(p), 1e-4));
  const head: N = pow(smoothstep(0.15, 0.98, along), 3.0);
  const tail: N = smoothstep(-0.85, 1.0, along).mul(0.12);
  m.colorNode = tint.mul(float(0.3).add(head.mul(0.95)).add(tail));
  m.userData.shared = true;
  sweepMat = m;
  return m;
}

/** Faint additive halo used inside glass orbs / behind cores. */
let glowMat: THREE.MeshBasicNodeMaterial | null = null;
function softGlowMaterial() {
  if (glowMat) return glowMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.toneMapped = false;
  const tint: N = objectTint();
  const rim: N = fresnel(2.0);
  const pulse = sin(oscTime(2.6)).mul(0.12).add(0.88);
  m.colorNode = tint.mul(float(0.28).add(rim.mul(0.95))).mul(pulse);
  m.userData.shared = true;
  glowMat = m;
  return m;
}

/** Simple unlit shaded body for dark hardware (plinths, frames) with a fake key light; colour via setTint. */
let bodyMat: THREE.MeshBasicNodeMaterial | null = null;
function darkBodyMaterial() {
  if (bodyMat) return bodyMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const tint: N = objectTint();
  const light: N = dot(safeNormalize(normalLocal), safeNormalize(vec3(0.35, 0.82, 0.45))).mul(0.5).add(0.5);
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const rim: N = pow(float(1).sub(abs(dot(safeNormalize(normalWorld), view))), 3.0);
  m.colorNode = tint.mul(light.mul(1.35).add(0.18)).add(COLORS.violet.mul(rim.mul(0.12)));
  m.userData.shared = true;
  bodyMat = m;
  return m;
}

// ---------------------------------------------------------------------------------------------
// 01 Prism Vital — plus in a glass orb

let orbMat: THREE.MeshBasicNodeMaterial | null = null;
function orbShellMaterial() {
  if (orbMat) return orbMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.toneMapped = false;
  // Glass rim, a soft film tint, and two local-space specular glints that drift as the pickup spins.
  const n: N = safeNormalize(normalLocal);
  const rim: N = pow(float(1).sub(abs(dot(safeNormalize(normalWorld), safeNormalize(cameraPosition.sub(positionWorld))))), 2.3);
  const glintA: N = pow(max(dot(n, safeNormalize(vec3(0.42, 0.72, 0.55))), 0.0), 34.0);
  const glintB: N = pow(max(dot(n, safeNormalize(vec3(-0.55, -0.25, 0.8))), 0.0), 14.0).mul(0.32);
  const band: N = pow(max(dot(n, safeNormalize(vec3(0.2, 0.98, 0.05))), 0.0), 6.0).mul(0.22);
  m.colorNode = COLORS.cyan.mul(rim.mul(0.82).add(0.025))
    .add(COLORS.pink.mul(rim.mul(0.07).add(0.015)))
    .add(COLORS.white.mul(glintA.mul(1.2).add(glintB.mul(0.45)).add(band.mul(0.55))));
  m.userData.shared = true;
  orbMat = m;
  return m;
}

function buildPrism() {
  const g = new THREE.Group();
  const plus = new THREE.Mesh(plusGeometry(0.6, 0.195, 0.15, 0.03, 3), vitalCoreMaterial());
  setGlow(plus, 0xff3da6, 1.2);
  g.add(plus);

  const orb = new THREE.Mesh(cachedGeo('orb:0.455', () => new THREE.SphereGeometry(0.455, 48, 32)), orbShellMaterial());
  orb.renderOrder = 3;
  g.add(orb);

  const ring = new THREE.Mesh(torus(0.53, 0.011, 80), sweepRingMaterial());
  ring.rotation.set(1.15, 0.2, -0.42);
  setGlow(ring, 0x4eeaff, 1.25);
  g.add(ring);

  const ring2 = new THREE.Mesh(torus(0.57, 0.006, 80), sweepRingMaterial());
  ring2.rotation.set(-1.0, 0.5, 0.72);
  setGlow(ring2, 0xff5cbe, 1.0);
  g.add(ring2);

  // Three tiny satellites on the inner ring's plane (they ride the spin).
  const dotGeo = cachedGeo('orb:dot', () => new THREE.SphereGeometry(0.026, 12, 8));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.4;
    const s = new THREE.Mesh(dotGeo, softGlowMaterial());
    s.position.set(Math.cos(a) * 0.53, Math.sin(a) * 0.53, 0);
    s.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(ring.rotation));
    const scale = i === 0 ? 1.0 : 0.68;
    s.scale.setScalar(scale);
    setGlow(s, i === 0 ? 0xffffff : 0x59f3ff, 1.25);
    g.add(s);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// 02 Halo Cross

function buildHalo() {
  const g = new THREE.Group();
  const plus = new THREE.Mesh(plusGeometry(0.72, 0.232, 0.17, 0.034, 3), vitalCoreMaterial());
  setGlow(plus, 0xff3da6, 1.22);
  g.add(plus);

  const haloA = new THREE.Mesh(torus(0.56, 0.013, 88), sweepRingMaterial());
  haloA.rotation.set(1.12, 0.28, -0.5);
  setGlow(haloA, 0x5cf2ff, 1.3);
  g.add(haloA);

  const haloB = new THREE.Mesh(torus(0.65, 0.008, 88), sweepRingMaterial());
  haloB.rotation.set(-1.05, -0.32, 0.62);
  setGlow(haloB, 0xff7ad8, 1.15);
  g.add(haloB);

  // A little diamond bead riding each halo (the halo shader's bright head travels, the beads anchor the planes).
  const bead = cachedGeo('halo:bead', () => new THREE.OctahedronGeometry(0.042, 0));
  for (const [radius, rotX, rotZ, yOff, color, bright] of [
    [0.56, 1.12, -0.5, 0, 0xffffff, 1.35],
    [0.56, 1.12, -0.5, Math.PI, 0x7df7ff, 1.15],
  ] as const) {
    const m = new THREE.Mesh(bead, sharedGlowSurface());
    const a = yOff + 0.35;
    const p = new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0);
    p.applyEuler(new THREE.Euler(rotX, 0.28, rotZ));
    m.position.copy(p);
    m.rotation.set(0.4, a, 0.2);
    setGlow(m, color, bright);
    g.add(m);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// 03 Holo Uplink

let holoPlusMat: THREE.MeshBasicNodeMaterial | null = null;
function holoPlusMaterial() {
  if (holoPlusMat) return holoPlusMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  const p: N = positionLocal;
  const scan = sin(p.y.mul(105).add(oscTime(7.0))).mul(0.5).add(0.5);
  const sweepClock = cycleTime(0.72);
  const sweepPos: N = fract(sweepClock).mul(1.2).sub(0.6);
  const sweep: N = float(1).sub(smoothstep(0.0, 0.1, abs(p.y.sub(sweepPos)))).mul(0.85);
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const facing: N = abs(dot(safeNormalize(normalWorld), view));
  const rim: N = pow(float(1).sub(facing), 1.9);
  const pulses = sin(oscTime(3.4)).mul(0.12).add(0.88);
  // Pink body, cyan crown: a crisp band rather than a long pastel blend through lavender.
  const gradient: N = smoothstep(0.06, 0.3, p.y);
  const tint: N = mix(COLORS.pink.mul(0.95), COLORS.cyan.mul(0.9), gradient);
  // Gentle horizontal wobble, like a projection that is not quite locked in.
  const wobble: N = sin(p.y.mul(28).add(oscTime(2.2))).mul(0.007);
  m.positionNode = vec3(p.x.add(wobble), p.y, p.z);
  // Alpha-blended rather than additive: overlapping front/back faces stay saturated instead of blowing out.
  m.colorNode = tint.mul(float(0.58).add(scan.mul(0.3)).add(rim.mul(0.42)).add(sweep.mul(0.5))).mul(pulses)
    .add(COLORS.white.mul(sweep.mul(0.2).add(rim.mul(0.05))));
  m.opacityNode = float(0.44).add(scan.mul(0.22)).add(rim.mul(0.26)).add(sweep.mul(0.16)).clamp(0.0, 0.95);
  m.userData.shared = true;
  holoPlusMat = m;
  return m;
}

let holoBeamMat: THREE.MeshBasicNodeMaterial | null = null;
function holoBeamMaterial() {
  if (holoBeamMat) return holoBeamMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  // Cylinder geometry is centred: y -0.5..0.5. Fade toward the top, add rising scan bands and a fresnel edge.
  const p: N = positionLocal;
  const fade: N = fadeDown(-0.34, 0.5, p.y).mul(0.6).add(0.05);
  const bands: N = sin(p.y.mul(34).sub(oscTime(5.2))).mul(0.5).add(0.5);
  const rim: N = pow(float(1).sub(abs(dot(safeNormalize(normalWorld), safeNormalize(cameraPosition.sub(positionWorld))))), 1.5);
  const tint: N = mix(COLORS.cyan, COLORS.pink, smoothstep(-0.5, 0.5, p.y));
  m.colorNode = tint.mul(fade.mul(bands.mul(0.065).add(0.05)).add(rim.mul(0.075)));
  m.userData.shared = true;
  holoBeamMat = m;
  return m;
}

let holoPadMat: THREE.MeshBasicNodeMaterial | null = null;
function holoPadMaterial() {
  if (holoPadMat) return holoPadMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  const p: N = positionLocal;
  const r: N = length(p.xy).div(0.205);
  const rings: N = pow(abs(sin(r.mul(9.5).sub(oscTime(2.8)))), 8.0);
  const pulse: N = float(1).sub(smoothstep(0.55, 1.0, r)).mul(0.95);
  const core: N = pow(max(float(1).sub(r), 0.0), 2.0).mul(0.75);
  m.colorNode = mix(COLORS.pink.mul(0.8), COLORS.cyan.mul(0.85), r.mul(0.85)).mul(rings.mul(pulse.mul(0.34)).add(core.mul(0.24)).add(0.045));
  m.userData.shared = true;
  holoPadMat = m;
  return m;
}

function buildHolo() {
  const g = new THREE.Group();

  // Plinth: dark tapered puck with a bright rim, inner emitter disc and four tiny corner notches.
  const base = new THREE.Mesh(cachedGeo('holo:base', () => new THREE.CylinderGeometry(0.23, 0.31, 0.085, 40)), darkBodyMaterial());
  setTint(base, 0x1a0c38);
  base.position.y = -0.425;
  g.add(base);

  const rim = new THREE.Mesh(flatTorus(0.228, 0.013, 56), sharedGlowSurface());
  setGlow(rim, 0x5cf2ff, 0.9);
  rim.position.y = -0.378;
  g.add(rim);

  const rimOuter = new THREE.Mesh(flatTorus(0.275, 0.006, 56), sharedGlowSurface());
  setGlow(rimOuter, 0xff4fb8, 0.72);
  rimOuter.position.y = -0.392;
  g.add(rimOuter);

  const disc = new THREE.Mesh(cachedGeo('holo:disc', () => new THREE.CircleGeometry(0.205, 40)), holoPadMaterial());
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = -0.379;
  disc.renderOrder = 2;
  g.add(disc);

  const holo = new THREE.Mesh(plusGeometry(0.66, 0.215, 0.055, 0.018, 2), holoPlusMaterial());
  holo.position.y = 0.035;
  holo.renderOrder = 4;
  g.add(holo);

  const beam = new THREE.Mesh(cachedGeo('holo:beam', () => new THREE.CylinderGeometry(0.34, 0.2, 0.55, 40, 1, true)), holoBeamMaterial());
  beam.position.y = -0.115;
  beam.renderOrder = 2;
  g.add(beam);

  // Two thin floating tick rings frame the projection without closing it in.
  for (const [y, r, color, bright, rx] of [
    [0.29, 0.27, 0x5cf2ff, 0.78, 1.32],
    [-0.15, 0.33, 0xff5cbe, 0.68, -1.25],
  ] as const) {
    const ring = new THREE.Mesh(torus(r, 0.006, 64), sweepRingMaterial());
    ring.position.y = y;
    ring.rotation.set(rx, 0.2, 0.15);
    setGlow(ring, color, bright);
    ring.renderOrder = 3;
    g.add(ring);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// 04 Bit Cross — merged cubes, one draw call with per-vertex colour/phase/center

function bitCubeGeometry(size: number, roundness = 0.22) {
  return cachedGeo(`rbox:${size}:${roundness}`, () => new RoundedBoxGeometry(size, size, size, 3, size * roundness));
}

function pixelCrossGeometry() {
  return cachedGeo('pixel:cross', () => {
    const size = 0.122;
    const spacing = 0.143;
    const parts: THREE.BufferGeometry[] = [];
    const tmp = new THREE.Color();
    for (let j = 2; j >= -2; j--) {
      for (let i = -2; i <= 2; i++) {
        if (i !== 0 && j !== 0) continue;
        const cx = i * spacing;
        const cy = j * spacing;
        const cz = [0.05, -0.035, 0.015, 0.04, -0.045][(i + j + 8) % 5];
        const g = bitCubeGeometry(size).clone();
        // Slight per-cube tilt so the cross reads as separate physical bits, not a flat extrusion.
        g.rotateX((((i * 7 + j * 11) % 5) - 2) * 0.045);
        g.rotateY((((i * 5 - j * 7) % 5) - 2) * 0.055);
        g.translate(cx, cy, cz);
        const n = g.getAttribute('position').count;
        const center = new Float32Array(n * 3);
        const color = new Float32Array(n * 3);
        const phase = new Float32Array(n);
        // Vertical synthwave ramp: cyan at the top, white-hot centre, magenta at the bottom.
        if (j > 0) tmp.setHex(j === 2 ? 0x12c8ff : 0x37dcff);
        else if (j < 0) tmp.setHex(j === -2 ? 0xd61fff : 0xff4fb8);
        else if (i === 0) tmp.setHex(0xfff2ff);
        else tmp.setHex(0xff5cbe);
        const boost = i === 0 && j === 0 ? 0.94 : 0.58;
        for (let k = 0; k < n; k++) {
          center[k * 3] = cx;
          center[k * 3 + 1] = cy;
          center[k * 3 + 2] = cz;
          color[k * 3] = tmp.r * boost;
          color[k * 3 + 1] = tmp.g * boost;
          color[k * 3 + 2] = tmp.b * boost;
          phase[k] = (i + 2) * 0.7 + (j + 2) * 1.1;
        }
        g.setAttribute('aCenter', new THREE.BufferAttribute(center, 3));
        g.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
        g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
        parts.push(g);
      }
    }
    const merged = mergeGeometries(parts)!;
    for (const p of parts) p.dispose();
    return merged;
  });
}

function pixelMotesGeometry() {
  return cachedGeo('pixel:motes', () => {
    const parts: THREE.BufferGeometry[] = [];
    const tmp = new THREE.Color();
    const motes: [number, number, number, number][] = [
      [0.47, 0.27, 0.08, 0x22d4ff],
      [-0.5, 0.06, -0.08, 0xff3da6],
      [0.39, -0.33, 0.12, 0xff3da6],
      [-0.37, -0.39, 0.06, 0x22d4ff],
      [0.18, 0.5, -0.1, 0x6feaff],
      [-0.12, -0.52, -0.02, 0xff5cbe],
    ];
    const base = bitCubeGeometry(0.046, 0.18);
    motes.forEach(([x, y, z, hex], idx) => {
      const g = base.clone();
      g.translate(x, y, z);
      const n = g.getAttribute('position').count;
      const center = new Float32Array(n * 3);
      const color = new Float32Array(n * 3);
      const phase = new Float32Array(n);
      tmp.setHex(hex);
      for (let k = 0; k < n; k++) {
        center[k * 3] = x;
        center[k * 3 + 1] = y;
        center[k * 3 + 2] = z;
        color[k * 3] = tmp.r;
        color[k * 3 + 1] = tmp.g;
        color[k * 3 + 2] = tmp.b;
        phase[k] = idx * 1.31;
      }
      g.setAttribute('aCenter', new THREE.BufferAttribute(center, 3));
      g.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
      g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      parts.push(g);
    });
    const merged = mergeGeometries(parts)!;
    for (const p of parts) p.dispose();
    return merged;
  });
}

let pixelMat: THREE.MeshBasicNodeMaterial | null = null;
function pixelMaterial() {
  if (pixelMat) return pixelMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const p: N = positionLocal;
  const center: N = attribute('aCenter', 'vec3');
  const color: N = attribute('aColor', 'vec3');
  const phase: N = attribute('aPhase', 'float');
  const bobClock = oscTime(2.4);
  const beat = heartbeat(cycleTime(1 / 0.86));
  const scale: N = sin(bobClock.add(phase)).mul(0.045).add(0.96).add(beat.sub(0.2).mul(0.035));
  m.positionNode = p.sub(center).mul(scale).add(center);
  const n: N = safeNormalize(normalLocal);
  const key: N = dot(n, safeNormalize(vec3(0.35, 0.8, 0.5))).mul(0.5).add(0.5);
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const rim: N = pow(float(1).sub(abs(dot(safeNormalize(normalWorld), view))), 2.2);
  m.colorNode = color.mul(key.mul(0.62).add(0.3).add(rim.mul(0.38))).add(COLORS.white.mul(rim.mul(0.035)));
  m.userData.shared = true;
  pixelMat = m;
  return m;
}

let pixelMotesMat: THREE.MeshBasicNodeMaterial | null = null;
function pixelMotesMaterial() {
  if (pixelMotesMat) return pixelMotesMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.toneMapped = false;
  const p: N = positionLocal;
  const center: N = attribute('aCenter', 'vec3');
  const color: N = attribute('aColor', 'vec3');
  const phase: N = attribute('aPhase', 'float');
  // Slow orbit around Y plus a gentle twinkle.
  const orbit = cycleTime(7.0).mul(TAU);
  const c: N = cos(orbit);
  const s: N = sin(orbit);
  const cx: N = center.x.mul(c).sub(center.z.mul(s));
  const cz: N = center.x.mul(s).add(center.z.mul(c));
  const cy: N = center.y.add(sin(oscTime(1.7).add(phase)).mul(0.035));
  const twinkle: N = sin(oscTime(3.4).add(phase.mul(2.3))).mul(0.32).add(0.68);
  const sc: N = sin(oscTime(2.1).add(phase)).mul(0.16).add(0.9);
  const q: N = p.sub(center).mul(sc).add(vec3(cx, cy, cz));
  m.positionNode = q;
  m.colorNode = color.mul(twinkle.mul(0.95).add(0.12));
  m.userData.shared = true;
  pixelMotesMat = m;
  return m;
}

function buildPixel() {
  const g = new THREE.Group();
  const cross = new THREE.Mesh(pixelCrossGeometry(), pixelMaterial());
  g.add(cross);
  const motes = new THREE.Mesh(pixelMotesGeometry(), pixelMotesMaterial());
  motes.renderOrder = 4;
  g.add(motes);
  return g;
}

// ---------------------------------------------------------------------------------------------
// 05 Heartbeat — dark plus with neon edges + ECG ribbons

let pulseCoreMat: THREE.MeshBasicNodeMaterial | null = null;
function pulseCoreMaterial() {
  if (pulseCoreMat) return pulseCoreMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const p: N = positionLocal;
  const beat = heartbeat(cycleTime(1 / 0.86));
  const scanClock = cycleTime(0.9);
  // A soft bright band sweeping up the body, plus the heartbeat thump.
  const bandY: N = fract(scanClock).mul(1.15).sub(0.58);
  const band: N = float(1).sub(smoothstep(0.0, 0.16, abs(p.y.sub(bandY)))).mul(0.5);
  const grid: N = sin(p.y.mul(62).sub(oscTime(4.0))).mul(0.5).add(0.5).mul(0.07);
  const rim: N = fresnel(2.0);
  const hot: N = pow(fresnel(4.8), 1.0);
  const base: N = mix(COLORS.deep, COLORS.indigo, smoothstep(-0.36, 0.36, p.y));
  const scale: N = float(1).add(beat.sub(0.55).clamp(0.0, 1.0).mul(0.032));
  m.positionNode = p.mul(scale);
  m.colorNode = base
    .mul(float(0.72).add(band.mul(0.8)).add(grid).mul(beat.mul(0.35).add(0.78)))
    .add(COLORS.pink.mul(rim.mul(0.72).add(band.mul(0.35))).mul(beat.mul(0.35).add(0.8)))
    .add(COLORS.ice.mul(hot.mul(0.14)));
  m.userData.shared = true;
  pulseCoreMat = m;
  return m;
}

let ecgMat: THREE.MeshBasicNodeMaterial | null = null;
function ecgMaterial() {
  if (ecgMat) return ecgMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  const tint: N = objectTint();
  const t: N = attribute('aT', 'float');
  const clock = cycleTime(0.95);
  // A trailing comet of light running along the trace.
  const head: N = fract(t.sub(clock).add(1.0));
  const comet: N = smoothstep(0.7, 0.98, head).mul(fadeDown(0.98, 1.0, head));
  const twinkle: N = sin(oscTime(8.0).add(t.mul(22.0))).mul(0.14).add(0.86);
  m.colorNode = tint.mul(twinkle.mul(0.68).add(comet.mul(1.55))).add(COLORS.white.mul(comet.mul(0.32)));
  m.userData.shared = true;
  ecgMat = m;
  return m;
}

function ecgRibbonGeometry(width = 0.024, z = 0.122) {
  return cachedGeo(`ecg:${width}:${z}`, () => {
    const pts: [number, number][] = [
      [-0.58, 0], [-0.36, 0], [-0.3, 0.045], [-0.245, 0], [-0.135, 0], [-0.075, -0.075],
      [0.0, 0.205], [0.065, -0.17], [0.135, 0], [0.255, 0], [0.305, 0.05], [0.36, 0], [0.58, 0],
    ];
    const pos: number[] = [];
    const aT: number[] = [];
    const idx: number[] = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      let dx = b[0] - a[0];
      let dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const nx = -dy * width * 0.5;
      const ny = dx * width * 0.5;
      pos.push(pts[i][0] + nx, pts[i][1] + ny, z, pts[i][0] - nx, pts[i][1] - ny, z);
      aT.push(acc / total, acc / total);
      if (i < pts.length - 1) {
        const k = i * 2;
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aT', new THREE.Float32BufferAttribute(aT, 1));
    geo.setIndex(idx);
    return geo;
  });
}

function buildPulse() {
  const g = new THREE.Group();
  const geo = plusGeometry(0.7, 0.222, 0.135, 0.032, 3);
  const plus = new THREE.Mesh(geo, pulseCoreMaterial());
  g.add(plus);
  // Crisp neon edge outlines trace the cross and bloom.
  g.add(edgeLines(geo, 0xff5cbe, 25));

  // ECG trace across the front and back; when the pickup turns edge-on the other face carries it.
  for (const z of [0.122, -0.122]) {
    const ecg = new THREE.Mesh(ecgRibbonGeometry(0.026, z), ecgMaterial());
    setGlow(ecg, 0x5cf2ff, 1.0);
    ecg.renderOrder = 4;
    g.add(ecg);
  }

  // Two slim pulse guards frame the cross like brackets.
  for (const z of [0.14, -0.14]) {
    for (const side of [-1, 1]) {
      const guard = new THREE.Mesh(cachedGeo('pulse:guard', () => new RoundedBoxGeometry(0.014, 0.54, 0.014, 2, 0.004)), sharedGlowSurface());
      guard.position.set(side * 0.37, 0, z);
      setGlow(guard, side < 0 ? 0xff5cbe : 0x5cf2ff, 1.1);
      g.add(guard);
    }
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// 06 Orbital

let orbitMat: THREE.MeshBasicNodeMaterial | null = null;
function orbitMaterial() {
  if (orbitMat) return orbitMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const tint: N = objectTint();
  const speed: N = (uniform(1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.orbitSpeed as number | undefined) ?? 1);
  const phase: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.orbitPhase as number | undefined) ?? 0);
  const p: N = positionLocal;
  // Torus lies in XZ: rotate around Y so the bead (and the ring, which is symmetric) orbits.
  const ang: N = cycleTime(0.185).mul(TAU).mul(speed).add(phase);
  const c: N = cos(ang);
  const s: N = sin(ang);
  const q: N = vec3(p.x.mul(c).sub(p.z.mul(s)), p.y, p.x.mul(s).add(p.z.mul(c)));
  m.positionNode = q;
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const facing: N = abs(dot(safeNormalize(normalWorld), view));
  const rim: N = pow(float(1).sub(facing), 2.2);
  const glint: N = pow(float(1).sub(facing), 0.8);
  m.colorNode = tint.mul(float(0.34).add(glint.mul(0.5)).add(rim.mul(0.62)));
  m.userData.shared = true;
  orbitMat = m;
  return m;
}

function orbitRingGeometry(radius: number, beadRadius: number) {
  return cachedGeo(`orbit:${radius}:${beadRadius}`, () => {
    const parts: THREE.BufferGeometry[] = [];
    const ring = new THREE.TorusGeometry(radius, 0.0095, 8, 88).rotateX(Math.PI / 2);
    parts.push(ring);
    // Main bead, plus a smaller counterweight on the opposite side.
    for (const [a, r, hex] of [
      [0, 1.0, 0],
      [Math.PI, 0.6, 0],
    ] as const) {
      const bead = new THREE.SphereGeometry(beadRadius * r, 14, 10);
      bead.translate(Math.cos(a) * radius, 0, Math.sin(a) * radius);
      parts.push(bead);
      void hex;
    }
    const merged = mergeGeometries(parts)!;
    for (const p of parts) p.dispose();
    return merged;
  });
}

function buildOrbit() {
  const g = new THREE.Group();
  const plus = new THREE.Mesh(plusGeometry(0.56, 0.185, 0.16, 0.032, 3), vitalCoreMaterial());
  setGlow(plus, 0xff3da6, 1.25);
  g.add(plus);

  // Three large elliptical-looking orbits (tilted circles), each with a bead racing around at its own rate.
  const orbits: [radius: number, color: number, bright: number, rx: number, ry: number, rz: number, speed: number, phase: number][] = [
    [0.55, 0x5cf2ff, 1.25, 1.06, 0.15, 0.35, 1, 0],
    [0.63, 0xff6ad0, 1.15, -0.85, -0.35, 0.95, -1, 1.1],
    [0.7, 0x9d7bff, 1.0, 0.55, 0.6, -1.05, 2, 2.3],
  ];
  for (const [radius, color, bright, rx, ry, rz, speed, phase] of orbits) {
    const ring = new THREE.Mesh(orbitRingGeometry(radius, 0.048), orbitMaterial());
    ring.rotation.set(rx, ry, rz);
    ring.userData.orbitSpeed = speed;
    ring.userData.orbitPhase = phase;
    setGlow(ring, color, bright);
    g.add(ring);
  }

  // Bright little nucleus glints on the plus faces.
  const glint = cachedGeo('orbit:glint', () => new THREE.SphereGeometry(0.07, 16, 12));
  for (const z of [0.115, -0.115]) {
    const core = new THREE.Mesh(glint, softGlowMaterial());
    core.position.z = z;
    core.scale.setScalar(0.7);
    setGlow(core, 0xffb8ec, 1.2);
    g.add(core);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// 07 Crystal Shard

let crystalMat: THREE.MeshBasicNodeMaterial | null = null;
function crystalMaterial() {
  if (crystalMat) return crystalMat;
  const m = new THREE.MeshBasicNodeMaterial();
  // Iridescent facets: colour depends on which way each flat face points, so the gem changes hue as it spins.
  const n: N = safeNormalize(normalWorld);
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const facing: N = abs(dot(n, view));
  const rim: N = pow(float(1).sub(facing), 2.0);
  const a: N = abs(dot(n, safeNormalize(vec3(0.45, 0.72, 0.52))));
  const b: N = abs(dot(n, safeNormalize(vec3(-0.58, 0.34, 0.72))));
  const c: N = abs(dot(n, safeNormalize(vec3(0.2, -0.72, 0.66))));
  const pulse = sin(oscTime(2.2)).mul(0.1).add(0.9);
  // Cyan → violet → pink along the local vertical, so the prism reads as an iridescent gem from any side,
  // with facet-driven brightness plus hard sparkle when a flat face catches the key direction.
  const yT: N = smoothstep(-0.36, 0.36, positionLocal.y);
  const low: N = mix(COLORS.cyan.mul(0.5), COLORS.violet.mul(0.7), smoothstep(0.0, 0.5, yT));
  const base: N = mix(low, COLORS.pink.mul(0.82), smoothstep(0.42, 0.95, yT));
  const facet: N = mix(float(0.62), float(1.22), a);
  m.colorNode = base
    .mul(facet.mul(0.82).add(rim.mul(0.6)).mul(pulse))
    .add(COLORS.magenta.mul(pow(c, 1.2).mul(0.14)))
    .add(COLORS.ice.mul(pow(b, 22.0).mul(0.7)))
    .add(COLORS.white.mul(rim.mul(0.06)));
  m.userData.shared = true;
  crystalMat = m;
  return m;
}

function buildCrystal() {
  const g = new THREE.Group();
  const geo = plusGeometry(0.7, 0.224, 0.17, 0.05, 1);
  const plus = new THREE.Mesh(geo, crystalMaterial());
  g.add(plus);
  const lines = edgeLines(geo, 0x9ff5ff, 38);
  setGlow(lines, 0x9ff5ff, 0.62);
  g.add(lines);

  const shardGeos = [
    cachedGeo('crystal:octa', () => new THREE.OctahedronGeometry(0.08, 0)),
    cachedGeo('crystal:tetra', () => new THREE.TetrahedronGeometry(0.085, 0)),
  ];
  const shards: [x: number, y: number, z: number, type: number, scale: number, rx: number, ry: number, rz: number][] = [
    [0.47, 0.36, 0.06, 0, 0.82, 0.4, 0.2, 0.7],
    [-0.48, 0.2, -0.08, 1, 0.78, 0.9, 0.4, 0.2],
    [0.38, -0.4, 0.12, 1, 0.74, 0.3, 0.8, 0.5],
    [-0.39, -0.38, 0.04, 0, 0.62, 0.7, 0.3, 0.9],
    [0.06, 0.55, -0.1, 1, 0.56, 0.2, 0.5, 0.6],
    [-0.08, -0.56, 0.08, 0, 0.5, 0.5, 0.9, 0.1],
  ];
  for (const [x, y, z, type, scale, rx, ry, rz] of shards) {
    const s = new THREE.Mesh(shardGeos[type], crystalMaterial());
    s.position.set(x, y, z);
    s.rotation.set(rx, ry, rz);
    s.scale.set(scale * 0.8, scale * 1.18, scale * 0.8);
    g.add(s);
  }

  // A pair of faint tilted rings collects the shards into one silhouette.
  const ring = new THREE.Mesh(torus(0.56, 0.006, 72), sweepRingMaterial());
  ring.rotation.set(1.2, 0.3, 0.62);
  setGlow(ring, 0xff7ad8, 0.95);
  g.add(ring);
  return g;
}

// ---------------------------------------------------------------------------------------------
// 08 Sunset Sign

let sunsetPlusMat: THREE.MeshBasicNodeMaterial | null = null;
function sunsetPlusMaterial() {
  if (sunsetPlusMat) return sunsetPlusMat;
  const m = new THREE.MeshBasicNodeMaterial();
  const p: N = positionLocal;
  const y: N = p.y.div(0.35); // -1..1
  const t: N = smoothstep(-1.0, 1.0, y);
  const gradient: N = mix(COLORS.amber, COLORS.coral, smoothstep(0.0, 0.48, t));
  const top: N = mix(gradient, COLORS.pink, smoothstep(0.42, 0.72, t));
  const hue: N = mix(top, COLORS.magenta, smoothstep(0.7, 1.0, t));
  // Faint horizontal sun-cut stripes, stronger in the lower half.
  const stripes: N = sin(p.y.mul(74).sub(oscTime(0.6))).mul(0.5).add(0.5);
  const cutZone: N = fadeDown(-0.85, 0.25, y);
  const cuts: N = stripes.mul(cutZone).mul(0.42);
  const rim: N = fresnel(2.2);
  const sheen: N = pow(fresnel(5.0), 1.0);
  const pulse = sin(oscTime(1.8)).mul(0.08).add(0.92);
  m.colorNode = hue.mul(float(0.86).sub(cuts.mul(0.55)).add(rim.mul(0.55)).mul(pulse)).add(COLORS.ice.mul(sheen.mul(0.16)));
  m.userData.shared = true;
  sunsetPlusMat = m;
  return m;
}

let sunDiscMat: THREE.MeshBasicNodeMaterial | null = null;
function sunDiscMaterial() {
  if (sunDiscMat) return sunDiscMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  const p: N = positionLocal;
  const r: N = length(p.xy).div(0.54);
  const y: N = p.y.div(0.54); // -1 bottom .. 1 top
  const disc: N = float(1).sub(smoothstep(0.965, 1.0, r));
  // Synthwave sun: yellow-gold crown, orange band, hot pink base.
  const low: N = mix(COLORS.amber, COLORS.orange, fadeDown(0.02, 0.42, y));
  const mid: N = mix(low, COLORS.coral, fadeDown(-0.32, 0.25, y));
  const col: N = mix(mid, COLORS.pink, fadeDown(-0.6, -0.02, y));
  // Horizontal cuts: thin near the equator, wider toward the bottom.
  const bandT: N = fract(p.y.mul(15.5).add(0.18));
  const cutWidth: N = fadeDown(-0.85, 0.6, y).mul(0.68).add(0.06);
  const cut: N = smoothstep(cutWidth, cutWidth.add(0.08), bandT).mul(fadeDown(-0.2, 0.3, y));
  const innerGlow: N = pow(max(float(1).sub(r.mul(0.85)), 0.0), 3.0).mul(0.28);
  const pulse = sin(oscTime(1.5)).mul(0.08).add(0.92);
  m.colorNode = col.mul(float(0.86).add(innerGlow.mul(0.6))).add(COLORS.white.mul(pow(float(1).sub(r), 5.0).mul(0.12))).mul(pulse);
  m.opacityNode = disc.mul(float(1).sub(cut)).mul(0.78);
  m.userData.shared = true;
  sunDiscMat = m;
  return m;
}

function buildSunset() {
  const g = new THREE.Group();
  // Striped sun behind the plus (same local plane, so it turns with the pickup).
  const disc = new THREE.Mesh(cachedGeo('sunset:disc', () => new THREE.CircleGeometry(0.54, 64)), sunDiscMaterial());
  disc.position.z = -0.11;
  disc.renderOrder = 1;
  g.add(disc);

  const geo = plusGeometry(0.7, 0.222, 0.16, 0.032, 3);
  const plus = new THREE.Mesh(geo, sunsetPlusMaterial());
  g.add(plus);
  const lines = edgeLines(geo, 0xffd27a, 26);
  setGlow(lines, 0xffd27a, 0.85);
  g.add(lines);

  // Glowing horizon ring under the sign and a few star specks above it. Kept in the XY geometry plane and
  // rotated as a mesh so the ring shader's XY sweep math still lines up with the torus.
  const horizon = new THREE.Mesh(torus(0.61, 0.011, 88), sweepRingMaterial());
  horizon.rotation.x = Math.PI / 2;
  horizon.position.y = -0.43;
  setGlow(horizon, 0x5cf2ff, 1.15);
  g.add(horizon);
  const horizon2 = new THREE.Mesh(flatTorus(0.68, 0.005, 88), sharedGlowSurface());
  horizon2.position.y = -0.45;
  setGlow(horizon2, 0xff6ad0, 0.85);
  g.add(horizon2);

  const star = cachedGeo('sunset:star', () => new THREE.OctahedronGeometry(0.03, 0));
  for (const [x, y, z, sc, hex, br] of [
    [0.43, 0.42, 0.04, 1.0, 0xfff1c4, 1.35],
    [-0.44, 0.33, -0.02, 0.75, 0xff8fda, 1.15],
    [0.33, -0.34, 0.1, 0.62, 0x8cf5ff, 1.15],
    [-0.36, -0.36, 0.06, 0.8, 0xfff1c4, 1.0],
  ] as const) {
    const s = new THREE.Mesh(star, sharedGlowSurface());
    s.position.set(x, y, z);
    s.scale.setScalar(sc);
    s.rotation.set(0.5, 0.8, 0.3);
    setGlow(s, hex, br);
    g.add(s);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Public builder

const builders: Record<HealthPickupVariant, () => THREE.Group> = {
  prism: buildPrism,
  halo: buildHalo,
  holo: buildHolo,
  pixel: buildPixel,
  pulse: buildPulse,
  orbit: buildOrbit,
  crystal: buildCrystal,
  sunset: buildSunset,
};

/**
 * Build one health pickup look, centred on the origin with the plus facing +Z. Geometry and materials are
 * shared across every call; only the Object3D wrappers are new. Unknown ids fall back to the selected look.
 */
export function buildHealthPickup(variant: HealthPickupVariant = healthPickupTuning.variant): THREE.Group {
  const make = builders[variant] ?? builders[healthPickupTuning.variant] ?? builders.pulse;
  const group = new THREE.Group();
  group.name = `health-pickup-${variant}`;
  group.add(make());
  return group;
}
