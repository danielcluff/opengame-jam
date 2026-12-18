// Data cubes frozen inside a stream (surf ramp `cubes`): one InstancedMesh per stream, cubes scattered at random
// (seeded by the entity id, so a rebuild keeps them in place) through the volume of its profile, all along the
// curve. Additive, no depth write, drawn before the stream body (renderOrder -1) so the translucent body tints
// them and they read as inside it. Each cube is a faint fill with glowing edges that twinkles on its own phase.
// No colliders: they are decoration inside the body.

import * as THREE from 'three/webgpu';
import { attribute, float, max, min, mix, sin, smoothstep, vec3 } from 'three/tsl';
import { fogAmount } from './atmosphere';
import { oscTime } from './clock';
import { fresnel, objectTint } from './materials';
import { revealSurface } from './reveal';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export interface StreamCubeSample {
  pos: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  tangent: THREE.Vector3;
  /** Cross-section scale (tapering streams); unset = 1. */
  scale?: number;
}

/** Tuning for stream cubes (live: edit values). */
export const streamCubeLook = {
  /** Sizes (m): most cubes between min and max, a few `big` ones up to bigMax. */
  min: 0.35,
  max: 1.4,
  bigChance: 0.12,
  bigMax: 3.2,
  /** Fraction of the profile's radius the cubes stay inside. */
  inset: 0.82,
};

let cubeMat: THREE.MeshBasicNodeMaterial | null = null;
const twinkleClock = oscTime(1.3);

/** Shared cube material: color per mesh via setTint(), per-instance brightness/phase in the `cubeGlow` attribute. */
export function sharedStreamCubeMaterial() {
  if (cubeMat) return cubeMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = false;
  m.blending = THREE.AdditiveBlending;
  m.fog = false;
  const tint: N = objectTint();
  const uv: N = attribute('uv', 'vec2');
  const glow: N = attribute('cubeGlow', 'vec2'); // x = brightness, y = twinkle phase
  // BoxGeometry uv runs 0..1 on every face: distance to the face's border = edge lines
  const border: N = min(min(uv.x, float(1).sub(uv.x)), min(uv.y, float(1).sub(uv.y)));
  const edge: N = float(1).sub(smoothstep(0.02, 0.09, border));
  const inner: N = float(1).sub(smoothstep(0.0, 0.5, border)).mul(0.25);
  const twinkle: N = sin(twinkleClock.add(glow.y)).mul(0.35).add(0.75);
  const light: N = mix(tint, vec3(1, 0.9, 1), 0.35);
  const col: N = light.mul(edge.mul(1.6)).add(tint.mul(inner.add(0.1)));
  const keep: N = max(float(0), float(1).sub(fogAmount));
  const shade: N = col.mul(glow.x).mul(twinkle).mul(keep);
  // Reveal along the ramp (cubeArc = meters from the ramp's first point): cubes ahead of the front stay hidden and
  // catch the shimmer as it passes over them.
  const cloak = revealSurface(attribute('cubeArc', 'float'), uv.x.add(uv.y), fresnel(2), light);
  m.colorNode = shade.mul(cloak.mask).add(cloak.glow.mul(glow.x).mul(twinkle).mul(keep));
  m.userData.shared = true;
  cubeMat = m;
  return m;
}

/** Deterministic PRNG (mulberry32) seeded from a string. */
function rng(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function inside(poly: [number, number][], x: number, y: number) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i],
      [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * Cubes for a stream: `perTenMeters` cubes per 10 m of curve, inside `outline` (the profile in (right, up)) shrunk
 * by `streamCubeLook.inset`. Returns null for none.
 */
export function buildStreamCubes(samples: StreamCubeSample[], outline: [number, number][], perTenMeters: number, seed: string, color: number) {
  if (perTenMeters <= 0 || samples.length < 2) return null;
  const arc = [0];
  for (let i = 1; i < samples.length; i++) arc.push(arc[i - 1] + samples[i].pos.distanceTo(samples[i - 1].pos));
  const length = arc[arc.length - 1];
  const count = Math.min(4000, Math.round((length / 10) * perTenMeters));
  if (count <= 0) return null;
  const look = streamCubeLook;
  const shrunk = outline.map(([x, y]) => [x * look.inset, y * look.inset] as [number, number]);
  let r = 0;
  for (const [x, y] of shrunk) r = Math.max(r, Math.hypot(x, y));
  const rand = rng(seed);

  const geo = new THREE.BoxGeometry(1, 1, 1);
  const glow = new Float32Array(count * 2);
  const arcs = new Float32Array(count);
  const mesh = new THREE.InstancedMesh(geo, sharedStreamCubeMaterial(), count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  for (let n = 0; n < count; n++) {
    const s = rand() * length;
    let i = 1;
    while (i < arc.length - 1 && arc[i] < s) i++;
    const a = samples[i - 1],
      b = samples[i];
    const t = (s - arc[i - 1]) / Math.max(1e-6, arc[i] - arc[i - 1]);
    const size = rand() < look.bigChance ? look.max + rand() * (look.bigMax - look.max) : look.min + rand() * rand() * (look.max - look.min);
    // A point inside the (shrunk) outline, kept about a half-cube in from its edge (bigger cubes sit nearer the middle)
    const margin = r / Math.max(r * 0.25, r - size * 0.7);
    let x = 0,
      y = 0;
    for (let tries = 0; tries < 16; tries++) {
      const cx = (rand() * 2 - 1) * r,
        cy = (rand() * 2 - 1) * r;
      if (inside(shrunk, cx * margin, cy * margin)) {
        x = cx;
        y = cy;
        break;
      }
    }
    const k = (a.scale ?? 1) + ((b.scale ?? 1) - (a.scale ?? 1)) * t;
    p.lerpVectors(a.pos, b.pos, t)
      .addScaledVector(a.right.clone().lerp(b.right, t), x * k)
      .addScaledVector(a.up.clone().lerp(b.up, t), y * k);
    q.setFromEuler(e.set(rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2));
    mesh.setMatrixAt(n, m.compose(p, q, sc.setScalar(size * Math.min(1, k))));
    glow[n * 2] = 0.45 + rand() * 0.75;
    glow[n * 2 + 1] = rand() * Math.PI * 2;
    arcs[n] = s;
  }
  geo.setAttribute('cubeGlow', new THREE.InstancedBufferAttribute(glow, 2));
  geo.setAttribute('cubeArc', new THREE.InstancedBufferAttribute(arcs, 1));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.renderOrder = -1; // before the stream body, so the body tints them
  mesh.raycast = () => {};
  mesh.userData.tint = new THREE.Color(color);
  mesh.name = 'stream-cubes';
  return mesh;
}
