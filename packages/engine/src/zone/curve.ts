// Surf ramps: a chain of cubic Bézier segments (Figma-pen style anchors with in/out handles),
// with a cross-section swept along it.
//
// Frames: tangent T along the curve, right R = T × worldUp, up U = R × T, then banked by the
// interpolated `roll`. Profiles are defined in (R, U) with the curve at (0, 0):
//   surf: base on the curve, wedge rising to a ridge (both sides surfable at `angle`)
//   oneSided: one sloped slab; its high edge runs along the curve and it slopes down to `side`
//   flat: top surface on the curve, `thickness` below (paths, skate lanes; always surf contact like star)
//   ribbon: a thin strip centered on the curve, `thickness` thick; both faces are surfaces (data streams)
//   star: a solid stream around the curve: `tips` points `halfWidth` out (default 5, a star), joined by faces
//     bowed in toward the curve by `pinch` (0 = straight edges); every face is a surface (data streams)
//
// Frozen twist (data streams): `twist` deg/m of arc length rolls the cross-section on top of the anchors' roll,
// starting at `twistOffset`, so a ribbon becomes a corkscrew; `orbit` moves the cross-section off the curve along
// its (twisted) up axis, so a twisted strand spirals around the curve (braids: copies with offsets 180° apart).
//
// Closed loops: one more segment runs from the last anchor back to the first, the swept rings join
// around the seam (shared vertices, so normals are smooth there) and there are no end caps.

import * as THREE from 'three/webgpu';
import { SKATE_PULSE } from '../render/skatePulse';

export interface CurvePointDef {
  p: [number, number, number];
  in: [number, number, number];
  out: [number, number, number];
  roll: number;
}

export interface SurfRampParams {
  points: CurvePointDef[];
  profile: 'surf' | 'oneSided' | 'flat' | 'ribbon' | 'star';
  side: 'left' | 'right';
  halfWidth: number;
  /** star only: half width at the last anchor (0 = same as halfWidth); the width blends linearly along the curve. */
  halfWidthEnd?: number;
  angle: number;
  thickness: number;
  /** star: number of points. */
  tips?: number;
  /** star: how far each face bows in toward the curve (0 = straight, 0.9 = nearly to the middle). */
  pinch?: number;
  resolution: number;
  /** Join the last anchor back to the first (no end caps). */
  closed?: boolean;
  /** Skate pulses run from the last anchor to the first instead. */
  reverseFlow?: boolean;
  twist?: number;
  twistOffset?: number;
  orbit?: number;
}

/** Frozen twist of a stream (see the header). */
export interface CurveTwist {
  /** Degrees of roll per meter along the curve. Closed loops round it to whole turns so the seam meets. */
  twist?: number;
  /** Roll at the first point (degrees). */
  twistOffset?: number;
  /** Meters off the curve along the twisted up axis. */
  orbit?: number;
}

export interface CurveSample {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  /** Cross-section scale here (tapering stars, set by buildSurfRamp / RampPath); unset = 1. */
  scale?: number;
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
export function sampleCurve(points: CurvePointDef[], resolution: number, closed = false, tw?: CurveTwist): CurveSample[] {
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
  if (tw) applyTwist(samples, tw, loop);
  return samples;
}

/** Roll every frame by twistOffset + twist × distance along the curve, then move it `orbit` m along its up axis. */
function applyTwist(samples: CurveSample[], tw: CurveTwist, loop: boolean) {
  let rate = tw.twist ?? 0;
  const offset = tw.twistOffset ?? 0;
  const orbit = tw.orbit ?? 0;
  if (!rate && !offset && !orbit) return;
  const arc = [0];
  for (let i = 1; i < samples.length; i++) arc.push(arc[i - 1] + samples[i].pos.distanceTo(samples[i - 1].pos));
  if (loop && rate && samples.length > 1) {
    // The seam joins the last ring to the first: whole turns only (at least one), or the ribbon would tear there
    const total = arc[arc.length - 1] + samples[samples.length - 1].pos.distanceTo(samples[0].pos);
    const turns = Math.round((rate * total) / 360) || Math.sign(rate);
    rate = (turns * 360) / total;
  }
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const a = THREE.MathUtils.degToRad(offset + rate * arc[i]);
    if (a) {
      s.right.applyAxisAngle(s.tangent, a);
      s.up.applyAxisAngle(s.tangent, a);
    }
    if (orbit) s.pos.addScaledVector(s.up, orbit);
  }
}

/**
 * The surface you ride on, in (right, up) cross-section coordinates: one polyline, ordered so each edge's outward
 * normal is (-dy, dx) (pointing off the surface into the air). surf: both slopes over the ridge (`faces` picks one
 * side); oneSided: its slope; flat: the top.
 */
export function rideSurface(
  p: Pick<SurfRampParams, 'profile' | 'side' | 'halfWidth' | 'angle' | 'thickness' | 'tips' | 'pinch'>,
  faces: 'both' | 'left' | 'right' = 'both',
): [number, number][] {
  const hw = p.halfWidth;
  if (p.profile === 'star') {
    // The whole outline, closed (every face is ridden as it twists)
    const o = starOutline(p);
    return [...o, o[0]];
  }
  if (p.profile === 'flat') return [[-hw, 0], [hw, 0]];
  if (p.profile === 'ribbon') {
    // left = the top face, right = the underside (reversed so its normal points off it)
    const t = p.thickness / 2;
    return faces === 'right' ? [[hw, -t], [-hw, -t]] : [[-hw, t], [hw, t]];
  }
  const h = hw * Math.tan(THREE.MathUtils.degToRad(p.angle));
  if (p.profile === 'oneSided') return p.side === 'left' ? [[-hw, 0], [0, h]] : [[0, h], [hw, 0]];
  if (faces === 'left') return [[-hw, 0], [0, h]];
  if (faces === 'right') return [[0, h], [hw, 0]];
  return [[-hw, 0], [0, h], [hw, 0]];
}

/**
 * Cross-section scale at distance `s` of `length` along the curve: a star with `halfWidthEnd` narrows (or widens)
 * linearly from halfWidth at the first anchor to halfWidthEnd at the last. 1 for every other profile.
 */
export function widthScale(p: Pick<SurfRampParams, 'profile' | 'halfWidth' | 'halfWidthEnd'>, s: number, length: number) {
  const end = p.halfWidthEnd ?? 0;
  if (p.profile !== 'star' || !(end > 0) || end === p.halfWidth || !(length > 0)) return 1;
  const t = Math.min(1, Math.max(0, s / length));
  return 1 + (end / p.halfWidth - 1) * t;
}

/** Segments per bowed star face (smooth shading across them; the tips stay sharp). */
const STAR_FACE_SEGMENTS = 8;

/**
 * Star cross-section, clockwise from the tip pointing up: each face is a quadratic curve between two tips whose
 * middle sits `pinch` of the way from the straight edge's middle in to the curve.
 */
export function starOutline(p: Pick<SurfRampParams, 'halfWidth' | 'tips' | 'pinch'>): [number, number][] {
  const n = Math.max(3, Math.min(12, Math.round(p.tips ?? 5)));
  const pinch = Math.max(0, Math.min(0.9, p.pinch ?? 0.2));
  const r = p.halfWidth;
  const tip = (k: number): [number, number] => {
    const a = Math.PI / 2 - (2 * Math.PI * k) / n;
    return [r * Math.cos(a), r * Math.sin(a)];
  };
  const out: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const a = tip(k),
      b = tip(k + 1);
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // Control point so the curve's middle lands at m·(1 - pinch)
    const c = [m[0] * (1 - 2 * pinch), m[1] * (1 - 2 * pinch)];
    for (let j = 0; j < STAR_FACE_SEGMENTS; j++) {
      const t = j / STAR_FACE_SEGMENTS,
        u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
    }
  }
  return out;
}

/** Cross-section in (right, up) coordinates, ordered so swept quads face outward. */
export function profilePoints(p: SurfRampParams): [number, number][] {
  const hw = p.halfWidth;
  if (p.profile === 'star') return starOutline(p);
  if (p.profile === 'flat') {
    return [
      [-hw, 0],
      [hw, 0],
      [hw, -p.thickness],
      [-hw, -p.thickness],
    ];
  }
  if (p.profile === 'ribbon') {
    const t = p.thickness / 2;
    return [
      [-hw, t],
      [hw, t],
      [hw, -t],
      [-hw, -t],
    ];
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

/** Collision rings may skip samples while the frame turns less than this (radians) since the last kept ring. */
const COLLISION_RING_TURN = THREE.MathUtils.degToRad(1);
/** ... and at most this far apart (m). */
const COLLISION_RING_MAX = 8;

/**
 * The samples the collider is built from: every one where the curve bends, banks, twists or tapers, but only one
 * per COLLISION_RING_MAX m along straight, steady stretches. A ring is kept just before the frame (tangent or
 * right axis) has turned COLLISION_RING_TURN from the last kept one, so the flat quads between kept rings stay
 * within about a centimetre or two of the curved surface (sagitta ≈ length × angle / 8). Physics mesh builds cost
 * ~0.8 µs per triangle on the main thread, and most ramps are straight for long runs. The ends are always kept.
 */
function collisionRings(samples: CurveSample[], halfWidth: number): CurveSample[] {
  const S = samples.length;
  if (S <= 2) return samples;
  const cos = Math.cos(COLLISION_RING_TURN);
  // Taper: the width may drift by at most 2 cm between kept rings
  const scaleTol = 0.02 / Math.max(halfWidth, 0.01);
  const out = [samples[0]];
  let k = samples[0];
  let kd = 0;
  let d = 0;
  const bad = (s: CurveSample, dist: number) =>
    dist - kd > COLLISION_RING_MAX ||
    k.tangent.dot(s.tangent) < cos ||
    k.right.dot(s.right) < cos ||
    Math.abs((s.scale ?? 1) - (k.scale ?? 1)) > scaleTol;
  for (let i = 1; i < S - 1; i++) {
    d += samples[i].pos.distanceTo(samples[i - 1].pos);
    const dn = d + samples[i + 1].pos.distanceTo(samples[i].pos);
    // Keep this one if going on to the next would break a limit
    if (bad(samples[i + 1], dn)) {
      out.push(samples[i]);
      k = samples[i];
      kd = d;
    }
  }
  out.push(samples[S - 1]);
  return out;
}

/** Options for buildSurfRamp: skip the parts a caller throws away. */
export interface SurfRampBuildOptions {
  /** Build the collision mesh (default true). Off for ramps without a collider (`solid: false`). */
  collision?: boolean;
  /** Build the glowing edge rails (default true; only glass ramps draw them). */
  rails?: boolean;
}

/**
 * Ring spacing for huge star streams. A star 100 m across doesn't need a ring every metre: its faces are tens of
 * metres wide, so space rings by the narrowest cross-section (/12), at most 4 m, and close enough that the twist
 * turns at most 2° between rings. Other profiles keep their `resolution`.
 */
export function rampResolution(p: Pick<SurfRampParams, 'profile' | 'halfWidth' | 'halfWidthEnd' | 'resolution' | 'twist'>) {
  if (p.profile !== 'star') return p.resolution;
  const end = p.halfWidthEnd && p.halfWidthEnd > 0 ? p.halfWidthEnd : p.halfWidth;
  let spacing = Math.min(4, Math.min(p.halfWidth, end) / 12);
  const twist = Math.abs(p.twist ?? 0);
  if (twist > 0) spacing = Math.min(spacing, 2 / twist);
  return Math.min(p.resolution, 1 / Math.max(spacing, 1e-3));
}

/**
 * Build the render geometry (hard edges between profile faces, smooth along the curve) and the
 * collision mesh (welded, CCW outward) in the entity's local space.
 *
 * Hot on zone streaming (the GC streams are kilometres long): everything is written straight into typed arrays,
 * no per-vertex allocation.
 */
export function buildSurfRamp(p: SurfRampParams, opts: SurfRampBuildOptions = {}) {
  const wantCollision = opts.collision ?? true;
  const loop = segmentCount(p.points, p.closed) === p.points.length;
  const samples = sampleCurve(p.points, rampResolution(p), p.closed, p);
  const S = samples.length;
  /** Ring pairs to join: consecutive, plus last → first for loops. */
  const joins = loop ? S : S - 1;
  const prof = profilePoints(p);
  const K = prof.length;
  // Distance along the curve per sample, and the cross-section scale there (tapering stars)
  const along = [0];
  for (let r = 1; r < S; r++) along.push(along[r - 1] + samples[r].pos.distanceTo(samples[r - 1].pos));
  const scale = along.map((d) => widthScale(p, d, along[S - 1]));
  for (let r = 0; r < S; r++) samples[r].scale = scale[r];
  /** Write the point (x, y) of the cross-section at sample `s` into `out` at `o`. */
  const ring = (s: CurveSample, x: number, y: number, out: Float32Array, o: number) => {
    const k = s.scale ?? 1;
    const px = x * k,
      py = y * k;
    out[o] = s.pos.x + s.right.x * px + s.up.x * py;
    out[o + 1] = s.pos.y + s.right.y * px + s.up.y * py;
    out[o + 2] = s.pos.z + s.right.z * px + s.up.z * py;
  };

  // --- collision: C vertices per ring, quads between rings, fan caps ---
  // Long profile edges (a 17 m ramp face) crossed with short ring steps (about 1 m) make long skinny
  // quads that twist on a 3D-curving path: the two triangles of a quad lean apart along its diagonal
  // by more than a degree at every metre (and much more on tight bends), so the capsule rolls over a
  // corrugated surface of creases. The crease angle scales with the profile step, not the ring step,
  // so split long profile edges into short strips for the collider (the smooth-shaded render mesh
  // needs no extra faces). Skip it on already-huge streams (backdrop / sky feeds) to keep mesh builds cheap.
  const MAX_COLLISION_STRIP = 4; // m across the profile
  const COLLISION_TRI_BUDGET = 60_000;
  const cornerOf: number[] = [];
  let cv = new Float32Array(0);
  let ci = new Int32Array(0);
  if (wantCollision) {
    const edgeLen = prof.map((a, k) => {
      const b = prof[(k + 1) % K];
      return Math.hypot(b[0] - a[0], b[1] - a[1]);
    });
    const desired = edgeLen.map((len) => Math.max(1, Math.ceil(len / MAX_COLLISION_STRIP)));
    const wantExtra = desired.reduce((sum, n) => sum + n - 1, 0);
    const maxC = Math.floor((COLLISION_TRI_BUDGET - (loop ? 0 : 2 * K)) / (joins * 2));
    const extraBudget = Math.max(0, Math.min(wantExtra, maxC - K));
    const scaleC = wantExtra > 0 ? Math.min(1, extraBudget / wantExtra) : 0;
    const cprof: [number, number][] = [];
    for (let k = 0; k < K; k++) {
      const a = prof[k],
        b = prof[(k + 1) % K];
      const n = 1 + Math.floor((desired[k] - 1) * scaleC);
      cornerOf[k] = cprof.length;
      for (let j = 0; j < n; j++) {
        const t = j / n;
        cprof.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    const C = cprof.length;
    const rings = collisionRings(samples, p.halfWidth);
    const R = rings.length;
    const cJoins = loop ? R : R - 1;
    cv = new Float32Array(R * C * 3);
    let o = 0;
    for (const s of rings) for (const q of cprof) {
      ring(s, q[0], q[1], cv, o);
      o += 3;
    }
    // Caps: triangulate the profile and wind each cap outward.
    // For our clockwise profiles a triangle with negative 2D cross product faces +T (forward).
    const capTris = loop ? [] : THREE.ShapeUtils.triangulateShape(prof.map(([x, y]) => new THREE.Vector2(x, y)), []);
    ci = new Int32Array(cJoins * C * 6 + capTris.length * 6);
    let n = 0;
    for (let r = 0; r < cJoins; r++) {
      const r2 = (r + 1) % R;
      for (let k = 0; k < C; k++) {
        const a = r * C + k,
          b = r * C + ((k + 1) % C);
        const a2 = r2 * C + k,
          b2 = r2 * C + ((k + 1) % C);
        ci[n++] = a;
        ci[n++] = b;
        ci[n++] = b2;
        ci[n++] = a;
        ci[n++] = b2;
        ci[n++] = a2;
      }
    }
    const cross2 = (a: number, b: number, c: number) =>
      (prof[b][0] - prof[a][0]) * (prof[c][1] - prof[a][1]) - (prof[b][1] - prof[a][1]) * (prof[c][0] - prof[a][0]);
    const last = (R - 1) * C;
    for (const [a0, b0, c0] of capTris) {
      const t = cross2(a0, b0, c0) < 0 ? [a0, b0, c0] : [a0, c0, b0];
      const [a, b, c] = t.map((i) => cornerOf[i]);
      ci[n++] = a; // start cap faces backwards
      ci[n++] = c;
      ci[n++] = b;
      ci[n++] = last + a; // end cap faces forwards
      ci[n++] = last + b;
      ci[n++] = last + c;
    }
  }

  // --- render: smooth across gentle bends of the profile, sharp at corners ---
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
  let total = along[S - 1] + (loop ? samples[S - 1].pos.distanceTo(samples[0].pos) : 0);
  if (loop && total > 0) {
    const fit = Math.max(1, Math.round(total / SKATE_PULSE.spacing)) * SKATE_PULSE.spacing;
    for (let r = 0; r < S; r++) along[r] *= fit / total;
    total = fit;
  }
  const flowOf = (d: number) => (p.reverseFlow ? total - d : d);
  const tipOf = (d: number) => Math.max(0, total - d); // meters to the curve end (stream tip fade)
  const renderRings = loop ? S + 1 : S; // loops: ring S repeats ring 0
  let vertCount = loop ? 0 : 2 * K * 3; // caps: 3 vertices per boundary edge, both ends
  let indexCount = loop ? 0 : 2 * K * 3;
  for (const run of runs) {
    vertCount += run.length * renderRings;
    indexCount += (renderRings - 1) * (run.length - 1) * 6;
  }
  const rv = new Float32Array(vertCount * 3);
  const rf = new Float32Array(vertCount);
  const rt = new Float32Array(vertCount);
  const ru = new Float32Array(vertCount * 2); // uv in meters: (along the curve, around the profile)
  const re = new Float32Array(vertCount * 2); // meters to the face's two edges (the profile corners bounding it); neon edge glow
  const IndexArray = vertCount > 65535 ? Uint32Array : Uint16Array;
  const ri = new IndexArray(indexCount);
  let nv = 0;
  let ni = 0;
  const seamPairs: [number, number][] = []; // (ring 0 vertex, ring S vertex) for loops
  for (const run of runs) {
    const base = nv;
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
      const td = tipOf(d);
      const k = smp.scale ?? 1;
      for (let j = 0; j < m; j++) {
        const q = prof[run[j]];
        ring(smp, q[0], q[1], rv, nv * 3);
        rf[nv] = f;
        rt[nv] = td;
        ru[nv * 2] = d;
        ru[nv * 2 + 1] = around[j] * k;
        re[nv * 2] = around[j] * k;
        re[nv * 2 + 1] = (around[m - 1] - around[j]) * k;
        nv++;
      }
    }
    if (loop) for (let j = 0; j < m; j++) seamPairs.push([base + j, base + S * m + j]);
    for (let r = 0; r < renderRings - 1; r++) {
      for (let j = 0; j < m - 1; j++) {
        const a = base + r * m + j,
          b = a + 1,
          a2 = a + m,
          b2 = a2 + 1;
        ri[ni++] = a;
        ri[ni++] = b;
        ri[ni++] = b2;
        ri[ni++] = a;
        ri[ni++] = b2;
        ri[ni++] = a2;
      }
    }
  }
  // Caps: a fan from the profile centroid, each boundary edge owning its own triangle so its rim line can be drawn
  // like the stream's ridge lines (the `edge` attribute is the perpendicular distance to that boundary edge, metres).
  const capCentroid: [number, number] = [0, 0];
  for (const [x, y] of prof) {
    capCentroid[0] += x / K;
    capCentroid[1] += y / K;
  }
  for (const [ringIndex, back] of loop ? [] : [
    [0, true],
    [samples.length - 1, false],
  ] as const) {
    const smp = samples[ringIndex];
    const k = smp.scale ?? 1;
    const f = flowOf(along[ringIndex]);
    const td = tipOf(along[ringIndex]);
    for (let e = 0; e < K; e++) {
      const a = prof[e];
      const b = prof[(e + 1) % K];
      const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const boundary = Math.abs((b[0] - a[0]) * (capCentroid[1] - a[1]) - (b[1] - a[1]) * (capCentroid[0] - a[0])) / edgeLen * k;
      const base = nv;
      for (const [q, edge] of [[a, 0], [b, 0], [capCentroid, boundary]] as const) {
        ring(smp, q[0], q[1], rv, nv * 3);
        rf[nv] = f;
        rt[nv] = td;
        ru[nv * 2] = q[0] * k; // caps: the profile plane
        ru[nv * 2 + 1] = q[1] * k;
        re[nv * 2] = edge;
        re[nv * 2 + 1] = edge;
        nv++;
      }
      const cross = (b[0] - a[0]) * (capCentroid[1] - a[1]) - (b[1] - a[1]) * (capCentroid[0] - a[0]);
      const order = cross < 0 ? [0, 1, 2] : [0, 2, 1];
      if (back) {
        ri[ni++] = base + order[0];
        ri[ni++] = base + order[2];
        ri[ni++] = base + order[1];
      } else {
        ri[ni++] = base + order[0];
        ri[ni++] = base + order[1];
        ri[ni++] = base + order[2];
      }
    }
  }
  const render = new THREE.BufferGeometry();
  render.setAttribute('position', new THREE.BufferAttribute(rv, 3));
  render.setAttribute('flow', new THREE.BufferAttribute(rf, 1));
  render.setAttribute('tip', new THREE.BufferAttribute(rt, 1));
  render.setAttribute('uv', new THREE.BufferAttribute(ru, 2));
  render.setAttribute('edge', new THREE.BufferAttribute(re, 2));
  render.setIndex(new THREE.BufferAttribute(ri, 1));
  render.computeVertexNormals();
  // The duplicate seam ring has its own vertices: share normals across the seam so it stays smooth
  const nrm = render.getAttribute('normal') as THREE.BufferAttribute;
  for (const [a, b] of seamPairs) {
    const n = new THREE.Vector3().fromBufferAttribute(nrm, a).add(new THREE.Vector3().fromBufferAttribute(nrm, b)).normalize();
    nrm.setXYZ(a, n.x, n.y, n.z);
    nrm.setXYZ(b, n.x, n.y, n.z);
  }

  const rails = opts.rails ?? true ? railGeometry(samples, prof, sharp, loop) : new THREE.BufferGeometry();
  return { render, rails, vertices: cv, indices: ci, samples };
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
      const w = smp.scale ?? 1;
      for (const [x, y] of sq) {
        p.copy(smp.pos)
          .addScaledVector(smp.right, prof[k][0] * w + x * RAIL_HALF)
          .addScaledVector(smp.up, prof[k][1] * w + y * RAIL_HALF);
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
