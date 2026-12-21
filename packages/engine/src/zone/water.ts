// Water: flood fill from a source point at the surface height, over a grid of cells.
//
// A cell joins the water when a horizontal ray from a neighbouring water cell reaches its center without
// hitting static geometry (so walls of any thickness stop it), and a ray straight down finds a floor
// (the water's bottom there). No floor below = the water would pour off an edge: the basin leaks. So does
// reaching maxRadius. Only static geometry counts (STATIC_MASK): crates, enemies and the player don't.
//
// The grid is dense (a Float32Array of floor heights, NaN = dry) and indexed by integer cell offsets: a
// string-keyed Map + array-shift BFS here allocated tens of thousands of strings/arrays per fill and
// stalled the frame the arena bowl breaks. Everything below stays allocation-light for that reason.

import * as THREE from 'three/webgpu';
import type { Physics } from '@game/box3d-wasm';
import { abs, float, fract, fwidth, max, min, positionWorld, smoothstep, uniform, vec2 } from 'three/tsl';
import { loopTime } from '../render/clock';
import type { Entity } from './schema';

type WaterDef = Extract<Entity, { type: 'water' }>;

/** Collision category of level geometry (Box3D's default). Water only sees this. */
export const STATIC_MASK = 0x1;
/** How deep a floor may be below the surface before the water counts as pouring off an edge (m). */
const MAX_DEPTH = 150;
/** Rays run this far below the surface, so geometry exactly at the surface height still holds water. */
const RAY_DROP = 0.05;
/** Hard cap on cells per water entity (performance). */
const MAX_CELLS = 40000;
/** How far the surface tucks into the geometry that holds it (hides the seam; m). */
const SHORE_OVERLAP = 0.15;
/** Directions per shore cell outline (multiple of 8, so the square's corners are included). */
const SHORE_RAYS = 16;

export interface WaterFill {
  surface: number;
  /** Source x/z and cell size: cell (i, j) is centered at (ox + i·cell, oz + j·cell). */
  ox: number;
  oz: number;
  cell: number;
  /** Grid radius in cells; cell (i, j) lives at (i + radius) + (j + radius) * side. */
  radius: number;
  side: number;
  /** Floor height of each water cell, NaN = dry. */
  heights: Float32Array;
  /**
   * Shore cells (any of the 8 neighbours isn't water): cell index → surface outline as distances from the
   * cell center along SHORE_RAYS evenly spaced directions. Each reaches the cell's own square, or the geometry
   * when that's closer, or past the square up to the geometry when the cell beyond isn't water. So the surface
   * follows curved and diagonal shores instead of stopping in square steps. Other cells are plain squares.
   */
  shore: Map<number, number[]>;
  /** Spilled over an edge or hit maxRadius. */
  leaks: boolean;
  /** XZ bounds of the water (for quick rejects). */
  box: THREE.Box3;
}

/**
 * Stepped flood fill: yields every handful of cells so the runtime can spread the (~15 ms in a full zone) raycast
 * pass over several frames instead of stalling the frame the bowl breaks. `fillWater` runs it to completion.
 */
export function* fillWaterSteps(physics: Physics, def: WaterDef): Generator<void, WaterFill, void> {
  const [ox, surface, oz] = def.position;
  const cell = def.cell;
  const y = surface - RAY_DROP;
  const radius = Math.max(1, Math.ceil(def.maxRadius / cell));
  const side = radius * 2 + 1;
  const heights = new Float32Array(side * side);
  heights.fill(NaN);
  const shore = new Map<number, number[]>();
  const box = new THREE.Box3();
  let leaks = false;

  const floorAt = (x: number, z: number) => {
    const hit = physics.raycast({ x, y, z }, { x: 0, y: -MAX_DEPTH, z: 0 }, STATIC_MASK);
    return hit ? hit.point.y : null;
  };

  const start = floorAt(ox, oz);
  const fill = (): WaterFill => ({ surface, ox, oz, cell, radius, side, heights, shore, leaks, box });
  if (start === null) {
    leaks = true;
    return fill();
  }
  const half = cell / 2;
  const startIdx = radius + radius * side; // cell (0, 0)
  heights[startIdx] = start;
  // Int32Array queue + head cursor instead of an array-shifted tuple queue (no per-cell allocations)
  // At most MAX_CELLS cells ever join, so a tiny cell size can't blow up the queue allocation.
  const queue = new Int32Array(Math.min(side * side, MAX_CELLS));
  let head = 0,
    tail = 0,
    count = 1;
  queue[tail++] = startIdx;
  // +x, -x, +z, -z
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  let processed = 0;
  while (head < tail) {
    const idx = queue[head++];
    const i = (idx % side) - radius;
    const j = Math.floor(idx / side) - radius;
    const ax = ox + i * cell,
      az = oz + j * cell;
    for (let d = 0; d < 4; d++) {
      const di = dirs[d][0],
        dj = dirs[d][1];
      const ni = i + di,
        nj = j + dj;
      if (ni < -radius || ni > radius || nj < -radius || nj > radius) continue;
      const nidx = ni + radius + (nj + radius) * side;
      if (!Number.isNaN(heights[nidx])) continue;
      // Blocked by geometry between the two cell centers?
      if (physics.raycast({ x: ax, y, z: az }, { x: di * cell, y: 0, z: dj * cell }, STATIC_MASK)) continue;
      if (Math.hypot(ni, nj) > radius || count >= MAX_CELLS) {
        leaks = true;
        continue;
      }
      const bx = ox + ni * cell,
        bz = oz + nj * cell;
      const floor = floorAt(bx, bz);
      if (floor === null) {
        leaks = true;
        continue;
      }
      heights[nidx] = floor;
      count++;
      queue[tail++] = nidx;
    }
    if ((++processed & 31) === 0) yield;
  }
  // Shore outlines
  const isWater = (i: number, j: number) => {
    if (i < -radius || i > radius || j < -radius || j > radius) return false;
    return !Number.isNaN(heights[i + radius + (j + radius) * side]);
  };
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  let shoreCells = 0;
  for (let idx = 0; idx < heights.length; idx++) {
    if (Number.isNaN(heights[idx])) continue;
    const i = (idx % side) - radius;
    const j = Math.floor(idx / side) - radius;
    const cx = ox + i * cell,
      cz = oz + j * cell;
    if (cx < minX) minX = cx;
    if (cx > maxX) maxX = cx;
    if (cz < minZ) minZ = cz;
    if (cz > maxZ) maxZ = cz;
    let edge = false;
    for (let di = -1; di <= 1 && !edge; di++) for (let dj = -1; dj <= 1 && !edge; dj++) if (!isWater(i + di, j + dj)) edge = true;
    if (!edge) continue;
    const dists = new Array<number>(SHORE_RAYS);
    for (let k = 0; k < SHORE_RAYS; k++) {
      const a = (k / SHORE_RAYS) * Math.PI * 2;
      const dx = Math.cos(a),
        dz = Math.sin(a);
      const sq = half / Math.max(Math.abs(dx), Math.abs(dz)); // to the cell's square edge
      const reachMax = cell * 1.5;
      const hit = physics.raycast({ x: cx, y, z: cz }, { x: dx * reachMax, y: 0, z: dz * reachMax }, STATIC_MASK);
      const hd = hit ? hit.fraction * reachMax : Infinity;
      // The cell just past the square edge in this direction: water there means it draws that part itself
      const beyondWater = isWater(Math.round((cx + dx * (sq + 0.01) - ox) / cell), Math.round((cz + dz * (sq + 0.01) - oz) / cell));
      let d = sq;
      if (hd < sq) d = Math.min(hd + SHORE_OVERLAP, beyondWater ? sq : hd + SHORE_OVERLAP);
      else if (!beyondWater) d = Number.isFinite(hd) ? hd + SHORE_OVERLAP : sq;
      dists[k] = d;
    }
    shore.set(idx, dists);
    if ((++shoreCells & 15) === 0) yield;
  }
  if (Number.isFinite(minX)) box.set(new THREE.Vector3(minX - cell * 1.5, surface, minZ - cell * 1.5), new THREE.Vector3(maxX + cell * 1.5, surface, maxZ + cell * 1.5));
  return fill();
}

/** Complete flood fill (convenience wrapper around the stepped `fillWaterSteps`). */
export function fillWater(physics: Physics, def: WaterDef): WaterFill {
  const job = fillWaterSteps(physics, def);
  for (;;) {
    const r = job.next();
    if (r.done) return r.value;
  }
}

/** Water surface height at (x, z) if that column has water in this fill (ignores y), else null. */
export function waterTopAt(f: WaterFill, x: number, z: number) {
  if (x < f.box.min.x || x > f.box.max.x || z < f.box.min.z || z > f.box.max.z) return null;
  const i = Math.round((x - f.ox) / f.cell),
    j = Math.round((z - f.oz) / f.cell);
  if (i < -f.radius || i > f.radius || j < -f.radius || j > f.radius) return null;
  if (Number.isNaN(f.heights[i + f.radius + (j + f.radius) * f.side])) return null;
  return f.surface;
}

/** Water surface height if (x, y, z) is in this water's volume (between its floor and its surface + `above`), else null. */
export function waterSurfaceAt(f: WaterFill, x: number, y: number, z: number, above = 0) {
  if (x < f.box.min.x || x > f.box.max.x || z < f.box.min.z || z > f.box.max.z) return null;
  const i = Math.round((x - f.ox) / f.cell),
    j = Math.round((z - f.oz) / f.cell);
  if (i < -f.radius || i > f.radius || j < -f.radius || j > f.radius) return null;
  const bottom = f.heights[i + f.radius + (j + f.radius) * f.side];
  if (Number.isNaN(bottom) || y < bottom - 0.25 || y > f.surface + above) return null;
  return f.surface;
}

/** Surface mesh: one quad per cell at the surface height (world space). Unlit, so positions only. */
export function waterGeometry(f: WaterFill) {
  const h = f.cell / 2;
  const y = f.surface;
  let vertices = 0;
  for (let idx = 0; idx < f.heights.length; idx++) {
    if (Number.isNaN(f.heights[idx])) continue;
    const dists = f.shore.get(idx);
    vertices += dists ? dists.length * 3 : 6;
  }
  const pos = new Float32Array(vertices * 3);
  let o = 0;
  const push = (x: number, py: number, z: number) => {
    pos[o++] = x;
    pos[o++] = py;
    pos[o++] = z;
  };
  for (let idx = 0; idx < f.heights.length; idx++) {
    if (Number.isNaN(f.heights[idx])) continue;
    const i = (idx % f.side) - f.radius;
    const j = Math.floor(idx / f.side) - f.radius;
    const x = f.ox + i * f.cell,
      z = f.oz + j * f.cell;
    const dists = f.shore.get(idx);
    if (!dists) {
      push(x - h, y, z - h); push(x - h, y, z + h); push(x + h, y, z + h);
      push(x - h, y, z - h); push(x + h, y, z + h); push(x + h, y, z - h);
      continue;
    }
    // Shore cell: a fan from the center through the outline points
    const n = dists.length;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2,
        a1 = ((k + 1) / n) * Math.PI * 2;
      const d0 = dists[k],
        d1 = dists[(k + 1) % n];
      push(x, y, z);
      push(x + Math.cos(a1) * d1, y, z + Math.sin(a1) * d1);
      push(x + Math.cos(a0) * d0, y, z + Math.sin(a0) * d0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return geo;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

// Both ripple sets (speeds 0.12/0.05 and -0.04/0.09 cells/s) complete whole cells over 100 s.
const waveClock = loopTime(100);

let sharedWater: THREE.MeshBasicNodeMaterial | null = null;

/** The one water material: color per mesh from `userData.tint` (setTint), so new water builds no new material. */
export function sharedWaterMaterial() {
  return (sharedWater ??= waterMaterial(null));
}

/** Translucent water: dark tint with slowly drifting glowing ripple lines (TSL). `null` tint = per-object (userData.tint). */
export function waterMaterial(tint: number | null) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const c: N =
    tint === null
      ? (uniform(new THREE.Color(1, 1, 1)) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.tint as THREE.Color | undefined) ?? new THREE.Color(1, 1, 1))
      : uniform(new THREE.Color(tint));
  // Two drifting line sets at different scales and directions read as a moving surface
  const lines = (scale: number, speed: [number, number]): N => {
    const p: N = vec2(positionWorld.x, positionWorld.z).div(scale).add(vec2(waveClock.mul(speed[0]), waveClock.mul(speed[1])));
    const fw: N = max(fwidth(p), vec2(1e-5));
    const g: N = abs(fract(p.sub(0.5)).sub(0.5)).div(fw);
    const fade: N = float(1).sub(smoothstep(0.1, 0.3, max(fw.x, fw.y)));
    return float(1).sub(min(min(g.x, g.y), 1)).mul(fade);
  };
  const glow: N = lines(3, [0.12, 0.05]).mul(0.5).add(lines(7.3, [-0.04, 0.09]).mul(0.35));
  m.colorNode = c.mul(float(0.18).add(glow));
  m.opacityNode = float(0.62).add(glow.mul(0.3));
  return m;
}
