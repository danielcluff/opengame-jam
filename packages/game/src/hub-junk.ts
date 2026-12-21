// Hub junk cubes: static purple cube piles blocking the three gateway entries, plus the 66 loose cubes scattered
// around the hub (baked settled transforms in hub-scatter-data.ts).
//
// Each pile is one static geometry group (one mesh per style/colour, merged cube boxes) with one static compound
// collider body. The Garbage Collection pile is a combat target: one Packet Burst rocket blown against it
// (`weapon === 'packetBurst'`) fires `onGcPileShot`, clears the gateway and lets the waiting wave march out.
//
// The loose scatter and all three piles live under the hub ZoneRuntime root (so they follow zone visibility / portal
// views) and are rebuilt only when the hub zone instance or their flags change. The scatter is cleared once the
// Garbage Collection arena is finished (`garbage-collector-arena:done`).

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import {
  edgeLines, hologramDepthCopy, setGlow, setTint, sharedHoloCubeSurface, sharedPanelCubeSurface, type World, type ZoneRuntime,
} from '@game/engine';
import type { Flags } from './flags';
import { HUB_SCATTER } from './hub-scatter-data';
import type { Combat, TargetProvider } from './combat/combat';

export type JunkStyle = 'panels' | 'hologram';

export interface CubeSpec {
  style: JunkStyle;
  color: number;
  /** Full box size [x, y, z]. */
  size: [number, number, number];
  /** World-space centre. */
  pos: [number, number, number];
  /** World-space orientation quaternion [x, y, z, w]. */
  quat: [number, number, number, number];
}

export const JUNK_PURPLES = [0x8c00ff, 0x9b2cff, 0x7a3cff] as const;

/** Flag set when the Garbage Collection gateway pile has been blown open by a rocket (saved). */
export const HUB_GC_BREACHED_FLAG = 'hub-gc-breached';
/** Combat target id of the Garbage Collection pile while it is standing and armed. */
export const HUB_GC_PILE_TARGET = '@hub-junk-gc';
/** When this flag is set, the loose scatter cubes are cleared from the hub (the garbage collection area is done). */
export const HUB_SCATTER_CLEAR_FLAG = 'garbage-collector-arena:done';

export interface GatewayPileDef {
  id: 'gc' | 'fw' | 'ac';
  name: string;
  /** Footprint centre on the upper floor (x, z). */
  center: [number, number];
  /** Upper floor height. */
  floorY: number;
  /** Unit lateral axis (across the gateway). */
  right: [number, number];
  /** Unit depth axis (pointing from the gateway into the arena). */
  depth: [number, number];
  width: number;
  height: number;
  depthSize: number;
  seed: number;
  /** Extra small rubble cubes at the foot of the pile. */
  rubble: number;
}

export const GATEWAY_PILES: Record<GatewayPileDef['id'], GatewayPileDef> = {
  gc: {
    id: 'gc',
    name: 'Garbage Collection gate junk pile',
    center: [500, 8.2],
    floorY: 2,
    right: [1, 0],
    depth: [0, 1],
    // Wide anthill footprint: the base spreads well beyond the doorway and tapers up to a narrow, uneven top.
    width: 18,
    height: 8,
    depthSize: 7,
    seed: 0x6a1c9e,
    rubble: 9,
  },
  fw: {
    id: 'fw',
    name: 'Firewall gate junk pile',
    // Inner doorway mouth is [577.25, 143.7], inward normal [-0.866, -0.5]; the heap spills 1.5 m out into the hub.
    center: [575.951, 142.95],
    floorY: 2,
    right: [-0.5, 0.8660254],
    depth: [-0.8660254, -0.5],
    width: 16,
    height: 8,
    depthSize: 6.5,
    seed: 0x3f95b2,
    rubble: 8,
  },
  ac: {
    id: 'ac',
    name: 'Access Control gate junk pile',
    // Mirror on the NW cut corner: mouth [422.75, 143.7], inward normal [0.866, -0.5].
    center: [424.049, 142.95],
    floorY: 2,
    right: [0.5, 0.8660254],
    depth: [0.8660254, -0.5],
    width: 16,
    height: 8,
    depthSize: 6.5,
    seed: 0x51b7d4,
    rubble: 8,
  },
};

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


const tmpQ = new THREE.Quaternion();
const tmpO = new THREE.Vector3();
const tmpD = new THREE.Vector3();
const AXES = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, 0, 1),
];

/** Uniform random orientation quaternion (tumbled blocks, no tidy rows). */
export function randomQuat(rng: () => number): [number, number, number, number] {
  let x = 0, y = 0, z = 0, w = 0;
  do {
    x = rng() * 2 - 1;
    y = rng() * 2 - 1;
    z = rng() * 2 - 1;
    w = rng() * 2 - 1;
  } while (x * x + y * y + z * z + w * w < 0.05);
  const l = Math.hypot(x, y, z, w);
  return [x / l, y / l, z / l, w / l];
}

/** Half-height of a cube along world Y after applying its orientation. */
export function halfHeightY(size: number, q: [number, number, number, number]): number {
  tmpQ.set(q[0], q[1], q[2], q[3]);
  const h = size / 2;
  let ext = 0;
  for (const a of AXES) {
    tmpO.copy(a).applyQuaternion(tmpQ);
    ext += Math.abs(tmpO.y) * h;
  }
  return ext;
}

/**
 * Deterministic gateway junk heap: a loose, uneven mound of varied purple cubes dumped in front of the opening
 * (random orientations, sizes and overlap, plus rubble spilled across the floor), then a coverage pass adds cubes
 * anywhere the portal opening would still show through along the approach axis.
 */
export function pileCubes(def: GatewayPileDef): CubeSpec[] {
  const rng = mulberry32(def.seed);
  const [rx, rz] = def.right;
  const [dx, dz] = def.depth;
  const baseX = def.center[0];
  const baseZ = def.center[1];
  const palette = JUNK_PURPLES;
  const cubes: CubeSpec[] = [];

  const addCube = (u: number, v: number, w: number, size: number, q = randomQuat(rng)) => {
    const ext = halfHeightY(size, q);
    const y = Math.max(def.floorY + ext * 0.93, def.floorY + v);
    cubes.push({
      style: rng() < 0.62 ? 'panels' : 'hologram',
      color: palette[Math.floor(rng() * palette.length)],
      size: [size, size, size],
      pos: [baseX + rx * u + dx * w, y, baseZ + rz * u + dz * w],
      quat: q,
    });
  };
  const sizeFor = (roll: number) => {
    if (roll < 0.3) return 0.65 + rng() * 0.8;
    if (roll < 0.68) return 1.35 + rng() * 0.8;
    return 2.1 + rng() * 1.0;
  };

  // Anthill / pyramid heap: every higher block belongs to a smaller footprint, so the base spreads out wide while
  // the top narrows down to a small uneven crown. More blocks sit low because the lower rings have more volume.
  const Rx = def.width / 2;
  const Rz = def.depthSize / 2;
  const TOP_FRACTION = 0.22;
  const envelope = (t: number) => TOP_FRACTION + (1 - TOP_FRACTION) * Math.pow(Math.max(0, 1 - t), 0.9);
  const core = 46;
  for (let i = 0; i < core; i++) {
    const size = sizeFor(rng());
    const t = 1 - Math.sqrt(rng()); // 0 = base, 1 = crown; dense low, sparse high
    const e = envelope(t);
    // Slightly biased toward the middle of each ring, with full spread on the lower rings.
    const spreadU = Math.sqrt(rng()) * 0.96;
    const spreadW = Math.sqrt(rng()) * 0.92;
    const u = (rng() < 0.5 ? -1 : 1) * spreadU * Rx * e;
    const w = (rng() < 0.5 ? -1 : 1) * spreadW * Rz * e;
    const v = t * def.height + (rng() - 0.5) * 0.35;
    addCube(u, Math.max(0, v), w, size);
  }

  // Spilled rubble across the floor around the full wide base of the heap.
  const rubble = def.rubble + 8;
  for (let i = 0; i < rubble; i++) {
    const size = 0.6 + rng() * 1.35;
    const angle = rng() * Math.PI * 2;
    const r = 0.72 + rng() * 0.34;
    const u = Math.cos(angle) * Rx * r;
    const w = Math.sin(angle) * Rz * r;
    addCube(u, 0, w, size);
  }

  // Coverage pass: the opening (local lateral +-4.4 m, up to 5.8 m above the upper floor) must be completely hidden
  // along the approach axis. Add extra loose blocks wherever a see-through gap remains.
  const blocked = (u: number, height: number) => {
    const ox = baseX + rx * u;
    const oz = baseZ + rz * u;
    const oy = def.floorY + height;
    for (const c of cubes) {
      tmpQ.set(c.quat[0], c.quat[1], c.quat[2], c.quat[3]).invert();
      tmpO.set(ox - c.pos[0], oy - c.pos[1], oz - c.pos[2]).applyQuaternion(tmpQ);
      tmpD.set(dx, 0, dz).applyQuaternion(tmpQ);
      let tmin = -1e9, tmax = 1e9;
      let hit = true;
      for (let axis = 0; axis < 3 && hit; axis++) {
        const o = axis === 0 ? tmpO.x : axis === 1 ? tmpO.y : tmpO.z;
        const d = axis === 0 ? tmpD.x : axis === 1 ? tmpD.y : tmpD.z;
        const h = c.size[axis] / 2;
        if (Math.abs(d) < 1e-7) {
          if (Math.abs(o) > h) hit = false;
        } else {
          let a = (-h - o) / d;
          let b = (h - o) / d;
          if (a > b) [a, b] = [b, a];
          if (a > tmin) tmin = a;
          if (b < tmax) tmax = b;
          if (tmin > tmax) hit = false;
        }
      }
      if (hit) return true;
    }
    return false;
  };
  const grid: [number, number][] = [];
  for (let h = 0.2; h <= 5.8; h += 0.4) for (let u = -4.4; u <= 4.4; u += 0.4) grid.push([u, h]);
  let guard = 0;
  for (const [u, h] of grid) {
    if (blocked(u, h)) continue;
    const size = 2.0 + rng() * 1.1;
    addCube(u + (rng() - 0.5) * 0.35, h + (rng() - 0.5) * 0.3, (rng() - 0.5) * def.depthSize * 0.55, size);
    if (++guard > 26) break;
  }
  return cubes;
}

export interface BuiltCubes {
  group: THREE.Group;
  body: number;
  /** Physics shape handles of the compound body (maps a hit back to the pile target). */
  shapes: number[];
  /** World-space bounds of all cubes (target distance for splash hits). */
  bounds: THREE.Box3;
  meshes: THREE.Mesh[];
  geometries: THREE.BufferGeometry[];
  edgeLines: ReturnType<typeof edgeLines>[];
  cubes: CubeSpec[];
}

const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpCorner = new THREE.Vector3();

// Canonical unit-box vertex layout, reused to bake merged cube geometry straight into typed arrays (no
// per-cube BoxGeometry, no mergeGeometries pass: the arena heap is ~250 cubes and builds in one frame).
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const REF_POS = UNIT_BOX.getAttribute('position').array as Float32Array;
const REF_NRM = UNIT_BOX.getAttribute('normal').array as Float32Array;
const REF_UV = UNIT_BOX.getAttribute('uv').array as Float32Array;
const REF_IDX = UNIT_BOX.getIndex()!.array as Uint16Array;
const REF_VERTS = REF_POS.length / 3;
const REF_TRIS = REF_IDX.length;

/**
 * Stepped builder: callers that may run mid-game (the arena heap loaded as a neighbour zone) drain it a few
 * milliseconds per frame via `update`. Physics shapes, each bucket's merged buffer and its edge lines yield
 * separately so one frame never pays the full ~10 ms build.
 */
export function* buildCubesSteps(
  cubes: CubeSpec[],
  physics: Physics,
  parent: THREE.Object3D,
  name: string,
): Generator<void, BuiltCubes, void> {
  const body = physics.createBody(BodyType.Static, { x: 0, y: 0, z: 0 });
  const buckets = new Map<string, { style: JunkStyle; color: number; cubes: CubeSpec[] }>();
  const shapes: number[] = [];
  const bounds = new THREE.Box3();
  for (let ci = 0; ci < cubes.length; ci++) {
    const cube = cubes[ci];
    const [sx, sy, sz] = cube.size;
    const [px, py, pz] = cube.pos;
    const [qx, qy, qz, qw] = cube.quat;
    shapes.push(physics.addBox(
      body,
      { x: sx / 2, y: sy / 2, z: sz / 2 },
      { friction: 0.6 },
      { p: { x: px, y: py, z: pz }, q: { x: qx, y: qy, z: qz, w: qw } },
    ));
    tmpQuat.set(qx, qy, qz, qw);
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) for (const dz of [-1, 1]) {
      tmpCorner.set((dx * sx) / 2, (dy * sy) / 2, (dz * sz) / 2).applyQuaternion(tmpQuat).add(tmpPos.set(px, py, pz));
      bounds.expandByPoint(tmpCorner);
    }
    const key = `${cube.style}:${cube.color}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { style: cube.style, color: cube.color, cubes: [] }));
    b.cubes.push(cube);
    if ((ci & 63) === 63) yield;
  }
  const group = new THREE.Group();
  group.name = name;
  const meshes: THREE.Mesh[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const edgeList: ReturnType<typeof edgeLines>[] = [];
  for (const { style, color, cubes: list } of buckets.values()) {
    const n = list.length;
    if (!n) continue;
    const pos = new Float32Array(n * REF_VERTS * 3);
    const nrm = new Float32Array(n * REF_VERTS * 3);
    const uv = new Float32Array(n * REF_VERTS * 2);
    const idx = new Uint32Array(n * REF_TRIS);
    for (let c = 0; c < n; c++) {
      const cube = list[c];
      const [sx, sy, sz] = cube.size;
      const [px, py, pz] = cube.pos;
      const [x, y, z, w] = cube.quat;
      // Rotation matrix from the quaternion (matches Matrix4.compose / applyMatrix4 on a BoxGeometry)
      const x2 = x + x, y2 = y + y, z2 = z + z;
      const xx = x * x2, xy = x * y2, xz = x * z2;
      const yy = y * y2, yz = y * z2, zz = z * z2;
      const wx = w * x2, wy = w * y2, wz = w * z2;
      const r00 = 1 - (yy + zz), r01 = xy - wz, r02 = xz + wy;
      const r10 = xy + wz, r11 = 1 - (xx + zz), r12 = yz - wx;
      const r20 = xz - wy, r21 = yz + wx, r22 = 1 - (xx + yy);
      const vBase = c * REF_VERTS;
      const pBase = vBase * 3;
      for (let k = 0; k < REF_VERTS; k++) {
        const o = pBase + k * 3;
        const ax = REF_POS[k * 3] * sx, ay = REF_POS[k * 3 + 1] * sy, az = REF_POS[k * 3 + 2] * sz;
        pos[o] = r00 * ax + r01 * ay + r02 * az + px;
        pos[o + 1] = r10 * ax + r11 * ay + r12 * az + py;
        pos[o + 2] = r20 * ax + r21 * ay + r22 * az + pz;
        const bx = REF_NRM[k * 3], by = REF_NRM[k * 3 + 1], bz = REF_NRM[k * 3 + 2];
        nrm[o] = r00 * bx + r01 * by + r02 * bz;
        nrm[o + 1] = r10 * bx + r11 * by + r12 * bz;
        nrm[o + 2] = r20 * bx + r21 * by + r22 * bz;
        const u = vBase * 2 + k * 2;
        uv[u] = REF_UV[k * 2];
        uv[u + 1] = REF_UV[k * 2 + 1];
      }
      const iBase = c * REF_TRIS;
      for (let k = 0; k < REF_TRIS; k++) idx[iBase + k] = vBase + REF_IDX[k];
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    merged.setIndex(new THREE.BufferAttribute(idx, 1));
    merged.computeBoundingSphere();
    yield;
    let mesh: THREE.Mesh;
    if (style === 'panels') {
      mesh = setTint(new THREE.Mesh(merged, sharedPanelCubeSurface()), color) as THREE.Mesh;
      const edges = edgeLines(merged, color);
      if (edges.userData.tint instanceof THREE.Color) edges.userData.tint.multiplyScalar(1.8);
      mesh.add(edges);
      edgeList.push(edges);
    } else {
      mesh = setGlow(new THREE.Mesh(merged, sharedHoloCubeSurface()), color, 1.6) as THREE.Mesh;
      mesh.renderOrder = 1; // after glass/stream surf ramps; hidden only by opaque geometry (opaqueVisibility)
      mesh.add(hologramDepthCopy(mesh));
    }
    mesh.name = `${name}:${style}:${color.toString(16)}`;
    group.add(mesh);
    meshes.push(mesh);
    geometries.push(merged);
    yield;
  }
  parent.add(group);
  return { group, body, shapes, bounds, meshes, geometries, edgeLines: edgeList, cubes };
}

function finishSteps(job: Generator<void, BuiltCubes, void>): BuiltCubes {
  for (;;) {
    const r = job.next();
    if (r.done) return r.value;
  }
}

export function buildCubes(
  cubes: CubeSpec[],
  physics: Physics,
  parent: THREE.Object3D,
  name: string,
): BuiltCubes {
  return finishSteps(buildCubesSteps(cubes, physics, parent, name));
}

interface FlyingCube {
  mesh: THREE.Mesh;
  geo: THREE.BoxGeometry;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  size: THREE.Vector3;
  life: number;
  maxLife: number;
}

export interface HubJunkOptions {
  /** Called when the standing Garbage Collection pile is hit by a Packet Burst rocket (blow it up + set flags). */
  onGcPileShot?: () => void;
}

export class HubJunk {
  private zone: ZoneRuntime | null = null;
  private piles = new Map<GatewayPileDef['id'], BuiltCubes>();
  private scatter: BuiltCubes | null = null;
  private flying: FlyingCube[] = [];
  /** Stepped pile/scatter builds for when the hub streams in as a neighbour zone. */
  private jobs = new Map<string, Generator<void, BuiltCubes, void>>();
  private gcPileAvailable = false;
  private gcTargetActive = false;

  constructor(
    private physics: Physics,
    private world: World,
    private flags: Pick<Flags, 'has'>,
    combat: Pick<Combat, 'addTargets'>,
    private options: HubJunkOptions = {},
  ) {
    combat.addTargets(this.provider());
  }

  /** Keep the hub junk meshes/bodies in step with the loaded hub zone and progression flags. Call each tick. */
  sync() {
    const zone = this.world.zones.get('hub') ?? null;
    if (zone !== this.zone) {
      this.clear();
      this.zone = zone;
    }
    if (!this.zone) return;
    if (this.jobs.size && this.world.current?.id === 'hub') {
      for (const key of [...this.jobs.keys()]) {
        const job = this.jobs.get(key)!;
        this.jobs.delete(key);
        this.applyBuilt(key, finishSteps(job));
      }
    }
    const gcGone = this.flags.has(HUB_GC_BREACHED_FLAG);
    if (gcGone && (this.piles.has('gc') || this.jobs.has('gc'))) {
      this.cancelJob('gc');
      this.removePile('gc');
    }
    if (!gcGone && !this.piles.has('gc') && !this.jobs.has('gc')) {
      this.startJob('gc', pileCubes(GATEWAY_PILES.gc), 'hub-junk-gc');
    }
    for (const id of ['fw', 'ac'] as const) {
      if (!this.piles.has(id) && !this.jobs.has(id)) this.startJob(id, pileCubes(GATEWAY_PILES[id]), `hub-junk-${id}`);
    }
    this.gcPileAvailable = this.piles.has('gc') || this.jobs.has('gc');
    const scatterGone = this.flags.has(HUB_SCATTER_CLEAR_FLAG);
    if (scatterGone && (this.scatter || this.jobs.has('scatter'))) {
      this.cancelJob('scatter');
      this.removeScatter();
    }
    if (!scatterGone && !this.scatter && !this.jobs.has('scatter') && HUB_SCATTER.length) {
      this.startJob('scatter', HUB_SCATTER, 'hub-junk-scatter');
    }
  }

  private startJob(key: string, cubes: CubeSpec[], name: string) {
    const zone = this.zone;
    if (!zone) return;
    const job = buildCubesSteps(cubes, this.physics, zone.root, name);
    // Already in the hub (save load, dev route): finish now so scripts with no render frames still see it.
    if (this.world.current?.id === 'hub') {
      this.applyBuilt(key, finishSteps(job));
    } else {
      this.jobs.set(key, job);
    }
  }

  private applyBuilt(key: string, built: BuiltCubes) {
    if (key === 'scatter') {
      if (this.flags.has(HUB_SCATTER_CLEAR_FLAG)) this.disposeBuilt(built);
      else this.scatter = built;
      return;
    }
    if (key !== 'gc' && key !== 'fw' && key !== 'ac') {
      this.disposeBuilt(built);
      return;
    }
    if (key === 'gc') {
      if (this.flags.has(HUB_GC_BREACHED_FLAG)) {
        this.disposeBuilt(built);
        return;
      }
      this.gcTargetActive = true;
      this.gcPileAvailable = true;
    }
    this.piles.set(key, built);
  }

  private cancelJob(key: string) {
    const job = this.jobs.get(key);
    if (!job) return;
    this.jobs.delete(key);
    this.disposeBuilt(finishSteps(job));
  }

  /**
   * Combat target for the Garbage Collection pile while it stands: a Packet Burst (rocket launcher) hit, direct
   * or splash, fires `onGcPileShot` once. Other weapons and held state do nothing. Quiet (no damage numbers/stats).
   */
  private provider(): TargetProvider {
    return {
      targets: () => {
        const pile = this.gcTargetActive ? this.piles.get('gc') : undefined;
        if (!pile) return [];
        const b = pile.bounds;
        return [{
          id: HUB_GC_PILE_TARGET,
          quiet: true,
          center: () => b.getCenter(new THREE.Vector3()),
          distance: (p) => {
            const dx = Math.max(b.min.x - p.x, 0, p.x - b.max.x);
            const dy = Math.max(b.min.y - p.y, 0, p.y - b.max.y);
            const dz = Math.max(b.min.z - p.z, 0, p.z - b.max.z);
            return Math.hypot(dx, dy, dz);
          },
          labelPos: () => b.getCenter(new THREE.Vector3()),
        }];
      },
      shapeOwner: (shape) => {
        const pile = this.gcTargetActive ? this.piles.get('gc') : undefined;
        return pile?.shapes.includes(shape) ? HUB_GC_PILE_TARGET : null;
      },
      hurt: (id, amount, dot, weapon) => {
        if (id !== HUB_GC_PILE_TARGET || dot || weapon !== 'packetBurst' || !this.gcTargetActive || !this.piles.has('gc')) return null;
        this.gcTargetActive = false;
        this.options.onGcPileShot?.();
        if (this.piles.has('gc')) {
          this.gcTargetActive = true; // callback didn't remove it: leave the target hittable
          return null;
        }
        return { dealt: amount, killed: true };
      },
    };
  }

  /** Blow up the GC gateway pile: remove its static group/body, launch its cubes as temporary flying debris. */
  explodeGcPile(): THREE.Vector3 | null {
    const pile = this.piles.get('gc');
    const zone = this.zone;
    if (!pile || !zone) return null;
    const cubeList = pile.cubes;
    const center = new THREE.Vector3();
    const bounds = new THREE.Box3();
    for (const c of cubeList) bounds.expandByPoint(tmpPos.set(c.pos[0], c.pos[1], c.pos[2]));
    bounds.getCenter(center);
    this.removePile('gc');
    this.gcPileAvailable = false;
    this.gcTargetActive = false;
    const rng = mulberry32(0xb10f);
    // Launch the pile cubes outward with varied spins and arcs.
    for (const c of cubeList) {
      const [sx, sy, sz] = c.size;
      const geo = new THREE.BoxGeometry(sx, sy, sz);
      let mesh: THREE.Mesh;
      if (c.style === 'panels') mesh = setTint(new THREE.Mesh(geo, sharedPanelCubeSurface()), c.color) as THREE.Mesh;
      else {
        mesh = setGlow(new THREE.Mesh(geo, sharedHoloCubeSurface()), c.color, 1.6) as THREE.Mesh;
        mesh.renderOrder = 1;
        mesh.add(hologramDepthCopy(mesh));
      }
      mesh.position.set(...c.pos);
      mesh.quaternion.set(...c.quat);
      zone.root.add(mesh);
      const from = tmpPos.set(c.pos[0], c.pos[1], c.pos[2]).sub(center);
      const flat = new THREE.Vector3(from.x, 0, from.z);
      if (flat.lengthSq() < 1e-4) flat.set(rng() - 0.5, 0, 1);
      flat.normalize();
      const vel = new THREE.Vector3(
        flat.x * (4 + rng() * 7) + (rng() - 0.5) * 4,
        3 + rng() * 7 + Math.max(0, from.y) * 1.1,
        flat.z * (4 + rng() * 7) + (rng() - 0.5) * 4 + 3,
      );
      const spin = new THREE.Vector3((rng() - 0.5) * 7, (rng() - 0.5) * 7, (rng() - 0.5) * 7);
      this.flying.push({
        mesh, geo,
        pos: new THREE.Vector3(...c.pos),
        quat: new THREE.Quaternion(...c.quat),
        vel, spin,
        size: new THREE.Vector3(sx, sy, sz),
        life: 2.2 + rng() * 0.8,
        maxLife: 3,
      });
    }
    return center;
  }

  /** Rendered-frame debris animation (keeps flying while the cutscene holds the simulation). */
  update(dt: number) {
    if (this.jobs.size) {
      const deadline = performance.now() + 2.5;
      for (const [key, job] of [...this.jobs]) {
        for (;;) {
          const r = job.next();
          if (r.done) {
            this.jobs.delete(key);
            this.applyBuilt(key, r.value);
            break;
          }
          if (performance.now() >= deadline) break;
        }
        if (performance.now() >= deadline) break;
      }
    }
    if (!this.flying.length) return;
    const zone = this.zone;
    const d = Math.min(dt, 0.08);
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const f = this.flying[i];
      f.life -= d;
      if (f.life <= 0 || !zone) {
        f.mesh.removeFromParent();
        f.geo.dispose();
        this.flying.splice(i, 1);
        continue;
      }
      f.vel.y -= 22 * d;
      f.pos.addScaledVector(f.vel, d);
      const a = f.spin.length() * d;
      if (a > 1e-6) f.quat.premultiply(tmpQuat.setFromAxisAngle(tmpPos.copy(f.spin).normalize(), a));
      f.mesh.position.copy(f.pos);
      f.mesh.quaternion.copy(f.quat);
      const fadeStart = 1.1;
      const k = f.life < fadeStart ? Math.max(0.05, f.life / fadeStart) : 1;
      f.mesh.scale.setScalar(k);
    }
  }

  /** Remove everything (new game / zone unload / resets). Does not spawn debris. */
  reset() {
    this.clear();
    if (this.zone) this.sync();
  }

  private clear() {
    for (const f of this.flying) {
      f.mesh.removeFromParent();
      f.geo.dispose();
    }
    this.flying = [];
    for (const key of [...this.jobs.keys()]) this.cancelJob(key);
    for (const id of [...this.piles.keys()]) this.removePile(id);
    this.removeScatter();
    this.scatter = null;
    this.zone = null;
  }

  private disposeBuilt(built: BuiltCubes) {
    this.physics.destroyBody(built.body);
    built.group.removeFromParent();
    for (const g of built.geometries) g.dispose();
    for (const e of built.edgeLines) e.geometry.dispose();
  }

  private removePile(id: GatewayPileDef['id']) {
    const built = this.piles.get(id);
    if (!built) return;
    this.piles.delete(id);
    if (id === 'gc') this.gcTargetActive = false;
    this.disposeBuilt(built);
  }

  private removeScatter() {
    if (!this.scatter) return;
    this.disposeBuilt(this.scatter);
    this.scatter = null;
  }

  state() {
    return {
      piles: [...this.piles.keys()],
      scatterCount: this.scatter ? this.scatter.cubes.length : 0,
      scatterCleared: this.flags.has(HUB_SCATTER_CLEAR_FLAG),
      gcTarget: this.gcTargetActive,
      flying: this.flying.length,
    };
  }
}
