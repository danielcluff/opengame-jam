// Fractured pieces (three-pinata, https://github.com/dgreenheck/three-pinata): enemies that die blow apart into
// a few Voronoi pieces, the Garbage Collector's glass bowl into many.
//
// Fracturing is far too slow for the frame something dies in (~40 ms for a 6k-triangle enemy, seconds for the
// bowl), so it runs ahead of time in a worker (worker.ts): `prefracture` returns a cached FractureSet of
// centered fragment geometries for a source geometry. `FractureSystem.shatter` then only places those pieces on
// the source's current transform and gives each a dynamic Box3D hull (DEBRIS_CATEGORY: the player mover, camera
// and drops ignore it). Pieces live for a while and fizzle out (dither fade, shrink, a spark), or are dropped
// once they fall below `killY`. Corpses (`corpse`) fall as one body first and shatter after a delay.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import { setTint, sharedFractureCore } from '@game/engine';
import type { ParticleWorld } from 'elate-particles/three';
import { warmModel } from '../assets';
import type { FractureJob, FractureResult } from './types';
import { BOSS_CATEGORY } from '../bosses/bosses';
import { DEBRIS_CATEGORY, ENEMY_CATEGORY } from '../enemies/enemies';

export const fractureTuning = {
  /**
   * How far below 0 hp one killing hit must take an enemy to blow it apart at once, by its max hp (`overkillFor`):
   * the first tier whose `maxHp` covers it. 0 = every death blows it apart; past the last tier, never.
   */
  overkill: [
    { maxHp: 25, overkill: 0 },
    { maxHp: 100, overkill: 25 },
    { maxHp: 200, overkill: 50 },
    { maxHp: 500, overkill: 80 },
  ],
  /** Pieces for an overkill blast and for a corpse bursting. */
  overkillPieces: 5,
  corpsePieces: 7,
  /** Fracture variants per enemy kind and piece count (picked at random). */
  variants: 2,
  /** Seconds a corpse lies there before it bursts. */
  corpseDelay: 1,
  /**
   * Flyer corpses crash instead (`crash`): they keep flying forward at `forward` m/s and descend from `sink` m/s,
   * held up by lift that fades from `lift` (× gravity) to nothing over `liftFade` s along (1 - t^`ease`) (a glide
   * that steepens into a dive), tip nose-down at `pitch` rad/s with a `roll`, and burst the moment they hit the
   * ground (or after `maxTime` s if still in the air).
   */
  crash: { forward: 7, sink: 2.5, lift: 0.97, liftFade: 2, ease: 2, pitch: 0.22, roll: 0.6, maxTime: 2 },
  /** Seconds pieces stay (±15%), then the last `fizzle` s they fade out. */
  pieceLife: 4,
  fizzle: 0.7,
  /** Outward speed (m/s): overkill blast, corpse burst. */
  blastSpeed: 9,
  burstSpeed: 4.5,
  /** Cut-face glow brightness (× the enemy color). */
  coreGlow: 2.2,
  /** Most pieces alive at once (oldest go first). */
  maxPieces: 220,
};

export interface FragmentPiece {
  geometry: THREE.BufferGeometry;
  /** Where the centered geometry sits in the source geometry's space. */
  center: THREE.Vector3;
  /** Hull points (source-space size, around `center`). */
  hull: Float32Array;
  radius: number;
  /** Half extents of its (centered) bounding box. */
  half: THREE.Vector3;
}
export type FractureSet = FragmentPiece[];

// ---------------------------------------------------------------------------------------------------------------
// Worker client

let worker: Worker | null = null;
let nextJob = 1;
const pending = new Map<number, (r: FractureResult) => void>();
const cache = new Map<string, Promise<FractureSet>>();

function run(job: Omit<FractureJob, 'id'>): Promise<FractureResult> {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'fracture' });
    worker.onmessage = (ev: MessageEvent<FractureResult>) => {
      pending.get(ev.data.id)?.(ev.data);
      pending.delete(ev.data.id);
    };
  }
  const id = nextJob++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    worker!.postMessage({ ...job, id });
  });
}

export interface PrefractureOptions {
  count: number;
  seed?: number;
  /** Voronoi seeds (source space) instead of `count` random ones. */
  seedPoints?: THREE.Vector3[];
  approximate?: boolean;
}

/**
 * Fracture `geometry` (position, normal, uv; any other attributes are ignored) in the worker, once per `key`.
 * The geometry is copied right away, so the caller may change or free it afterwards.
 */
export function prefracture(key: string, geometry: THREE.BufferGeometry, o: PrefractureOptions): Promise<FractureSet> {
  let p = cache.get(key);
  if (p) return p;
  const pos = geometry.getAttribute('position');
  const count = pos.count;
  const read = (name: string, size: number) => {
    const a = geometry.getAttribute(name);
    const out = new Float32Array(count * size);
    if (a) for (let i = 0; i < count; i++) for (let k = 0; k < size; k++) out[i * size + k] = a.getComponent(i, k);
    return out;
  };
  const index = geometry.getIndex();
  const job: Omit<FractureJob, 'id'> = {
    position: read('position', 3),
    normal: read('normal', 3),
    uv: read('uv', 2),
    index: index ? Uint32Array.from(index.array as ArrayLike<number>) : null,
    count: o.count,
    seed: o.seed ?? 1,
    seedPoints: o.seedPoints && Float32Array.from(o.seedPoints.flatMap((v) => [v.x, v.y, v.z])),
    approximate: o.approximate ?? false,
  };
  p = run(job).then((r) => {
    if (r.error) throw new Error(`fracture ${key}: ${r.error}`);
    return r.fragments.map((f) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(f.position, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(f.normal, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(f.uv, 2));
      if (f.index) g.setIndex(new THREE.BufferAttribute(f.index, 1));
      for (const [start, n, m] of f.groups) g.addGroup(start, n, m);
      g.computeBoundingSphere();
      g.computeBoundingBox();
      const half = g.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      // Hull: at most ~48 of its vertices (more can exceed Box3D's half-edge limit and fail)
      const n = f.position.length / 3;
      const stride = Math.max(1, Math.floor(n / 48));
      const hull: number[] = [];
      for (let i = 0; i < n; i += stride) hull.push(f.position[i * 3], f.position[i * 3 + 1], f.position[i * 3 + 2]);
      g.userData.shared = true; // cached: reused by every shatter, never disposed
      return { geometry: g, center: new THREE.Vector3(...f.center), hull: new Float32Array(hull), radius: g.boundingSphere!.radius, half };
    });
  });
  p.catch((err) => {
    cache.delete(key);
    console.error('[fracture]', err);
  });
  cache.set(key, p);
  return p;
}

/** A ready FractureSet for `key`, or null while it's still being made. */
export function readySet(key: string): FractureSet | null {
  return ready.get(key) ?? null;
}
const ready = new Map<string, FractureSet>();
/** prefracture() that also makes the result available synchronously through readySet(). */
export function prefractureReady(key: string, geometry: THREE.BufferGeometry, o: PrefractureOptions) {
  const p = prefracture(key, geometry, o);
  p.then((set) => ready.set(key, set), () => {});
  return p;
}

/** The fragments one shatter uses: evenly sampled when the set has more than the live-piece cap. */
function usedFragments(set: FractureSet) {
  const take = Math.min(set.length, fractureTuning.maxPieces);
  return Array.from({ length: take }, (_, k) => set[Math.floor((k * set.length) / take)]);
}

/** Pieces made ahead of a big shatter, by fragment (see readyPieces). */
const parkedPieces = new Map<FractureSet[number], THREE.Mesh>();
/** Sets made ready and not broken since: zones ask again on every change. */
const readied = new WeakSet<FractureSet>();
/** Keeps parked pieces' GPU buffers: releaseUnused lets go of anything that isn't under a scene. Never drawn. */
const parking = new THREE.Scene();

/** Sets waiting for their piece meshes (readyPieces). */
const toReady: { set: FractureSet; outer: THREE.Material }[] = [];
/** Rendered frames before starting: a save loaded right here must have drawn once, so warmModel knows the main view. */
const READY_AFTER = 30;
let readyFrames = 0;

/**
 * Make `set`'s piece meshes and upload them in the background during play, a few per frame. Without it, the frame a
 * big set breaks in creates every buffer and bind group at once (the bowl's 220 shards: ~1400 buffers, a 46 ms frame).
 * `outer` must be the material the shatter will use.
 */
export function readyPieces(set: FractureSet, outer: THREE.Material) {
  if (readied.has(set)) return;
  readied.add(set);
  toReady.push({ set, outer });
  readyFrames = 0;
}

async function parkPieces({ set, outer }: (typeof toReady)[number]) {
  const material = [outer, sharedFractureCore()];
  const fragments = usedFragments(set);
  for (let i = 0; i < fragments.length; i += 40) {
    const chunk = fragments.slice(i, i + 40);
    const group = new THREE.Group();
    const meshes = chunk.map((f) => new THREE.Mesh(f.geometry, material));
    group.add(...meshes);
    await warmModel(group);
    if (!readied.has(set)) return; // already broken and gone
    meshes.forEach((mesh, k) => {
      parkedPieces.get(chunk[k])?.removeFromParent(); // left over from a break halfway through parking
      parking.add(mesh);
      parkedPieces.set(chunk[k], mesh);
    });
  }
}

function takePiece(f: FractureSet[number], material: THREE.Material[]) {
  const mesh = parkedPieces.get(f);
  if (!mesh || (mesh.material as THREE.Material[])[0] !== material[0]) return new THREE.Mesh(f.geometry, material);
  parkedPieces.delete(f);
  return mesh;
}

/**
 * Merge every mesh under `root` (its rest pose, in `root`'s space) into one position/normal/uv geometry:
 * multi-part models fracture as one.
 */
export function mergedRestGeometry(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateWorldMatrix(true, true);
  const meshes: THREE.Mesh[] = [];
  let vertexCount = 0;
  let indexCount = 0;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.characterOutline === true) return; // skip inverted-hull outlines
    meshes.push(m);
    const g = m.geometry;
    const p = g.getAttribute('position');
    if (!p) return;
    vertexCount += p.count;
    const index = g.getIndex();
    indexCount += index ? index.count : p.count;
  });
  const pos = new Float32Array(vertexCount * 3);
  const nrm = new Float32Array(vertexCount * 3);
  const uv = new Float32Array(vertexCount * 2);
  const idx = new Uint32Array(indexCount);
  const toRoot = new THREE.Matrix4();
  const inv = root.matrixWorld.clone().invert();
  const nm = new THREE.Matrix3();
  let vBase = 0;
  let iBase = 0;
  for (const m of meshes) {
    const g = m.geometry;
    const p = g.getAttribute('position');
    if (!p) continue;
    const n = g.getAttribute('normal');
    const t = g.getAttribute('uv');
    toRoot.multiplyMatrices(inv, m.matrixWorld);
    const e = toRoot.elements;
    nm.getNormalMatrix(toRoot);
    const ne = nm.elements;
    const count = p.count;
    // Fast path: plain Float32 BufferAttributes (the glTF/Draco output); fallback handles interleaved attrs.
    const isInterleaved = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined) =>
      (a as { isInterleavedBufferAttribute?: boolean } | undefined)?.isInterleavedBufferAttribute === true;
    const pArr = isInterleaved(p) ? null : ((p as THREE.BufferAttribute).array as ArrayLike<number> | undefined);
    const nArr = n && !isInterleaved(n) ? ((n as THREE.BufferAttribute).array as ArrayLike<number> | undefined) : null;
    const tArr = t && !isInterleaved(t) ? ((t as THREE.BufferAttribute).array as ArrayLike<number> | undefined) : null;
    if (pArr) {
      for (let i = 0; i < count; i++) {
        const j = i * 3;
        const x = pArr[j], y = pArr[j + 1], z = pArr[j + 2];
        const o = (vBase + i) * 3;
        pos[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
        pos[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        pos[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        if (n) {
          const nx = nArr ? nArr[j] : n.getX(i), ny = nArr ? nArr[j + 1] : n.getY(i), nz = nArr ? nArr[j + 2] : n.getZ(i);
          let rx = ne[0] * nx + ne[3] * ny + ne[6] * nz;
          let ry = ne[1] * nx + ne[4] * ny + ne[7] * nz;
          let rz = ne[2] * nx + ne[5] * ny + ne[8] * nz;
          const len = Math.hypot(rx, ry, rz) || 1;
          rx /= len; ry /= len; rz /= len;
          nrm[o] = rx; nrm[o + 1] = ry; nrm[o + 2] = rz;
        } else {
          nrm[o + 1] = 1;
        }
        const uo = (vBase + i) * 2;
        if (t) {
          uv[uo] = tArr ? tArr[i * 2] : t.getX(i);
          uv[uo + 1] = tArr ? tArr[i * 2 + 1] : t.getY(i);
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const o = (vBase + i) * 3;
        pos[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
        pos[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        pos[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        if (n) {
          const nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i);
          let rx = ne[0] * nx + ne[3] * ny + ne[6] * nz;
          let ry = ne[1] * nx + ne[4] * ny + ne[7] * nz;
          let rz = ne[2] * nx + ne[5] * ny + ne[8] * nz;
          const len = Math.hypot(rx, ry, rz) || 1;
          rx /= len; ry /= len; rz /= len;
          nrm[o] = rx; nrm[o + 1] = ry; nrm[o + 2] = rz;
        } else {
          nrm[o + 1] = 1;
        }
        const uo = (vBase + i) * 2;
        if (t) {
          uv[uo] = t.getX(i);
          uv[uo + 1] = t.getY(i);
        }
      }
    }
    const index = g.getIndex();
    if (index) {
      const ia = index.array as ArrayLike<number>;
      for (let i = 0; i < index.count; i++) idx[iBase + i] = vBase + ia[i];
      iBase += index.count;
    } else {
      for (let i = 0; i < count; i++) idx[iBase + i] = vBase + i;
      iBase += count;
    }
    vBase += count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Pieces in play

export interface Pull {
  center: THREE.Vector3;
  outward: number;
  depth: number;
  accel: number;
}

export interface ShatterOptions {
  /** Pieces fly away from here (default: the source's center). */
  origin?: THREE.Vector3;
  /** Outward speed (m/s), plus `up` upward and `velocity` inherited. */
  speed?: number;
  up?: number;
  velocity?: THREE.Vector3;
  /** Random spin (rad/s). */
  spin?: number;
  /** Seconds before they fizzle out (±15%). */
  life?: number;
  /** Seconds of fade at the end. */
  fizzle?: number;
  /** How much a piece shrinks over its fizzle (0..1; default 0.5). Burning pieces use ~0.9. */
  shrink?: number;
  /** Removed at once below this height. */
  killY?: number;
  /**
   * Extra acceleration (m/s², on top of gravity) into an abyss: toward a point `outward` m further out from
   * `center` (horizontally) than the piece, at height `depth`.
   */
  pull?: Pull;
  /** userData.tint for the outer material (glass and neon surfaces read it). */
  tint?: number;
  /** Pieces collide with each other (default true). */
  selfCollide?: boolean;
  /**
   * Use a box collider this fraction of each piece's bounds instead of a convex hull (much cheaper to create and
   * solve for big shard bursts). Curved shards' full boxes are mostly air and overlap the level: at 1 the bowl's 220
   * cost three times the physics of 0.5.
   */
  boxShape?: number;
  density?: number;
  /** Spark ('fragment-fizzle') when a piece fizzles out (default true). */
  spark?: boolean;
  /** Called the first time each piece lands hard enough to bounce after falling. */
  onPieceLand?: (at: THREE.Vector3) => void;
  /** Caller label for this shatter's pieces (e.g. `bowl`): `endTag`/`countTag` target only them. */
  tag?: string;
  /** Called once every piece of this shatter is gone. */
  onGone?: () => void;
}

interface Piece {
  body: number;
  mesh: THREE.Mesh;
  scale: number;
  age: number;
  life: number;
  fizzle: number;
  /** Scale reduction at full fizzle (see ShatterOptions.shrink). */
  shrink: number;
  killY: number;
  pull?: Pull;
  mass: number;
  spark: boolean;
  onPieceLand?: (at: THREE.Vector3) => void;
  prevVy?: number;
  landed?: boolean;
  group: { left: number; onGone?: () => void; tag?: string };
}

interface Corpse {
  body: number;
  crash?: { mass: number; vel: THREE.Vector3 };
  holder: THREE.Group;
  visual: THREE.Object3D;
  age: number;
  delay: number;
  burst: () => void;
  dispose: () => void;
  onRender?: (holder: THREE.Object3D) => void;
}

export interface CorpseOptions {
  /** The thing to drop (moved into a holder that follows the body; removed when it bursts). */
  visual: THREE.Object3D;
  /** Body center and half extents (world, m), its rotation, starting velocity. */
  center: THREE.Vector3;
  half: THREE.Vector3;
  quat: THREE.Quaternion;
  velocity: THREE.Vector3;
  /** Starting spin (rad/s; default a small random tumble). */
  spin?: THREE.Vector3;
  /**
   * Crash like a downed plane (fractureTuning.crash) heading this way (horizontal) instead of dropping: bursts on
   * impact rather than after `delay`.
   */
  crash?: THREE.Vector3;
  delay?: number;
  /** Shatter it (the visual's current pose is still in place). */
  burst: () => void;
  /** Free what the visual owns. */
  dispose?: () => void;
  /** Per rendered frame while alive, after the holder follows its body (e.g. attach/follow death FX). */
  onRender?: (holder: THREE.Object3D) => void;
}

/** What pieces collide with: the level and each other, not characters. (A function: enemies.ts imports this module.) */
const pieceMask = () => (0xffffffff & ~ENEMY_CATEGORY & ~BOSS_CATEGORY) >>> 0;

export class FractureSystem {
  private pieces: Piece[] = [];
  private corpses: Corpse[] = [];
  private reader?: ReturnType<Physics['createTransformReader']>;
  private readerDirty = false;
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  stats = { shattered: 0, corpsesDropped: 0, piecesMade: 0 };
  /** Everything broken or falling (world space; the backdrop leaves it out). */
  readonly object = new THREE.Group();

  constructor(
    private physics: Physics,
    scene: THREE.Scene,
    private particles?: ParticleWorld,
    /** The physics world's gravity (m/s², positive): crashing corpses' lift is a share of it. */
    private gravity: () => number = () => 9.8,
  ) {
    this.object.name = 'fracture';
    scene.add(this.object);
  }

  get count() {
    return this.pieces.length;
  }

  /**
   * Break `set` out of `space` (an object whose local space is the set's source space, with its world matrix
   * current): one piece per fragment, materials [outer, glowing cut faces in `coreColor`].
   */
  shatter(set: FractureSet, space: THREE.Object3D | THREE.Matrix4, outer: THREE.Material, coreColor: number, o: ShatterOptions = {}) {
    const matrix = space instanceof THREE.Matrix4 ? space : space.matrixWorld;
    matrix.decompose(this.p, this.q, this.s);
    const scale = this.s.x;
    const quat = this.q.clone();
    const origin = o.origin ?? new THREE.Vector3().setFromMatrixPosition(matrix);
    const core = new THREE.Color(coreColor).multiplyScalar(fractureTuning.coreGlow);
    const material = [outer, sharedFractureCore()];
    // Never create more bodies/meshes than the live-piece cap: drop the oldest first and sample the set
    // evenly when it has more fragments than we can keep (the 240-shard bowl vs the 220 cap).
    const limit = fractureTuning.maxPieces;
    const fragments = usedFragments(set);
    const take = fragments.length;
    const onGone = () => {
      readied.delete(set);
      o.onGone?.();
    };
    const group = { left: take, onGone, tag: o.tag };
    const speed = o.speed ?? fractureTuning.burstSpeed;
    const spin = o.spin ?? 8;
    const life = o.life ?? fractureTuning.pieceLife;
    const at = new THREE.Vector3();
    const out = new THREE.Vector3();
    const mask = pieceMask();
    while (this.pieces.length + take > limit) this.removePiece(0, false);
    for (const f of fragments) {
      at.copy(f.center).applyMatrix4(matrix);
      const body = this.physics.createBody(BodyType.Dynamic, at, { x: quat.x, y: quat.y, z: quat.z, w: quat.w });
      const shapeOpts = { density: o.density ?? 1, friction: 0.7, restitution: 0.15, category: DEBRIS_CATEGORY,
        mask: o.selfCollide === false ? (mask & ~DEBRIS_CATEGORY) >>> 0 : mask };
      // Hull, unless it's a sliver (near-zero mass and inertia make the solver blow up) or the caller asked for
      // cheap boxes (big bowl/floor shard bursts only bounce off the level; ~220 hulls cost ~13 ms to create).
      const half = f.half.clone().multiplyScalar(scale);
      const thin = o.boxShape || Math.min(half.x, half.y, half.z) < 0.04;
      const shape = thin ? -1 : this.physics.addHull(body, scale === 1 ? f.hull : f.hull.map((x) => x * scale), shapeOpts);
      const mass = shape >= 0 ? this.physics.getMass(body) : 0;
      if (shape >= 0 && !(mass > 1e-3 && Number.isFinite(mass))) this.physics.destroyShape(shape);
      if (shape < 0 || !(mass > 1e-3 && Number.isFinite(mass))) {
        if (o.boxShape) half.multiplyScalar(o.boxShape);
        this.physics.addBox(body, { x: Math.max(half.x, 0.05), y: Math.max(half.y, 0.05), z: Math.max(half.z, 0.05) }, shapeOpts);
      }
      out.subVectors(at, origin);
      if (out.lengthSq() < 1e-6) out.set(Math.random() - 0.5, 0.5, Math.random() - 0.5);
      out.normalize().multiplyScalar(speed * (0.7 + Math.random() * 0.6));
      out.y += o.up ?? speed * 0.5;
      if (o.velocity) out.add(o.velocity);
      this.physics.setLinearVelocity(body, out);
      this.physics.setAngularVelocity(body, { x: (Math.random() - 0.5) * spin, y: (Math.random() - 0.5) * spin, z: (Math.random() - 0.5) * spin });
      const mesh = takePiece(f, material);
      mesh.userData.core = core;
      if (o.tint !== undefined) setTint(mesh, o.tint);
      mesh.position.copy(at);
      mesh.quaternion.copy(quat);
      mesh.scale.setScalar(scale);
      this.object.add(mesh);
      this.pieces.push({
        body, mesh, scale, age: 0, life: life * (0.85 + Math.random() * 0.3), fizzle: o.fizzle ?? fractureTuning.fizzle,
        shrink: o.shrink ?? 0.5, killY: o.killY ?? -Infinity, pull: o.pull, mass: o.pull ? this.physics.getMass(body) : 0, spark: o.spark ?? true, onPieceLand: o.onPieceLand, group,
      });
    }
    this.stats.shattered++;
    this.stats.piecesMade += take;
    this.readerDirty = true;
  }

  /** Drop `visual` as one body; after `delay` s it bursts (its `burst` shatters it) and the visual goes. */
  corpse(o: CorpseOptions) {
    const body = this.physics.createBody(BodyType.Dynamic, o.center, { x: o.quat.x, y: o.quat.y, z: o.quat.z, w: o.quat.w });
    this.physics.addBox(body, { x: Math.max(0.05, o.half.x), y: Math.max(0.05, o.half.y), z: Math.max(0.05, o.half.z) },
      { density: 1, friction: 0.8, restitution: 0.05, category: DEBRIS_CATEGORY, mask: (pieceMask() & ~DEBRIS_CATEGORY) >>> 0 });
    let crash: Corpse['crash'];
    let spin = o.spin ?? new THREE.Vector3((Math.random() - 0.5) * 3, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 3);
    let velocity = o.velocity;
    if (o.crash) {
      const t = fractureTuning.crash;
      const ahead = o.crash.clone().setY(0).normalize();
      const side = new THREE.Vector3(-ahead.z, 0, ahead.x); // nose down = rotate about the right-hand axis
      velocity = ahead.clone().multiplyScalar(t.forward).setY(-t.sink);
      spin = side.multiplyScalar(-t.pitch).addScaledVector(ahead, (Math.random() < 0.5 ? -1 : 1) * t.roll);
      crash = { mass: 0, vel: velocity.clone() };
    }
    this.physics.setLinearVelocity(body, velocity);
    this.physics.setAngularVelocity(body, spin);
    this.physics.setDamping(body, o.crash ? 0 : 0.1, o.crash ? 0.05 : 0.3);
    if (crash) crash.mass = this.physics.getMass(body);
    const holder = new THREE.Group();
    holder.position.copy(o.center);
    holder.quaternion.copy(o.quat);
    this.object.add(holder);
    holder.updateMatrixWorld(true);
    holder.attach(o.visual); // keeps its world pose
    this.corpses.push({ body, crash, holder, visual: o.visual, age: 0, delay: crash ? fractureTuning.crash.maxTime : o.delay ?? fractureTuning.corpseDelay, burst: o.burst, dispose: o.dispose ?? (() => {}), onRender: o.onRender });
    this.stats.corpsesDropped++;
    this.readerDirty = true;
  }

  /** Fixed tick: ages, pulls, removals. */
  tick(dt: number) {
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i];
      c.age += dt;
      // Crashing: keep flying until it hits something; dropped: lie there for `delay`
      if (c.age < c.delay && (c.crash ? this.crashing(c, dt) : true)) continue;
      this.syncCorpse(c);
      c.holder.updateMatrixWorld(true);
      c.burst();
      this.removeCorpse(i);
    }
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i];
      p.age += dt;
      if (p.onPieceLand && !p.landed) {
        const v = this.physics.getLinearVelocity(p.body);
        // A fall that suddenly slows or bounces: the piece hit a surface (floor or wall).
        if (p.prevVy !== undefined && p.prevVy < -1.0 && v.y > p.prevVy + 1.0) {
          p.landed = true;
          p.onPieceLand(p.mesh.position.clone());
        }
        p.prevVy = v.y;
      }
      if (p.pull) {
        const at = p.mesh.position;
        const d = this.p.set(at.x - p.pull.center.x, 0, at.z - p.pull.center.z);
        const flat = d.length();
        if (flat > 1e-3) d.multiplyScalar(p.pull.outward / flat);
        d.y = p.pull.depth - at.y;
        const len = d.length();
        if (len > 1e-3) {
          d.multiplyScalar((p.pull.accel * p.mass * dt) / len);
          this.physics.applyImpulse(p.body, d);
        }
      }
      if (p.age >= p.life || p.mesh.position.y < p.killY) this.removePiece(i, p.age >= p.life);
    }
  }

  /** Move meshes to their bodies; fade the ones near the end. */
  render() {
    if (toReady.length && ++readyFrames >= READY_AFTER) void parkPieces(toReady.shift()!);
    if (this.readerDirty) {
      this.reader?.dispose();
      const handles = [...this.corpses.map((c) => c.body), ...this.pieces.map((p) => p.body)];
      this.reader = handles.length ? this.physics.createTransformReader(handles) : undefined;
      this.readerDirty = false;
    }
    if (!this.reader) return;
    const xf = this.reader.read();
    let k = 0;
    for (const c of this.corpses) {
      c.holder.position.set(xf[k], xf[k + 1], xf[k + 2]);
      c.holder.quaternion.set(xf[k + 3], xf[k + 4], xf[k + 5], xf[k + 6]);
      c.onRender?.(c.holder);
      k += 7;
    }
    for (const p of this.pieces) {
      p.mesh.position.set(xf[k], xf[k + 1], xf[k + 2]);
      p.mesh.quaternion.set(xf[k + 3], xf[k + 4], xf[k + 5], xf[k + 6]);
      k += 7;
      const left = p.life - p.age;
      const f = left < p.fizzle ? 1 - Math.max(0, left) / p.fizzle : 0;
      p.mesh.userData.fade = f;
      p.mesh.scale.setScalar(p.scale * (1 - f * p.shrink));
    }
  }

  /** Live pieces carrying `tag` (see ShatterOptions.tag). */
  countTag(tag: string) {
    let n = 0;
    for (const p of this.pieces) if (p.group.tag === tag) n++;
    return n;
  }

  /**
   * End every piece tagged `tag` (see ShatterOptions.tag), leaving other pieces alone. `fizzle` 0 (default)
   * removes them at once (no spark unless `spark`); a positive `fizzle` makes them fade/shrink out over that many
   * seconds first. Returns how many pieces were affected; `onGone` fires when a shatter's last piece is gone.
   */
  endTag(tag: string, { fizzle = 0, spark = false }: { fizzle?: number; spark?: boolean } = {}) {
    let n = 0;
    if (fizzle <= 0) {
      for (let i = this.pieces.length - 1; i >= 0; i--) {
        if (this.pieces[i].group.tag !== tag) continue;
        n++;
        this.removePiece(i, spark);
      }
      return n;
    }
    for (const p of this.pieces) {
      if (p.group.tag !== tag) continue;
      n++;
      if (p.life - p.age <= fizzle) continue; // already ending sooner: keep its own fade
      p.fizzle = fizzle;
      p.life = p.age + fizzle;
    }
    return n;
  }

  /** Remove everything (player death, zone reload, editor). */
  reset() {
    while (this.corpses.length) this.removeCorpse(this.corpses.length - 1);
    while (this.pieces.length) this.removePiece(this.pieces.length - 1, false);
    this.reader?.dispose();
    this.reader = undefined;
    this.readerDirty = false;
  }

  state() {
    return { pieces: this.pieces.length, corpses: this.corpses.length, cached: [...ready.keys()], ...this.stats };
  }

  /** Hold a crashing corpse up by fading lift; false once it hits the ground / level and should burst at once. */
  private crashing(c: Corpse, dt: number) {
    const crash = c.crash!;
    const v = this.physics.getLinearVelocity(c.body);
    const jolt = Math.hypot(v.x - crash.vel.x, v.y - crash.vel.y, v.z - crash.vel.z);
    // Contact: the body loses its fall speed (a velocity jump, or it stops descending even while lift holds it up).
    if (c.age > 0.02 && (jolt > 0.5 || v.y > -0.05)) return false;
    const t = fractureTuning.crash;
    const lift = t.lift * Math.max(0, 1 - Math.pow(Math.min(1, c.age / t.liftFade), t.ease)) * this.gravity();
    this.physics.applyImpulse(c.body, { x: 0, y: crash.mass * lift * dt, z: 0 });
    // What it should be doing next tick: falling (gravity minus lift), nothing else
    crash.vel.set(v.x, v.y - (this.gravity() - lift) * dt, v.z);
    return true;
  }

  private syncCorpse(c: Corpse) {
    // The holder shows last frame's pose; read the body now so the burst starts where it lies
    const xf = this.physics.createTransformReader([c.body]);
    const t = xf.read();
    c.holder.position.set(t[0], t[1], t[2]);
    c.holder.quaternion.set(t[3], t[4], t[5], t[6]);
    xf.dispose();
  }

  private removeCorpse(i: number) {
    const c = this.corpses[i];
    this.physics.destroyBody(c.body);
    c.holder.removeFromParent();
    c.dispose();
    this.corpses.splice(i, 1);
    this.readerDirty = true;
  }

  private removePiece(i: number, spark: boolean) {
    const p = this.pieces[i];
    if (spark && p.spark && this.particles) this.particles.spawn('fragment-fizzle', { position: p.mesh.position, scale: Math.min(2, 0.6 + p.scale * 0.4) });
    this.physics.destroyBody(p.body);
    p.mesh.removeFromParent(); // geometry is the cached set's, materials are shared: never disposed
    this.pieces.splice(i, 1);
    if (--p.group.left === 0) p.group.onGone?.();
    this.readerDirty = true;
  }
}

/** Overkill (hp past 0) one killing hit needs to blow up an enemy with `maxHp` (fractureTuning.overkill); Infinity = never. */
export function overkillFor(maxHp: number) {
  return fractureTuning.overkill.find((t) => maxHp <= t.maxHp)?.overkill ?? Infinity;
}
