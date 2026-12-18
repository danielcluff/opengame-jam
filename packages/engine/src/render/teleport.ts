// Teleporter visual: a glowing white square ring on the floor (always shown in game, including one-way
// exits) and a holographic stepped tower of square voxel pixels with scattered, slowly drifting pixels
// around it. The player walks straight through it (no collider: the trigger is the existing teleporter
// cube) and the hologram frames the field.
//
// One-way exits are places you only arrive at, so in the game they show just the white ring; the full
// pad is still drawn in the editor. Everything animates in the shaders (time node + per-instance
// attributes), so teleporters cost no per-frame CPU work.

import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  abs,
  attribute,
  cameraPosition,
  dot,
  float,
  fract,
  max,
  mix,
  normalLocal,
  normalWorld,
  positionLocal,
  positionWorld,
  pow,
  sin,
  cos,
  smoothstep,
  step,
  uniform,
  vec3,
} from 'three/tsl';
import { cycleTime, loopTime, oscTime } from './clock';
import { objectTint, setGlow, setTint, sharedGlowSurface } from './materials';
import { safeNormalize } from './safe';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Tuning shared by every teleporter (live-editable uniforms). */
export const teleportLook = {
  /** Overall brightness of the voxel pyramid (and drifting pixels). */
  voxelBrightness: uniform(1.0),
};

/** Brightness of the white floor ring (values above 1 bloom; kept modest so the halo stays tight). */
const RING_BRIGHTNESS = 1.5;

/** Visuals are built 10% larger than the teleporter's trigger `size` (ring, tower and motes scale together). */
export const TELEPORT_VISUAL_SCALE = 1.1;

/** Per-instance bob/sway cycles loop together over this period (quantized rate steps are imperceptible). */
const MOTION_LOOP = 3600;
const TAU = Math.PI * 2;
const swayRate = (w: number) => (Math.round((w * MOTION_LOOP) / (TAU * 5)) * TAU * 5) / MOTION_LOOP;
const riseRate = (c: number) => Math.max(1, Math.round(c * MOTION_LOOP)) / MOTION_LOOP;
const motionClock = loopTime(MOTION_LOOP);
const waveClock = cycleTime(0.34);
const scanClock = oscTime(6.0);
const twinkleSlowClock = oscTime(1.6);
const twinkleFastClock = oscTime(21.0);

let pixelSurface: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Holographic voxel pixel surface for the pyramid and the drifting pixels. One shared material for every
 * teleporter and color (setTint per mesh). Instanced attributes:
 *   aPixel  = (seed, brightness 0..1, hotness 0..1, normalized height 0..1)
 *   aMotion = (sway amplitude m, sway speed rad/s, rise range m, rise speed cycles/s)  (zeros = fixed pixel)
 * Pixels with a rise range drift up and fade in/out over each cycle.
 */
export function sharedTeleportPixelSurface() {
  if (pixelSurface) return pixelSurface;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = true;
  m.toneMapped = false;
  m.userData.shared = true;

  const tint: N = objectTint();
  const px: N = attribute('aPixel', 'vec4');
  const mo: N = attribute('aMotion', 'vec4');
  const seed: N = px.x;
  const bright: N = px.y;
  const hot: N = px.z;
  const height: N = px.w;

  // Drifting pixels: slow bob + rise loop (computed in the teleporter's local frame, after instancing).
  // Rates are quantized so all instances repeat together every MOTION_LOOP seconds (swayZ is 4/5 of swayX).
  const risePhase: N = fract(motionClock.mul(mo.w).add(seed));
  const riseY: N = risePhase.mul(mo.z);
  const swayX: N = sin(motionClock.mul(mo.y).add(seed.mul(6.283))).mul(mo.x);
  const swayZ: N = cos(motionClock.mul(mo.y).mul(0.8).add(seed.mul(9.7))).mul(mo.x);
  m.positionNode = positionLocal.add(vec3(swayX, riseY, swayZ));

  // Colour: tint mixed toward a bright burning hot-spot colour per pixel, with a mosaic of bright / dark pixels.
  // Kept near 1.0 linear so ACES tone mapping and bloom stay saturated orange instead of washing out to gold/cream.
  const hotCol: N = tint.mul(1.12).add(vec3(0.08, 0.05, 0.0));
  const baseCol: N = mix(tint.mul(0.5), hotCol, hot);

  // Face shading from the cube's own normal so the little cubes read as solid 3D pixels.
  const faceLight: N = max(dot(normalLocal, vec3(0.38, 0.82, 0.42)), 0.0);
  const face: N = float(0.54).add(faceLight.mul(0.46));

  // Fresnel rim: holographic bright edges. Clamp the base: floating-point dot products can exceed 1 by an
  // epsilon, and pow(negative, 2.4) is NaN (which bloom would smear over the whole frame).
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const rim: N = pow(float(1).sub(abs(dot(normalWorld, view))).clamp(0.0, 1.0), 2.4);

  // Per-pixel twinkle and a bright scan band sweeping up the pyramid.
  const twinkle: N = float(0.86).add(sin(twinkleSlowClock.add(seed.mul(41.7))).mul(0.14)).add(sin(twinkleFastClock.add(seed.mul(117.0))).mul(0.035));
  const wave: N = fract(height.mul(0.85).sub(waveClock).add(seed.mul(0.08)));
  const band: N = smoothstep(0.74, 0.94, wave).mul(float(1).sub(smoothstep(0.96, 1.0, wave)));
  const scan: N = sin(positionWorld.y.mul(34.0).sub(scanClock)).mul(0.5).add(0.5);
  const scanMul: N = float(0.88).add(scan.mul(0.2));

  const level: N = mix(float(0.09), float(0.86), bright).mul(twinkle).add(band.mul(0.42));
  const lit: N = baseCol.mul(face).mul(level).add(hotCol.mul(rim.mul(0.9)).mul(level.add(0.14))).mul(scanMul).mul(teleportLook.voxelBrightness);
  m.colorNode = lit;

  // Drifting pixels fade in and out across their rise cycle; static pixels stay solid.
  const isMote: N = step(0.001, mo.z);
  const riseFade: N = sin(risePhase.mul(Math.PI));
  const life: N = mix(float(1.0), riseFade, isMote);
  const alpha: N = mix(float(0.58), float(0.93), bright);
  m.opacityNode = alpha.mul(life).clamp(0.0, 1.0);

  pixelSurface = m;
  return pixelSurface;
}

/** White square outline ring lying on the floor (four merged bars, outer edge = size). */
function ringMesh(s: number) {
  const t = Math.min(Math.max(s * 0.036, 0.055), 0.22); // bar thickness (m)
  const h = Math.max(0.02, t * 0.24);
  const half = s / 2 - t / 2;
  const parts: THREE.BufferGeometry[] = [];
  for (const [sx, sz, x, z] of [
    [s, t, 0, half],
    [s, t, 0, -half],
    [t, s, half, 0],
    [t, s, -half, 0],
  ] as const) {
    const g = new THREE.BoxGeometry(sx, h, sz);
    g.translate(x, h / 2 + 0.012, z);
    parts.push(g);
  }
  const geo = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  const mesh = new THREE.Mesh(geo, sharedGlowSurface());
  setGlow(mesh, 0xffffff, RING_BRIGHTNESS);
  mesh.name = 'teleport-ring';
  return mesh;
}

/** Small deterministic PRNG so every teleporter of a size builds the same silhouette (and edits don't shuffle it). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface TeleporterVisualOptions {
  size: number;
  color: number;
  oneWay: boolean;
  editorView: boolean;
}

/** Build a teleporter's floor ring + holographic voxel pyramid (the field). */
export function buildTeleporterVisual(opts: TeleporterVisualOptions): THREE.Group {
  const { size, color, oneWay, editorView } = opts;
  const s = size * TELEPORT_VISUAL_SCALE;
  const group = new THREE.Group();
  group.name = 'teleporter';

  // The white ring sits on the floor in both game and editor, including one-way exits.
  group.add(ringMesh(s));

  const effect = new THREE.Group();
  effect.name = 'teleport-field';

  const pixelMat = sharedTeleportPixelSurface();
  const rand = rng(1337 + Math.round(s * 100));

  // --- Voxel pyramid: each square tier is three cube-rows tall, making a tall stepped square tower
  // that reads as a triangle from every side and stands well over the player. Cubes have small gaps
  // so the pixel grid stays legible.
  const tiers = [13, 11, 9, 7, 5, 3, 1];
  const ROWS_PER_TIER = 3;
  const widths = tiers.flatMap((w) => Array<number>(ROWS_PER_TIER).fill(w));
  const N = tiers[0]; // base width in cubes
  const cell = (s * 0.6) / N;
  const cube = cell * 0.84;
  const layers = widths.length;
  const pyramidCubes: { x: number; y: number; z: number; scale: number; pixel: [number, number, number, number] }[] = [];
  for (let l = 0; l < layers; l++) {
    const w = widths[l];
    const y = 0.03 + cube / 2 + l * cell;
    for (let ix = 0; ix < w; ix++) {
      for (let iz = 0; iz < w; iz++) {
        const cx = ix - (w - 1) / 2;
        const cz = iz - (w - 1) / 2;
        const edgeCell = Math.abs(cx) === (w - 1) / 2 || Math.abs(cz) === (w - 1) / 2;
        // A few cubes chip out of the shell near the top/edges; a few protrude slightly like breaking pixels.
        if (edgeCell && l > 0 && rand() < 0.055) {
          rand();
          rand();
          rand();
          continue;
        }
        let x = cx * cell;
        let z = cz * cell;
        let scale = cube;
        if (edgeCell && l > 0 && rand() < 0.05) {
          x += Math.sign(cx || 1) * cell * 0.22;
          z += Math.sign(cz || 1) * cell * 0.22;
          scale = cube * 0.82;
        }
        const seed = rand();
        const b = rand();
        // Mix of deep, mid and hot pixels (concept art has a patchwork of brightness across the face).
        const bright = b < 0.28 ? 0.05 + rand() * 0.22 : b < 0.72 ? 0.35 + rand() * 0.28 : 0.68 + rand() * 0.34;
        const hot = Math.min(1, rand() * 0.9 + (1 - l / layers) * 0.1);
        pyramidCubes.push({ x, y, z, scale, pixel: [seed, bright, hot, (l + 0.5) / layers] });
      }
    }
  }
  const pyramid = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), pixelMat, pyramidCubes.length);
  pyramid.name = 'teleport-pyramid';
  pyramid.frustumCulled = false;
  {
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const aPixel = new Float32Array(pyramidCubes.length * 4);
    const aMotion = new Float32Array(pyramidCubes.length * 4); // fixed pixels
    pyramidCubes.forEach((c, i) => {
      pos.set(c.x, c.y, c.z);
      sc.setScalar(c.scale);
      m4.compose(pos, q, sc);
      pyramid.setMatrixAt(i, m4);
      aPixel.set(c.pixel, i * 4);
    });
    pyramid.geometry.setAttribute('aPixel', new THREE.InstancedBufferAttribute(aPixel, 4));
    pyramid.geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(aMotion, 4));
    pyramid.instanceMatrix.needsUpdate = true;
  }
  setTint(pyramid, color);
  effect.add(pyramid);

  // --- Drifting pixels: scattered cubes around and above the pyramid, rising slowly and fading in/out.
  const motes: { x: number; y: number; z: number; scale: number; pixel: [number, number, number, number]; motion: [number, number, number, number] }[] = [];
  const baseHalf = (N * cell) / 2;
  const pyrH = layers * cell;
  const half = s * 0.47;
  const target = Math.round(64 + 14 * (s / 3));
  for (let tries = 0; tries < target * 60 && motes.length < target; tries++) {
    const x = (rand() * 2 - 1) * half;
    const z = (rand() * 2 - 1) * half;
    const riseRange = s * (0.12 + rand() * 0.42);
    const baseY = s * (0.05 + rand() * 0.58);
    const maxY = baseY + riseRange;
    if (maxY > s * 0.97) continue;
    // Keep motes outside the pyramid's solid silhouette (plus a small scatter margin), denser up high.
    const envHalf = baseHalf * Math.max(0, 1 - baseY / pyrH);
    const dist = Math.max(Math.abs(x), Math.abs(z));
    if (dist < envHalf + cell * 0.55) continue;
    if (baseY < s * 0.28 && dist < baseHalf + cell * 0.9) continue;
    const scale = cell * (0.26 + rand() * rand() * 0.95);
    const seed = rand();
    const bright = 0.4 + rand() * 0.55;
    const hotness = rand();
    motes.push({
      x,
      y: baseY,
      z,
      scale,
      pixel: [seed, bright, hotness, baseY / s],
      motion: [s * (0.008 + rand() * 0.03), swayRate(0.5 + rand() * 0.9), riseRange, riseRate(0.055 + rand() * 0.1)],
    });
  }
  const moteMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), pixelMat, Math.max(1, motes.length));
  moteMesh.name = 'teleport-motes';
  moteMesh.frustumCulled = false;
  moteMesh.count = motes.length;
  {
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const aPixel = new Float32Array(Math.max(1, motes.length) * 4);
    const aMotion = new Float32Array(Math.max(1, motes.length) * 4);
    motes.forEach((c, i) => {
      pos.set(c.x, c.y, c.z);
      sc.setScalar(c.scale);
      m4.compose(pos, q, sc);
      moteMesh.setMatrixAt(i, m4);
      aPixel.set(c.pixel, i * 4);
      aMotion.set(c.motion, i * 4);
    });
    moteMesh.geometry.setAttribute('aPixel', new THREE.InstancedBufferAttribute(aPixel, 4));
    moteMesh.geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(aMotion, 4));
    moteMesh.instanceMatrix.needsUpdate = true;
  }
  setTint(moteMesh, color);
  effect.add(moteMesh);

  // One-way exits: in the game only the white ring is drawn; the editor still shows the whole pad.
  if (oneWay) {
    effect.userData.editorOnly = true;
    effect.visible = editorView;
  }
  group.add(effect);
  return group;
}
