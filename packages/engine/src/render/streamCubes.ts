// Data cubes frozen inside a stream (surf ramp `cubes`): scattered at random (seeded by the entity id, so a rebuild
// keeps them in place) through the volume of its profile, all along the curve, in the three crate styles mixed at
// random: grid (dark faces, glowing grid), panels (dark faces, glowing inset frame) and hologram (additive scanlined
// glass). One InstancedMesh per style under a `stream-cubes` group. No depth write, drawn before the stream body
// (renderOrder -1) so the translucent body tints them and they read as inside it. No colliders.

import * as THREE from 'three/webgpu';
import { abs, attribute, clamp, float, fract, max, min, mix, positionLocal, sin, smoothstep, step, uniform, vec3 } from 'three/tsl';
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
  min: 1.4,
  max: 2.8,
  bigChance: 0.12,
  bigMax: 6.4,
  /** Fraction of the profile's radius the cubes stay inside. */
  inset: 0.82,
  /** Overall brightness (streams are muted; cubes should not outshine the translucent body). */
  brightness: uniform(0.82),
};

export const STREAM_CUBE_STYLES = ['grid', 'panels', 'hologram'] as const;
export type StreamCubeStyle = (typeof STREAM_CUBE_STYLES)[number];

const cubeMats = new Map<StreamCubeStyle, THREE.MeshBasicNodeMaterial>();
const twinkleClock = oscTime(1.3);
const scanClock = oscTime(2.2);

/**
 * Shared cube material per style: color per mesh via setTint(), per-instance brightness/phase in the `cubeGlow`
 * attribute, meters along the ramp in `cubeArc` (cloak reveal), meters to the stream end in `cubeTip` (also fading
 * with `userData.glassTip`).
 */
export function sharedStreamCubeMaterial(style: StreamCubeStyle = 'hologram') {
  const cached = cubeMats.get(style);
  if (cached) return cached;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = false;
  m.fog = false;
  const tint: N = objectTint();
  const uv: N = attribute('uv', 'vec2');
  const glow: N = attribute('cubeGlow', 'vec2'); // x = brightness, y = twinkle phase
  // BoxGeometry uv runs 0..1 on every face: distance to the face's border = edge lines
  const border: N = min(min(uv.x, float(1).sub(uv.x)), min(uv.y, float(1).sub(uv.y)));
  const edge: N = float(1).sub(smoothstep(0.02, 0.08, border));
  const twinkle: N = sin(twinkleClock.add(glow.y)).mul(0.25).add(0.85);
  const light: N = mix(tint, vec3(1, 0.9, 1), 0.35);
  const lit: N = glow.x.mul(twinkle).mul(streamCubeLook.brightness);
  const dark: N = mix(vec3(0.014, 0.016, 0.026), tint, 0.06);
  const tipDist: N = attribute('cubeTip', 'float');
  const tipFadeLen: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => object?.userData.glassTip ?? 0);
  const tipMask: N = mix(float(1), clamp(tipDist.div(max(tipFadeLen, 0.0001)), 0, 1), step(0.0001, tipFadeLen));
  let col: N;
  let alpha: N;
  if (style === 'hologram') {
    // Additive see-through glass: bright face borders, fresnel rim, slow scanlines
    m.blending = THREE.AdditiveBlending;
    m.side = THREE.DoubleSide;
    const scan: N = sin(positionLocal.y.mul(24.0).add(positionLocal.x.mul(3.0)).sub(scanClock)).mul(0.5).add(0.5);
    col = tint.mul(1.6).mul(edge.mul(1.15).add(fresnel(2).mul(0.65)).add(scan.mul(0.14)).add(0.045)).mul(lit);
    alpha = float(1);
  } else if (style === 'panels') {
    // Dark faces with a glowing inset frame and bright edges
    const frame: N = float(1).sub(smoothstep(0.0, 0.022, abs(border.sub(0.16))));
    const fill: N = smoothstep(0.15, 0.26, border).mul(0.1);
    col = dark.add(tint.mul(frame.mul(1.45).add(fill).add(edge.mul(0.9))).mul(lit));
    alpha = float(0.92);
  } else {
    // Dark faces with a glowing 4×4 grid and bright edges
    const cell: N = fract(uv.mul(4));
    const lineDist: N = min(min(cell.x, float(1).sub(cell.x)), min(cell.y, float(1).sub(cell.y)));
    const grid: N = float(1).sub(smoothstep(0.0, 0.06, lineDist));
    col = dark.add(tint.mul(grid.mul(0.8).add(edge.mul(1.3))).mul(lit));
    alpha = float(0.92);
  }
  // Reveal along the ramp (cubeArc = meters from the ramp's first point): cubes ahead of the front stay hidden and
  // catch the shimmer as it passes over them.
  const cloak = revealSurface(attribute('cubeArc', 'float'), uv.x.add(uv.y), fresnel(2), light);
  if (style === 'hologram') {
    m.colorNode = col.mul(cloak.mask).add(cloak.glow.mul(lit)).mul(tipMask);
  } else {
    m.colorNode = col.mul(cloak.mask).add(cloak.glow.mul(lit)).mul(tipMask);
    m.opacityNode = alpha.mul(cloak.mask).add(cloak.glowAlpha).mul(tipMask).clamp(0, 1);
  }
  m.userData.shared = true;
  cubeMats.set(style, m);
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
export function buildStreamCubes(samples: StreamCubeSample[], outline: [number, number][], perTenMeters: number, seed: string, color: number, tipFade = 0) {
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

  type Item = { matrix: THREE.Matrix4; glow: [number, number]; arc: number; tip: number };
  const items: Item[][] = STREAM_CUBE_STYLES.map(() => []);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  for (let n = 0; n < count; n++) {
    const s = rand() * length;
    // First sample at or past s (binary search: streams have thousands of samples)
    let lo = 1,
      hi = arc.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arc[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    const i = lo;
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
    const matrix = new THREE.Matrix4().compose(p, q, sc.setScalar(size * Math.min(1, k)));
    const style = Math.min(STREAM_CUBE_STYLES.length - 1, Math.floor(rand() * STREAM_CUBE_STYLES.length));
    items[style].push({ matrix, glow: [0.6 + rand() * 0.6, rand() * Math.PI * 2], arc: s, tip: length - s });
  }
  const group = new THREE.Group();
  group.name = 'stream-cubes';
  STREAM_CUBE_STYLES.forEach((style, si) => {
    const list = items[si];
    if (!list.length) return;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const glow = new Float32Array(list.length * 2);
    const arcs = new Float32Array(list.length);
    const tips = new Float32Array(list.length);
    const mesh = new THREE.InstancedMesh(geo, sharedStreamCubeMaterial(style), list.length);
    list.forEach((it, j) => {
      mesh.setMatrixAt(j, it.matrix);
      glow[j * 2] = it.glow[0];
      glow[j * 2 + 1] = it.glow[1];
      arcs[j] = it.arc;
      tips[j] = it.tip;
    });
    geo.setAttribute('cubeGlow', new THREE.InstancedBufferAttribute(glow, 2));
    geo.setAttribute('cubeArc', new THREE.InstancedBufferAttribute(arcs, 1));
    geo.setAttribute('cubeTip', new THREE.InstancedBufferAttribute(tips, 1));
    mesh.userData.glassTip = tipFade;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.renderOrder = -1; // before the stream body, so the body tints them
    mesh.raycast = () => {};
    mesh.userData.tint = new THREE.Color(color);
    mesh.name = `stream-cubes-${style}`;
    group.add(mesh);
  });
  return group.children.length ? group : null;
}

