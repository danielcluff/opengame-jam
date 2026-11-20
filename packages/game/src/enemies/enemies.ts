// Trash mobs: Bit Crawlers (swarming ground chargers that explode) and Glitch Drones (flyers that
// strafe and shoot slow bolts). Spawned in waves by `enemySpawn` zone entities.
//
// Enemies are kinematic Box3D spheres on their own collision category, so weapon rays and
// projectiles hit them but the player mover and camera ignore them. AI runs in the fixed tick.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import type { Entity, ZoneSet } from '@game/engine';
import type { Combat, CombatTarget, TargetProvider } from '../combat/combat';
import { capsule, type Player } from '../pmove';

/** Collision category bit for enemies (exclude it from the player mover / camera masks). */
export const ENEMY_CATEGORY = 0x4;
/** Collision category of broken-prop debris (see props.ts). */
export const DEBRIS_CATEGORY = 0x20;
/** Query mask for the player's mover, the camera and drops: ignores enemies and debris. */
export const NO_ENEMIES = (0xffffffff ^ ENEMY_CATEGORY ^ DEBRIS_CATEGORY) >>> 0;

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
    /** Telegraph: once armed it slows, flashes and swells, then explodes after this many seconds. */
    fuse: 0.35,
    /** Loot rolled on a player kill (first match wins). */
    drops: [{ item: 'healthSmall', chance: 0.2 }] as Drop[],
    color: 0xff3355,
  },
  drone: {
    hp: 50,
    radius: 0.5,
    speed: 8,
    accel: 14,
    /** Hover height above the player. */
    hover: [3, 6] as [number, number],
    /** Preferred distance from the player. */
    range: [10, 18] as [number, number],
    fireInterval: [1.4, 2.4] as [number, number],
    projectileSpeed: 18,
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
};

type SpawnDef = Extract<Entity, { type: 'enemySpawn' }>;
type PickupItem = Extract<Entity, { type: 'pickup' }>['item'];
interface Drop {
  item: PickupItem;
  chance: number;
}

interface Enemy {
  id: string;
  kind: EnemyKind;
  hp: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  body: number;
  shape: number;
  spawner: string | null;
  fireT: number;
  strafe: 1 | -1;
  strafeT: number;
  hover: number;
  range: number;
  flash: number;
  grounded: boolean;
  /** Crawler: seconds left on the fuse once armed (-1 = not armed). */
  fuse: number;
  /** Drone: seconds left charging the next shot (-1 = not charging). */
  charging: number;
}

interface Bolt {
  /** Where it was fired from (damage direction indicator). */
  origin: THREE.Vector3;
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
  spawn(kind: EnemyKind, at: THREE.Vector3, count = 1, radius = 0, spawner: string | null = null) {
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
      const shape = this.physics.addSphere(body, t.radius, { category: ENEMY_CATEGORY, density: 0 });
      const e: Enemy = {
        id, kind, hp: t.hp, pos: p, vel: new THREE.Vector3(), body, shape, spawner,
        fireT: this.between(enemyTuning.drone.fireInterval), strafe: this.rng() < 0.5 ? 1 : -1,
        strafeT: this.between([2, 4]), hover: this.between(enemyTuning.drone.hover),
        range: this.between(enemyTuning.drone.range), flash: 0, grounded: false, fuse: -1, charging: -1,
      };
      this.enemies.set(id, e);
      this.byShape.set(shape, id);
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
      const ids = this.spawn(def.enemy, new THREE.Vector3(...def.position), def.count, def.radius, key);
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
      this.physics.setTransform(e.body, e.pos, { x: 0, y: 0, z: 0, w: 1 });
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

    // Seek the player on the ground plane, keep apart from other crawlers
    const desired = new THREE.Vector3(to.x, 0, to.z).normalize().multiplyScalar(t.speed);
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
    e.strafeT -= dt;
    if (e.strafeT <= 0) {
      e.strafe = e.strafe === 1 ? -1 : 1;
      e.strafeT = this.between([2, 4]);
    }
    // Hold a ring around the player: preferred distance, hover height, strafing sideways
    const flat = new THREE.Vector3(e.pos.x - target.x, 0, e.pos.z - target.z);
    const dist = flat.length() || 0.001;
    flat.divideScalar(dist);
    const tangent = new THREE.Vector3(-flat.z, 0, flat.x).multiplyScalar(e.strafe);
    const desired = new THREE.Vector3()
      .addScaledVector(flat, THREE.MathUtils.clamp((e.range - dist) * 0.8, -1, 1) * t.speed)
      .addScaledVector(tangent, t.speed * 0.6);
    const ground = this.groundBelow(e.pos.clone().setY(e.pos.y + 0.5), 60);
    const wantY = Math.max(target.y + e.hover, (ground ?? -Infinity) + 2);
    desired.y = THREE.MathUtils.clamp((wantY - e.pos.y) * 1.5, -t.speed, t.speed);
    // Don't fly into walls: turn the strafe around
    if (this.physics.raycast(e.pos, desired.clone().setLength(2), NO_ENEMIES)) {
      e.strafe = e.strafe === 1 ? -1 : 1;
      desired.addScaledVector(tangent, -t.speed * 1.2);
    }
    const dv = desired.sub(e.vel);
    const maxStep = t.accel * dt;
    if (dv.length() > maxStep) dv.setLength(maxStep);
    e.vel.add(dv);
    e.pos.addScaledVector(e.vel, dt);

    // Shoot when it can see the player: glow for `charge` seconds, then fire
    e.fireT -= dt;
    if (e.charging < 0 && e.fireT <= 0) {
      e.fireT = this.between(t.fireInterval);
      if (this.canSee(e, target)) {
        e.charging = t.charge;
        this.combat.sfx.play('zap');
      }
    }
    if (e.charging >= 0) {
      e.charging -= dt;
      if (e.charging > 0) return;
      e.charging = -1;
      const toPlayer = target.clone().sub(e.pos);
      const len = toPlayer.length();
      const hit = this.physics.raycast(e.pos, toPlayer, NO_ENEMIES);
      if (!hit || hit.fraction * len > len - 1) {
        // Lead the target a little (half of the travel time)
        const pv = this.player.velocity;
        const lead = (len / t.projectileSpeed) * 0.5;
        const aim = target.clone().add(new THREE.Vector3(pv.x, 0, pv.z).multiplyScalar(lead)).sub(e.pos).normalize();
        this.bolts.push({
          origin: e.pos.clone(),
          pos: e.pos.clone().addScaledVector(aim, t.radius + 0.1),
          vel: aim.multiplyScalar(t.projectileSpeed),
          life: 4,
          mesh: this.combat.vfx.projectile(t.projectileRadius, t.color),
        });
        this.stats.boltsFired++;
        this.combat.sfx.play('shoot');
      }
    }
  }

  /** Fire an enemy bolt (bosses use this too). Damage defaults to the drone bolt's. */
  fireBolt(origin: THREE.Vector3, velocity: THREE.Vector3, color = enemyTuning.drone.color) {
    this.bolts.push({ origin: origin.clone(), pos: origin.clone(), vel: velocity.clone(), life: 5, mesh: this.combat.vfx.projectile(enemyTuning.drone.projectileRadius * 1.4, color) });
    this.stats.boltsFired++;
  }

  private canSee(e: Enemy, target: THREE.Vector3) {
    const toPlayer = target.clone().sub(e.pos);
    const len = toPlayer.length();
    const hit = this.physics.raycast(e.pos, toPlayer, NO_ENEMIES);
    return !hit || hit.fraction * len > len - 1;
  }

  private stepBolts(dt: number) {
    const t = enemyTuning.drone;
    const p = this.player.position;
    const cap = this.player.capsule;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      const step = b.vel.clone().multiplyScalar(dt);
      b.life -= dt;
      // Player hit: closest approach of the bolt's step to the player's capsule segment
      const a = new THREE.Vector3(p.x, p.y + cap.c1.y, p.z);
      const c = new THREE.Vector3(p.x, p.y + cap.c2.y, p.z);
      const seg = new THREE.Line3(b.pos, b.pos.clone().add(step));
      const onBolt = new THREE.Vector3(),
        onPlayer = new THREE.Vector3();
      closestSegmentSegment(seg.start, seg.end, a, c, onBolt, onPlayer);
      if (onBolt.distanceTo(onPlayer) < cap.radius + t.projectileRadius) {
        this.stats.boltHits++;
        this.stats.damageToPlayer += t.projectileDamage;
        this.combat.damagePlayer(t.projectileDamage, false, 'shot down by a glitch drone', b.origin);
        this.combat.vfx.burst(onBolt, 0.5, t.color, 0.15);
        this.removeBolt(i);
        continue;
      }
      const hit = this.physics.raycast(b.pos, step, NO_ENEMIES);
      if (hit || b.life <= 0) {
        if (hit) this.combat.vfx.burst(new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z), 0.4, t.color, 0.12);
        this.removeBolt(i);
        continue;
      }
      b.pos.add(step);
      b.mesh.position.copy(b.pos);
    }
  }

  private removeBolt(i: number) {
    this.combat.vfx.remove(this.bolts[i].mesh);
    this.bolts.splice(i, 1);
  }

  // ---------------------------------------------------------------------------------------------
  // Combat targets

  private provider(): TargetProvider {
    return {
      targets: () => {
        const out: CombatTarget[] = [];
        for (const e of this.enemies.values()) {
          const r = enemyTuning[e.kind].radius;
          out.push({
            id: e.id,
            center: () => e.pos.clone(),
            distance: (p) => Math.max(0, p.distanceTo(e.pos) - r),
            labelPos: () => e.pos.clone().add(new THREE.Vector3(0, r + 0.5, 0)),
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
        if (e.hp > 0) return { dealt, killed: false };
        this.kill(e, true);
        return { dealt, killed: true };
      },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  render(dt: number) {
    const counts: Record<EnemyKind, number> = { crawler: 0, drone: 0 };
    const spin = this.time * 3;
    for (const e of this.enemies.values()) {
      const m = this.meshes[e.kind];
      const i = counts[e.kind]++;
      if (i >= CAPACITY) continue;
      this.dummy.position.copy(e.pos);
      if (e.kind === 'drone') this.dummy.rotation.set(0, spin, 0);
      else this.dummy.rotation.set(spin * 0.7, Math.atan2(e.vel.x, e.vel.z), 0); // tumbling roll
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
      m.setColorAt(i, e.flash > 0 || blink ? this.white : new THREE.Color(enemyTuning[e.kind].color));
    }
    for (const kind of ['crawler', 'drone'] as EnemyKind[]) {
      const m = this.meshes[kind];
      m.count = Math.min(counts[kind], CAPACITY);
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    void dt;
  }

  /** Spawner entities' editor markers and spawner state (tools). */
  state() {
    const byKind = { crawler: 0, drone: 0 };
    for (const e of this.enemies.values()) byKind[e.kind]++;
    return { alive: byKind, bolts: this.bolts.length, stats: { ...this.stats } };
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
