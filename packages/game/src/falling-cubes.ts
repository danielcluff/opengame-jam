// Ambient "data overflow" rainfall for the Garbage Collection area: a pool of loose purple junk cubes (the same
// panel / hologram styles and JUNK_PURPLES palette as the hub scatter) drops from the sky around the character as
// real Box3D dynamic bodies, lands on the level/platforms, rests a few seconds, fades and recycles.
//
// - The pool lives only while the current zone is garbage-collection or garbage-collector-arena.
// - Spawn points spread in a very wide disc around the character (`spread`, default 200 m) high above them
//   (`spawnHeight`, default 200 m) so cubes are visible far in the distance. A clear cone in front of and above
//   the character (`clearCone`; 50 Q3 units ≈ 1.56 m) keeps falling columns off their head.
// - Initial spawns are split into staggered sets (`initialWaves`, default 4, one set every `waveDelay` s) so
//   the rain arrives as waves instead of all at once. Every spawn fades in from fully transparent over
//   `fadeInTime` (0.5 s).
// - Cubes use DEBRIS_CATEGORY, which the player mover / camera / companion masks ignore, and their own mask only
//   sees level geometry and props: they can never bonk, push or block the character (or enemies).
// - They are style objects only: no combat target, weapons pass by; noisy/awake bodies are kept low with damping.
//
// Rendering: cubes are drawn through one InstancedMesh per style/color bucket (per-instance fade in `aCubeFade`),
// and all panel-cube edges are packed into one dynamic LineSegments buffer (per-vertex aColor/aFade). That is a
// handful of draw calls instead of ~65 separate cube + edge objects every frame.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import {
  PROP_CATEGORY,
  hologramDepthCopy,
  setGlow,
  setTint,
  sharedDynamicEdgeMaterial,
  sharedHoloCubeSurfaceInstanced,
  sharedPanelCubeSurfaceInstanced,
  type World,
  type ZoneRuntime,
} from '@game/engine';
import type { Player } from './pmove';
import type { Flags } from './flags';
import type { Sfx } from './combat/sfx';
import { DEBRIS_CATEGORY } from './enemies/enemies';
import { JUNK_PURPLES, type JunkStyle } from './hub-junk';

/** Zones where the data-overflow cube rain is active (open-sky Garbage Collection zones). */
/** Slots per pooled style × colour mesh (the most cubes a build can put in one bucket). */
const POOL_CAPACITY = 50;

export const FALLING_CUBE_ZONES = ['garbage-collection', 'garbage-collector-arena'] as const;
const ACTIVE_ZONES = new Set<string>(FALLING_CUBE_ZONES);
/** Boss-defeated flag: once the Garbage Collection arena boss is down the cube rain shuts off for good. */
export const FALLING_CUBE_END_FLAG = 'garbage-collector-arena:done';

export const fallingCubesTuning = {
  /** Pool size: number of purple cubes in the air / resting at once. */
  count: 40,
  /** Horizontal radius around the character that cubes spawn in (m). Wide so cubes read far in the distance. */
  spread: 200,
  /** Clear cone kept in front of and above the character (m). 50 Q3 units ≈ 1.56 m. */
  clearCone: 50 / 32,
  /** Spawn altitude above the character (m): cubes appear between spawnMinFraction and 1 × spawnHeight up. */
  spawnHeight: 200,
  spawnMinFraction: 0.08,
  /** Respawns appear in the upper part of the column, out of the way above the player. */
  respawnMinFraction: 0.5,
  /** Initial spawn stagger: cubes enter in this many sets, one set every waveDelay seconds. */
  initialWaves: 4,
  waveDelay: 0.9,
  /** Cube edge length range (m). */
  sizeMin: 0.7,
  sizeMax: 2.5,
  /** Share of cubes using the panel cube material (the rest are hologram cubes). */
  panelChance: 0.62,
  /** Box3D dynamic body settings. */
  density: 0.55,
  friction: 0.65,
  restitution: 0.22,
  linearDamping: 0.05,
  angularDamping: 0.25,
  /** Initial fall speed range (m/s, downward added to gravity) and horizontal drift (m/s). */
  fallSpeedMin: 1.5,
  fallSpeedMax: 4,
  drift: 1.2,
  /** Seconds a cube must rest before it fades out (plus a random 0..settleJitter). */
  settleTime: 3.5,
  settleJitter: 2.5,
  /** Seconds a cube takes to fade in from fully transparent after spawning at the top. */
  fadeInTime: 0.5,
  /** Seconds the fade/shrink-out lasts before the cube respawns high above. */
  fadeTime: 0.55,
  /** Recycle when farther than spread + farMargin from the character horizontally (m). */
  farMargin: 10,
  /** Recycle when this far below the character's feet (m). */
  fallMargin: 70,
  /** Hard lifetime cap (s), so nothing lingers forever. */
  maxAge: 35,
  /** Minimum downward speed (m/s) for a cube's first hard landing to play the impact thud. */
  impactSpeed: 6,
  /** Minimum downward speed (m/s) for a later bounce to play the lighter clink. */
  bounceSpeed: 1.2,
};

/** Collision mask of a falling cube: level geometry (bit 0) and dynamic props only — never characters. */
const COLLIDE_MASK = (0x1 | PROP_CATEGORY) >>> 0;

/** Unit cube corners in bit order (bit0 = +x, bit1 = +y, bit2 = +z), and its 12 edge endpoint pairs. */
const CORNER_SIGNS = [-1, -1, -1, 1, -1, -1, -1, 1, -1, 1, 1, -1, -1, -1, 1, 1, -1, 1, -1, 1, 1, 1, 1, 1] as const;
const EDGE_PAIRS = [0, 1, 0, 2, 0, 4, 1, 3, 1, 5, 2, 3, 2, 6, 3, 7, 4, 5, 4, 6, 5, 7, 6, 7] as const;
/** 24 edge vertices (12 segments) written per panel cube. */
const EDGE_VERTS_PER_CUBE = EDGE_PAIRS.length;

const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomQuat(rng: () => number): [number, number, number, number] {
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

interface CubeBucket {
  style: JunkStyle;
  color: number;
  mesh: THREE.InstancedMesh;
  geometry: THREE.BoxGeometry;
  fade: THREE.InstancedBufferAttribute;
  /** Linear edge tint (×1.8), panels only. */
  edgeColor: THREE.Color | null;
  capacity: number;
  nextSlot: number;
}

interface RainCube {
  /** Box3D body handle; -1 while this cube waits for its initial wave. */
  body: number;
  /** Instanced batch and fixed slot this cube owns. */
  bucket: CubeBucket;
  slot: number;
  size: number;
  /** Seconds spent (nearly) at rest; drives the settle fade and respawn. */
  rest: number;
  /** Threshold for this cube (settleTime + random jitter). */
  restFor: number;
  age: number;
  /** Remaining fade/shrink time before this cube respawns (0 = fully present). */
  fading: number;
  /** Remaining spawn fade-in time (0 = fully opaque). */
  fadeIn: number;
  /** Seconds until this cube's initial wave spawns (0 = spawned). */
  pending: number;
  /** Last tick's vertical velocity (m/s), to spot landings and bounces. */
  prevVy: number;
  /** Its first hard landing has played the impact thud. */
  landed: boolean;
  /** Age (s) of the last bounce clink, to avoid double triggers. */
  lastBounce: number;
}

export class FallingCubes {
  private zone: ZoneRuntime | null = null;
  private cubes: RainCube[] = [];
  /** Cubes with live bodies, in the same order as `reader`'s handles. */
  private active: RainCube[] = [];
  private reader?: ReturnType<Physics['createTransformReader']>;
  private group = new THREE.Group();
  private buckets: CubeBucket[] = [];
  /**
   * One instanced mesh per style × colour, made once and kept for the game's life: every new InstancedMesh builds
   * its own shaders (three keys them by object), so rebuilding them on each GC zone change hitched each arrival.
   * Each holds POOL_CAPACITY slots; unused slots stay collapsed.
   */
  private pool = new Map<string, { mesh: THREE.InstancedMesh; geometry: THREE.BoxGeometry; fade: THREE.InstancedBufferAttribute }>();
  private edges?: THREE.LineSegments;
  private edgeGeo?: THREE.BufferGeometry;
  private edgePos?: THREE.BufferAttribute;
  private edgeCol?: THREE.BufferAttribute;
  private edgeFade?: THREE.BufferAttribute;
  private rng = mulberry32(0x0f411c0b);
  private soundCooldown = 0;
  stats = { count: 0, falling: 0, resting: 0, fading: 0, pending: 0 };

  constructor(
    private physics: Physics,
    private world: World,
    private player: Player,
    scene: THREE.Scene,
    private flags: Flags,
    /** Camera/character heading (yaw, radians): the forward axis of the clear cone. */
    private yaw: () => number,
    private sfx?: Sfx,
  ) {
    this.group.name = 'falling-purple-cubes';
    this.group.visible = false;
    scene.add(this.group);
    for (const style of ['panels', 'hologram'] as JunkStyle[]) for (const color of JUNK_PURPLES) this.poolMesh(style, color);
  }

  /** The pooled meshes, for the zone shader warm-up (ZoneWarmer) of the zones that show the rain. */
  warmRoots(zone: string): THREE.Object3D[] {
    return ACTIVE_ZONES.has(zone) ? [this.group] : [];
  }

  private poolMesh(style: JunkStyle, color: number) {
    const key = `${style}:${color}`;
    let e = this.pool.get(key);
    if (e) return e;
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const fade = new THREE.InstancedBufferAttribute(new Float32Array(POOL_CAPACITY), 1);
    fade.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aCubeFade', fade);
    const material = style === 'panels' ? sharedPanelCubeSurfaceInstanced() : sharedHoloCubeSurfaceInstanced();
    const mesh = new THREE.InstancedMesh(geometry, material, POOL_CAPACITY);
    if (style === 'panels') setTint(mesh, color);
    else {
      setGlow(mesh, color, 1.6);
      mesh.renderOrder = 1; // after glass/stream surf ramps; hidden only by opaque geometry (opaqueVisibility)
      mesh.add(hologramDepthCopy());
    }
    mesh.name = `falling-cubes:${style}:${color.toString(16)}`;
    mesh.count = POOL_CAPACITY;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.collapse(mesh, fade);
    this.group.add(mesh);
    e = { mesh, geometry, fade };
    this.pool.set(key, e);
    return e;
  }

  /** Every slot collapsed (hidden, valid w = 1) and faded out. */
  private collapse(mesh: THREE.InstancedMesh, fade: THREE.InstancedBufferAttribute) {
    const mats = mesh.instanceMatrix.array as Float32Array;
    mats.fill(0);
    for (let i = 0; i < POOL_CAPACITY; i++) mats[i * 16 + 15] = 1;
    mesh.instanceMatrix.needsUpdate = true;
    (fade.array as Float32Array).fill(0);
    fade.needsUpdate = true;
  }

  /** Drop every body and cube (zone change / new game / reset). Rebuilds on the next active tick. */
  reset() {
    this.clear();
  }

  state() {
    return {
      zone: this.zone?.id ?? null,
      active: !this.flags.has(FALLING_CUBE_END_FLAG) && !!this.zone && ACTIVE_ZONES.has(this.zone.id),
      ...this.stats,
      tuning: fallingCubesTuning,
    };
  }

  /** Fixed-tick logic: activate for GC zones, spawn/recycle cubes, fade settled ones. */
  tick(dt: number) {
    this.soundCooldown = Math.max(0, this.soundCooldown - dt);
    const cur = this.world.current;
    if (cur !== this.zone) {
      this.clear();
      this.zone = cur;
      if (cur && ACTIVE_ZONES.has(cur.id) && !this.flags.has(FALLING_CUBE_END_FLAG)) this.build();
    }
    const active = !this.flags.has(FALLING_CUBE_END_FLAG) && !!this.zone && ACTIVE_ZONES.has(this.zone.id);
    if (!active) {
      // Boss defeated (or left the GC zones): drop the cubes/bodies so the effect goes away completely.
      if (this.cubes.length) this.clear();
      if (this.group.visible) this.group.visible = false;
      return;
    }
    this.group.visible = true;
    if (!this.cubes.length) this.build();
    const t = fallingCubesTuning;
    const px = this.player.position.x;
    const py = this.player.position.y;
    const pz = this.player.position.z;
    let pending = 0;
    let spawnedWave = false;
    for (let i = 0; i < this.cubes.length; i++) {
      const c = this.cubes[i];
      if (c.pending > 0) {
        c.pending -= dt;
        if (c.pending > 0) {
          pending++;
          continue;
        }
        this.spawnInitial(c);
        spawnedWave = true;
        continue;
      }
      if (c.body < 0) {
        this.spawnInitial(c);
        spawnedWave = true;
      }
    }
    if (spawnedWave || (this.active.length === 0 && this.cubes.some((c) => c.body >= 0))) this.rebuildReader();
    const xf = this.reader?.read();
    let falling = 0, resting = 0, fading = 0;
    for (let i = 0; i < this.active.length && xf; i++) {
      const c = this.active[i];
      c.age += dt;
      if (c.fadeIn > 0) c.fadeIn = Math.max(0, c.fadeIn - dt);
      if (c.fading > 0) {
        c.fading -= dt;
        fading++;
        // Hold the fading cube still (no slide) while it shrinks/fades out.
        if (this.physics.isAwake(c.body)) {
          this.physics.setLinearVelocity(c.body, { x: 0, y: 0, z: 0 });
          this.physics.setAngularVelocity(c.body, { x: 0, y: 0, z: 0 });
        }
        if (c.fading <= 0) this.respawn(c, false);
        continue;
      }
      const x = xf[i * 7], y = xf[i * 7 + 1], z = xf[i * 7 + 2];
      const dx = x - px, dz = z - pz;
      const far = Math.hypot(dx, dz) > t.spread + t.farMargin + c.size;
      const below = y < py - t.fallMargin;
      const v = this.physics.getLinearVelocity(c.body);
      if (c.prevVy < -0.5 && v.y > c.prevVy + 0.6 && c.age > 0.1) {
        const impactSpeed = -c.prevVy;
        if (!c.landed) {
          if (impactSpeed >= t.impactSpeed) {
            c.landed = true;
            if (this.soundCooldown <= 0) {
              const size01 = (c.size - t.sizeMin) / Math.max(0.01, t.sizeMax - t.sizeMin);
              this.sfx?.playCubeImpact({ x, y, z }, size01);
              this.soundCooldown = 0.035;
            }
          }
        } else if (impactSpeed >= t.bounceSpeed && c.age - c.lastBounce > 0.06 && this.soundCooldown <= 0) {
          c.lastBounce = c.age;
          this.sfx?.playCubeBounce({ x, y, z });
          this.soundCooldown = 0.04;
        }
      }
      c.prevVy = v.y;
      const speed = Math.hypot(v.x, v.y, v.z);
      if (speed < 0.45) c.rest += dt;
      else c.rest = 0;
      const expired = far || below || c.rest >= c.restFor || c.age >= t.maxAge;
      if (expired) {
        c.fading = t.fadeTime;
        fading++;
        if (speed < 0.45) {
          this.physics.setLinearVelocity(c.body, { x: 0, y: 0, z: 0 });
          this.physics.setAngularVelocity(c.body, { x: 0, y: 0, z: 0 });
        }
      } else if (speed < 0.45) resting++;
      else falling++;
    }
    this.stats.count = this.cubes.length;
    this.stats.falling = falling;
    this.stats.resting = resting;
    this.stats.fading = fading;
    this.stats.pending = pending;
  }

  /** Per-frame: copy physics body transforms into the instanced cube batches and the shared edge buffer. */
  render() {
    if (!this.reader || !this.group.visible) return;
    const xf = this.reader.read();
    const t = fallingCubesTuning;
    const ePos = this.edgePos?.array as Float32Array | undefined;
    const eCol = this.edgeCol?.array as Float32Array | undefined;
    const eFade = this.edgeFade?.array as Float32Array | undefined;
    let edgeVert = 0;
    for (let i = 0; i < this.active.length; i++) {
      const c = this.active[i];
      const o = i * 7;
      const x = xf[o], y = xf[o + 1], z = xf[o + 2];
      const qx = xf[o + 3], qy = xf[o + 4], qz = xf[o + 5], qw = xf[o + 6];
      const k = c.fading > 0 ? Math.max(0.001, c.fading / t.fadeTime) : 1;
      const scale = c.size * k;
      const fadeIn = t.fadeInTime > 0 && c.fadeIn > 0 ? Math.max(0, 1 - c.fadeIn / t.fadeInTime) : 1;
      const fadeOut = c.fading > 0 ? Math.min(1, Math.max(0, c.fading / t.fadeTime)) : 1;
      const alpha = fadeIn * fadeOut;
      const bucket = c.bucket;
      const arr = bucket.mesh.instanceMatrix.array as Float32Array;
      const slot = c.slot;
      if (alpha > 0.002) {
        _pos.set(x, y, z);
        _quat.set(qx, qy, qz, qw);
        _scale.setScalar(scale);
        _mat.compose(_pos, _quat, _scale);
        _mat.toArray(arr, slot * 16);
        bucket.fade.array[slot] = alpha;
        // Panel cubes: append this cube's 12 edges to the shared dynamic line buffer (in the same pose/scale).
        if (bucket.edgeColor && ePos && eCol && eFade) {
          const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
          const xx = qx * x2, xy = qx * y2, xz = qx * z2;
          const yy = qy * y2, yz = qy * z2, zz = qz * z2;
          const wx = qw * x2, wy = qw * y2, wz = qw * z2;
          const r00 = 1 - (yy + zz), r01 = xy - wz, r02 = xz + wy;
          const r10 = xy + wz, r11 = 1 - (xx + zz), r12 = yz - wx;
          const r20 = xz - wy, r21 = yz + wx, r22 = 1 - (xx + yy);
          const col = bucket.edgeColor;
          const h = scale * 0.5;
          for (let e = 0; e < EDGE_PAIRS.length; e += 2) {
            for (let s = 0; s < 2; s++) {
              const corner = EDGE_PAIRS[e + s] * 3;
              const lx = CORNER_SIGNS[corner] * h, ly = CORNER_SIGNS[corner + 1] * h, lz = CORNER_SIGNS[corner + 2] * h;
              const v = edgeVert++;
              const vi = v * 3;
              ePos[vi] = x + r00 * lx + r01 * ly + r02 * lz;
              ePos[vi + 1] = y + r10 * lx + r11 * ly + r12 * lz;
              ePos[vi + 2] = z + r20 * lx + r21 * ly + r22 * lz;
              eCol[vi] = col.r;
              eCol[vi + 1] = col.g;
              eCol[vi + 2] = col.b;
              eFade[v] = alpha;
            }
          }
        }
      } else {
        const base = slot * 16;
        arr.fill(0, base, base + 16);
        arr[base + 15] = 1; // valid collapsed matrix at the origin (w stays 1)
        bucket.fade.array[slot] = 0;
      }
    }
    for (const b of this.buckets) {
      b.mesh.instanceMatrix.needsUpdate = true;
      b.fade.needsUpdate = true;
    }
    if (this.edges && this.edgeGeo) {
      this.edgeGeo.setDrawRange(0, edgeVert);
      this.edges.visible = edgeVert > 0;
      if (edgeVert > 0) {
        if (this.edgePos) this.edgePos.needsUpdate = true;
        if (this.edgeCol) this.edgeCol.needsUpdate = true;
        if (this.edgeFade) this.edgeFade.needsUpdate = true;
      }
    }
  }

  private build() {
    this.clear();
    const t = fallingCubesTuning;
    const count = Math.max(20, Math.min(50, Math.round(t.count)));
    const waves = Math.max(1, Math.min(8, Math.round(t.initialWaves)));
    const delay = Math.max(0, t.waveDelay);
    const specs: { style: JunkStyle; color: number; size: number; restFor: number; wave: number }[] = [];
    for (let i = 0; i < count; i++) {
      const style: JunkStyle = this.rng() < t.panelChance ? 'panels' : 'hologram';
      const color = JUNK_PURPLES[Math.floor(this.rng() * JUNK_PURPLES.length)];
      const lo = Math.min(t.sizeMin, t.sizeMax), hi = Math.max(t.sizeMin, t.sizeMax);
      const size = lo + (hi - lo) * this.rng();
      // Round-robin sets so every wave mixes styles and sizes; wave 0 starts at once.
      specs.push({ style, color, size, restFor: t.settleTime + this.rng() * t.settleJitter, wave: i % waves });
    }
    const counts = new Map<string, number>();
    for (const s of specs) {
      const key = `${s.style}:${s.color}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const byKey = new Map<string, CubeBucket>();
    let panelCapacity = 0;
    for (const [key, capacity] of counts) {
      const sep = key.indexOf(':');
      const style = key.slice(0, sep) as JunkStyle;
      const color = Number(key.slice(sep + 1));
      const { mesh, geometry, fade } = this.poolMesh(style, color);
      this.collapse(mesh, fade);
      mesh.visible = true;
      const bucket: CubeBucket = {
        style, color, mesh, geometry, fade,
        edgeColor: style === 'panels' ? new THREE.Color(color).multiplyScalar(1.8) : null,
        capacity, nextSlot: 0,
      };
      byKey.set(key, bucket);
      this.buckets.push(bucket);
      if (style === 'panels') panelCapacity += capacity;
    }
    for (const s of specs) {
      const bucket = byKey.get(`${s.style}:${s.color}`)!;
      const cube: RainCube = {
        body: -1, bucket, slot: bucket.nextSlot++, size: s.size,
        rest: 0, restFor: s.restFor, age: 0, fading: 0, fadeIn: 0,
        pending: s.wave * delay, prevVy: 0, landed: false, lastBounce: -1,
      };
      this.cubes.push(cube);
      if (cube.pending <= 0) this.spawnInitial(cube);
    }
    if (panelCapacity > 0) {
      const verts = panelCapacity * EDGE_VERTS_PER_CUBE;
      const geo = new THREE.BufferGeometry();
      this.edgePos = new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage);
      this.edgeCol = new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage);
      this.edgeFade = new THREE.BufferAttribute(new Float32Array(verts), 1).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', this.edgePos);
      geo.setAttribute('aColor', this.edgeCol);
      geo.setAttribute('aFade', this.edgeFade);
      geo.setDrawRange(0, 0);
      const lines = new THREE.LineSegments(geo, sharedDynamicEdgeMaterial());
      lines.name = 'falling-cubes:edges';
      lines.frustumCulled = false;
      lines.visible = false;
      this.edges = lines;
      this.edgeGeo = geo;
      this.group.add(lines);
    }
    this.rebuildReader();
    this.group.visible = true;
    this.stats = { count: this.cubes.length, falling: 0, resting: 0, fading: 0, pending: this.cubes.filter((c) => c.pending > 0).length };
  }

  /** Rebuild the transform reader / active list after a wave spawns bodies. */
  private rebuildReader() {
    this.reader?.dispose();
    this.active = this.cubes.filter((c) => c.body >= 0);
    this.reader = this.active.length ? this.physics.createTransformReader(this.active.map((c) => c.body)) : undefined;
  }

  /** A wave has arrived: create the cube's body and drop it at the top. */
  private spawnInitial(c: RainCube) {
    c.pending = 0;
    if (c.body < 0) {
      const t = fallingCubesTuning;
      const body = this.physics.createBody(BodyType.Dynamic, { x: 0, y: 0, z: 0 });
      this.physics.addBox(
        body,
        { x: c.size / 2, y: c.size / 2, z: c.size / 2 },
        { density: t.density, friction: t.friction, restitution: t.restitution, category: DEBRIS_CATEGORY, mask: COLLIDE_MASK },
      );
      this.physics.setDamping(body, t.linearDamping, t.angularDamping);
      c.body = body;
    }
    this.respawn(c, true);
  }

  /** Place a cube high above a fresh spot around the character, avoiding the clear cone. */
  private respawn(c: RainCube, initial: boolean) {
    const t = fallingCubesTuning;
    const px = this.player.position.x;
    const py = this.player.position.y;
    const pz = this.player.position.z;
    const yaw = this.yaw();
    const r = c.size * 0.9; // horizontal half-diagonal of the tilted cube (max axis projection ~0.87 size)
    let x = px, z = pz;
    for (let attempt = 0; attempt < 32; attempt++) {
      const a = this.rng() * Math.PI * 2;
      const rad = t.spread * Math.sqrt(this.rng());
      x = px + Math.cos(a) * rad;
      z = pz + Math.sin(a) * rad;
      if (!this.inClearZone(x, z, px, pz, yaw, r)) break;
    }
    // If every candidate was rejected (tiny spread), push it out along the right side of the clear cone.
    if (this.inClearZone(x, z, px, pz, yaw, r)) {
      const rx = Math.cos(yaw), rz = -Math.sin(yaw); // camera right
      const d = t.clearCone + r + 0.5;
      x = px + rx * d;
      z = pz + rz * d;
    }
    const frac = initial ? t.spawnMinFraction + (1 - t.spawnMinFraction) * this.rng()
      : t.respawnMinFraction + (1 - t.respawnMinFraction) * this.rng();
    const y = py + t.spawnHeight * frac;
    const q = randomQuat(this.rng);
    this.physics.setTransform(c.body, { x, y, z }, { x: q[0], y: q[1], z: q[2], w: q[3] });
    this.physics.setLinearVelocity(c.body, {
      x: (this.rng() - 0.5) * 2 * t.drift,
      y: -(t.fallSpeedMin + (t.fallSpeedMax - t.fallSpeedMin) * this.rng()),
      z: (this.rng() - 0.5) * 2 * t.drift,
    });
    this.physics.setAngularVelocity(c.body, {
      x: (this.rng() - 0.5) * 2.4,
      y: (this.rng() - 0.5) * 2.4,
      z: (this.rng() - 0.5) * 2.4,
    });
    c.rest = 0;
    c.age = 0;
    c.fading = 0;
    c.fadeIn = Math.max(0, t.fadeInTime);
    c.restFor = t.settleTime + this.rng() * t.settleJitter;
    c.prevVy = 0;
    c.landed = false;
    c.lastBounce = -1;
  }

  /**
   * Is the vertical fall column at (x, z) inside the space kept clear around the character: a cylinder directly
   * above them plus a cone opening forward (camera facing) and above, both inflated by the cube's reach `r`.
   */
  private inClearZone(x: number, z: number, px: number, pz: number, yaw: number, r: number) {
    const clear = fallingCubesTuning.clearCone;
    const dx = x - px, dz = z - pz;
    const above = clear + r;
    if (dx * dx + dz * dz < above * above) return true;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const ahead = dx * fx + dz * fz;
    const side = Math.abs(dx * fz - dz * fx);
    if (ahead > -r && ahead < clear * 1.5 + r) {
      // Cone half-angle ~37° from the forward axis, widened a little just in front of the body.
      const radius = Math.max(0, ahead + r) * 0.75 + r;
      if (side < radius) return true;
    }
    return false;
  }

  private clear() {
    this.reader?.dispose();
    this.reader = undefined;
    for (const c of this.cubes) if (c.body >= 0) this.physics.destroyBody(c.body);
    for (const b of this.buckets) b.mesh.visible = false; // pooled: kept for the next build
    this.buckets = [];
    if (this.edges) {
      this.edges.removeFromParent();
      this.edges = undefined;
    }
    this.edgeGeo?.dispose();
    this.edgeGeo = undefined;
    this.edgePos = this.edgeCol = this.edgeFade = undefined;
    this.cubes = [];
    this.active = [];
    this.group.visible = false;
    this.stats = { count: 0, falling: 0, resting: 0, fading: 0, pending: 0 };
  }
}
