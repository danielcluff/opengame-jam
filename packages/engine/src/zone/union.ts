// Shape unions: boxes and cylinders that share a `union` name draw their edge lines as one solid. Each member's
// edge lines are trimmed to where the union actually has a crease: lines buried inside another member, or running
// across another member's face (two pieces flush side by side, a chamfer block laid over a header) disappear.
//
// Test for a point on an edge line: sample whether the union is solid in a small ring around the line (in the plane
// across the line). A real crease leaves the ring partly solid in a pattern that isn't a flat half (a flat face
// through the line splits it into two opposite halves); inside = all solid. Points away from every other member
// keep their line without the test (a member's own edges are creases of its own shape).

import * as THREE from 'three/webgpu';
import { hollowInner } from './hollow';
import { eulerQuat } from './runtime';
import type { Entity } from './schema';

type BoxDef = Extract<Entity, { type: 'box' }>;
type CylinderDef = Extract<Entity, { type: 'cylinder' }>;
export type UnionDef = BoxDef | CylinderDef;

/** Surface tolerance (m): points closer than this to a face count as on it (not inside). */
const EPS = 1e-3;
/** Radius of the occupancy ring around a line point (m) and its sample count. */
const RING_R = 0.03; // its nearest samples to a face through the line stay well past EPS (0.03 · sin 11.25° ≈ 6 mm)
const RING_N = 16;
/** Sample spacing along an edge (m); transitions between samples are then found by bisection. */
const STEP = 0.1;

export interface UnionSolid {
  /** Point strictly inside (not on the surface within EPS). */
  inside(p: THREE.Vector3): boolean;
  /** World bounds, padded. */
  bounds: THREE.Box3;
}

const tmpL = new THREE.Vector3();

export function unionSolid(def: UnionDef): UnionSolid {
  const pos = new THREE.Vector3(...def.position);
  const qInv = eulerQuat(def.rotation).invert();
  const local = (p: THREE.Vector3) => tmpL.copy(p).sub(pos).applyQuaternion(qInv);
  const bounds = new THREE.Box3();
  if (def.type === 'box') {
    const h = def.size.map((n) => n / 2);
    const room = hollowInner(def)?.map((n) => n / 2);
    bounds.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(...def.size));
    bounds.applyMatrix4(new THREE.Matrix4().compose(pos, eulerQuat(def.rotation), new THREE.Vector3(1, 1, 1))).expandByScalar(0.05);
    return {
      bounds,
      inside(p) {
        const l = local(p);
        const c = [Math.abs(l.x), Math.abs(l.y), Math.abs(l.z)];
        if (room && c.every((n, i) => n < room[i] + EPS)) return false;
        return c.every((n, i) => n < h[i] - EPS);
      },
    };
  }
  // Cylinder: match the rendered polygon (segments around the arc), not the true circle
  const arc = Math.min(def.arc, 360);
  const full = arc >= 360;
  const n = Math.max(1, Math.ceil((def.segments * arc) / 360));
  const stepRad = THREE.MathUtils.degToRad(arc / n);
  const half = THREE.MathUtils.degToRad(arc / 2);
  const ro = def.radius;
  const ri = Math.min(def.innerRadius, def.radius * 0.999);
  const y0 = def.anchor === 'top' ? -def.height : -def.height / 2;
  const y1 = def.anchor === 'top' ? 0 : def.height / 2;
  // Bounds of the arc itself (an arc's full-circle box would make it "near" everything)
  const toWorld = new THREE.Matrix4().compose(pos, eulerQuat(def.rotation), new THREE.Vector3(1, 1, 1));
  const c = new THREE.Vector3();
  for (let k = 0; k <= n; k++) {
    const t = -half + k * stepRad;
    for (const r of ri > 0 ? [ro, ri] : [ro, 0]) for (const y of [y0, y1]) bounds.expandByPoint(c.set(Math.sin(t) * r, y, -Math.cos(t) * r).applyMatrix4(toWorld));
  }
  bounds.expandByScalar(0.05);
  return {
    bounds,
    inside(p) {
      const l = local(p);
      if (l.y <= y0 + EPS || l.y >= y1 - EPS) return false;
      const rho = Math.hypot(l.x, l.z);
      const theta = Math.atan2(l.x, -l.z); // 0 = local -Z (arc center), like cylinderGeometry
      if (!full && rho * Math.sin(Math.abs(theta) - half) > -EPS && Math.abs(theta) > half - 0.5) return false;
      // Polygon radius at this angle: segments start at -arc/2
      const u = ((((theta + half) % stepRad) + stepRad) % stepRad) - stepRad / 2;
      const k = Math.cos(stepRad / 2) / Math.cos(u);
      if (rho >= ro * k - EPS) return false;
      if (ri > 0 && rho <= ri * k + EPS) return false;
      return true;
    },
  };
}

const ring = Array.from({ length: RING_N }, () => new THREE.Vector3());
const tmpP = new THREE.Vector3();
const tmpU = new THREE.Vector3();
const tmpV = new THREE.Vector3();

/**
 * Trim a member's edge lines (world-space segment pairs) against the union. `self` is the member's own solid
 * (part of the union too); `others` are the rest. Returns the visible pieces as segment pairs.
 */
export function trimEdges(segments: Float32Array, self: UnionSolid, others: UnionSolid[]): Float32Array {
  // Members near the current segment (bounds overlap); the rest can't change it
  let near: UnionSolid[] = [];
  const solidAt = (p: THREE.Vector3) => self.inside(p) || near.some((s) => s.inside(p));
  const segBox = new THREE.Box3();
  const out: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const d = new THREE.Vector3();

  const visible = (t: number) => {
    tmpP.lerpVectors(a, b, t);
    if (!near.some((s) => s.bounds.containsPoint(tmpP))) return true; // only its own shape here: its own edge
    // Occupancy ring across the line
    let count = 0;
    const occ: boolean[] = [];
    for (let k = 0; k < RING_N; k++) {
      const ang = ((k + 0.5) / RING_N) * Math.PI * 2;
      ring[k].copy(tmpP).addScaledVector(tmpU, Math.cos(ang) * RING_R).addScaledVector(tmpV, Math.sin(ang) * RING_R);
      occ.push(solidAt(ring[k]));
      if (occ[k]) count++;
    }
    if (count === 0 || count === RING_N) return false; // not on the union's surface / buried inside
    if (count === RING_N / 2) {
      // Flat: each sample's opposite is the other state
      let flat = true;
      for (let k = 0; k < RING_N / 2; k++) if (occ[k] === occ[k + RING_N / 2]) flat = false;
      if (flat) return false;
    }
    return true;
  };

  for (let i = 0; i < segments.length; i += 6) {
    a.set(segments[i], segments[i + 1], segments[i + 2]);
    b.set(segments[i + 3], segments[i + 4], segments[i + 5]);
    d.subVectors(b, a);
    const len = d.length();
    if (len < 1e-6) continue;
    segBox.makeEmpty().expandByPoint(a).expandByPoint(b).expandByScalar(RING_R + EPS);
    near = others.filter((s) => s.bounds.intersectsBox(segBox));
    if (!near.length) {
      pushSeg(out, a, b, 0, 1);
      continue;
    }
    d.divideScalar(len);
    // Two directions across the line
    tmpU.set(1, 0, 0);
    if (Math.abs(d.x) > 0.9) tmpU.set(0, 1, 0);
    tmpU.cross(d).normalize();
    tmpV.crossVectors(d, tmpU).normalize();

    const n = Math.min(400, Math.max(2, Math.ceil(len / STEP)));
    // Samples: piece midpoints plus points just inside each end (the very ends are corners, where the ring test is
    // ambiguous). Each change between neighbouring samples is pinned down by bisection.
    const end = Math.min(0.02 / len, 0.25 / n);
    const ts = [end, ...Array.from({ length: n }, (_, k) => (k + 0.5) / n), 1 - end];
    const vis = ts.map(visible);
    const bisect = (k: number) => {
      let lo = ts[k - 1];
      let hi = ts[k];
      for (let it = 0; it < 12; it++) {
        const mid = (lo + hi) / 2;
        if (visible(mid) === vis[k - 1]) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    };
    let start = 0;
    for (let k = 1; k < ts.length; k++) {
      if (vis[k] === vis[k - 1]) continue;
      const t = bisect(k);
      if (vis[k - 1]) pushSeg(out, a, b, start, t);
      else start = t;
    }
    if (vis[ts.length - 1]) pushSeg(out, a, b, start, 1);
  }
  return new Float32Array(out);
}

function pushSeg(out: number[], a: THREE.Vector3, b: THREE.Vector3, t0: number, t1: number) {
  if (t1 - t0 < 1e-4) return;
  out.push(
    a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0, a.z + (b.z - a.z) * t0,
    a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1, a.z + (b.z - a.z) * t1,
  );
}
