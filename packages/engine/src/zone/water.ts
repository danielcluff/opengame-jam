// Water: flood fill from a source point at the surface height, over a grid of cells.
//
// A cell joins the water when a horizontal ray from a neighbouring water cell reaches its center without
// hitting static geometry (so walls of any thickness stop it), and a ray straight down finds a floor
// (the water's bottom there). No floor below = the water would pour off an edge: the basin leaks. So does
// reaching maxRadius. Only static geometry counts (STATIC_MASK): crates, enemies and the player don't.

import * as THREE from 'three/webgpu';
import type { Physics } from '@game/box3d-wasm';
import { abs, color, float, fract, fwidth, max, min, positionWorld, smoothstep, time, vec2 } from 'three/tsl';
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

export interface WaterFill {
  surface: number;
  /** Source x/z and cell size: cell (i, j) is centered at (ox + i·cell, oz + j·cell). */
  ox: number;
  oz: number;
  cell: number;
  /** "i,j" → floor height. */
  bottoms: Map<string, number>;
  /** Spilled over an edge or hit maxRadius. */
  leaks: boolean;
  /** XZ bounds of the water (for quick rejects). */
  box: THREE.Box3;
}

export function fillWater(physics: Physics, def: WaterDef): WaterFill {
  const [ox, surface, oz] = def.position;
  const cell = def.cell;
  const y = surface - RAY_DROP;
  const maxCells = Math.ceil(def.maxRadius / cell);
  const bottoms = new Map<string, number>();
  const box = new THREE.Box3();
  let leaks = false;

  const floorAt = (x: number, z: number) => {
    const hit = physics.raycast({ x, y, z }, { x: 0, y: -MAX_DEPTH, z: 0 }, STATIC_MASK);
    return hit ? hit.point.y : null;
  };

  const start = floorAt(ox, oz);
  if (start === null) return { surface, ox, oz, cell, bottoms, leaks: true, box };
  bottoms.set('0,0', start);
  const queue: [number, number][] = [[0, 0]];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (queue.length) {
    const [i, j] = queue.shift()!;
    const ax = ox + i * cell,
      az = oz + j * cell;
    for (const [di, dj] of dirs) {
      const ni = i + di,
        nj = j + dj;
      const key = `${ni},${nj}`;
      if (bottoms.has(key)) continue;
      // Blocked by geometry between the two cell centers?
      if (physics.raycast({ x: ax, y, z: az }, { x: di * cell, y: 0, z: dj * cell }, STATIC_MASK)) continue;
      if (Math.hypot(ni, nj) > maxCells || bottoms.size >= MAX_CELLS) {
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
      bottoms.set(key, floor);
      queue.push([ni, nj]);
    }
  }
  for (const key of bottoms.keys()) {
    const [i, j] = key.split(',').map(Number);
    box.expandByPoint(new THREE.Vector3(ox + i * cell, surface, oz + j * cell));
  }
  box.expandByVector(new THREE.Vector3(cell / 2, 0, cell / 2));
  return { surface, ox, oz, cell, bottoms, leaks, box };
}

/** Water surface height if (x, y, z) is in this water's volume (between its floor and its surface + `above`), else null. */
export function waterSurfaceAt(f: WaterFill, x: number, y: number, z: number, above = 0) {
  if (x < f.box.min.x || x > f.box.max.x || z < f.box.min.z || z > f.box.max.z) return null;
  const i = Math.round((x - f.ox) / f.cell),
    j = Math.round((z - f.oz) / f.cell);
  const bottom = f.bottoms.get(`${i},${j}`);
  if (bottom === undefined || y < bottom - 0.25 || y > f.surface + above) return null;
  return f.surface;
}

/** Surface mesh: one quad per cell at the surface height (world space). */
export function waterGeometry(f: WaterFill) {
  const pos: number[] = [];
  const h = f.cell / 2;
  for (const key of f.bottoms.keys()) {
    const [i, j] = key.split(',').map(Number);
    const x = f.ox + i * f.cell,
      z = f.oz + j * f.cell,
      y = f.surface;
    pos.push(x - h, y, z - h, x - h, y, z + h, x + h, y, z + h, x - h, y, z - h, x + h, y, z + h, x + h, y, z - h);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Translucent water: dark tint with slowly drifting glowing ripple lines (TSL). */
export function waterMaterial(tint: number) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const c: N = color(tint);
  // Two drifting line sets at different scales and directions read as a moving surface
  const lines = (scale: number, speed: [number, number]): N => {
    const p: N = vec2(positionWorld.x, positionWorld.z).div(scale).add(vec2(time.mul(speed[0]), time.mul(speed[1])));
    const fw: N = fwidth(p);
    const g: N = abs(fract(p.sub(0.5)).sub(0.5)).div(fw);
    const fade: N = float(1).sub(smoothstep(0.1, 0.3, max(fw.x, fw.y)));
    return float(1).sub(min(min(g.x, g.y), 1)).mul(fade);
  };
  const glow: N = lines(3, [0.12, 0.05]).mul(0.5).add(lines(7.3, [-0.04, 0.09]).mul(0.35));
  m.colorNode = c.mul(float(0.18).add(glow));
  m.opacityNode = float(0.62).add(glow.mul(0.3));
  return m;
}
