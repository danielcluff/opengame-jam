// Surf ramps: a chain of cubic Bézier segments (Figma-pen style anchors with in/out handles),
// with a cross-section swept along it.
//
// Frames: tangent T along the curve, right R = T × worldUp, up U = R × T, then banked by the
// interpolated `roll`. Profiles are defined in (R, U) with the curve at (0, 0):
//   surf: base on the curve, wedge rising to a ridge (both sides surfable at `angle`)
//   oneSided: one sloped slab; its high edge runs along the curve and it slopes down to `side`
//   flat: top surface on the curve, `thickness` below (paths, skate lanes)
//   halfpipe: U channel (flat floor on the curve, quarter-circle walls of radius `depth`)
//
// Closed loops: one more segment runs from the last anchor back to the first, the swept rings join
// around the seam (shared vertices, so normals are smooth there) and there are no end caps.

import * as THREE from 'three/webgpu';
import { SKATE_PULSE } from '../render/materials';

export interface CurvePointDef {
  p: [number, number, number];
  in: [number, number, number];
  out: [number, number, number];
  roll: number;
}

export interface SurfRampParams {
  points: CurvePointDef[];
  profile: 'surf' | 'oneSided' | 'flat' | 'halfpipe';
  side: 'left' | 'right';
  depth: number;
  halfWidth: number;
  angle: number;
  thickness: number;
  resolution: number;
  /** Join the last anchor back to the first (no end caps). */
  closed?: boolean;
  /** Skate pulses run from the last anchor to the first instead. */
  reverseFlow?: boolean;
}

export interface CurveSample {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
}

const v3 = (a: [number, number, number]) => new THREE.Vector3(a[0], a[1], a[2]);

/** Number of Bézier segments: one per pair of anchors, plus the closing one for loops. */
export function segmentCount(points: CurvePointDef[], closed = false) {
  return closed && points.length > 2 ? points.length : points.length - 1;
}

/** Control points of segment i: anchor, out handle, next in handle, next anchor (local space). Wraps for loops. */
export function segmentControls(points: CurvePointDef[], i: number) {
  const a = points[i],
    b = points[(i + 1) % points.length];
  const p0 = v3(a.p);
  const p3 = v3(b.p);
  return [p0, p0.clone().add(v3(a.out)), p3.clone().add(v3(b.in)), p3] as const;
}

export function bezier(c: readonly THREE.Vector3[], t: number, out = new THREE.Vector3()) {
  const u = 1 - t;
  return out
    .copy(c[0])
    .multiplyScalar(u * u * u)
    .addScaledVector(c[1], 3 * u * u * t)
    .addScaledVector(c[2], 3 * u * t * t)
    .addScaledVector(c[3], t * t * t);
}

function bezierTangent(c: readonly THREE.Vector3[], t: number, out = new THREE.Vector3()) {
  const u = 1 - t;
  out
    .copy(c[1])
    .sub(c[0])
    .multiplyScalar(3 * u * u)
    .addScaledVector(c[2].clone().sub(c[1]), 6 * u * t)
    .addScaledVector(c[3].clone().sub(c[2]), 3 * t * t);
  return out;
}

/**
 * Split segment i at t (de Casteljau). Returns the new point list; the curve shape is unchanged.
 * Splitting a loop's closing segment (i = last anchor) adds the new point at the end.
 */
export function splitSegment(points: CurvePointDef[], i: number, t = 0.5): CurvePointDef[] {
  const j = (i + 1) % points.length;
  const [p0, p1, p2, p3] = segmentControls(points, i);
  const lerp = (a: THREE.Vector3, b: THREE.Vector3) => a.clone().lerp(b, t);
  const a = lerp(p0, p1),
    b = lerp(p1, p2),
    c = lerp(p2, p3);
  const d = lerp(a, b),
    e = lerp(b, c);
  const m = lerp(d, e);
  const arr = (v: THREE.Vector3) => [r3(v.x), r3(v.y), r3(v.z)] as [number, number, number];
  const next = points.map((p) => structuredClone(p));
  next[i].out = arr(a.clone().sub(p0));
  next[j].in = arr(c.clone().sub(p3));
  const mid: CurvePointDef = {
    p: arr(m),
    in: arr(d.clone().sub(m)),
    out: arr(e.clone().sub(m)),
    roll: r3(points[i].roll + (points[j].roll - points[i].roll) * t),
  };
  next.splice(i + 1, 0, mid);
  return next;
}

/** Catmull-Rom style automatic handles for anchor i (smooth through its neighbours; loops wrap around). */
export function smoothHandles(points: CurvePointDef[], i: number, closed = false): CurvePointDef {
  const n = points.length;
  const loop = closed && n > 2;
  const p = v3(points[i].p);
  const prev = v3(points[loop ? (i - 1 + n) % n : Math.max(0, i - 1)].p);
  const next = v3(points[loop ? (i + 1) % n : Math.min(n - 1, i + 1)].p);
  const dir = next.clone().sub(prev).multiplyScalar(1 / 6);
  if (!loop && (i === 0 || i === n - 1)) dir.multiplyScalar(2); // open ends only have one neighbour
  const arr = (v: THREE.Vector3) => [r3(v.x), r3(v.y), r3(v.z)] as [number, number, number];
  return { ...points[i], in: arr(dir.clone().negate()), out: arr(dir) };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Sample the whole curve with frames. `resolution` = samples per meter (approx). */
export function sampleCurve(points: CurvePointDef[], resolution: number, closed = false): CurveSample[] {
  const samples: CurveSample[] = [];
  const worldUp = new THREE.Vector3(0, 1, 0);
  let prevRight = new THREE.Vector3(1, 0, 0);
  const segs = segmentCount(points, closed);
  const loop = segs === points.length;

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % points.length;
    const c = segmentControls(points, i);
    const approxLen = (c[0].distanceTo(c[1]) + c[1].distanceTo(c[2]) + c[2].distanceTo(c[3]) + c[0].distanceTo(c[3])) / 2;
    const n = Math.max(4, Math.ceil(approxLen * resolution));
    // A loop's last sample would repeat the first one: stop short, the mesh wraps around instead
    const kEnd = loop && i === segs - 1 ? n - 1 : n;
    for (let k = i === 0 ? 0 : 1; k <= kEnd; k++) {
      const t = k / n;
      const pos = bezier(c, t);
      const last = samples[samples.length - 1];
      if (last && last.pos.distanceToSquared(pos) < 1e-8) continue;

      let tangent = bezierTangent(c, t);
      if (tangent.lengthSq() < 1e-10) {
        // zero-length handle at an end: use a nearby point instead
        tangent = bezier(c, Math.min(1, t + 1e-3)).sub(bezier(c, Math.max(0, t - 1e-3)));
      }
      tangent.normalize();

      const right = new THREE.Vector3().crossVectors(tangent, worldUp);
      if (right.lengthSq() < 1e-6) right.copy(prevRight); // vertical tangent: keep the last frame
      right.normalize();
      const up = new THREE.Vector3().crossVectors(right, tangent).normalize();

      // Bank: smoothstep the roll between anchors
      const s = t * t * (3 - 2 * t);
      const roll = THREE.MathUtils.degToRad(points[i].roll + (points[j].roll - points[i].roll) * s);
      if (roll !== 0) {
        right.applyAxisAngle(tangent, roll);
        up.applyAxisAngle(tangent, roll);
      }
      prevRight = right.clone();
      samples.push({ pos, tangent, right, up });
    }
  }
  return samples;
}

/** Halfpipe inner surface, left lip down the wall, across the floor and up to the right lip. Walls are quarter circles. */
function halfpipeInner(p: Pick<SurfRampParams, 'halfWidth' | 'depth'>): [number, number][] {
  const hw = p.halfWidth;
  const r = Math.min(p.depth, hw);
  const d = p.depth;
  const arc = (cx: number, from: number, to: number) => {
    const pts: [number, number][] = [];
    const n = Math.max(6, Math.round(r * 2));
    for (let i = 0; i <= n; i++) {
      const a = THREE.MathUtils.degToRad(from + ((to - from) * i) / n);
      pts.push([cx + Math.cos(a) * r, r + Math.sin(a) * r]);
    }
    return pts;
  };
  const pts: [number, number][] = [];
  if (d > r) pts.push([-hw, d]); // straight wall above the transition
  pts.push(...arc(-hw + r, 180, 270));
  pts.push(...arc(hw - r, 270, 360));
  if (d > r) pts.push([hw, d]);
  return pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 1e-4);
}

/**
 * The surface you ride on, in (right, up) cross-section coordinates: one polyline, ordered so each edge's outward
 * normal is (-dy, dx) (pointing off the surface into the air). surf: both slopes over the ridge (`faces` picks one
 * side); oneSided: its slope; flat: the top; halfpipe: the inside of the U.
 */
export function rideSurface(
  p: Pick<SurfRampParams, 'profile' | 'side' | 'halfWidth' | 'angle' | 'depth'>,
  faces: 'both' | 'left' | 'right' = 'both',
): [number, number][] {
  const hw = p.halfWidth;
  if (p.profile === 'flat') return [[-hw, 0], [hw, 0]];
  if (p.profile === 'halfpipe') return halfpipeInner(p);
  const h = hw * Math.tan(THREE.MathUtils.degToRad(p.angle));
  if (p.profile === 'oneSided') return p.side === 'left' ? [[-hw, 0], [0, h]] : [[0, h], [hw, 0]];
  if (faces === 'left') return [[-hw, 0], [0, h]];
  if (faces === 'right') return [[0, h], [hw, 0]];
  return [[-hw, 0], [0, h], [hw, 0]];
}

/** Cross-section in (right, up) coordinates, ordered so swept quads face outward. */
function profilePoints(p: SurfRampParams): [number, number][] {
  const hw = p.halfWidth;
  if (p.profile === 'flat') {
    return [
      [-hw, 0],
      [hw, 0],
      [hw, -p.thickness],
      [-hw, -p.thickness],
    ];
  }
  if (p.profile === 'halfpipe') {
    // Clockwise loop: outer-left lip -> inner wall down -> floor -> inner wall up -> outer-right
    // lip -> down the outside -> along the bottom -> back up. Walls are quarter circles.
    const t = p.thickness;
    const d = p.depth;
    const pts: [number, number][] = [[-hw - t, d], ...halfpipeInner(p), [hw + t, d], [hw + t, -t], [-hw - t, -t]];
    // drop duplicates (zero-length edges where the arcs meet a flat floor of width 0)
    return pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 1e-4);
  }
  const h = hw * Math.tan(THREE.MathUtils.degToRad(p.angle));
  if (p.profile === 'oneSided') {
    // Slab: sloped top face (surfable), short end faces, and an underside parallel to the top.
    const t = p.thickness;
    const left: [number, number][] = [
      [-hw, 0],
      [0, h],
      [0, h - t],
      [-hw, -t],
    ];
    if (p.side === 'left') return left;
    // Mirror to the right; reverse the order so faces still wind outward
    return left.map(([x, y]) => [-x, y] as [number, number]).reverse();
  }
  return [
    [-hw, 0],
    [0, h],
    [hw, 0],
  ];
}

/**
 * Build the render geometry (hard edges between profile faces, smooth along the curve) and the
 * collision mesh (welded, CCW outward) in the entity's local space.
 */
export function buildSurfRamp(p: SurfRampParams) {
  const loop = segmentCount(p.points, p.closed) === p.points.length;
  const samples = sampleCurve(p.points, p.resolution, p.closed);
  const S = samples.length;
  /** Ring pairs to join: consecutive, plus last → first for loops. */
  const joins = loop ? S : S - 1;
  const prof = profilePoints(p);
  const K = prof.length;
  const ring = (s: CurveSample, [x, y]: [number, number]) =>
    s.pos.clone().addScaledVector(s.right, x).addScaledVector(s.up, y);

  // --- collision: K vertices per ring, quads between rings, fan caps ---
  const cv: number[] = [];
  const ci: number[] = [];
  for (const s of samples) for (const q of prof) cv.push(...ring(s, q).toArray());
  for (let r = 0; r < joins; r++) {
    const r2 = (r + 1) % S;
    for (let k = 0; k < K; k++) {
      const a = r * K + k,
        b = r * K + ((k + 1) % K);
      const a2 = r2 * K + k,
        b2 = r2 * K + ((k + 1) % K);
      ci.push(a, b, b2, a, b2, a2);
    }
  }
  // Caps: triangulate the profile (it can be concave, e.g. a halfpipe U) and wind each cap outward.
  // For our clockwise profiles a triangle with negative 2D cross product faces +T (forward).
  const capTris = THREE.ShapeUtils.triangulateShape(prof.map(([x, y]) => new THREE.Vector2(x, y)), []);
  const cross2 = (a: number, b: number, c: number) =>
    (prof[b][0] - prof[a][0]) * (prof[c][1] - prof[a][1]) - (prof[b][1] - prof[a][1]) * (prof[c][0] - prof[a][0]);
  const forward = capTris.map(([a, b, c]) => (cross2(a, b, c) < 0 ? [a, b, c] : [a, c, b]));
  const last = (samples.length - 1) * K;
  if (!loop) {
    for (const [a, b, c] of forward) {
      ci.push(a, c, b); // start cap faces backwards
      ci.push(last + a, last + b, last + c); // end cap faces forwards
    }
  }

  // --- render: smooth across gentle bends of the profile (halfpipe arcs), sharp at corners ---
  const sharp = prof.map((_, k) => {
    const prev = prof[(k - 1 + K) % K],
      cur = prof[k],
      next = prof[(k + 1) % K];
    const a1 = Math.atan2(cur[1] - prev[1], cur[0] - prev[0]);
    const a2 = Math.atan2(next[1] - cur[1], next[0] - cur[0]);
    const turn = Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1)));
    return turn > THREE.MathUtils.degToRad(35);
  });
  const start = Math.max(0, sharp.indexOf(true));
  const runs: number[][] = [];
  let runPts = [start];
  for (let i = 1; i <= K; i++) {
    const k = (start + i) % K;
    runPts.push(k);
    if (sharp[k] || i === K) {
      runs.push(runPts);
      runPts = [k];
    }
  }
  // Flow (skate pulses): distance along the curve. Loops get a whole number of pulse spacings so the
  // pulses wrap around the seam, and a duplicate seam ring (flow = full length) so it doesn't run backwards.
  const along = [0];
  for (let r = 1; r < S; r++) along.push(along[r - 1] + samples[r].pos.distanceTo(samples[r - 1].pos));
  let total = along[S - 1] + (loop ? samples[S - 1].pos.distanceTo(samples[0].pos) : 0);
  if (loop && total > 0) {
    const fit = Math.max(1, Math.round(total / SKATE_PULSE.spacing)) * SKATE_PULSE.spacing;
    for (let r = 0; r < S; r++) along[r] *= fit / total;
    total = fit;
  }
  const flowOf = (d: number) => (p.reverseFlow ? total - d : d);
  const renderRings = loop ? S + 1 : S; // loops: ring S repeats ring 0
  const rv: number[] = [];
  const rf: number[] = [];
  const ru: number[] = []; // uv in meters: (along the curve, around the profile)
  const re: number[] = []; // meters to the face's two edges (the profile corners bounding it); neon edge glow
  const ri: number[] = [];
  const seamPairs: [number, number][] = []; // (ring 0 vertex, ring S vertex) for loops
  for (const run of runs) {
    const base = rv.length / 3;
    const m = run.length;
    const around = [0];
    for (let j = 1; j < m; j++) {
      const a = prof[run[j - 1]],
        b = prof[run[j]];
      around.push(around[j - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    for (let r = 0; r < renderRings; r++) {
      const smp = samples[r % S];
      const d = r === S ? total : along[r];
      const f = flowOf(d);
      for (let j = 0; j < m; j++) {
        rv.push(...ring(smp, prof[run[j]]).toArray());
        rf.push(f);
        ru.push(d, around[j]);
        re.push(around[j], around[m - 1] - around[j]);
      }
    }
    if (loop) for (let j = 0; j < m; j++) seamPairs.push([base + j, base + S * m + j]);
    for (let r = 0; r < renderRings - 1; r++) {
      for (let j = 0; j < m - 1; j++) {
        const a = base + r * m + j,
          b = a + 1,
          a2 = a + m,
          b2 = a2 + 1;
        ri.push(a, b, b2, a, b2, a2);
      }
    }
  }
  for (const [ringIndex, back] of loop ? [] : [
    [0, true],
    [samples.length - 1, false],
  ] as const) {
    const base = rv.length / 3;
    for (const q of prof) {
      rv.push(...ring(samples[ringIndex], q).toArray());
      rf.push(flowOf(along[ringIndex]));
      ru.push(q[0], q[1]); // caps: the profile plane
      re.push(1000, 1000); // no edge glow on caps
    }
    for (const [a, b, c] of forward) {
      if (back) ri.push(base + a, base + c, base + b);
      else ri.push(base + a, base + b, base + c);
    }
  }
  const render = new THREE.BufferGeometry();
  render.setAttribute('position', new THREE.Float32BufferAttribute(rv, 3));
  render.setAttribute('flow', new THREE.Float32BufferAttribute(rf, 1));
  render.setAttribute('uv', new THREE.Float32BufferAttribute(ru, 2));
  render.setAttribute('edge', new THREE.Float32BufferAttribute(re, 2));
  render.setIndex(ri);
  render.computeVertexNormals();
  // The duplicate seam ring has its own vertices: share normals across the seam so it stays smooth
  const nrm = render.getAttribute('normal') as THREE.BufferAttribute;
  for (const [a, b] of seamPairs) {
    const n = new THREE.Vector3().fromBufferAttribute(nrm, a).add(new THREE.Vector3().fromBufferAttribute(nrm, b)).normalize();
    nrm.setXYZ(a, n.x, n.y, n.z);
    nrm.setXYZ(b, n.x, n.y, n.z);
  }

  return { render, rails: railGeometry(samples, prof, sharp, loop), vertices: new Float32Array(cv), indices: new Int32Array(ci), samples };
}

/** Half the thickness of the glowing edge rails (m). */
export const RAIL_HALF = 0.09;

/**
 * Edge rails: a thin square tube along every sharp corner of the profile (the glass ramp's glowing edges).
 * Indexed position + normal (smooth, so the tubes read round), all corners in one geometry.
 */
function railGeometry(samples: CurveSample[], prof: [number, number][], sharp: boolean[], loop: boolean) {
  const S = samples.length;
  const pos: number[] = [];
  const idx: number[] = [];
  const sq: [number, number][] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  const p = new THREE.Vector3();
  for (let k = 0; k < prof.length; k++) {
    if (!sharp[k]) continue;
    const base = pos.length / 3;
    for (const smp of samples) {
      for (const [x, y] of sq) {
        p.copy(smp.pos)
          .addScaledVector(smp.right, prof[k][0] + x * RAIL_HALF)
          .addScaledVector(smp.up, prof[k][1] + y * RAIL_HALF);
        pos.push(p.x, p.y, p.z);
      }
    }
    const joins = loop ? S : S - 1;
    for (let r = 0; r < joins; r++) {
      const r2 = (r + 1) % S;
      for (let j = 0; j < 4; j++) {
        const a = base + r * 4 + j,
          b = base + r * 4 + ((j + 1) % 4);
        const a2 = base + r2 * 4 + j,
          b2 = base + r2 * 4 + ((j + 1) % 4);
        idx.push(a, b2, b, a, a2, b2);
      }
    }
    if (!loop) {
      const e = base + (S - 1) * 4;
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3); // start cap faces back
      idx.push(e, e + 2, e + 1, e, e + 3, e + 2); // end cap faces forward
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
