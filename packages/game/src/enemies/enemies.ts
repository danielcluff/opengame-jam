// Trash mobs: Bit Crawlers (swarming ground chargers that explode) and Glitch Drones (flyers that
// hold a position and shoot slow bolts). Spawned in waves by `enemySpawn` zone entities.
//
// Spawner waves start unaware: they patrol (`waypoint` chain or `patrolVolume`) or idle near the spawn
// until one notices the player (in `aggro` range with line of sight, or hurt), which alerts the wave.
// Aware drones hover steadily; under fire they slowly drift sideways out of the line of fire.
//
// Enemies are kinematic Box3D spheres on their own collision category, so weapon rays and
// projectiles hit them but the player mover and camera ignore them. AI runs in the fixed tick.

import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BodyType, type Physics } from '@game/box3d-wasm';
import { eulerQuat, pbrCharacterMaterial } from '@game/engine';
import droneModelUrl from '../../../../art/characters/enemy-sentinel-game.glb?url';
import type { Entity, ZoneSet } from '@game/engine';
import type { Combat, CombatTarget, TargetProvider } from '../combat/combat';
import { capsule, type Player } from '../pmove';
import { KNOCKBACK_PER_DAMAGE, WEAPONS, type ProjectileDef } from '../combat/weapons';

/** Collision category bit for enemies (exclude it from the player mover / camera masks). */
export const ENEMY_CATEGORY = 0x4;
/** Collision category of broken-prop debris (see props.ts). */
export const DEBRIS_CATEGORY = 0x20;
/** Query mask for the player's mover, the camera and drops: ignores enemies and debris. */
export const NO_ENEMIES = (0xffffffff ^ ENEMY_CATEGORY ^ DEBRIS_CATEGORY) >>> 0;

/** The drone model is scaled so its widest side (the wingspan) is this many meters. */
const DRONE_MODEL_WIDTH = 4;
/**
 * Drone hitbox: the body sphere (enemyTuning.drone.radius) plus a flat box over the wings, on the same body.
 * Half extents (m) in the drone's frame: x across the wings (half the wingspan), y thickness, z front to back.
 */
const DRONE_WING_HALF = { x: DRONE_MODEL_WIDTH / 2, y: 0.12, z: 0.5 };
/** The body sphere's center sits this far above the drone's position (the model's hull is above its middle). */
const DRONE_BODY_Y = 0.1;
/** The wing box sits on the two-thirds line of the body sphere (a third of the radius above its center). */
const droneWingY = () => DRONE_BODY_Y + enemyTuning.drone.radius / 3;
/** Height of the hitbox center above `e.pos`. */
const bodyY = (e: { kind: EnemyKind }) => (e.kind === 'drone' ? DRONE_BODY_Y : 0);
/** Emissive multiplier for the drone model (above the bloom threshold, so it glows). */
const DRONE_EMISSIVE_BOOST = 4;
/** Which way the drone model's nose points in the glTF (yaw, radians, added so it faces -Z). */
const DRONE_MODEL_YAW = 0;

/** Debug hitbox outlines (see EnemySystem.hitboxes): unit sphere as three great circles, unit box edges. */
let hitboxGeo: { sphere: THREE.BufferGeometry; box: THREE.BufferGeometry; material: THREE.LineBasicMaterial } | null = null;
function hitboxAssets() {
  if (hitboxGeo) return hitboxGeo;
  const pts: THREE.Vector3[] = [];
  const N = 32;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2,
      b = ((i + 1) / N) * Math.PI * 2;
    const c = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
    pts.push(new THREE.Vector3(c[0], c[1], 0), new THREE.Vector3(c[2], c[3], 0)); // XY
    pts.push(new THREE.Vector3(c[0], 0, c[1]), new THREE.Vector3(c[2], 0, c[3])); // XZ
    pts.push(new THREE.Vector3(0, c[0], c[1]), new THREE.Vector3(0, c[2], c[3])); // YZ
  }
  hitboxGeo = {
    sphere: new THREE.BufferGeometry().setFromPoints(pts),
    box: new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    material: new THREE.LineBasicMaterial({ color: 0x00ff66, depthTest: false, transparent: true, toneMapped: false }),
  };
  return hitboxGeo;
}

export type EnemyKind = 'crawler' | 'drone';

export const enemyTuning = {
  crawler: {
    hp: 30,
    radius: 0.45,
    speed: 7,
    accel: 30,
    /** Explodes when this close to the player's center. */
    explodeRange: 1.4,
    explodeRadius: 2.5,
    explodeDamage: 15,
    knockback: 6,
    /** Walking speed while patrolling (unaware). */
    patrolSpeed: 3,
    /** Telegraph: once armed it slows, flashes and swells, then explodes after this many seconds. */
    fuse: 0.35,
    /** Loot rolled on a player kill (first match wins). */
    drops: [{ item: 'healthSmall', chance: 0.2 }] as Drop[],
    color: 0xff3355,
  },
  drone: {
    hp: 50,
    radius: 0.6,
    /** Top speed and acceleration while aware (it eases toward its hold point, never darts). */
    speed: 4,
    accel: 4,
    /** Hover height above the player. */
    hover: [3, 6] as [number, number],
    /** Preferred distance from the player. */
    range: [10, 18] as [number, number],
    /** Distance/height may be off by this much (m) before the hold point starts creeping back. */
    rangeSlack: 5,
    heightSlack: 2,
    /** Speed (m/s) the hold point creeps at to get back into range, or toward the player when it can't see them. */
    reposition: 1.5,
    /** Under fire: the hold point slides sideways at up to this speed (m/s). */
    dodgeSpeed: 2.5,
    /** Heat added per hit (seconds of full-speed dodging), its cap, and how fast it cools (per second). */
    dodgeHeat: 1.2,
    dodgeHeatMax: 3,
    dodgeCool: 1,
    /** Patrol (unaware) speed and acceleration. */
    patrolSpeed: 3.5,
    patrolAccel: 3,
    /** Turn rate toward its facing (1/s). */
    turnRate: 3,
    /** Aware drones closer than this (m) ease apart, at up to `spreadSpeed` (m/s). */
    spread: 7,
    spreadSpeed: 1.5,
    /** A drone with another one within this distance (m) of its line of fire to the player slides out of line. */
    clearLine: 1.8,
    clearSpeed: 1.5,
    /** Seconds between bursts (from the end of one to the telegraph of the next). */
    fireInterval: [3.5, 5.5] as [number, number],
    /** Buffer Overflow (the player's plasma gun) bursts: shots per burst, seconds between them. */
    burst: 3,
    burstGap: 0.18,
    /** The player's plasma, scaled for an enemy: slower (dodgeable) and weaker; bolts drawn bigger to read at range. */
    plasmaSpeedScale: 0.5,
    plasmaDamageScale: 0.5,
    plasmaSizeScale: 1.6,
    /** After a burst: slide to a new spot this far away (m), at `relocateSpeed` (m/s). */
    relocate: [2, 4] as [number, number],
    relocateSpeed: 1.8,
    /** Boss bolts (`fireBolt`). */
    projectileDamage: 10,
    projectileRadius: 0.25,
    /** Glows this long before each shot. */
    charge: 0.4,
    drops: [
      { item: 'armorShard', chance: 0.3 },
      { item: 'ammo', chance: 0.35 },
    ] as Drop[],
    color: 0x33ccff,
  },
  gravity: 25,
  /** Seconds between "can it see the player" checks while unaware. */
  senseInterval: 0.25,
};

type SpawnDef = Extract<Entity, { type: 'enemySpawn' }>;
type PickupItem = Extract<Entity, { type: 'pickup' }>['item'];
interface Drop {
  item: PickupItem;
  chance: number;
}

export type Patrol =
  | { kind: 'path'; points: THREE.Vector3[]; waits: number[]; loop: boolean }
  | { kind: 'volume'; center: THREE.Vector3; size: THREE.Vector3; quat: THREE.Quaternion; wait: [number, number] };

export interface SpawnOptions {
  /** Starts aware of the player (default: true without a spawner, false for spawner waves). */
  aware?: boolean;
  patrol?: Patrol | null;
  /** Notice distance (m). */
  aggro?: number;
}

interface Enemy {
  id: string;
  kind: EnemyKind;
  hp: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  body: number;
  shape: number;
  /** Drone wing box (second shape on the same body). */
  wing?: number;
  spawner: string | null;
  fireT: number;
  hover: number;
  range: number;
  flash: number;
  /** Knows where the player is (engaged). */
  aware: boolean;
  aggro: number;
  senseT: number;
  home: THREE.Vector3;
  patrol: Patrol | null;
  /** This enemy's offset from the path (so a wave doesn't walk single file through one point). */
  offset: THREE.Vector3;
  /** Path index and walking direction (open paths go back and forth). */
  pi: number;
  pdir: 1 | -1;
  /** Current patrol goal, seconds left before giving up on it, seconds to linger after reaching it. */
  goal: THREE.Vector3 | null;
  goalT: number;
  wait: number;
  /** Drone: where it holds while aware; slow drift direction under fire; recent damage (s of dodging). */
  anchor: THREE.Vector3;
  dodge: THREE.Vector3;
  heat: number;
  /** Seconds it has not seen the player (aware drone). */
  blind: number;
  yaw: number;
  /** Crawler tumble angle (rolls with distance travelled). */
  roll: number;
  phase: number;
  grounded: boolean;
  /** Crawler: seconds left on the fuse once armed (-1 = not armed). */
  fuse: number;
  /** Drone: seconds left charging the next burst (-1 = not charging). */
  charging: number;
  /** Drone: shots left in the current burst, seconds to the next one. */
  shots: number;
  shotT: number;
  /** Drone: where it slides to after a burst (null = staying put). */
  relocate: THREE.Vector3 | null;
}

interface Bolt {
  /** Where it was fired from (damage direction indicator). */
  origin: THREE.Vector3;
  damage: number;
  /** Hit radius. */
  radius: number;
  color: number;
  /** Splash where it hits the world (0 = none). */
  splashDamage: number;
  splashRadius: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mesh: THREE.Mesh;
}

interface SpawnerState {
  active: boolean;
  alive: Set<string>;
  readyAt: number;
}

const CAPACITY = 256;

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class EnemySystem {
  readonly enemies = new Map<string, Enemy>();
  /** Counters for tests and tuning. */
  stats = { spawned: 0, killed: 0, exploded: 0, boltsFired: 0, boltHits: 0, damageToPlayer: 0, drops: 0 };

  private byShape = new Map<number, string>();
  private spawners = new Map<string, SpawnerState>();
  private bolts: Bolt[] = [];
  private time = 0;
  private nextId = 1;
  private rng = mulberry32(7);
  private meshes: Record<EnemyKind, THREE.InstancedMesh>;
  private dummy = new THREE.Object3D();
  private white = new THREE.Color(0xffffff);
  /** Instance color of a flashing model (> 1 brightens its textured base color). */
  private hot = new THREE.Color(4, 4, 4);
  private modelLoaded = false;
  /** Outline each enemy's hitboxes (debug): body sphere, and the drone's wing box. Toggled with H in dev builds. */
  hitboxes = false;
  private hitboxViews = new Map<string, THREE.Group>();

  constructor(
    private physics: Physics,
    private world: ZoneSet,
    private player: Player,
    private combat: Combat,
    private scene: THREE.Scene,
  ) {
    const make = (geo: THREE.BufferGeometry, color: number) => {
      const m = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), CAPACITY);
      m.frustumCulled = false;
      m.count = 0;
      for (let i = 0; i < CAPACITY; i++) m.setColorAt(i, new THREE.Color(color));
      scene.add(m);
      return m;
    };
    this.meshes = {
      crawler: make(new THREE.IcosahedronGeometry(enemyTuning.crawler.radius, 0), enemyTuning.crawler.color),
      drone: make(new THREE.OctahedronGeometry(enemyTuning.drone.radius, 0), enemyTuning.drone.color),
    };
    combat.addTargets(this.provider());
  }

  /**
   * Swap the drone's placeholder octahedron for the Sentinel model (art/characters/enemy-sentinel-game.glb).
   * Await before the shader warm-up so its material compiles behind the loading screen.
   */
  async load() {
    const gltf = await new GLTFLoader().loadAsync(droneModelUrl);
    gltf.scene.updateMatrixWorld(true);
    let mesh: THREE.Mesh | undefined;
    gltf.scene.traverse((o) => {
      if (!mesh && (o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh;
    });
    if (!mesh) throw new Error('enemy-sentinel-game.glb has no mesh');
    const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    geo.computeBoundingBox();
    const box = geo.boundingBox!;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    geo.translate(-center.x, -center.y, -center.z);
    geo.rotateY(Math.PI); // the eye is on the model's +Z side; entities face -Z (like the camera yaw)
    geo.scale(...(new Array(3).fill(DRONE_MODEL_WIDTH / Math.max(size.x, size.z)) as [number, number, number]));
    const drone = this.meshes.drone;
    drone.geometry.dispose(); // the placeholder is only used here
    drone.geometry = geo;
    // Instance color multiplies the base color: white = as authored; the hit flash pushes it above 1
    drone.material = pbrCharacterMaterial(mesh.material as THREE.MeshStandardMaterial, DRONE_EMISSIVE_BOOST);
    for (let i = 0; i < CAPACITY; i++) drone.setColorAt(i, this.white);
    this.modelLoaded = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Spawning

  /** Remove every enemy and bolt, and reset spawners (player death, zone reload, editor). */
  reset() {
    for (const id of [...this.enemies.keys()]) this.remove(id);
    for (const b of this.bolts) this.combat.vfx.remove(b.mesh);
    this.bolts = [];
    this.spawners.clear();
  }

  /** Spawn `count` enemies around a point (spawners and tools). Returns their ids. */
  spawn(kind: EnemyKind, at: THREE.Vector3, count = 1, radius = 0, spawner: string | null = null, opts: SpawnOptions = {}) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const a = this.rng() * Math.PI * 2;
      const r = Math.sqrt(this.rng()) * radius;
      const p = new THREE.Vector3(at.x + Math.cos(a) * r, at.y, at.z + Math.sin(a) * r);
      const ground = this.groundBelow(p.clone().setY(at.y + 10), 40);
      const t = enemyTuning[kind];
      if (kind === 'crawler') p.y = (ground ?? at.y) + t.radius;
      else p.y = (ground ?? at.y) + enemyTuning.drone.hover[1];
      const id = `${kind}-${this.nextId++}`;
      const body = this.physics.createBody(BodyType.Kinematic, p);
      const shape = this.physics.addSphere(body, t.radius, { category: ENEMY_CATEGORY, density: 0 }, { x: 0, y: bodyY({ kind }), z: 0 });
      const wing =
        kind === 'drone'
          ? this.physics.addBox(body, DRONE_WING_HALF, { category: ENEMY_CATEGORY, density: 0 }, { p: { x: 0, y: droneWingY(), z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } })
          : undefined;
      const spread = Math.min(radius, 2);
      const e: Enemy = {
        id, kind, hp: t.hp, pos: p, vel: new THREE.Vector3(), body, shape, wing, spawner,
        fireT: this.between(enemyTuning.drone.fireInterval), hover: this.between(enemyTuning.drone.hover),
        range: this.between(enemyTuning.drone.range), flash: 0, grounded: false, fuse: -1, charging: -1, shots: 0, shotT: 0, relocate: null,
        aware: opts.aware ?? spawner === null, aggro: opts.aggro ?? 25, senseT: this.rng() * enemyTuning.senseInterval,
        home: p.clone(), patrol: opts.patrol ?? null,
        offset: new THREE.Vector3((this.rng() * 2 - 1) * spread, kind === 'drone' ? (this.rng() * 2 - 1) * 1 : 0, (this.rng() * 2 - 1) * spread),
        pi: -1, pdir: 1, goal: null, goalT: 0, wait: this.rng() * 1.5,
        anchor: p.clone(), dodge: new THREE.Vector3(), heat: 0, blind: 0,
        yaw: this.rng() * Math.PI * 2, roll: 0, phase: this.rng() * Math.PI * 2,
      };
      this.enemies.set(id, e);
      this.byShape.set(shape, id);
      if (wing !== undefined) this.byShape.set(wing, id);
      this.stats.spawned++;
      ids.push(id);
    }
    return ids;
  }

  private between([a, b]: [number, number]) {
    return a + (b - a) * this.rng();
  }

  private remove(id: string) {
    const e = this.enemies.get(id);
    if (!e) return;
    this.byShape.delete(e.shape);
    if (e.wing !== undefined) this.byShape.delete(e.wing);
    this.physics.destroyBody(e.body);
    this.enemies.delete(id);
    if (e.spawner) this.spawners.get(e.spawner)?.alive.delete(id);
  }

  private kill(e: Enemy, byPlayer: boolean) {
    this.combat.vfx.burst(e.pos, e.kind === 'crawler' ? 1.2 : 1.6, enemyTuning[e.kind].color, 0.25);
    if (byPlayer) {
      this.stats.killed++;
      const roll = this.rng();
      let acc = 0;
      for (const d of enemyTuning[e.kind].drops) {
        acc += d.chance;
        if (roll < acc) {
          this.combat.spawnDrop(e.pos.clone(), d.item);
          this.stats.drops++;
          break;
        }
      }
    }
    this.remove(e.id);
  }

  private updateSpawners() {
    const feet = this.player.position;
    const seen = new Set<string>();
    for (const { key, def } of this.world.entities()) {
      if (def.type !== 'enemySpawn') continue;
      seen.add(key);
      let st = this.spawners.get(key);
      if (!st) {
        st = { active: false, alive: new Set(), readyAt: 0 };
        this.spawners.set(key, st);
      }
      if (st.active) {
        if (st.alive.size === 0) {
          st.active = false;
          st.readyAt = def.respawn > 0 ? this.time + def.respawn : Infinity;
        }
        continue;
      }
      if (this.time < st.readyAt) continue;
      const d = Math.hypot(feet.x - def.position[0], feet.y - def.position[1], feet.z - def.position[2]);
      if (d > def.activation) continue;
      const ids = this.spawn(def.enemy, new THREE.Vector3(...def.position), def.count, def.radius, key, { aware: false, aggro: def.aggro, patrol: this.resolvePatrol(key, def) });
      st.active = true;
      for (const id of ids) st.alive.add(id);
    }
    // Spawner gone (its zone streamed out, or deleted): remove its living enemies. A wave that was
    // still in progress starts over when the spawner comes back; a cleared one stays cleared.
    for (const [key, st] of this.spawners) {
      if (seen.has(key) || !st.alive.size) continue;
      for (const id of [...st.alive]) this.remove(id);
      st.active = false;
      st.readyAt = 0;
    }
  }

  /** A spawner's `patrol` (waypoint chain or patrol volume in its zone), resolved to world points. */
  private resolvePatrol(spawnerKey: string, def: SpawnDef): Patrol | null {
    if (!def.patrol) return null;
    const zone = spawnerKey.slice(0, spawnerKey.indexOf('/'));
    const first = this.world.get(`${zone}/${def.patrol}`)?.def;
    if (first?.type === 'patrolVolume') {
      return { kind: 'volume', center: new THREE.Vector3(...first.position), size: new THREE.Vector3(...first.size), quat: eulerQuat(first.rotation), wait: first.wait };
    }
    if (first?.type !== 'waypoint') return null;
    const points: THREE.Vector3[] = [];
    const waits: number[] = [];
    const seen = new Set<string>();
    let loop = false;
    for (let w: typeof first | undefined = first; w; ) {
      seen.add(w.id);
      points.push(new THREE.Vector3(...w.position));
      waits.push(w.wait);
      if (!w.next) break;
      if (seen.has(w.next)) {
        loop = true;
        break;
      }
      const n: Entity | undefined = this.world.get(`${zone}/${w.next}`)?.def;
      w = n?.type === 'waypoint' ? n : undefined;
    }
    return { kind: 'path', points, waits, loop: loop && points.length > 2 };
  }

  /** The player has been noticed: this enemy and the rest of its wave engage. */
  private alert(e: Enemy) {
    const wake = (o: Enemy) => {
      if (o.aware) return;
      o.aware = true;
      o.anchor.copy(o.pos);
      o.goal = null;
      o.fireT = Math.max(o.fireT, 0.6 + this.rng()); // a beat before the first shot
    };
    wake(e);
    if (e.spawner) for (const o of this.enemies.values()) if (o.spawner === e.spawner) wake(o);
  }

  /** Unaware: notice the player within `aggro` range with line of sight (checked a few times a second). */
  private sense(e: Enemy, target: THREE.Vector3, dt: number) {
    e.senseT -= dt;
    if (e.senseT > 0) return;
    e.senseT = enemyTuning.senseInterval;
    if (e.pos.distanceTo(target) < e.aggro && this.canSee(e, target)) this.alert(e);
  }

  /**
   * The patrol point to head for, or null while lingering at one. Advances when `reached` (or after
   * a timeout, if it got stuck on the way).
   */
  private patrolGoal(e: Enemy, speed: number, dt: number, reach: number, flat: boolean) {
    if (e.wait > 0) {
      e.wait -= dt;
      return null;
    }
    if (e.goal) {
      e.goalT -= dt;
      const dx = e.goal.x - e.pos.x,
        dz = e.goal.z - e.pos.z,
        dy = flat ? 0 : e.goal.y - e.pos.y;
      if (dx * dx + dy * dy + dz * dz > reach * reach && e.goalT > 0) return e.goal;
      // Reached (or gave up): linger, then on to the next one
      const p = e.patrol;
      e.wait = p?.kind === 'path' ? p.waits[e.pi] : p?.kind === 'volume' ? this.between(p.wait) : this.between([2, 5]);
      e.goal = null;
      return null;
    }
    const p = e.patrol;
    if (p?.kind === 'path') {
      const n = p.points.length;
      if (e.pi < 0) {
        // Join the path at its nearest point
        let best = Infinity;
        p.points.forEach((pt, i) => {
          const d = pt.distanceToSquared(e.pos);
          if (d < best) (best = d), (e.pi = i);
        });
      } else if (n > 1) {
        if (p.loop) e.pi = (e.pi + 1) % n;
        else {
          if (e.pi + e.pdir < 0 || e.pi + e.pdir >= n) e.pdir = e.pdir === 1 ? -1 : 1;
          e.pi += e.pdir;
        }
      }
      e.goal = p.points[e.pi].clone().add(e.offset);
    } else if (p?.kind === 'volume') {
      const local = new THREE.Vector3((this.rng() - 0.5) * p.size.x, (this.rng() - 0.5) * p.size.y, (this.rng() - 0.5) * p.size.z);
      e.goal = local.applyQuaternion(p.quat).add(p.center);
    } else {
      // No patrol: mill about near home
      const a = this.rng() * Math.PI * 2,
        r = 1 + this.rng() * 3;
      e.goal = e.home.clone().add(new THREE.Vector3(Math.cos(a) * r, (this.rng() - 0.5), Math.sin(a) * r));
    }
    e.goalT = e.pos.distanceTo(e.goal) / speed * 2 + 3;
    return e.goal;
  }

  /** Turn `e.yaw` toward a world direction (shortest way, at the drone's turn rate). */
  private turnToward(e: Enemy, dx: number, dz: number, dt: number) {
    if (dx * dx + dz * dz < 1e-6) return;
    const want = Math.atan2(-dx, -dz);
    let d = want - e.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    e.yaw += d * Math.min(1, enemyTuning.drone.turnRate * dt);
  }

  // ---------------------------------------------------------------------------------------------
  // Tick

  tick(dt: number) {
    this.time += dt;
    this.updateSpawners();
    const playerCenter = new THREE.Vector3(this.player.position.x, this.player.position.y + 0.9, this.player.position.z);
    for (const e of [...this.enemies.values()]) {
      if (e.kind === 'crawler') this.crawler(e, playerCenter, dt);
      else this.drone(e, playerCenter, dt);
      if (!this.enemies.has(e.id)) continue;
      if (e.pos.y < -60) {
        this.remove(e.id); // fell out of the world
        continue;
      }
      // Drones turn their wing box with them (the sphere doesn't care)
      if (e.kind === 'drone') {
        const h = (e.yaw + DRONE_MODEL_YAW) / 2;
        this.physics.setTransform(e.body, e.pos, { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) });
      } else this.physics.setTransform(e.body, e.pos, { x: 0, y: 0, z: 0, w: 1 });
      e.flash = Math.max(0, e.flash - dt);
    }
    this.stepBolts(dt);
  }

  private groundBelow(p: THREE.Vector3, depth: number) {
    const hit = this.physics.raycast(p, { x: 0, y: -depth, z: 0 }, NO_ENEMIES);
    return hit ? hit.point.y : null;
  }

  private crawler(e: Enemy, target: THREE.Vector3, dt: number) {
    const t = enemyTuning.crawler;
    const to = target.clone().sub(e.pos);
    if (!e.aware) {
      this.sense(e, target, dt);
      const goal = this.patrolGoal(e, t.patrolSpeed, dt, 1, true);
      const desired = goal ? new THREE.Vector3(goal.x - e.pos.x, 0, goal.z - e.pos.z).setLength(t.patrolSpeed) : new THREE.Vector3();
      this.crawlerMove(e, desired, dt);
      return;
    }
    if (e.fuse >= 0) {
      // Armed: skid to a stop while the fuse burns, then go off wherever the player is now
      e.fuse -= dt;
      e.vel.multiplyScalar(Math.max(0, 1 - dt * 8));
      e.pos.addScaledVector(e.vel, dt);
      if (e.fuse <= 0) this.explode(e);
      return;
    }
    if (to.length() < t.explodeRange) {
      e.fuse = t.fuse;
      this.combat.sfx.play('empty'); // short beep
      return;
    }

    // Seek the player on the ground plane
    this.crawlerMove(e, new THREE.Vector3(to.x, 0, to.z).normalize().multiplyScalar(t.speed), dt);
  }

  /** Steer toward a horizontal velocity: keep apart from other crawlers, slide along walls, follow the ground. */
  private crawlerMove(e: Enemy, desired: THREE.Vector3, dt: number) {
    const t = enemyTuning.crawler;
    for (const o of this.enemies.values()) {
      if (o === e || o.kind !== 'crawler') continue;
      const dx = e.pos.x - o.pos.x,
        dz = e.pos.z - o.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0 && d2 < 1.44) {
        const d = Math.sqrt(d2);
        desired.x += (dx / d) * (1.2 - d) * 12;
        desired.z += (dz / d) * (1.2 - d) * 12;
      }
    }
    // Walls ahead: slide along them instead of pushing in
    const ahead = desired.clone().setY(0);
    if (ahead.lengthSq() > 0) {
      const look = ahead.clone().normalize().multiplyScalar(1.2);
      const hit = this.physics.raycast(e.pos, look, NO_ENEMIES);
      if (hit && hit.normal.y < 0.5) {
        const n = new THREE.Vector3(hit.normal.x, 0, hit.normal.z).normalize();
        const into = desired.dot(n);
        if (into < 0) desired.addScaledVector(n, -into);
      }
    }
    // Accelerate horizontally toward the desired velocity
    const dv = desired.sub(new THREE.Vector3(e.vel.x, 0, e.vel.z));
    const maxStep = t.accel * dt;
    if (dv.length() > maxStep) dv.setLength(maxStep);
    e.vel.x += dv.x;
    e.vel.z += dv.z;

    // Follow the ground (snap up small steps/slopes, fall off edges)
    const next = e.pos.clone().addScaledVector(e.vel, dt);
    const ground = this.groundBelow(next.clone().setY(next.y + 1.2), 1.2 + t.radius + 1.0);
    if (ground !== null && next.y - t.radius <= ground + 0.3) {
      next.y = ground + t.radius;
      e.vel.y = 0;
      e.grounded = true;
    } else {
      e.vel.y -= enemyTuning.gravity * dt;
      e.grounded = false;
    }
    // Don't walk through walls: stop at the hit
    const move = next.clone().sub(e.pos);
    const block = move.lengthSq() > 1e-8 ? this.physics.raycast(e.pos, move, NO_ENEMIES) : null;
    if (block && block.normal.y < 0.5) {
      e.vel.x = 0;
      e.vel.z = 0;
      next.x = e.pos.x;
      next.z = e.pos.z;
    }
    e.roll += Math.hypot(next.x - e.pos.x, next.z - e.pos.z) / t.radius;
    e.pos.copy(next);
  }

  private explode(e: Enemy) {
    const t = enemyTuning.crawler;
    const p = this.player.position;
    const y = THREE.MathUtils.clamp(e.pos.y, p.y + capsule.c1.y, p.y + capsule.c2.y);
    const d = Math.max(0, Math.hypot(e.pos.x - p.x, e.pos.y - y, e.pos.z - p.z) - capsule.radius);
    if (d < t.explodeRadius) {
      const k = 1 - d / t.explodeRadius;
      const dir = new THREE.Vector3(p.x - e.pos.x, 0.5, p.z - e.pos.z).normalize();
      this.player.velocity.x += dir.x * t.knockback * k;
      this.player.velocity.y += dir.y * t.knockback * k;
      this.player.velocity.z += dir.z * t.knockback * k;
      const dmg = t.explodeDamage * k;
      this.stats.damageToPlayer += dmg;
      this.combat.damagePlayer(dmg, false, 'blown up by a bit crawler', e.pos.clone());
    }
    this.combat.vfx.burst(e.pos, t.explodeRadius * 0.7, t.color, 0.3);
    this.combat.sfx.play('explode');
    this.stats.exploded++;
    this.remove(e.id);
  }

  private drone(e: Enemy, target: THREE.Vector3, dt: number) {
    const t = enemyTuning.drone;
    if (!e.aware) {
      this.droneSense(e, target, dt);
      return;
    }
    const ground = this.groundBelow(e.pos.clone().setY(e.pos.y + 0.5), 60);
    // Firing (telegraph + burst): hold still
    const firing = e.charging >= 0 || e.shots > 0;

    // The hold point stays put; it only creeps when the player gets out of the comfortable range/height
    // band, when it can't see them, or (dodging) when it's being shot
    const move = new THREE.Vector3();
    const flat = new THREE.Vector3(e.anchor.x - target.x, 0, e.anchor.z - target.z);
    const dist = flat.length() || 0.001;
    flat.divideScalar(dist);
    const off = e.range - dist;
    const seen = this.canSee(e, target);
    e.blind = seen ? 0 : e.blind + dt;
    if (e.blind > 1.5 && dist > t.range[0]) move.addScaledVector(flat, -t.reposition);
    else if (Math.abs(off) > t.rangeSlack) move.addScaledVector(flat, Math.sign(off) * Math.min(t.reposition, (Math.abs(off) - t.rangeSlack) * 0.5));
    const wantY = Math.max(target.y + e.hover, (ground ?? -Infinity) + 2);
    const dy = wantY - e.anchor.y;
    if (Math.abs(dy) > t.heightSlack) move.y = Math.sign(dy) * Math.min(t.reposition, (Math.abs(dy) - t.heightSlack) * 0.5);

    // Under fire: slide sideways (one way, slowly) until the heat cools off
    e.heat = Math.max(0, e.heat - t.dodgeCool * dt);
    if (e.heat > 0) {
      if (e.dodge.lengthSq() === 0) {
        e.dodge.set(-flat.z, 0, flat.x).multiplyScalar(this.rng() < 0.5 ? 1 : -1);
        e.dodge.y = (this.rng() - 0.5) * 0.5; // a little rise or dip
        e.dodge.normalize();
      }
      if (this.physics.raycast(e.pos, e.dodge.clone().multiplyScalar(2.5), NO_ENEMIES)) e.dodge.multiplyScalar(-1);
      move.addScaledVector(e.dodge, t.dodgeSpeed * Math.min(1, e.heat));
    } else e.dodge.set(0, 0, 0);

    move.add(this.droneSpacing(e, target));

    // After a burst: slide to the new spot
    if (e.relocate) {
      const to = e.relocate.clone().sub(e.anchor);
      const d = to.length();
      if (d < 0.2) e.relocate = null;
      else move.addScaledVector(to, Math.min(t.relocateSpeed, d * 1.5) / d);
    }

    // Don't push the hold point into walls
    if (move.lengthSq() > 0 && this.physics.raycast(e.anchor, move.clone().setLength(1.5), NO_ENEMIES)) {
      move.set(0, 0, 0);
      e.relocate = null;
    }
    if (firing) move.set(0, 0, 0);
    e.anchor.addScaledVector(move, dt);
    if (ground !== null) e.anchor.y = Math.max(e.anchor.y, ground + 2);

    // Ease toward the hold point (plus a gentle bob)
    const hold = e.anchor.clone();
    hold.y += Math.sin(this.time * 1.3 + e.phase) * 0.2;
    const desired = hold.sub(e.pos).multiplyScalar(1.2);
    if (desired.length() > t.speed) desired.setLength(t.speed);
    this.steer(e, desired, t.accel, dt);
    this.turnToward(e, target.x - e.pos.x, target.z - e.pos.z, dt);

    // Shoot when it can see the player: glow for `charge` seconds, then a Buffer Overflow burst
    e.fireT -= dt;
    if (!firing && e.fireT <= 0) {
      e.fireT = this.between(t.fireInterval);
      if (seen) {
        e.charging = t.charge;
        this.combat.sfx.play('zap');
      }
    }
    if (e.charging >= 0) {
      e.charging -= dt;
      if (e.charging > 0) return;
      e.charging = -1;
      e.shots = t.burst;
      e.shotT = 0;
    }
    if (e.shots > 0) {
      e.shotT -= dt;
      if (e.shotT > 0) return;
      e.shotT = t.burstGap;
      e.shots--;
      this.dronePlasma(e, target);
      if (e.shots === 0) this.pickRelocate(e, target);
    }
  }

  /** One Buffer Overflow bolt at the player (leading them a little), if it has a clear shot. */
  private dronePlasma(e: Enemy, target: THREE.Vector3) {
    const t = enemyTuning.drone;
    const w = WEAPONS.bufferOverflow as ProjectileDef;
    if (!this.canSee(e, target)) return;
    const speed = w.speed * t.plasmaSpeedScale;
    const pv = this.player.velocity;
    const lead = (target.distanceTo(e.pos) / speed) * 0.5; // half the travel time
    const aim = target.clone().add(new THREE.Vector3(pv.x, 0, pv.z).multiplyScalar(lead)).sub(e.pos).normalize();
    const size = w.size * t.plasmaSizeScale;
    this.bolts.push({
      origin: e.pos.clone(),
      pos: e.pos.clone().addScaledVector(aim, t.radius + 0.1),
      vel: aim.multiplyScalar(speed),
      life: w.life,
      mesh: this.combat.vfx.projectile(size, w.color),
      damage: w.damage * t.plasmaDamageScale,
      radius: size,
      color: w.color,
      splashDamage: w.splashDamage * t.plasmaDamageScale,
      splashRadius: w.splashRadius,
    });
    this.stats.boltsFired++;
    this.combat.sfx.play('shoot');
  }

  /** After a burst: a new spot a few meters away, mostly sideways to the player (away from walls). */
  private pickRelocate(e: Enemy, target: THREE.Vector3) {
    const t = enemyTuning.drone;
    const side = new THREE.Vector3(-(e.anchor.z - target.z), 0, e.anchor.x - target.x).normalize();
    const radial = new THREE.Vector3(e.anchor.x - target.x, 0, e.anchor.z - target.z).normalize();
    const sign = this.rng() < 0.5 ? 1 : -1;
    for (const s of [sign, -sign]) {
      const off = side
        .clone()
        .multiplyScalar(s)
        .addScaledVector(radial, (this.rng() - 0.5) * 0.6)
        .setY((this.rng() - 0.5) * 0.5)
        .setLength(this.between(t.relocate));
      if (this.physics.raycast(e.anchor, off.clone().setLength(off.length() + 1), NO_ENEMIES)) continue;
      e.relocate = e.anchor.clone().add(off);
      return;
    }
  }

  /**
   * Hold point drift that keeps an aware drone apart from the others: ease away from any within
   * `spread`, and slide sideways out of line when another drone sits between it and the player.
   */
  private droneSpacing(e: Enemy, target: THREE.Vector3) {
    const t = enemyTuning.drone;
    const out = new THREE.Vector3();
    const line = target.clone().sub(e.pos);
    const len2 = line.lengthSq();
    const tmp = new THREE.Vector3();
    for (const o of this.enemies.values()) {
      if (o === e || o.kind !== 'drone' || !o.aware) continue;
      // Spread: push apart, harder the closer they are (anchors, so two holders settle apart)
      tmp.subVectors(e.anchor, o.anchor);
      let d = tmp.length();
      if (d < t.spread) {
        if (d < 1e-3) tmp.set(Math.cos(e.phase), 0, Math.sin(e.phase)), (d = 1);
        out.addScaledVector(tmp, ((t.spread - d) / t.spread) * t.spreadSpeed * 1.5 / d);
      }
      // Line of fire: `o` between this drone and the player, close to the line
      if (len2 < 1e-6) continue;
      const k = tmp.subVectors(o.pos, e.pos).dot(line) / len2;
      if (k <= 0.02 || k >= 0.95) continue;
      const closest = e.pos.clone().addScaledVector(line, k);
      const away = closest.sub(o.pos); // moving this drone this way swings its line away from `o`
      d = away.length();
      if (d >= t.clearLine) continue;
      // Prefer sliding sideways (horizontal, perpendicular to the line) over rising or dipping
      const side = tmp.set(-line.z, 0, line.x).normalize();
      const sign = d < 1e-3 ? (e.phase < Math.PI ? 1 : -1) : Math.sign(away.dot(side)) || 1;
      away.normalize().addScaledVector(side, sign * 1.5);
      out.addScaledVector(away.normalize(), t.clearSpeed * Math.min(1, (t.clearLine - d) / t.clearLine * 2));
    }
    const cap = t.spreadSpeed + t.clearSpeed;
    if (out.length() > cap) out.setLength(cap);
    return out;
  }

  /** Unaware drone: drift between patrol points, facing where it's going. */
  private droneSense(e: Enemy, target: THREE.Vector3, dt: number) {
    const t = enemyTuning.drone;
    this.sense(e, target, dt);
    if (e.aware) return;
    const goal = this.patrolGoal(e, t.patrolSpeed, dt, 1.2, false);
    const desired = new THREE.Vector3();
    if (goal) {
      desired.subVectors(goal, e.pos);
      const d = desired.length();
      desired.setLength(Math.min(t.patrolSpeed, d * 0.8)); // ease in
      const ground = this.groundBelow(e.pos.clone().setY(e.pos.y + 0.5), 30);
      if (ground !== null && e.pos.y < ground + 2) desired.y = Math.max(desired.y, 1.5);
      if (this.physics.raycast(e.pos, desired.clone().setLength(1.5), NO_ENEMIES)) {
        desired.set(0, 0, 0);
        e.goalT = Math.min(e.goalT, 0.5); // blocked: pick another point soon
      }
    }
    e.pos.y += Math.sin(this.time * 1.3 + e.phase) * 0.1 * dt;
    this.steer(e, desired, t.patrolAccel, dt);
    if (e.vel.lengthSq() > 0.25) this.turnToward(e, e.vel.x, e.vel.z, dt);
  }

  /** Accelerate toward a desired velocity (capped), then move. */
  private steer(e: Enemy, desired: THREE.Vector3, accel: number, dt: number) {
    const dv = desired.sub(e.vel);
    const maxStep = accel * dt;
    if (dv.length() > maxStep) dv.setLength(maxStep);
    e.vel.add(dv);
    e.pos.addScaledVector(e.vel, dt);
  }

  /** Fire an enemy bolt (bosses use this too). Damage defaults to the drone bolt's. */
  fireBolt(origin: THREE.Vector3, velocity: THREE.Vector3, color = enemyTuning.drone.color) {
    const t = enemyTuning.drone;
    this.bolts.push({
      origin: origin.clone(), pos: origin.clone(), vel: velocity.clone(), life: 5, mesh: this.combat.vfx.projectile(t.projectileRadius * 1.4, color),
      damage: t.projectileDamage, radius: t.projectileRadius, color, splashDamage: 0, splashRadius: 0,
    });
    this.stats.boltsFired++;
  }

  private canSee(e: Enemy, target: THREE.Vector3) {
    const toPlayer = target.clone().sub(e.pos);
    const len = toPlayer.length();
    const hit = this.physics.raycast(e.pos, toPlayer, NO_ENEMIES);
    return !hit || hit.fraction * len > len - 1;
  }

  private stepBolts(dt: number) {
    const p = this.player.position;
    const cap = this.player.capsule;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      if (!b) continue; // a hit killed the player and the death reset cleared the bolts
      const step = b.vel.clone().multiplyScalar(dt);
      b.life -= dt;
      // Player hit: closest approach of the bolt's step to the player's capsule segment
      const a = new THREE.Vector3(p.x, p.y + cap.c1.y, p.z);
      const c = new THREE.Vector3(p.x, p.y + cap.c2.y, p.z);
      const seg = new THREE.Line3(b.pos, b.pos.clone().add(step));
      const onBolt = new THREE.Vector3(),
        onPlayer = new THREE.Vector3();
      closestSegmentSegment(seg.start, seg.end, a, c, onBolt, onPlayer);
      if (onBolt.distanceTo(onPlayer) < cap.radius + b.radius) {
        this.stats.boltHits++;
        this.stats.damageToPlayer += b.damage;
        this.combat.damagePlayer(b.damage, false, 'shot down by a glitch drone', b.origin);
        this.combat.vfx.burst(onBolt, 0.5, b.color, 0.15);
        this.removeBolt(i);
        continue;
      }
      const hit = this.physics.raycast(b.pos, step, NO_ENEMIES);
      if (hit || b.life <= 0) {
        if (hit) {
          const at = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z).addScaledVector(new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z), 0.05);
          if (b.splashRadius > 0) this.boltSplash(b, at, a, c);
          else this.combat.vfx.burst(at, 0.4, b.color, 0.12);
        }
        this.removeBolt(i);
        continue;
      }
      b.pos.add(step);
      b.mesh.position.copy(b.pos);
    }
  }

  /** Plasma splash on the player (linear falloff from the capsule surface, Q3-style knockback). */
  private boltSplash(b: Bolt, at: THREE.Vector3, c1: THREE.Vector3, c2: THREE.Vector3) {
    this.combat.vfx.burst(at, b.splashRadius * 0.7, b.color, 0.2);
    const onPlayer = new THREE.Line3(c1, c2).closestPointToPoint(at, true, new THREE.Vector3());
    const d = Math.max(0, onPlayer.distanceTo(at) - this.player.capsule.radius);
    if (d >= b.splashRadius) return;
    const pts = b.splashDamage * (1 - d / b.splashRadius);
    const dir = onPlayer.clone().add(new THREE.Vector3(0, 0.75, 0)).sub(at).normalize();
    const v = this.player.velocity;
    v.x += dir.x * pts * KNOCKBACK_PER_DAMAGE;
    v.y += dir.y * pts * KNOCKBACK_PER_DAMAGE;
    v.z += dir.z * pts * KNOCKBACK_PER_DAMAGE;
    this.stats.damageToPlayer += pts;
    this.combat.damagePlayer(pts, false, 'shot down by a glitch drone', b.origin);
  }

  private removeBolt(i: number) {
    if (!this.bolts[i]) return;
    this.combat.vfx.remove(this.bolts[i].mesh);
    this.bolts.splice(i, 1);
  }

  // ---------------------------------------------------------------------------------------------
  // Combat targets

  /** Distance from a world point to the drone's wing box (splash damage reaches the wings too). */
  private wingDistance(e: Enemy, p: THREE.Vector3) {
    const a = -(e.yaw + DRONE_MODEL_YAW);
    const dx = p.x - e.pos.x,
      dz = p.z - e.pos.z;
    // Rotate by -yaw (three's Y rotation) into the drone's frame
    const lx = dx * Math.cos(a) + dz * Math.sin(a);
    const lz = -dx * Math.sin(a) + dz * Math.cos(a);
    const h = DRONE_WING_HALF;
    return Math.hypot(Math.max(Math.abs(lx) - h.x, 0), Math.max(Math.abs(p.y - e.pos.y - droneWingY()) - h.y, 0), Math.max(Math.abs(lz) - h.z, 0));
  }

  private provider(): TargetProvider {
    return {
      targets: () => {
        const out: CombatTarget[] = [];
        for (const e of this.enemies.values()) {
          const r = enemyTuning[e.kind].radius;
          out.push({
            id: e.id,
            center: () => e.pos.clone().setY(e.pos.y + bodyY(e)),
            distance: (p) => {
              const body = Math.max(0, Math.hypot(p.x - e.pos.x, p.y - e.pos.y - bodyY(e), p.z - e.pos.z) - r);
              return e.wing !== undefined ? Math.min(body, this.wingDistance(e, p)) : body;
            },
            labelPos: () => e.pos.clone().add(new THREE.Vector3(0, bodyY(e) + r + 0.5, 0)),
          });
        }
        return out;
      },
      shapeOwner: (shape) => this.byShape.get(shape) ?? null,
      hurt: (id, amount) => {
        const e = this.enemies.get(id);
        if (!e) return null;
        const dealt = Math.min(amount, e.hp);
        e.hp -= amount;
        e.flash = 0.08;
        if (e.hp > 0) {
          this.alert(e);
          if (e.kind === 'drone') e.heat = Math.min(enemyTuning.drone.dodgeHeatMax, e.heat + enemyTuning.drone.dodgeHeat);
          return { dealt, killed: false };
        }
        this.kill(e, true);
        return { dealt, killed: true };
      },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  render(dt: number) {
    const counts: Record<EnemyKind, number> = { crawler: 0, drone: 0 };
    for (const e of this.enemies.values()) {
      const m = this.meshes[e.kind];
      const i = counts[e.kind]++;
      if (i >= CAPACITY) continue;
      this.dummy.position.copy(e.pos);
      if (e.kind === 'drone') {
        // Bank a little into its sideways drift
        const side = e.vel.x * Math.cos(e.yaw) - e.vel.z * Math.sin(e.yaw);
        this.dummy.rotation.set(0, e.yaw + DRONE_MODEL_YAW, THREE.MathUtils.clamp(-side * 0.06, -0.3, 0.3), 'YXZ');
      } else this.dummy.rotation.set(e.roll, Math.atan2(e.vel.x, e.vel.z), 0, 'YXZ'); // tumbling roll
      // Telegraphs: an armed crawler swells and strobes; a charging drone pulses white
      let scale = 1;
      let blink = false;
      if (e.fuse >= 0) {
        const k = 1 - e.fuse / enemyTuning.crawler.fuse;
        scale = 1 + k * 0.6;
        blink = Math.floor(this.time * 20) % 2 === 0;
      } else if (e.charging >= 0) {
        scale = 1 + (1 - e.charging / enemyTuning.drone.charge) * 0.35;
        blink = Math.floor(this.time * 14) % 2 === 0;
      }
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      m.setMatrixAt(i, this.dummy.matrix);
      if (e.kind === 'drone' && this.modelLoaded) m.setColorAt(i, e.flash > 0 || blink ? this.hot : this.white);
      else m.setColorAt(i, e.flash > 0 || blink ? this.white : new THREE.Color(enemyTuning[e.kind].color));
    }
    for (const kind of ['crawler', 'drone'] as EnemyKind[]) {
      const m = this.meshes[kind];
      m.count = Math.min(counts[kind], CAPACITY);
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    this.drawHitboxes();
    void dt;
  }

  private drawHitboxes() {
    if (!this.hitboxes && this.hitboxViews.size === 0) return;
    for (const [id, g] of this.hitboxViews) {
      if (this.hitboxes && this.enemies.has(id)) continue;
      g.removeFromParent(); // (geometry and material are shared: never disposed)
      this.hitboxViews.delete(id);
    }
    if (!this.hitboxes) return;
    for (const e of this.enemies.values()) {
      let g = this.hitboxViews.get(e.id);
      if (!g) {
        const a = hitboxAssets();
        g = new THREE.Group();
        const sphere = new THREE.LineSegments(a.sphere, a.material);
        sphere.scale.setScalar(enemyTuning[e.kind].radius);
        sphere.position.y = bodyY(e);
        g.add(sphere);
        if (e.wing !== undefined) {
          const wing = new THREE.LineSegments(a.box, a.material);
          wing.scale.set(DRONE_WING_HALF.x * 2, DRONE_WING_HALF.y * 2, DRONE_WING_HALF.z * 2);
          wing.position.y = droneWingY();
          g.add(wing);
        }
        g.traverse((o) => ((o.frustumCulled = false), (o.renderOrder = 999)));
        this.scene.add(g);
        this.hitboxViews.set(e.id, g);
      }
      g.position.copy(e.pos);
      g.rotation.set(0, e.kind === 'drone' ? e.yaw + DRONE_MODEL_YAW : 0, 0);
    }
  }

  /** Spawner entities' editor markers and spawner state (tools). */
  state() {
    const byKind = { crawler: 0, drone: 0 };
    let aware = 0;
    for (const e of this.enemies.values()) byKind[e.kind]++, (aware += +e.aware);
    const list = [...this.enemies.values()].map((e) => ({ id: e.id, pos: e.pos.toArray().map((n) => +n.toFixed(2)), aware: e.aware, heat: +e.heat.toFixed(2), speed: +e.vel.length().toFixed(2) }));
    return { alive: byKind, aware, bolts: this.bolts.length, stats: { ...this.stats }, enemies: list };
  }
}

/** Closest points between segments p1-q1 and p2-q2 (Ericson, Real-Time Collision Detection 5.1.9). */
export function closestSegmentSegment(p1: THREE.Vector3, q1: THREE.Vector3, p2: THREE.Vector3, q2: THREE.Vector3, c1: THREE.Vector3, c2: THREE.Vector3) {
  const d1 = q1.clone().sub(p1),
    d2 = q2.clone().sub(p2),
    r = p1.clone().sub(p2);
  const a = d1.dot(d1),
    e = d2.dot(d2),
    f = d2.dot(r);
  let s = 0,
    t = 0;
  if (a <= 1e-9 && e <= 1e-9) {
    c1.copy(p1);
    c2.copy(p2);
    return;
  }
  if (a <= 1e-9) t = THREE.MathUtils.clamp(f / e, 0, 1);
  else {
    const c = d1.dot(r);
    if (e <= 1e-9) s = THREE.MathUtils.clamp(-c / a, 0, 1);
    else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }
  c1.copy(p1).addScaledVector(d1, s);
  c2.copy(p2).addScaledVector(d2, t);
}
