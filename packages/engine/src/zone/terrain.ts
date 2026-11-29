// Synthwave terrain (see TerrainEntity): a low-poly heightfield over a long strip, local X across, local Z along.
//
//   height  = valley floor (gentle rise toward the sides, low noise, optional terraces)
//           + mountains (a field of cone peaks, scaled up away from the valley) + ridge detail
//   chasm   = signed distance (> 0 = ground): a wandering main chasm along Z, plus an optional cross chasm along X
//             at `crossAt` of the length, both with noisy (jagged) edges
//
// Each grid quad is split into two triangles and each triangle is clipped against the chasm (marching-triangles
// style), so the cut follows the noise smoothly instead of the grid. Along the cut, vertical walls drop to the chasm
// floor. The lines are drawn on purpose instead of from EdgesGeometry: every grid edge (the flat valley reads as a
// warped grid), quad diagonals only where the surface bends (mountain facets), and the walls' rims, bottoms and
// vertical seams.

import * as THREE from 'three/webgpu';

export interface TerrainParams {
  width: number;
  length: number;
  cell: number;
  seed: number;
  jitter: number;
  valleyWidth: number;
  valleyRise: number;
  floorNoise: number;
  floorScale: number;
  terrace: number;
  terraceSlope: number;
  mountainHeight: number;
  mountainRamp: number;
  peakSpacing: number;
  mountainDetail: number;
  chasmWidth: number;
  chasmWidthVar: number;
  chasmWander: number;
  chasmWanderScale: number;
  jag: number;
  jagScale: number;
  cross: boolean;
  crossAt: number;
  crossWidth: number;
  crossWander: number;
  crossErosion: number;
  erosionNoise: number;
  scale: number;
  chasmDepth: number;
  chasmFloor: boolean;
  diagonalAngle: number;
}

// ---------------------------------------------------------------------------------------------
// Seeded noise

function hash(i: number, j: number, seed: number) {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** 2D gradient noise, about -1..1. */
function noise(x: number, z: number, seed: number) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const g = (i: number, j: number, dx: number, dz: number) => {
    const a = hash(ix + i, iz + j, seed) * Math.PI * 2;
    return Math.cos(a) * dx + Math.sin(a) * dz;
  };
  const u = fade(fx);
  const v = fade(fz);
  const a = g(0, 0, fx, fz) + (g(1, 0, fx - 1, fz) - g(0, 0, fx, fz)) * u;
  const b = g(0, 1, fx, fz - 1) + (g(1, 1, fx - 1, fz - 1) - g(0, 1, fx, fz - 1)) * u;
  return (a + (b - a) * v) * 1.414;
}

function fbm(x: number, z: number, seed: number, octaves = 3) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += noise(x, z, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    x *= 2.03;
    z *= 2.03;
  }
  return sum / norm;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------------------------
// Fields

export function terrainFields(p: TerrainParams) {
  const s = p.seed * 7919;
  const hw = p.valleyWidth / 2;
  const mask = (x: number) => smoothstep(hw, hw + Math.max(p.mountainRamp, 0.01), Math.abs(x));
  const crossZ = (p.crossAt - 0.5) * p.length;

  /** Steps: flat treads, the last `terraceSlope` of each step is the riser. */
  const terrace = (h: number) => {
    if (p.terrace <= 0) return h;
    const k = h / p.terrace;
    const f = k - Math.floor(k);
    const blend = Math.min(Math.max(p.terraceSlope, 0.01), 1);
    return (Math.floor(k) + smoothstep(1 - blend, 1, f)) * p.terrace;
  };

  /** Tallest cone among the peaks around (x, z): pyramids once the grid facets them. */
  const peaks = (x: number, z: number) => {
    const sp = p.peakSpacing;
    const ci = Math.floor(x / sp);
    const cj = Math.floor(z / sp);
    let best = 0;
    for (let i = ci - 2; i <= ci + 2; i++)
      for (let j = cj - 2; j <= cj + 2; j++) {
        const px = (i + hash(i, j, s + 1)) * sp;
        const pz = (j + hash(i, j, s + 2)) * sp;
        const m = mask(px);
        if (m <= 0) continue;
        const r = sp * (0.8 + 0.7 * hash(i, j, s + 3));
        const d = Math.hypot(x - px, z - pz);
        if (d >= r) continue;
        const h = p.mountainHeight * (0.45 + 0.55 * hash(i, j, s + 4)) * m * m * (1 - d / r);
        if (h > best) best = h;
      }
    return best;
  };

  const ws = Math.max(p.chasmWanderScale, 1);
  /** Distance from the cross chasm's edge (before the jagged edge noise); > 0 outside it. */
  const crossDist = (x: number, z: number) => {
    const cz = crossZ + p.crossWander * fbm(x / ws, 7.5, s + 50, 2);
    const ch = (p.crossWidth / 2) * (1 + p.chasmWidthVar * fbm(x / (ws * 0.4), 9.5, s + 60, 2));
    return Math.abs(z - cz) - ch;
  };

  /**
   * Erosion along the cross chasm: the mountains wear down toward its edge over `crossErosion` m (a noisy
   * distance, so some spurs reach further than others), leaving a low bank instead of a sheer mountain-high cliff.
   */
  const erosion = (x: number, z: number) => {
    if (!p.cross || p.crossErosion <= 0) return 1;
    const reach = p.crossErosion * (1 + p.erosionNoise * fbm(x / (p.crossErosion * 0.7), z / (p.crossErosion * 0.7), s + 80, 3));
    const t = smoothstep(0, Math.max(reach, 1), crossDist(x, z));
    return 0.08 + 0.92 * t * t;
  };

  const height = (x: number, z: number) => {
    const ax = Math.abs(x);
    let valley = p.valleyRise * smoothstep(0, Math.max(hw, 0.01), ax) ** 2;
    valley += p.floorNoise * fbm(x / p.floorScale, z / p.floorScale, s + 10);
    valley = terrace(valley);
    const m = mask(x);
    const detail = m * p.mountainDetail * fbm(x / 25, z / 25, s + 20, 2);
    return valley + (peaks(x, z) + m * p.mountainHeight * 0.15 + detail) * erosion(x, z);
  };

  /** > 0 on the ground, < 0 in a chasm (roughly meters from the edge). */
  const chasm = (x: number, z: number) => {
    const cx = p.chasmWander * fbm(z / ws, 0.5, s + 30, 2);
    const half = (p.chasmWidth / 2) * (1 + p.chasmWidthVar * fbm(z / (ws * 0.4), 3.5, s + 40, 2));
    let d = Math.abs(x - cx) - half;
    if (p.cross) d = Math.min(d, crossDist(x, z));
    return d + p.jag * fbm(x / p.jagScale, z / p.jagScale, s + 70, 2);
  };

  return { height, chasm };
}

// ---------------------------------------------------------------------------------------------
// Mesh

interface Pt {
  x: number;
  z: number;
  h: number;
  s: number;
}

const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({
  x: a.x + (b.x - a.x) * t,
  z: a.z + (b.z - a.z) * t,
  h: a.h + (b.h - a.h) * t,
  s: 0,
});

/** Clip a polygon to sign·s ≥ 0. Returns the kept polygon and the cut points (0 or 2 for a triangle). */
function clip(poly: Pt[], sign: 1 | -1) {
  const out: Pt[] = [];
  const cuts: Pt[] = [];
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % poly.length];
    const sa = sign * a.s;
    const sb = sign * b.s;
    if (sa >= 0) out.push(a);
    if (sa >= 0 !== sb >= 0) {
      const c = lerpPt(a, b, sa / (sa - sb));
      out.push(c);
      cuts.push(c);
    }
  }
  return { out, cuts };
}

export function buildTerrain(p: TerrainParams) {
  const { height, chasm } = terrainFields(p);
  const N = Math.max(1, Math.round(p.width / p.cell));
  const M = Math.max(1, Math.round(p.length / p.cell));
  const dx = p.width / N;
  const dz = p.length / M;
  const floorY = -p.chasmDepth;
  const s = p.seed * 7919;

  // Grid vertices, jittered (border vertices stay on the border)
  const grid: Pt[] = [];
  const at = (i: number, j: number) => grid[j * (N + 1) + i];
  for (let j = 0; j <= M; j++)
    for (let i = 0; i <= N; i++) {
      let x = -p.width / 2 + i * dx;
      let z = -p.length / 2 + j * dz;
      if (i > 0 && i < N) x += (hash(i, j, s + 90) - 0.5) * p.jitter * dx;
      if (j > 0 && j < M) z += (hash(i, j, s + 91) - 0.5) * p.jitter * dz;
      grid.push({ x, z, h: height(x, z), s: chasm(x, z) });
    }

  const pos: number[] = [];
  const lines: number[] = [];
  const v3 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const tmp = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

  /** One triangle, wound so its normal points along `want`. */
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, want: THREE.Vector3) => {
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    v3.crossVectors(e1, e2);
    if (v3.lengthSq() < 1e-8) return;
    if (v3.dot(want) < 0) [b, c] = [c, b];
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  const UP = new THREE.Vector3(0, 1, 0);
  const fan = (poly: Pt[], y?: number) => {
    for (let k = 1; k + 1 < poly.length; k++)
      tri(
        tmp[0].set(poly[0].x, y ?? poly[0].h, poly[0].z),
        tmp[1].set(poly[k].x, y ?? poly[k].h, poly[k].z),
        tmp[2].set(poly[k + 1].x, y ?? poly[k + 1].h, poly[k + 1].z),
        UP,
      );
  };
  const line = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => lines.push(ax, ay, az, bx, by, bz);

  // Wall seams (vertical lines): at most one per ~0.75 cell, so walls read as panels instead of a solid hatch
  const seamGap = Math.min(dx, dz) * 0.75;
  const seams = new Map<string, [number, number][]>();
  const seam = (x: number, z: number, top: number) => {
    const ci = Math.floor(x / seamGap);
    const cj = Math.floor(z / seamGap);
    for (let i = ci - 1; i <= ci + 1; i++)
      for (let j = cj - 1; j <= cj + 1; j++)
        for (const [sx, sz] of seams.get(`${i},${j}`) ?? []) if (Math.hypot(sx - x, sz - z) < seamGap) return;
    const key = `${ci},${cj}`;
    const list = seams.get(key) ?? [];
    list.push([x, z]);
    seams.set(key, list);
    line(x, top, z, x, floorY, z);
  };
  const out = new THREE.Vector3();
  /** Vertical wall under the segment a→b (top heights) down to the floor, facing `toward` (xz). */
  const wall = (a: Pt, b: Pt, tx: number, tz: number) => {
    const A = new THREE.Vector3(a.x, a.h, a.z);
    const B = new THREE.Vector3(b.x, b.h, b.z);
    const Ab = new THREE.Vector3(a.x, floorY, a.z);
    const Bb = new THREE.Vector3(b.x, floorY, b.z);
    out.set(tx, 0, tz);
    tri(A, B, Bb, out);
    tri(A, Bb, Ab, out);
    line(a.x, floorY, a.z, b.x, floorY, b.z);
    seam(a.x, a.z, a.h);
    seam(b.x, b.z, b.h);
  };

  /** Grid / diagonal edge line on the ground (clipped to s ≥ 0) and on the chasm floor (s < 0). */
  const edge = (a: Pt, b: Pt, ground = true, floor = true) => {
    if (a.s >= 0 && b.s >= 0) {
      if (ground) line(a.x, a.h, a.z, b.x, b.h, b.z);
      return;
    }
    if (a.s < 0 && b.s < 0) {
      if (floor && p.chasmFloor) line(a.x, floorY, a.z, b.x, floorY, b.z);
      return;
    }
    const c = lerpPt(a, b, a.s / (a.s - b.s));
    const [g, f] = a.s >= 0 ? [a, b] : [b, a];
    if (ground) line(g.x, g.h, g.z, c.x, c.h, c.z);
    if (floor && p.chasmFloor) line(f.x, floorY, f.z, c.x, floorY, c.z);
  };

  const n1 = new THREE.Vector3();
  const n2 = new THREE.Vector3();
  const normal = (a: Pt, b: Pt, c: Pt, o: THREE.Vector3) => {
    e1.set(b.x - a.x, b.h - a.h, b.z - a.z);
    e2.set(c.x - a.x, c.h - a.h, c.z - a.z);
    o.crossVectors(e1, e2).normalize();
    if (o.y < 0) o.negate();
    return o;
  };
  const diagCos = Math.cos(THREE.MathUtils.degToRad(p.diagonalAngle));

  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++) {
      const a = at(i, j);
      const b = at(i + 1, j);
      const c = at(i + 1, j + 1);
      const d = at(i, j + 1);
      // Diagonal with the closer heights (follows ridges and valleys better)
      const [t1, t2, diag] =
        Math.abs(a.h - c.h) <= Math.abs(b.h - d.h)
          ? [[a, b, c], [a, c, d], [a, c]]
          : [[a, b, d], [b, c, d], [b, d]];
      for (const t of [t1, t2]) {
        const top = clip(t, 1);
        fan(top.out);
        if (p.chasmFloor) fan(clip(t, -1).out, floorY);
        if (top.cuts.length === 2) {
          const [c0, c1] = top.cuts;
          line(c0.x, c0.h, c0.z, c1.x, c1.h, c1.z);
          // Face the wall toward the chasm side of the triangle
          const neg = t.filter((q) => q.s < 0);
          const mx = neg.reduce((acc, q) => acc + q.x, 0) / neg.length - (c0.x + c1.x) / 2;
          const mz = neg.reduce((acc, q) => acc + q.z, 0) / neg.length - (c0.z + c1.z) / 2;
          wall(c0, c1, mx, mz);
        }
      }
      // Lines: bottom and left grid edges of every cell, top / right on the last row / column
      edge(a, b);
      edge(a, d);
      if (j === M - 1) edge(d, c);
      if (i === N - 1) edge(b, c);
      if (normal(t1[0], t1[1], t1[2], n1).dot(normal(t2[0], t2[1], t2[2], n2)) < diagCos) edge(diag[0], diag[1], true, false);
    }

  // Skirts: walls around the outside, down to the chasm floor level
  const skirt = (a: Pt, b: Pt, ox: number, oz: number) => {
    if (a.s < 0 && b.s < 0) return;
    if (a.s >= 0 && b.s >= 0) return wall(a, b, ox, oz);
    const c = lerpPt(a, b, a.s / (a.s - b.s));
    wall(a.s >= 0 ? a : b, c, ox, oz);
  };
  for (let i = 0; i < N; i++) {
    skirt(at(i, 0), at(i + 1, 0), 0, -1);
    skirt(at(i, M), at(i + 1, M), 0, 1);
  }
  for (let j = 0; j < M; j++) {
    skirt(at(0, j), at(0, j + 1), -1, 0);
    skirt(at(N, j), at(N, j + 1), 1, 0);
  }

  if (p.scale !== 1) {
    for (let k = 0; k < pos.length; k++) pos[k] *= p.scale;
    for (let k = 0; k < lines.length; k++) lines[k] *= p.scale;
  }
  const vertices = new Float32Array(pos);
  const render = new THREE.BufferGeometry();
  render.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  render.computeVertexNormals();
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  const indices = new Int32Array(vertices.length / 3);
  for (let k = 0; k < indices.length; k++) indices[k] = k;
  return { render, lines: lineGeo, vertices, indices };
}
