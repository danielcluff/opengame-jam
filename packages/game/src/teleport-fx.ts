// Teleporter arrival effect: a burst of glowing pixel cubes that swirls around the exit pad and
// dissipates over about a second. Works on any teleporter pad, including one-way exits (which only
// draw the white ring). Pooled: a few InstancedMesh slots, animated entirely in TSL from per-instance
// attributes + one shared time uniform; no per-frame matrix work.

import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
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
  step,
  uniform,
  vec3,
} from 'three/tsl';
import { objectTint, safeNormalize, setTint } from '@game/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const MAX_BURSTS = 4;
const CUBES_PER_BURST = 60;
/** Longest possible burst (max delay + max life): 1.2 s. */
export const TELEPORT_SWIRL_DURATION = 1.2;

/** Shared effect clock (only advances with TeleportFx.update, so it freezes with the game). */
const swirlTime = uniform(0);

let swirlSurface: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Holographic cube material for the arrival swirl. Per-instance attributes:
 *   aBurst = (start seconds, duration s, brightness 0..1, seed 0..1)
 *   aOrbit = (start radius m, end radius m, start angle rad, angular speed rad/s)
 *   aSpawn = (start height m, rise m, delay s, wobble m)
 *   aCube  = cube size (m)
 * All motion (orbit, height, spin, scale) is computed in the shader; instance matrices stay identity.
 */
export function sharedTeleportSwirlSurface() {
  if (swirlSurface) return swirlSurface;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = true;
  m.toneMapped = false;
  m.userData.shared = true;

  const tint: N = objectTint();
  const b: N = attribute('aBurst', 'vec4');
  const o: N = attribute('aOrbit', 'vec4');
  const s: N = attribute('aSpawn', 'vec4');
  const cube: N = attribute('aCube', 'float');

  const age: N = swirlTime.sub(b.x).sub(s.z);
  const t: N = clamp(age.div(b.y), 0.0, 1.0);
  const live: N = step(0.0, age).mul(float(1.0).sub(step(b.y, age)));
  const inv: N = float(1).sub(t);
  const e: N = float(1).sub(inv.mul(inv).mul(inv)); // ease-out cubic 0..1: spreads out quickly, then swirls
  const radius: N = mix(o.x, o.y, e);
  const ang: N = o.z.add(o.w.mul(age).mul(float(1).sub(t.mul(0.3))));
  const sway: N = s.w;
  const cx: N = cos(ang).mul(radius).add(sin(age.mul(9.0).add(b.w.mul(31.0))).mul(sway));
  const cy: N = s.x.add(s.y.mul(e)).add(sin(age.mul(7.0).add(b.w.mul(17.0))).mul(sway.mul(0.6)));
  const cz: N = sin(ang).mul(radius).add(cos(age.mul(8.0).add(b.w.mul(23.0))).mul(sway));
  const center: N = vec3(cx, cy, cz);
  const grow: N = smoothstep(0.0, 0.09, t).mul(0.6).add(0.4);
  // Shrink all the way to zero while the cube fades out.
  const shrink: N = float(1).sub(smoothstep(0.55, 1.0, t));
  const scale: N = live.mul(grow).mul(shrink);
  // Tumble around the cube's vertical axis (b.w picks the spin speed and sign per cube).
  const spin: N = b.w.mul(6.283).add(age.mul(b.w.sub(0.5).mul(5.0)));
  const cs: N = cos(spin);
  const sn: N = sin(spin);
  const lp: N = positionLocal; // raw unit-cube vertex (instance matrices are identity)
  const spun: N = vec3(lp.x.mul(cs).sub(lp.z.mul(sn)), lp.y, lp.x.mul(sn).add(lp.z.mul(cs)));
  m.positionNode = spun.mul(cube).mul(scale).add(center);

  // Same burning-orange hologram pixel look as the teleporter tower.
  const hotCol: N = tint.mul(1.12).add(vec3(0.08, 0.05, 0.0));
  const baseCol: N = mix(tint.mul(0.5), hotCol, fract(b.w.mul(7.31)));
  const faceLight: N = dot(normalLocal, vec3(0.38, 0.82, 0.42)).max(0.0);
  const face: N = float(0.54).add(faceLight.mul(0.46));
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const rim: N = pow(float(1).sub(abs(dot(normalWorld, view))).clamp(0.0, 1.0), 2.4);
  const twinkle: N = float(0.86).add(sin(swirlTime.mul(18.0).add(b.w.mul(53.0))).mul(0.14));
  const level: N = mix(float(0.28), float(0.95), b.z).mul(twinkle);
  m.colorNode = baseCol.mul(face).mul(level).add(hotCol.mul(rim.mul(0.9)).mul(level.add(0.18)));

  const fadeIn: N = smoothstep(0.0, 0.04, t);
  const fadeOut: N = float(1).sub(smoothstep(0.62, 1.0, t));
  m.opacityNode = live.mul(fadeIn).mul(fadeOut).mul(mix(float(0.62), float(0.94), b.z)).clamp(0.0, 1.0);

  swirlSurface = m;
  return swirlSurface;
}

interface SwirlSlot {
  group: THREE.Group;
  mesh: THREE.InstancedMesh;
  burstAttr: THREE.InstancedBufferAttribute;
  orbitAttr: THREE.InstancedBufferAttribute;
  spawnAttr: THREE.InstancedBufferAttribute;
  cubeAttr: THREE.InstancedBufferAttribute;
  until: number;
}

function makeSwirlSlot(cubes: number): SwirlSlot {
  const group = new THREE.Group();
  group.name = 'teleport-swirl';
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const burstAttr = new THREE.InstancedBufferAttribute(new Float32Array(cubes * 4), 4);
  const orbitAttr = new THREE.InstancedBufferAttribute(new Float32Array(cubes * 4), 4);
  const spawnAttr = new THREE.InstancedBufferAttribute(new Float32Array(cubes * 4), 4);
  const cubeAttr = new THREE.InstancedBufferAttribute(new Float32Array(cubes), 1);
  geo.setAttribute('aBurst', burstAttr);
  geo.setAttribute('aOrbit', orbitAttr);
  geo.setAttribute('aSpawn', spawnAttr);
  geo.setAttribute('aCube', cubeAttr);
  const mesh = new THREE.InstancedMesh(geo, sharedTeleportSwirlSurface(), cubes);
  mesh.name = 'teleport-swirl-cubes';
  mesh.frustumCulled = false; // positions are computed in the shader
  const identity = new THREE.Matrix4();
  for (let i = 0; i < cubes; i++) mesh.setMatrixAt(i, identity);
  mesh.instanceMatrix.needsUpdate = true;
  group.add(mesh);
  return { group, mesh, burstAttr, orbitAttr, spawnAttr, cubeAttr, until: 0 };
}

/** Spiral layout: 3 arms wrapping 2 full turns from the floor to above the player's head. */
const SPIRAL_ARMS = 3;
const SPIRAL_TURNS = 2.0;

function fillSwirl(slot: SwirlSlot, size: number, start: number, color: number, rnd: () => number) {
  const s = size;
  const cubes = slot.mesh.count;
  const perArm = Math.max(1, Math.floor(cubes / SPIRAL_ARMS));
  setTint(slot.mesh, color);
  const dir = rnd() < 0.5 ? 1 : -1;
  // Per-burst offsets keep successive bursts different while every burst stays an even spiral.
  const offA = rnd() * Math.PI * 2;
  // One orbital speed per burst (tiny per-cube variation) so the spiral arms stay readable as they wrap around.
  const spinBase = dir * (2.2 + rnd() * 0.6);
  for (let i = 0; i < cubes; i++) {
    const arm = i % SPIRAL_ARMS;
    const j = Math.floor(i / SPIRAL_ARMS);
    const u = Math.min(1, (j + 0.5) / perArm); // 0 = low end of the spiral, 1 = high end
    const delay = rnd() * 0.15;
    const dur = 0.88 + rnd() * 0.17; // max 0.15 + 1.05 = 1.2 s
    const cube = s * (0.026 + rnd() * 0.055);
    // Wide outward-expanding orbit: low cubes close in, high cubes wider out past the ring.
    const jitterR = (rnd() - 0.5) * 0.07;
    const r0 = s * Math.max(0.42, 0.46 + u * 0.42 + jitterR);
    const r1 = Math.min(s * 1.3, r0 + s * (0.12 + rnd() * 0.24));
    const angle = offA + arm * ((Math.PI * 2) / SPIRAL_ARMS) + u * (Math.PI * 2 * SPIRAL_TURNS) + (rnd() - 0.5) * 0.14;
    const speed = spinBase * (0.93 + rnd() * 0.14);
    // Height follows the spiral from just above the floor to above the player's head, with a little scatter.
    const y0 = s * Math.max(0.02, 0.02 + u * 0.8 + (rnd() - 0.5) * 0.05);
    const rise = s * (0.04 + rnd() * 0.14);
    const wobble = s * (0.014 + rnd() * 0.03);
    const bright = 0.4 + rnd() * 0.6;
    const seed = rnd();
    slot.burstAttr.setXYZW(i, start, dur, bright, seed);
    slot.orbitAttr.setXYZW(i, r0, r1, angle, speed);
    slot.spawnAttr.setXYZW(i, y0, rise, delay, wobble);
    slot.cubeAttr.setX(i, cube);
  }
  slot.burstAttr.needsUpdate = true;
  slot.orbitAttr.needsUpdate = true;
  slot.spawnAttr.needsUpdate = true;
  slot.cubeAttr.needsUpdate = true;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface TeleportSwirlPad {
  position: [number, number, number];
  rotation: [number, number, number];
  size: number;
  color: number;
}

/** Pooled exit-pad swirl bursts. Add once to the scene, call burst() on arrival and update(dt) each frame. */
export class TeleportFx {
  private slots: SwirlSlot[] = [];
  private next = 0;
  private seed = 1;

  /** Current effect clock (seconds; useful for tests/debugging). */
  get time() {
    return swirlTime.value as number;
  }

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < MAX_BURSTS; i++) {
      const slot = makeSwirlSlot(CUBES_PER_BURST);
      slot.group.visible = false;
      scene.add(slot.group);
      this.slots.push(slot);
    }
  }

  /** Start a swirl burst at an exit pad (position/rotation in zone space; size and color from the pad). */
  burst(pad: TeleportSwirlPad) {
    const slot = this.slots[this.next++ % this.slots.length];
    const now = swirlTime.value as number;
    slot.group.position.set(pad.position[0], pad.position[1], pad.position[2]);
    slot.group.quaternion.setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(pad.rotation[0]),
        THREE.MathUtils.degToRad(pad.rotation[1]),
        THREE.MathUtils.degToRad(pad.rotation[2]),
        'YXZ',
      ),
    );
    fillSwirl(slot, pad.size, now, pad.color, rng(this.seed++ * 7919 + Math.round(pad.position[0] * 13 + pad.position[2] * 7)));
    slot.until = now + TELEPORT_SWIRL_DURATION + 0.05;
    slot.group.visible = true;
  }

  update(dt: number) {
    // The clock only needs to run while a burst is alive; reset between bursts so it never grows unbounded.
    if (!this.slots.some((slot) => slot.group.visible)) {
      swirlTime.value = 0;
      return;
    }
    swirlTime.value = (swirlTime.value as number) + dt;
    const now = swirlTime.value as number;
    for (const slot of this.slots) if (slot.group.visible && now >= slot.until) slot.group.visible = false;
  }

  clear() {
    for (const slot of this.slots) slot.group.visible = false;
  }
}

/** One visible burst for the loading-screen shader warm-up (same mesh, attributes and material as the pool). */
export function warmupTeleportSwirl(): THREE.Object3D {
  const slot = makeSwirlSlot(CUBES_PER_BURST);
  fillSwirl(slot, 2.5, (swirlTime.value as number) - 0.25, 0xffffff, rng(99));
  slot.group.visible = true;
  return slot.group;
}
