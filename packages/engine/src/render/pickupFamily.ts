// The selected pickup family: Heartbeat's visual language (dark glass body, crisp neon edge lines, a
// travelling signal trace and two slim guard rails) carried over to armor and ammo so every pickup reads
// as part of one set while keeping its own silhouette and colour:
//   health: plus          · pink edges  · cyan ECG spike trace     (buildHealthPickup('pulse') in healthPickup.ts)
//   armor:  shield crest  · cyan edges  · violet sine-wave trace
//   ammo:   energy cell   · amber edges · lime square-wave trace
//
// Built from shared cached geometry and TSL materials (one shared material per body/trace, per-mesh colour).

import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import {
  abs,
  attribute,
  cameraPosition,
  dot,
  exp,
  float,
  fract,
  mix,
  normalLocal,
  normalWorld,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  vec3,
} from 'three/tsl';
import { cycleTime, oscTime } from './clock';
import { edgeLines, fresnel, objectTint, setGlow, sharedGlowSurface } from './materials';
import { safeNormalize } from './safe';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

function rgb(hex: number) {
  const c = new THREE.Color(hex);
  return vec3(c.r, c.g, c.b);
}

const COLORS = {
  white: rgb(0xffffff),
  ice: rgb(0xc8f7ff),
  cyan: rgb(0x35d6ff),
  electric: rgb(0x48e5ff),
  violet: rgb(0xb6a6ff),
  indigo: rgb(0x16082e),
  deepBlue: rgb(0x050a1c),
  amber: rgb(0xffae3d),
  lime: rgb(0xd9ff5c),
  orange: rgb(0xff8a3d),
  deepWarm: rgb(0x170a03),
  ember: rgb(0x2a1304),
} as const;

const fadeDown = (low: N, high: N, x: N): N => float(1).sub(smoothstep(low, high, x));

function heartbeat(clock: N): N {
  const p: N = fract(clock);
  return exp(p.mul(-9.0)).add(exp(p.sub(0.2).max(0).mul(-10.0)).mul(0.58));
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers (cached)

const geoCache = new Map<string, THREE.BufferGeometry>();
function cachedGeo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) geoCache.set(key, (g = make()));
  return g;
}

const matCache = new Map<string, THREE.MeshBasicNodeMaterial>();
function cachedMat(key: string, make: () => THREE.MeshBasicNodeMaterial) {
  let m = matCache.get(key);
  if (!m) matCache.set(key, (m = make()));
  return m;
}

/** Extruded, beveled 2D outline (XY plane, thickness centred on Z = 0). */
function extrudedOutline(points: [number, number][], depth: number, bevel: number, bevelSegments = 2) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, {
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
}

/**
 * Heater-shield / crest outline, finished outer size ~0.76 m wide × ~0.82 m tall, centred on the origin.
 * The bevel softens the outline and gives the edge lines a little body.
 */
function shieldGeometry() {
  return cachedGeo('family:shield', () => {
    // Core outline; the 0.034 bevel expands it to ~0.78 m wide × ~0.82 m tall, centred. The two lower corner
    // points on each side give the bottom its stepped shield taper down to the tip.
    const pts: [number, number][] = [
      [-0.26, 0.376], [0.26, 0.376], [0.346, 0.235], [0.346, -0.055], [0.243, -0.276],
      [0.0, -0.376], [-0.243, -0.276], [-0.346, -0.055], [-0.346, 0.235],
    ];
    return extrudedOutline(pts, 0.125, 0.034, 2);
  });
}

/** Octagonal energy-cell / capacitor outline, ~0.54 m wide × ~0.80 m tall. */
function cellGeometry() {
  return cachedGeo('family:cell', () => {
    const pts: [number, number][] = [
      [-0.16, 0.365], [0.16, 0.365], [0.24, 0.265], [0.24, -0.265],
      [0.16, -0.365], [-0.16, -0.365], [-0.24, -0.265], [-0.24, 0.265],
    ];
    return extrudedOutline(pts, 0.135, 0.034, 2);
  });
}

/**
 * A flat ribbon following a 2D polyline in the XY plane at depth `z`. `aT` runs 0..1 along the line so
 * the trace material can send a comet of light along it. Cached per signal id.
 */
function ribbonGeometry(id: string, points: [number, number][], width: number, z: number) {
  return cachedGeo(`family:ribbon:${id}:${width}:${z}`, () => {
    const pos: number[] = [];
    const aT: number[] = [];
    const idx: number[] = [];
    let total = 0;
    for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    let acc = 0;
    for (let i = 0; i < points.length; i++) {
      if (i > 0) acc += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      const a = points[Math.max(0, i - 1)];
      const b = points[Math.min(points.length - 1, i + 1)];
      let dx = b[0] - a[0];
      let dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const nx = -dy * width * 0.5;
      const ny = dx * width * 0.5;
      pos.push(points[i][0] + nx, points[i][1] + ny, z, points[i][0] - nx, points[i][1] - ny, z);
      aT.push(acc / total, acc / total);
      if (i < points.length - 1) {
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

/** Sine standing wave across the shield: five half-cycles, amplitude ~0.13 m. */
const SINE_TRACE: [number, number][] = Array.from({ length: 49 }, (_, i) => {
  const t = i / 48;
  return [-0.58 + 1.16 * t, Math.sin(t * Math.PI * 5) * 0.132 + 0.02];
});

/** Digital square wave across the ammo cell: two high pulses, one low trough, then back to baseline. */
const SQUARE_TRACE: [number, number][] = [
  [-0.58, 0.0], [-0.45, 0.0], [-0.45, 0.17], [-0.21, 0.17], [-0.21, -0.08],
  [0.03, -0.08], [0.03, 0.17], [0.27, 0.17], [0.27, 0.0], [0.58, 0.0],
];

// ---------------------------------------------------------------------------------------------
// Shared TSL materials

/**
 * Dark glass body: deep base gradient, fine scanlines and a soft bright band sweeping upward, plus the
 * heartbeat thump and a neon rim. One instance per colour family; per-mesh tint through setGlow.
 */
function glassBodyMaterial(kind: 'armor' | 'ammo') {
  return cachedMat(`family:glass:${kind}`, () => {
    const m = new THREE.MeshBasicNodeMaterial();
    const tint: N = objectTint();
    const p: N = positionLocal;
    const beat = heartbeat(cycleTime(1 / 0.86));
    const scanClock = cycleTime(kind === 'armor' ? 0.95 : 0.82);
    const bandY: N = fract(scanClock).mul(1.1).sub(0.55);
    const band: N = float(1).sub(smoothstep(0.0, 0.15, abs(p.y.sub(bandY)))).mul(0.52);
    const grid: N = sin(p.y.mul(64).sub(oscTime(4.2))).mul(0.5).add(0.5).mul(0.065);
    const rim: N = fresnel(2.0);
    const hot: N = fresnel(4.8);
    const yT: N = smoothstep(-0.4, 0.4, p.y);
    const base: N = kind === 'armor' ? mix(COLORS.deepBlue, COLORS.indigo, yT.mul(0.85)) : mix(COLORS.deepWarm, COLORS.ember, yT.mul(0.9));
    const pulse: N = beat.sub(0.55).clamp(0.0, 1.0).mul(0.03).add(1.0);
    m.positionNode = p.mul(pulse);
    m.colorNode = base
      .mul(float(0.72).add(band.mul(0.8)).add(grid).mul(beat.mul(0.35).add(0.78)))
      .add(tint.mul(rim.mul(0.7).add(band.mul(0.32))).mul(beat.mul(0.35).add(0.8)))
      .add(COLORS.ice.mul(hot.mul(kind === 'armor' ? 0.16 : 0.1)));
    m.userData.shared = true;
    return m;
  });
}

/** Travelling comet of light along a signal ribbon (`aT` runs along the trace); colour and brightness via setGlow. */
let traceMat: THREE.MeshBasicNodeMaterial | null = null;
function signalTraceMaterial() {
  if (traceMat) return traceMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  const tint: N = objectTint();
  const t: N = attribute('aT', 'float');
  const clock = cycleTime(0.9);
  const head: N = fract(t.sub(clock).add(1.0));
  const comet: N = smoothstep(0.72, 0.975, head).mul(fadeDown(0.975, 1.0, head));
  const twinkle: N = sin(oscTime(8.0).add(t.mul(24.0))).mul(0.14).add(0.86);
  m.colorNode = tint.mul(twinkle.mul(0.72).add(comet.mul(1.55))).add(COLORS.white.mul(comet.mul(0.32)));
  m.userData.shared = true;
  traceMat = m;
  return m;
}

// ---------------------------------------------------------------------------------------------
// Armor — Shieldline

export type ArmorPickupKind = 'armorShard' | 'armor' | 'heavyArmor';

function buildArmor(kind: ArmorPickupKind) {
  const g = new THREE.Group();
  const geo = shieldGeometry();

  const body = new THREE.Mesh(geo, glassBodyMaterial('armor'));
  setGlow(body, 0x35d6ff, 1.05);
  g.add(body);
  g.add(edgeLines(geo, 0x35d6ff, 25));

  // Heavy armor gets a second, larger "aegis echo" outline behind the crest so it reads as a step up.
  if (kind === 'heavyArmor') {
    const echo = edgeLines(geo, 0x35d6ff, 25);
    echo.scale.setScalar(1.16);
    echo.position.z = -0.075;
    setGlow(echo, 0x35d6ff, 0.48);
    g.add(echo);
  }

  // Sine-wave signal across the front and back: a resonant shield / standing-wave motif.
  for (const z of [0.108, -0.108]) {
    const trace = new THREE.Mesh(ribbonGeometry('sine', SINE_TRACE, 0.026, z), signalTraceMaterial());
    setGlow(trace, 0xb9c9ff, 1.0);
    trace.renderOrder = 4;
    g.add(trace);
  }

  // Slim glowing guard rails frame the crest, matching Heartbeat's brackets.
  const guardGeo = cachedGeo('family:guard:0.54', () => new RoundedBoxGeometry(0.016, 0.54, 0.016, 2, 0.005));
  for (const z of [0.124, -0.124]) {
    for (const side of [-1, 1]) {
      const guard = new THREE.Mesh(guardGeo, sharedGlowSurface());
      guard.position.set(side * 0.43, 0.0, z);
      setGlow(guard, side < 0 ? 0x35d6ff : 0xb6a6ff, side < 0 ? 1.15 : 1.0);
      g.add(guard);
    }
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Ammo — Surge Cell

function buildAmmo() {
  const g = new THREE.Group();
  const geo = cellGeometry();

  const body = new THREE.Mesh(geo, glassBodyMaterial('ammo'));
  setGlow(body, 0xffae3d, 1.05);
  g.add(body);
  g.add(edgeLines(geo, 0xffae3d, 25));

  // Digital square-wave signal across the front and back.
  for (const z of [0.102, -0.102]) {
    const trace = new THREE.Mesh(ribbonGeometry('square', SQUARE_TRACE, 0.026, z), signalTraceMaterial());
    setGlow(trace, 0xd9ff5c, 1.0);
    trace.renderOrder = 4;
    g.add(trace);
  }

  // Slim glowing guard rails, same family language: amber on the left, signal-lime on the right.
  const guardGeo = cachedGeo('family:guard:0.54', () => new RoundedBoxGeometry(0.016, 0.54, 0.016, 2, 0.005));
  for (const z of [0.118, -0.118]) {
    for (const side of [-1, 1]) {
      const guard = new THREE.Mesh(guardGeo, sharedGlowSurface());
      guard.position.set(side * 0.36, 0.0, z);
      setGlow(guard, side < 0 ? 0xffae3d : 0xd9ff5c, side < 0 ? 1.0 : 0.9);
      g.add(guard);
    }
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Public builders

const armorBuilders: Record<ArmorPickupKind, () => THREE.Group> = {
  armorShard: () => buildArmor('armorShard'),
  armor: () => buildArmor('armor'),
  heavyArmor: () => buildArmor('heavyArmor'),
};

/** Build one armor pickup look (shield crest with sine trace). `kind` only adds heavy armor's echo outline. */
export function buildArmorPickup(kind: ArmorPickupKind = 'armor'): THREE.Group {
  const group = new THREE.Group();
  group.name = `armor-pickup-${kind}`;
  group.add((armorBuilders[kind] ?? armorBuilders.armor)());
  return group;
}

/** Build the generic ammo pickup look (amber energy cell with a lime square-wave trace). */
export function buildAmmoPickup(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ammo-pickup-surge-cell';
  group.add(buildAmmo());
  return group;
}
