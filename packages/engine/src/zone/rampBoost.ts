// Ramp boosts: accel zones attached to a surf ramp. They lie on the ramp's riding surface between two distances
// along its curve (`from` → `to`, the boost direction) and reach `height` above it. Everything is built in the
// ramp's local space from the ramp's own curve, so a boost follows the ramp through every edit.
//
//   RampPath: the ramp's curve with arc lengths (frames at a distance, nearest distance to a point or a ray).
//   buildRampBoost: the glowing strip on the surface, an editor-only outline of the volume, and the trigger volume.

import * as THREE from 'three/webgpu';
import { abs, attribute, float, fract, min, mix, smoothstep, uniform, vec3 } from 'three/tsl';
import { loopTime } from '../render/clock';
import { objectTint } from '../render/materials';
import { revealSurface } from '../render/reveal';
import { rideSurface, sampleCurve, widthScale, type CurveSample, type CurveTwist, type SurfRampParams } from './curve';
import type { Entity } from './schema';

type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type SurfRampDef = Extract<Entity, { type: 'surfRamp' }>;
export type RampBoostDef = Extract<Entity, { type: 'rampBoost' }>;

/** The strip floats this far off the surface (no z-fighting with the ramp). */
const LIFT = 0.04;
/** The volume reaches a little under the surface too (a capsule resting on it). */
const BELOW = 0.2;
/** How fast the arrows slide (m/s), by the boost's `speed`: under 20, 20-40, 40-60, 60 and up. */
const arrowSpeed = (speed: number) => (speed < 20 ? 4 : speed < 40 ? 8 : speed < 60 ? 12 : 16);

/** A surf ramp's curve in its local space, with distances along it (meters from the first point). */
export class RampPath {
  readonly samples: CurveSample[];
  /** Distance along the curve at each sample. */
  readonly arc: number[];
  readonly length: number;

  constructor(ramp: Pick<SurfRampDef, 'points' | 'resolution' | 'closed'> & CurveTwist & Partial<Pick<SurfRampParams, 'profile' | 'halfWidth' | 'halfWidthEnd'>>) {
    // At least 2 samples a meter: boosts start and end between samples, and the trigger follows the curve
    this.samples = sampleCurve(ramp.points, Math.max(ramp.resolution, 2), ramp.closed, ramp);
    this.arc = [0];
    for (let i = 1; i < this.samples.length; i++) this.arc.push(this.arc[i - 1] + this.samples[i].pos.distanceTo(this.samples[i - 1].pos));
    this.length = this.arc[this.arc.length - 1];
    if (ramp.profile && ramp.halfWidth)
      for (let i = 0; i < this.samples.length; i++) this.samples[i].scale = widthScale(ramp as SurfRampParams, this.arc[i], this.length);
  }

  /** Index i of the segment (sample i → i + 1) containing distance s. */
  private segmentAt(s: number) {
    let lo = 0,
      hi = this.arc.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.arc[mid] <= s) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** The frame at distance s along the curve (clamped to the ends), interpolated between samples. */
  frameAt(s: number): CurveSample {
    const S = this.samples;
    if (S.length === 1) return S[0];
    s = Math.min(this.length, Math.max(0, s));
    const i = Math.min(this.segmentAt(s), S.length - 2);
    const a = S[i],
      b = S[i + 1];
    const span = this.arc[i + 1] - this.arc[i];
    const t = span > 1e-9 ? (s - this.arc[i]) / span : 0;
    return {
      pos: a.pos.clone().lerp(b.pos, t),
      tangent: a.tangent.clone().lerp(b.tangent, t).normalize(),
      right: a.right.clone().lerp(b.right, t).normalize(),
      up: a.up.clone().lerp(b.up, t).normalize(),
      scale: (a.scale ?? 1) + ((b.scale ?? 1) - (a.scale ?? 1)) * t,
    };
  }

  /** Distance along the curve of the curve point nearest to a local point, within [lo, hi]. */
  nearest(p: THREE.Vector3, lo = 0, hi = this.length): number {
    const S = this.samples;
    if (S.length < 2) return 0;
    const first = Math.min(this.segmentAt(lo), S.length - 2);
    const last = Math.min(this.segmentAt(hi), S.length - 2);
    let best = Infinity,
      bestS = lo;
    const seg = new THREE.Vector3(),
      rel = new THREE.Vector3();
    for (let i = first; i <= last; i++) {
      const a = S[i].pos;
      seg.subVectors(S[i + 1].pos, a);
      const len2 = seg.lengthSq();
      const t = len2 > 1e-12 ? Math.min(1, Math.max(0, rel.subVectors(p, a).dot(seg) / len2)) : 0;
      const s = Math.min(hi, Math.max(lo, this.arc[i] + (this.arc[i + 1] - this.arc[i]) * t));
      const d = rel.subVectors(p, a).addScaledVector(seg, -t).lengthSq();
      if (d < best) {
        best = d;
        bestS = s;
      }
    }
    return bestS;
  }

  /** Distance along the curve of the curve point nearest to a ray (both in local space). */
  nearestToRay(ray: THREE.Ray): number {
    const S = this.samples;
    let best = Infinity,
      bestS = 0;
    const onSeg = new THREE.Vector3();
    for (let i = 0; i + 1 < S.length; i++) {
      const d = ray.distanceSqToSegment(S[i].pos, S[i + 1].pos, undefined, onSeg);
      if (d < best) {
        best = d;
        const span = S[i + 1].pos.distanceTo(S[i].pos);
        const t = span > 1e-9 ? onSeg.distanceTo(S[i].pos) / span : 0;
        bestS = this.arc[i] + (this.arc[i + 1] - this.arc[i]) * t;
      }
    }
    return bestS;
  }
}

/** The boost's start and end on the ramp: s0 ≤ s1 (clamped to the ramp), dir = +1 when it boosts toward s1. */
export function boostSpan(def: Pick<RampBoostDef, 'from' | 'to'>, path: RampPath) {
  const clamp = (s: number) => Math.min(path.length, Math.max(0, s));
  const s0 = clamp(Math.min(def.from, def.to)),
    s1 = clamp(Math.max(def.from, def.to));
  return { s0, s1, dir: def.to >= def.from ? 1 : -1 };
}

/** Outward normal (off the surface) of edge a → b of a ride polyline. */
function edgeNormal(a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  return [-dy / l, dx / l];
}

/** Vertex normals of a ride polyline: the average of the edges at each point. */
function pointNormals(pts: [number, number][]): [number, number][] {
  return pts.map((_, j) => {
    const n1 = j > 0 ? edgeNormal(pts[j - 1], pts[j]) : null;
    const n2 = j < pts.length - 1 ? edgeNormal(pts[j], pts[j + 1]) : null;
    const x = (n1?.[0] ?? 0) + (n2?.[0] ?? 0),
      y = (n1?.[1] ?? 0) + (n2?.[1] ?? 0);
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  });
}

/**
 * Trigger volume of a ramp boost: the ride surface between s0 and s1, from just under it to `height` above it.
 * `test` takes world-space spheres (the player capsule's points) and returns the boost direction there.
 */
export class RampBoostVolume {
  private toLocal: THREE.Matrix4;
  private box: THREE.Box3;
  private edges: { a: [number, number]; d: [number, number]; n: [number, number]; len: number }[];
  private local = new THREE.Vector3();

  constructor(
    private path: RampPath,
    readonly s0: number,
    readonly s1: number,
    readonly dir: 1 | -1,
    pts: [number, number][],
    readonly height: number,
    /** Ramp local → world. */
    readonly toWorld: THREE.Matrix4,
    localBox: THREE.Box3,
  ) {
    this.toLocal = toWorld.clone().invert();
    this.box = localBox;
    this.edges = [];
    for (let j = 0; j + 1 < pts.length; j++) {
      const a = pts[j],
        b = pts[j + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      this.edges.push({ a, d: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], n: edgeNormal(a, b), len });
    }
  }

  /** Is a sphere (world-space center, radius r) in the volume? The boost direction there (world, unit), or null. */
  test(center: { x: number; y: number; z: number }, r: number): THREE.Vector3 | null {
    const p = this.local.set(center.x, center.y, center.z).applyMatrix4(this.toLocal);
    if (p.x < this.box.min.x - r || p.y < this.box.min.y - r || p.z < this.box.min.z - r) return null;
    if (p.x > this.box.max.x + r || p.y > this.box.max.y + r || p.z > this.box.max.z + r) return null;
    const s = this.path.nearest(p, this.s0, this.s1);
    const f = this.path.frameAt(s);
    const rel = p.clone().sub(f.pos);
    if (Math.abs(rel.dot(f.tangent)) > r + 0.5) return null; // past either end
    // Tapering star: compare in the unscaled cross-section, heights back in meters
    const k = f.scale ?? 1;
    const x = rel.dot(f.right) / k,
      y = rel.dot(f.up) / k;
    for (const e of this.edges) {
      const qx = x - e.a[0],
        qy = y - e.a[1];
      const w = qx * e.d[0] + qy * e.d[1];
      const h = (qx * e.n[0] + qy * e.n[1]) * k;
      if (w >= -r / k && w <= e.len + r / k && h >= -BELOW - r && h <= this.height + r) {
        const m = new THREE.Matrix3().setFromMatrix4(this.toWorld);
        return f.tangent.clone().multiplyScalar(this.dir).applyMatrix3(m).normalize();
      }
    }
    return null;
  }
}

/**
 * Build a ramp boost on its ramp (local space of the ramp). `toWorld` = the ramp's transform.
 * strip: the surface strip (attribute `boostEdge` = meters along the boost, across the surface, surface width,
 * boost length) and `boostFace` = meters across the face, face width, arrow speed); outline: line segments of the volume's edges (editor); volume: the trigger.
 */
export function buildRampBoost(ramp: SurfRampDef, boost: RampBoostDef, toWorld: THREE.Matrix4, path = new RampPath(ramp)) {
  const { s0, s1, dir } = boostSpan(boost, path);
  const pts = rideSurface(ramp, boost.faces);
  const nrm = pointNormals(pts);
  const across = [0];
  for (let j = 1; j < pts.length; j++) across.push(across[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
  const width = across[across.length - 1];
  const L = s1 - s0;

  // Rings: the two ends plus every curve sample between them
  const rings = [s0];
  for (const a of path.arc) if (a > s0 + 1e-3 && a < s1 - 1e-3) rings.push(a);
  if (L > 1e-3) rings.push(s1);
  const frames = rings.map((s) => path.frameAt(s));
  const at = (f: CurveSample, j: number, lift: number) =>
    f.pos
      .clone()
      .addScaledVector(f.right, pts[j][0] * (f.scale ?? 1) + nrm[j][0] * lift)
      .addScaledVector(f.up, pts[j][1] * (f.scale ?? 1) + nrm[j][1] * lift);

  const pos: number[] = [];
  const edge: number[] = [];
  const face: number[] = [];
  const idx: number[] = [];
  const J = pts.length;
  // Chevrons are drawn per face: a two-sided ramp's ridge splits the surface, and its point gets a vertex for each side.
  const ridge = ramp.profile === 'surf' && J === 3 ? 1 : -1;
  const verts: { j: number; at: number; width: number }[] = [];
  for (let j = 0; j < J; j++) {
    if (ridge < 0) verts.push({ j, at: across[j], width });
    else {
      if (j <= ridge) verts.push({ j, at: across[j], width: across[ridge] });
      if (j >= ridge) verts.push({ j, at: across[j] - across[ridge], width: width - across[ridge] });
    }
  }
  const V = verts.length;
  frames.forEach((f, k) => {
    const u = dir > 0 ? rings[k] - s0 : s1 - rings[k];
    for (const q of verts) {
      pos.push(...at(f, q.j, LIFT).toArray());
      edge.push(u, across[q.j], width, L);
      face.push(q.at, q.width, arrowSpeed(boost.speed));
    }
  });
  for (let k = 0; k + 1 < frames.length; k++)
    for (let i = 0; i + 1 < V; i++) {
      if (verts[i].j === verts[i + 1].j) continue; // the ridge's two vertices
      const a = k * V + i,
        b = a + 1,
        c = a + V,
        d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  const strip = new THREE.BufferGeometry();
  strip.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  strip.setAttribute('boostEdge', new THREE.Float32BufferAttribute(edge, 4));
  strip.setAttribute('boostFace', new THREE.Float32BufferAttribute(face, 3));
  strip.setIndex(idx);
  strip.computeBoundingBox();
  strip.computeBoundingSphere();

  // Outline: the top of the volume at both ends and along its two outer edges, and the corners down to the surface
  const lines: number[] = [];
  const seg = (a: THREE.Vector3, b: THREE.Vector3) => lines.push(...a.toArray(), ...b.toArray());
  const box = new THREE.Box3();
  for (const k of [0, frames.length - 1]) {
    const f = frames[k];
    for (let j = 0; j + 1 < J; j++) seg(at(f, j, boost.height), at(f, j + 1, boost.height));
    for (const j of [0, J - 1]) seg(at(f, j, 0), at(f, j, boost.height));
  }
  for (let k = 0; k + 1 < frames.length; k++)
    for (const j of [0, J - 1]) seg(at(frames[k], j, boost.height), at(frames[k + 1], j, boost.height));
  for (const f of frames)
    for (let j = 0; j < J; j++) {
      box.expandByPoint(at(f, j, -BELOW));
      box.expandByPoint(at(f, j, boost.height));
    }
  const outline = new THREE.BufferGeometry();
  outline.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));

  const volume = new RampBoostVolume(path, s0, s1, dir as 1 | -1, pts, boost.height, toWorld, box);
  return { strip, outline, volume, path };
}

let sharedBoost: THREE.MeshBasicNodeMaterial | null = null;
const chevrClock = loopTime(4);

/**
 * Ramp boost strip: chevrons sliding along the boost direction over a faint fill, a bright border. Additive and
 * unlit, one material for every boost (color per mesh: setGlow). Needs the `boostEdge` attribute (buildRampBoost).
 */
export function sharedBoostSurface() {
  if (!sharedBoost) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true;
    m.depthWrite = false;
    m.blending = THREE.AdditiveBlending;
    m.side = THREE.DoubleSide;
    m.toneMapped = false;
    const e: N = attribute('boostEdge', 'vec4'); // along (m), across (m), width, length
    const edgeDist: N = min(min(e.x, e.w.sub(e.x)), min(e.y, e.z.sub(e.y)));
    const border: N = smoothstep(0.22, 0.0, edgeDist);
    const face: N = attribute('boostFace', 'vec3'); // across the face (m), face width, arrow speed (m/s)
    const side: N = abs(face.x.sub(face.y.mul(0.5)));
    // Chevrons (pointing along the boost, a whole one on each face): ~4 m thick, 16 m apart, sliding forward at the boost's arrowSpeed
    // Arrow speed is one of 4/8/12/16 m/s (integer multiples over a 4 s warp), so the slide loops every 4 s.
    const phase: N = fract(e.x.add(side.mul(0.6)).div(16).sub(chevrClock.mul(face.z.div(16))));
    const chevron: N = smoothstep(0.0, 0.045, phase).mul(smoothstep(0.315, 0.21, phase));
    const tint: N = objectTint();
    // Reveal along the ramp: the strip's local along-boost distance maps onto the ramp's curve arc.
    const arcBase: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => object?.userData.revealArcStart ?? 0);
    const arcDir: N = (uniform(1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => object?.userData.revealArcDir ?? 1);
    const along: N = arcBase.add(e.x.mul(arcDir));
    const cloak = revealSurface(along, e.y, float(0.6), mix(tint, vec3(1, 1, 1), 0.45));
    const light: N = tint.mul(chevron.mul(0.55).add(border.mul(0.9)).add(0.06));
    m.colorNode = light.mul(cloak.mask).add(cloak.glow);
    m.userData.shared = true;
    sharedBoost = m;
  }
  return sharedBoost;
}
