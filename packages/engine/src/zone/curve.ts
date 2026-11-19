// Curve ramps: a chain of cubic Bézier segments (Figma-pen style anchors with in/out handles),
// with a cross-section swept along it.
//
// Frames: tangent T along the curve, right R = T × worldUp, up U = R × T, then banked by the
// interpolated `roll`. Profiles are defined in (R, U) with the curve at (0, 0):
//   surf: base on the curve, wedge rising to a ridge (both sides surfable at `angle`)
//   oneSided: one sloped slab; its high edge runs along the curve and it slopes down to `side`
//   flat: top surface on the curve, `thickness` below (paths, skate lanes)

import * as THREE from 'three/webgpu';

export interface CurvePointDef {
  p: [number, number, number];
  in: [number, number, number];
  out: [number, number, number];
  roll: number;
}

export interface CurveRampParams {
  points: CurvePointDef[];
  profile: 'surf' | 'oneSided' | 'flat';
  side: 'left' | 'right';
  halfWidth: number;
  angle: number;
  thickness: number;
  resolution: number;
}

export interface CurveSample {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
}

const v3 = (a: [number, number, number]) => new THREE.Vector3(a[0], a[1], a[2]);

/** Control points of segment i: anchor, out handle, next in handle, next anchor (local space). */
export function segmentControls(points: CurvePointDef[], i: number) {
  const a = points[i],
    b = points[i + 1];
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

/** Split segment i at t (de Casteljau). Returns the new point list; the curve shape is unchanged. */
export function splitSegment(points: CurvePointDef[], i: number, t = 0.5): CurvePointDef[] {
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
  next[i + 1].in = arr(c.clone().sub(p3));
  const mid: CurvePointDef = {
    p: arr(m),
    in: arr(d.clone().sub(m)),
    out: arr(e.clone().sub(m)),
    roll: r3(points[i].roll + (points[i + 1].roll - points[i].roll) * t),
  };
  next.splice(i + 1, 0, mid);
  return next;
}

/** Catmull-Rom style automatic handles for anchor i (smooth through its neighbours). */
export function smoothHandles(points: CurvePointDef[], i: number): CurvePointDef {
  const p = v3(points[i].p);
  const prev = v3(points[Math.max(0, i - 1)].p);
  const next = v3(points[Math.min(points.length - 1, i + 1)].p);
  const dir = next.clone().sub(prev).multiplyScalar(1 / 6);
  if (i === 0 || i === points.length - 1) dir.multiplyScalar(2); // end points only have one neighbour
  const arr = (v: THREE.Vector3) => [r3(v.x), r3(v.y), r3(v.z)] as [number, number, number];
  return { ...points[i], in: arr(dir.clone().negate()), out: arr(dir) };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Sample the whole curve with frames. `resolution` = samples per meter (approx). */
export function sampleCurve(points: CurvePointDef[], resolution: number): CurveSample[] {
  const samples: CurveSample[] = [];
  const worldUp = new THREE.Vector3(0, 1, 0);
  let prevRight = new THREE.Vector3(1, 0, 0);

  for (let i = 0; i < points.length - 1; i++) {
    const c = segmentControls(points, i);
    const approxLen = (c[0].distanceTo(c[1]) + c[1].distanceTo(c[2]) + c[2].distanceTo(c[3]) + c[0].distanceTo(c[3])) / 2;
    const n = Math.max(4, Math.ceil(approxLen * resolution));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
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
      const roll = THREE.MathUtils.degToRad(points[i].roll + (points[i + 1].roll - points[i].roll) * s);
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

/** Cross-section in (right, up) coordinates, ordered so swept quads face outward. */
function profilePoints(p: CurveRampParams): [number, number][] {
  const hw = p.halfWidth;
  if (p.profile === 'flat') {
    return [
      [-hw, 0],
      [hw, 0],
      [hw, -p.thickness],
      [-hw, -p.thickness],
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

/**
 * Build the render geometry (hard edges between profile faces, smooth along the curve) and the
 * collision mesh (welded, CCW outward) in the entity's local space.
 */
export function buildCurveRamp(p: CurveRampParams) {
  const samples = sampleCurve(p.points, p.resolution);
  const prof = profilePoints(p);
  const K = prof.length;
  const ring = (s: CurveSample, [x, y]: [number, number]) =>
    s.pos.clone().addScaledVector(s.right, x).addScaledVector(s.up, y);

  // --- collision: K vertices per ring, quads between rings, fan caps ---
  const cv: number[] = [];
  const ci: number[] = [];
  for (const s of samples) for (const q of prof) cv.push(...ring(s, q).toArray());
  for (let r = 0; r < samples.length - 1; r++) {
    for (let k = 0; k < K; k++) {
      const a = r * K + k,
        b = r * K + ((k + 1) % K);
      const a2 = a + K,
        b2 = b + K;
      ci.push(a, b, b2, a, b2, a2);
    }
  }
  const last = (samples.length - 1) * K;
  for (let k = 1; k < K - 1; k++) {
    ci.push(0, k + 1, k); // start cap faces backwards
    ci.push(last, last + k, last + k + 1); // end cap faces forwards
  }

  // --- render: separate strip per profile face so corners stay sharp ---
  const rv: number[] = [];
  const ri: number[] = [];
  for (let k = 0; k < K; k++) {
    const base = rv.length / 3;
    for (const s of samples) {
      rv.push(...ring(s, prof[k]).toArray(), ...ring(s, prof[(k + 1) % K]).toArray());
    }
    for (let r = 0; r < samples.length - 1; r++) {
      const a = base + r * 2,
        b = a + 1,
        a2 = a + 2,
        b2 = a + 3;
      ri.push(a, b, b2, a, b2, a2);
    }
  }
  for (const [ringIndex, flip] of [
    [0, true],
    [samples.length - 1, false],
  ] as const) {
    const base = rv.length / 3;
    for (const q of prof) rv.push(...ring(samples[ringIndex], q).toArray());
    for (let k = 1; k < K - 1; k++) {
      if (flip) ri.push(base, base + k + 1, base + k);
      else ri.push(base, base + k, base + k + 1);
    }
  }
  const render = new THREE.BufferGeometry();
  render.setAttribute('position', new THREE.Float32BufferAttribute(rv, 3));
  render.setIndex(ri);
  render.computeVertexNormals();

  return { render, vertices: new Float32Array(cv), indices: new Int32Array(ci), samples };
}
