// Raid bosses. First one: the Garbage Collector.
//
// Parts model: one kinematic Box3D body carries every hittable part (armor plates and a core).
// Plates are targets while intact; the core blocks shots (no damage) until every plate is gone.
// Broken plates come off as dynamic debris. The arms are not physics: their damage is a
// segment-vs-capsule test each tick, so they sweep through level geometry.
//
// Phase 1: slow turn, creeps toward the player, two floor-sweeping arms at jumpable height,
//          spits out crawler waves.
// Phase 2 (all plates broken): core exposed, faster arms, bolt volleys at the player.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics } from '@game/box3d-wasm';
import { bossShipped, CreatureBoss, creaturePreview, creatureProfiles, creatureUrl, prewarmCreatureTemplate, releasePreparedCreatureTemplates, type BossPart } from './creature';
import { EmberclawBoss } from './emberclaw';
import type { AssetProvider } from '../assets';
import { parseBossProfile, type BossProfile, type BossKind, bossNames, parseEntity, type Entity, type ZoneSet, type WeaponId } from '@game/engine';
import type { Combat, CombatTarget, TargetProvider } from '../combat/combat';
import { NO_ENEMIES, closestSegmentSegment, type EnemySystem } from '../enemies/enemies';
import type { FractureSystem } from '../fracture/fracture';
import { capsule, type Player } from '../pmove';

/** Collision category for bosses: weapons hit them and the player collides with them. */
export const BOSS_CATEGORY = 0x8;

type BossDef = Extract<Entity, { type: 'boss' }>;

/** An Emberclaw arena slam flings the player onto a lower arena ramp; the game uses this to aim the camera. */
export interface BossRampLaunch {
  rampKey: string;
  rampId: string;
  from: THREE.Vector3;
  target: THREE.Vector3;
  velocity: THREE.Vector3;
  aimYaw: number;
  center: THREE.Vector3;
}

/** One-time boss mechanic beats the companion calls out (Emberclaw shell armor, eye beam, eye shield). */
export type BossCalloutEvent = 'emberclaw_hull' | 'emberclaw_beam' | 'emberclaw_eye_shield' | 'emberclaw_shell_broken' | 'emberclaw_high_ground';

/** Overall size of the Garbage Collector (4 = four times the original prototype). */
const SCALE = 4;

export const gcTuning = {
  name: 'GARBAGE COLLECTOR',
  plateHp: 200,
  plates: 6,
  coreHp: 800,
  // Body sizes are scaled by SCALE (the sweeper arms' height/thickness are not, so they stay jumpable)
  bodyRadius: 3.2 * SCALE,
  bodyHeight: 2.6 * SCALE,
  coreRadius: 1.4 * SCALE,
  coreHeight: 3.4 * SCALE,
  plateSize: [1.9 * SCALE, 2.4 * SCALE, 0.35 * SCALE] as [number, number, number],
  /** Plates stand on the hull rim (a crown around the core) so they can be shot from the ground. */
  plateRing: 2.75 * SCALE,
  /** Sweeping arms: length from the center, height band (jump over it), thickness. */
  armLength: 12 * SCALE,
  // Low and thin enough that a normal jump clears it with decent timing (feet must be above
  // ~0.75 m for the ~0.3 s the arm takes to pass); a crouch-jump clears it easily.
  armHeight: 0.45,
  armRadius: 0.3,
  armDamage: 20,
  armKnockback: 11,
  turnSpeed: [0.55, 1.1] as [number, number], // rad/s per phase
  moveSpeed: [3.3, 5.7] as [number, number],
  /** Keeps this far from the player (center to player). */
  holdDistance: 7 * SCALE,
  crawlerWave: { every: 12, count: 6 },
  volley: { every: 3, bolts: 5, spread: 0.35, speed: 20 },
  color: 0x44ff88,
};

interface Part {
  id: string;
  kind: 'plate' | 'core';
  hp: number;
  max: number;
  shape: number;
  /** Local offset from the boss origin (rotates with the boss). */
  local: THREE.Vector3;
  localQuat: THREE.Quaternion;
  radius: number;
  mesh: THREE.Mesh;
  flash: number;
  corrupt: number;
  alive: boolean;
}

interface Debris {
  body: number;
  mesh: THREE.Mesh;
  life: number;
}

type Phase = 'dormant' | 'phase1' | 'phase2' | 'defeated';

class GarbageCollector {
  phase: Phase = 'dormant';
  pos: THREE.Vector3;
  yaw = 0;
  spin = 1;
  parts: Part[] = [];
  readonly root = new THREE.Group();
  private body = -1;
  private arms: THREE.Mesh[] = [];
  private armHitT = 0;
  private waveT = 0;
  private volleyT = 0;
  private spinFlipT = 8;
  private time = 0;

  constructor(
    /** World key ("<zone>/<entity id>"). */
    readonly id: string,
    public def: BossDef,
    private sys: BossSystem,
    private previewOnly = false,
  ) {
    this.pos = new THREE.Vector3(...def.position);
    this.yaw = THREE.MathUtils.degToRad(def.rotation[1]);
    this.build();
  }

  get hp() {
    return this.parts.reduce((a, p) => a + Math.max(0, p.hp), 0);
  }

  get maxHp() {
    return this.parts.reduce((a, p) => a + p.max, 0);
  }

  get coreExposed() {
    return this.parts.every((p) => p.kind === 'core' || !p.alive);
  }

  /** Plates are targets while alive; the core is a target once every plate is gone. */
  targetable(p: BossPart) {
    return p.alive && (p.kind === 'plate' || this.coreExposed);
  }

  partOfShape(shape: number) {
    return this.parts.find((p) => p.alive && p.shape === shape);
  }

  private build() {
    const t = gcTuning;
    const physics = this.sys.physics;
    this.root.name = `boss:${this.id}`;
    // Hull (visual) + core + plates + arms
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x14161f, emissive: t.color, emissiveIntensity: 0.12, roughness: 0.5 });
    const hull = new THREE.Mesh(new THREE.CylinderGeometry(t.bodyRadius * 0.9, t.bodyRadius, t.bodyHeight, 24), hullMat);
    hull.position.y = t.bodyHeight / 2;
    this.root.add(hull);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(t.bodyRadius, 0.15 * SCALE, 8, 64).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: t.color, toneMapped: false }));
    ring.position.y = t.bodyHeight;
    this.root.add(ring);

    if (!this.previewOnly) this.body = physics.createBody(BodyType.Kinematic, this.pos);
    // Hull collider so the player can't walk through (and can stand on it). A flat-topped prism
    // matching the visual hull: a capsule's round top would swallow the plates and core above it,
    // and hitscan rays would stop on the hull instead of hitting them.
    const hullPts: number[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      hullPts.push(Math.cos(a) * t.bodyRadius, 0, Math.sin(a) * t.bodyRadius);
      hullPts.push(Math.cos(a) * t.bodyRadius * 0.9, t.bodyHeight, Math.sin(a) * t.bodyRadius * 0.9);
    }
    if (!this.previewOnly) physics.addHull(this.body, new Float32Array(hullPts), { category: BOSS_CATEGORY, density: 0 });

    const coreMesh = new THREE.Mesh(new THREE.SphereGeometry(t.coreRadius, 24, 16), new THREE.MeshBasicMaterial({ color: t.color, toneMapped: false }));
    const coreLocal = new THREE.Vector3(0, t.coreHeight, 0);
    coreMesh.position.copy(coreLocal);
    this.root.add(coreMesh);
    const stats = this.sys.profile(this.def.boss);
    const coreShape = this.previewOnly ? -1 : physics.addSphere(this.body, t.coreRadius, { category: BOSS_CATEGORY, density: 0 }, { x: 0, y: t.coreHeight, z: 0 });
    this.parts.push({ id: `${this.id}:core`, kind: 'core', hp: stats.hp, max: stats.hp, shape: coreShape, local: coreLocal, localQuat: new THREE.Quaternion(), radius: t.coreRadius, mesh: coreMesh, flash: 0, corrupt: 0, alive: true });

    // Plates: a ring of armor around the core, tilted inward like petals
    const [pw, ph, pd] = t.plateSize;
    const plateGeo = stats.armor > 0 ? new THREE.BoxGeometry(pw, ph, pd) : null;
    for (let i = 0; plateGeo && i < t.plates; i++) {
      const a = (i / t.plates) * Math.PI * 2;
      const local = new THREE.Vector3(Math.sin(a) * t.plateRing, t.bodyHeight + ph * 0.45, Math.cos(a) * t.plateRing);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.25, a, 0, 'YXZ'));
      const mesh = new THREE.Mesh(plateGeo, new THREE.MeshStandardMaterial({ color: 0x2a2d3a, emissive: 0x88ffcc, emissiveIntensity: 0.15, roughness: 0.4 }));
      mesh.position.copy(local);
      mesh.quaternion.copy(q);
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(plateGeo), new THREE.LineBasicMaterial({ color: t.color, toneMapped: false })));
      this.root.add(mesh);
      const shape = this.previewOnly ? -1 : physics.addBox(this.body, { x: pw / 2, y: ph / 2, z: pd / 2 }, { category: BOSS_CATEGORY, density: 0 }, { p: { x: local.x, y: local.y, z: local.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } });
      this.parts.push({ id: `${this.id}:plate${i + 1}`, kind: 'plate', hp: stats.armor / t.plates, max: stats.armor / t.plates, shape, local, localQuat: q, radius: 1.3 * SCALE, mesh, flash: 0, corrupt: 0, alive: true });
    }

    // Arms (visual; damage is computed geometrically)
    const armMat = new THREE.MeshBasicMaterial({ color: 0xff3355, toneMapped: false });
    for (const dir of [1, -1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(t.armRadius * 2, t.armRadius * 2, t.armLength - t.bodyRadius), armMat);
      arm.position.set(0, t.armHeight, dir * ((t.armLength + t.bodyRadius) / 2));
      this.root.add(arm);
      this.arms.push(arm);
    }
    if (!this.previewOnly) this.sys.scene.add(this.root);
    this.sync();
  }

  dispose() {
    if (this.body < 0 && !this.previewOnly) return;
    this.root.removeFromParent();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.root.traverse(o => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.LineSegments)) return;
      geometries.add(o.geometry);
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) materials.add(mat);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    if (this.body >= 0) this.sys.physics.destroyBody(this.body);
    this.body = -1;
  }

  private quat() {
    return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
  }

  partWorld(p: { local: THREE.Vector3 }) {
    return p.local.clone().applyQuaternion(this.quat()).add(this.pos);
  }

  /** Arm segments in world space (from the hull edge to the tip). */
  private armSegments() {
    const t = gcTuning;
    const q = this.quat();
    return [1, -1].map((dir) => {
      const a = new THREE.Vector3(0, t.armHeight, dir * t.bodyRadius).applyQuaternion(q).add(this.pos);
      const b = new THREE.Vector3(0, t.armHeight, dir * t.armLength).applyQuaternion(q).add(this.pos);
      return [a, b] as const;
    });
  }

  place(def: BossDef) {
    this.def = def;
    this.pos.fromArray(def.position);
    this.yaw = THREE.MathUtils.degToRad(def.rotation[1]);
    this.sync();
  }

  face(direction: THREE.Vector3) { this.yaw = Math.atan2(-direction.x, -direction.z); }

  sync() {
    const q = this.quat();
    this.root.position.copy(this.pos);
    this.root.quaternion.copy(q);
    if (this.body >= 0) this.sys.physics.setTransform(this.body, this.pos, { x: q.x, y: q.y, z: q.z, w: q.w });
  }

  tick(dt: number) {
    if (this.phase === 'defeated') return;
    const t = gcTuning;
    const player = this.sys.player;
    const feet = new THREE.Vector3(player.position.x, player.position.y, player.position.z);
    this.time += dt;
    this.armHitT = Math.max(0, this.armHitT - dt);

    if (this.phase === 'dormant') {
      this.phase = this.coreExposed ? 'phase2' : 'phase1';
      this.waveT = 3;
      this.sys.combat.hud.message(t.name);
      this.sys.combat.sfx.play('heavy', this.pos);
      this.sync();
      return;
    }
    const p2 = this.phase === 'phase2';

    // Turn (sweeping the arms), occasionally reversing
    this.spinFlipT -= dt;
    if (this.spinFlipT <= 0) {
      this.spin = -this.spin as 1 | -1;
      this.spinFlipT = 6 + Math.random() * 6;
    }
    this.yaw += this.spin * t.turnSpeed[p2 ? 1 : 0] * dt;

    // Creep toward the player, holding a little distance
    const to = feet.clone().sub(this.pos).setY(0);
    const d = to.length();
    if (d > t.holdDistance) this.pos.addScaledVector(to.normalize(), Math.min(this.sys.profile(this.def.boss).speed * (p2 ? t.moveSpeed[1] / t.moveSpeed[0] : 1) * dt, d - t.holdDistance));
    this.sync();

    // Arms: hurt and fling the player on contact (jump or crouch-jump over them)
    if (this.armHitT <= 0) {
      const a = new THREE.Vector3(feet.x, feet.y + capsule.c1.y, feet.z);
      const b = new THREE.Vector3(feet.x, feet.y + player.capsule.c2.y, feet.z);
      for (const [s0, s1] of this.armSegments()) {
        const on1 = new THREE.Vector3(),
          on2 = new THREE.Vector3();
        closestSegmentSegment(s0, s1, a, b, on1, on2);
        if (on1.distanceTo(on2) > t.armRadius + capsule.radius) continue;
        // Knock along the sweep direction, outward and up
        const radial = on1.clone().sub(this.pos).setY(0).normalize();
        const sweep = new THREE.Vector3(-radial.z, 0, radial.x).multiplyScalar(this.spin);
        const push = sweep.multiplyScalar(0.8).add(radial.multiplyScalar(0.5)).normalize().multiplyScalar(t.armKnockback);
        player.velocity.x += push.x;
        player.velocity.y = Math.max(player.velocity.y, 6);
        player.velocity.z += push.z;
        this.sys.combat.damagePlayer(t.armDamage, false, 'collected by the Garbage Collector', on1);
        this.sys.stats.armHits++;
        this.armHitT = 0.6;
        break;
      }
    }

    // Phase 1: crawler waves. Phase 2: bolt volleys.
    if (!p2) {
      this.waveT -= dt;
      if (this.waveT <= 0) {
        this.waveT = t.crawlerWave.every;
        const at = this.pos.clone().add(new THREE.Vector3(0, 0, 0));
        this.sys.enemies.spawn('crawler', at, t.crawlerWave.count, t.bodyRadius + 2);
        this.sys.stats.crawlersSpawned += t.crawlerWave.count;
      }
    } else {
      this.volleyT -= dt;
      if (this.volleyT <= 0) {
        this.volleyT = t.volley.every;
        const core = this.partWorld(this.parts[0]);
        const target = new THREE.Vector3(feet.x, feet.y + 0.9, feet.z);
        const base = target.sub(core).normalize();
        for (let i = 0; i < t.volley.bolts; i++) {
          const off = (i - (t.volley.bolts - 1) / 2) * (t.volley.spread / (t.volley.bolts - 1)) * 2;
          const dir = base.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), off);
          this.sys.enemies.fireBolt(core.clone().addScaledVector(dir, t.coreRadius + 0.3), dir.multiplyScalar(t.volley.speed), t.color);
        }
        this.sys.combat.sfx.play('zap', core);
      }
    }
  }

  /** Damage a part. Returns dealt/killed for combat, or null if it can't be hurt now. */
  hurt(partId: string, amount: number, dot = false, feedback = !dot, _weapon?: WeaponId) {
    const part = this.parts.find((p) => p.id === partId);
    if (!part || !part.alive || this.phase === 'dormant' || this.phase === 'defeated') return null;
    if (part.kind === 'core' && !this.coreExposed) return null;
    const dealt = Math.min(amount, part.hp);
    part.hp -= amount;
    if (feedback) part.flash = 0.08;
    if (part.hp > 0) return { dealt, killed: false };
    part.alive = false;
    part.hp = 0;
    if (part.kind === 'plate') this.breakPlate(part);
    else this.defeat();
    return { dealt, killed: true };
  }

  private breakPlate(part: Part) {
    const physics = this.sys.physics;
    physics.destroyShape(part.shape);
    part.mesh.visible = false;
    // Debris: the plate flies off as a dynamic body
    const world = this.partWorld(part);
    const q = this.quat().multiply(part.localQuat);
    this.sys.spawnDebris(world, q, new THREE.Vector3(...gcTuning.plateSize), world.clone().sub(this.pos).setY(0).normalize().multiplyScalar(12).setY(10), 0x88ffcc);
    this.sys.combat.vfx.burst(world, 2 * SCALE, 0x88ffcc, 0.3);
    this.sys.combat.sfx.play('explode', world);
    if (this.coreExposed && this.phase === 'phase1') {
      this.phase = 'phase2';
      this.volleyT = 1.5;
      this.sys.combat.hud.message('CORE EXPOSED');
    }
  }

  private defeat() {
    this.phase = 'defeated';
    const core = this.partWorld(this.parts[0]);
    this.sys.combat.vfx.burst(core, 8 * SCALE, gcTuning.color, 0.8);
    this.sys.combat.sfx.play('explode', core);
    this.sys.combat.hud.message('GARBAGE COLLECTED');
    this.sys.onDefeated?.(this.id);
    // Hull and arms break apart
    for (const arm of this.arms) {
      const p = arm.getWorldPosition(new THREE.Vector3());
      this.sys.spawnDebris(p, arm.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(gcTuning.armRadius * 2, gcTuning.armRadius * 2, gcTuning.armLength - gcTuning.bodyRadius), new THREE.Vector3((Math.random() - 0.5) * 6, 8, (Math.random() - 0.5) * 6), 0xff3355);
    }
    this.dispose();
  }

  render(dt: number) {
    for (const p of this.parts) {
      p.flash = Math.max(0, p.flash - dt);
      p.corrupt = Math.max(0, p.corrupt - dt);
      const corrupt = p.corrupt > 0 ? 0.6 + 0.4 * Math.sin(this.time * 16 + p.local.x) : 0;
      const mat = p.mesh.material as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
      if (p.kind === 'core') {
        // Armored core: dim. Exposed: pulsing bright. Flash white on hit; corrosion pushes it magenta.
        const exposed = this.coreExposed;
        const pulse = exposed ? 0.75 + 0.25 * Math.sin(this.time * 8) : 0.25;
        (mat as THREE.MeshBasicMaterial).color.setHex(p.flash > 0 ? 0xffffff : gcTuning.color);
        if (corrupt > 0) (mat as THREE.MeshBasicMaterial).color.lerp(new THREE.Color(0xff3ec8), corrupt * 0.8);
        (mat as THREE.MeshBasicMaterial).color.multiplyScalar(p.flash > 0 ? 1 : pulse);
      } else {
        (mat as THREE.MeshStandardMaterial).emissive.setHex(corrupt > 0 ? 0xff3ec8 : 0x88ffcc);
        (mat as THREE.MeshStandardMaterial).emissiveIntensity = p.flash > 0 ? 2 : corrupt > 0 ? 0.8 + corrupt * 1.4 : 0.15 + 0.85 * (1 - p.hp / p.max);
      }
    }
  }
}

export class BossSystem {
  readonly bosses = new Map<string, GarbageCollector | CreatureBoss>();
  private patrols = new Map<string, ReturnType<EnemySystem['bossPatrol']>>();
  stats = { armHits: 0, crawlersSpawned: 0 };
  /** A boss was defeated (world key). Progress completes its arena. */
  onDefeated?: (key: string) => void;
  /** Shared fracture system (enemy deaths, bowl shatter, Emberclaw shell plates); set by main after construction. */
  fracture?: FractureSystem;
  /** An Emberclaw arena slam launched the player onto a ramp (aim the view at `aimYaw`). */
  onRampLaunch?: (launch: BossRampLaunch) => void;
  /** The Emberclaw's final dying slam hit the arena glass floor (shatter `bowl-base` like the bowl). */
  onFinalSlamGlass?: (at: THREE.Vector3) => void;
  /** A one-time boss mechanic beat happened (the companion queues its callout for this event). */
  onCallout?: (event: BossCalloutEvent) => void;
  /** Bosses not to build (their arena is already completed). */
  skip?: (key: string) => boolean;
  private debris: Debris[] = [];
  private debrisReader?: ReturnType<Physics['createTransformReader']>;
  private bar: HTMLDivElement;

  constructor(
    readonly physics: Physics,
    readonly world: ZoneSet,
    readonly player: Player,
    readonly combat: Combat,
    readonly enemies: EnemySystem,
    readonly scene: THREE.Scene,
  ) {
    combat.addTargets(this.provider());
    this.bar = this.makeBar();
  }

  private overrides: Partial<Record<BossKind, BossProfile>> = {};

  profile(kind: BossKind): BossProfile {
    const saved = this.overrides[kind];
    if (saved) return saved;
    if (kind === 'garbageCollector') return {
      hp: gcTuning.coreHp, armor: gcTuning.plates * gcTuning.plateHp, speed: gcTuning.moveSpeed[0], patrolSpeed: 2,
    };
    const p = creatureProfiles[kind];
    return { hp: p.hp, armor: 0, speed: p.speed, patrolSpeed: 2, scale: 1, radius: p.radius, cooldown: [3, 3] };
  }

  setProfile(kind: BossKind, profile: BossProfile) {
    this.overrides[kind] = parseBossProfile(profile);
    // Rebuild displayed placements with the new values on the next editor frame.
    for (const [key, b] of this.bosses) {
      if (b.def.boss !== kind || b.phase !== 'dormant') continue;
      b.dispose();
      this.bosses.delete(key);
      this.patrols.delete(key);
    }
  }

  savedProfiles() { return structuredClone(this.overrides); }

  modelPreview(kind: BossKind) {
    if (kind !== 'garbageCollector') return creaturePreview(kind);
    const def = parseEntity({ id: 'preview', type: 'boss', position: [0, 0, 0] }) as BossDef;
    const gc = new GarbageCollector('@preview', def, this, true);
    return { root: gc.root, clips: [], dispose: () => gc.dispose() };
  }

  /** A zone's boss models stream in with it (assets.ts); not for bosses whose arena is already completed. */
  readonly assetProvider: AssetProvider = {
    urls: (def, zone) => {
      if (def.type !== 'boss' || !bossShipped(def.boss) || (def.ai !== 'idle' && this.skip?.(`${zone}/${def.id}`))) return [];
      const url = creatureUrl(def.boss);
      return url ? [url] : [];
    },
    // The arena zone loads as a neighbour long before the boss spawns at checkpoint 2 / the cutscene: clone,
    // outline and warm the boss model now, so the boss claims it instantly instead of stalling that turn.
    prepare: (def, zone) => {
      if (def.type !== 'boss' || !bossShipped(def.boss) || (def.ai !== 'idle' && this.skip?.(`${zone}/${def.id}`))) return;
      if (def.boss === 'garbageCollector' || this.bosses.has(`${zone}/${def.id}`)) return;
      return prewarmCreatureTemplate(def.boss);
    },
  };

  /** Drop unclaimed preloaded boss models (arena zone unloaded). */
  releasePreloads() {
    releasePreparedCreatureTemplates();
  }

  /** Include bosses already placed in loaded zones in the first shader warm-up. */
  async prepare() {
    this.syncFromZone();
    await Promise.all([...this.bosses.values()].map(b => b instanceof CreatureBoss ? b.ready : undefined));
  }

  /** A dormant boss at `at` for shader warm-up (loading). Returns a function that removes it. */
  warmup(at: THREE.Vector3) {
    if (!bossShipped('garbageCollector')) return () => {}; // cut: nothing of it to compile
    const def = parseEntity({ id: 'warmup', type: 'boss', position: [at.x, at.y, at.z] }) as BossDef;
    const gc = new GarbageCollector('@warmup', def, this);
    gc.root.traverse((o) => (o.frustumCulled = false));
    return () => gc.dispose();
  }

  /** The awake boss whose health bar is showing (first in phase1-3), if any. */
  get activeBoss() {
    for (const b of this.bosses.values()) if (b.phase === 'phase1' || b.phase === 'phase2' || b.phase === 'phase3') return b;
    return null;
  }

  /** Kill every living add spawned by an Emberclaw fight (the final collapse ended before the boss's own cleanup). */
  killEmberclawAdds() {
    for (const b of this.bosses.values()) if (b instanceof EmberclawBoss) b.killAddsNow();
  }

  /** Rebuild every boss from the zone (fresh fight). Player death, zone reload, editor. */
  reset() {
    for (const b of this.bosses.values()) b.dispose();
    this.bosses.clear();
    this.patrols.clear();
    this.bar.style.display = 'none';
    for (const d of this.debris) {
      this.physics.destroyBody(d.body);
      d.mesh.removeFromParent();
    }
    this.debris = [];
    this.rebuildReader();
  }

  private syncFromZone(editing = false) {
    const seen = new Set<string>();
    for (const { key, def } of this.world.entitiesOf('boss')) {
      if (def.type !== 'boss' || (!editing && def.ai !== 'idle' && this.skip?.(key))) continue;
      if (!bossShipped(def.boss) && !(editing && import.meta.env.DEV)) continue; // cut from the game
      seen.add(key);
      const cur = this.bosses.get(key);
      // Preserve the playing clip while the placement is dragged or rotated.
      if (editing && cur && cur.def.boss === def.boss) {
        if (cur.def !== def) cur.place(def);
        continue;
      }
      if (!cur || (cur.def !== def && JSON.stringify(cur.def) !== JSON.stringify(def))) {
        cur?.dispose();
        const boss = def.boss === 'garbageCollector'
          ? new GarbageCollector(key, def, this)
          : def.boss === 'emberclawLeviathan'
            ? new EmberclawBoss(key, def, this)
            : new CreatureBoss(key, def, def.boss, this);
        this.bosses.set(key, boss);
        this.patrols.delete(key);
        if (def.ai === 'patrol') this.patrols.set(key, this.enemies.bossPatrol(key, def.patrol, boss.pos, def.boss !== 'celestialManta'));
      }
    }
    for (const [id, b] of this.bosses) {
      if (!seen.has(id)) {
        b.dispose();
        this.bosses.delete(id);
        this.patrols.delete(id);
      }
    }
  }

  tick(dt: number) {
    this.syncFromZone();
    for (const b of this.bosses.values()) {
      if (b.def.ai === 'idle' || b.phase === 'defeated') continue;
      if (b.phase === 'dormant') {
        const range = b.def.ai === 'patrol' ? b.def.aggro : b.def.activation;
        const player = this.player.position;
        const distance = Math.hypot(player.x - b.pos.x, player.y - b.pos.y, player.z - b.pos.z);
        if (distance > b.def.activation) continue;
        let visible = true;
        if (b.def.ai === 'patrol' && distance <= range) {
          const eye = b.partWorld(b.parts[0]);
          const ray = new THREE.Vector3(player.x, player.y + 0.9, player.z).sub(eye);
          visible = !this.physics.raycast(eye, ray, (NO_ENEMIES & ~BOSS_CATEGORY) >>> 0);
        }
        if (distance > range || !visible) {
          const speed = this.profile(b.def.boss).patrolSpeed;
          const goal = speed > 0 ? this.patrols.get(b.id)?.(dt, speed) : null;
          if (goal) {
            const d = goal.clone().sub(b.pos);
            if (b.def.boss !== 'celestialManta') d.y = 0;
            const step = Math.min(d.length(), speed * dt);
            if (step > 0) {
              b.face(d);
              b.pos.addScaledVector(d.normalize(), step);
              b.sync();
            }
          }
          continue;
        }
      }
      b.tick(dt);
    }
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.physics.destroyBody(d.body);
        d.mesh.removeFromParent();
        this.debris.splice(i, 1);
        this.rebuildReader();
      }
    }
  }

  preview(dt: number) {
    this.syncFromZone(true);
    for (const b of this.bosses.values()) b.render(dt);
    this.bar.style.display = 'none';
  }

  previewClip(key: string, clip: 'Idle' | 'Attack') {
    const boss = this.bosses.get(key);
    if (boss instanceof CreatureBoss) boss.play(clip);
  }

  spawnDebris(pos: THREE.Vector3, q: THREE.Quaternion, size: THREE.Vector3, vel: THREE.Vector3, color: number) {
    const body = this.physics.createBody(BodyType.Dynamic, pos, { x: q.x, y: q.y, z: q.z, w: q.w });
    this.physics.addBox(body, { x: size.x / 2, y: size.y / 2, z: size.z / 2 }, { density: 0.5, friction: 0.6 });
    this.physics.setLinearVelocity(body, vel);
    this.physics.setAngularVelocity(body, { x: (Math.random() - 0.5) * 6, y: (Math.random() - 0.5) * 6, z: (Math.random() - 0.5) * 6 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), new THREE.MeshStandardMaterial({ color: 0x2a2d3a, emissive: color, emissiveIntensity: 0.6 }));
    this.scene.add(mesh);
    this.debris.push({ body, mesh, life: 10 });
    this.rebuildReader();
  }

  private rebuildReader() {
    this.debrisReader?.dispose();
    this.debrisReader = this.debris.length ? this.physics.createTransformReader(this.debris.map((d) => d.body)) : undefined;
  }

  private provider(): TargetProvider {
    const find = (id: string) => {
      for (const b of this.bosses.values()) {
        const p = b.parts.find((x) => x.id === id);
        if (p) return { b, p };
      }
      return null;
    };
    return {
      targets: () => {
        const out: CombatTarget[] = [];
        for (const b of this.bosses.values()) {
          if (b.phase === 'defeated' || (b.phase === 'dormant' && b.def.ai !== 'patrol')) continue;
          for (const p of b.parts) {
            if (p.shape < 0 || !b.targetable(p)) continue;
            out.push({
              id: p.id,
              center: () => b.partWorld(p),
              distance: (q) => Math.max(0, q.distanceTo(b.partWorld(p)) - p.radius),
              labelPos: () => b.partWorld(p).add(new THREE.Vector3(0, p.radius + 0.6, 0)),
            });
          }
        }
        return out;
      },
      // Parts that can't be hurt right now (armored core, claws, torso, shell of a dormant boss) return null:
      // shots stop there like hitting a wall
      shapeOwner: (shape) => {
        for (const b of this.bosses.values()) {
          if (b.phase === 'defeated' || (b.phase === 'dormant' && b.def.ai !== 'patrol')) continue;
          const p = b.partOfShape(shape);
          // Claws are invulnerable blockers, but shots stopping on one count toward the high-ground hint.
          if (p?.kind === 'claw' && b instanceof EmberclawBoss) b.noteClawHit();
          if (p && b.targetable(p)) return p.id;
        }
        return null;
      },
      hurt: (id, amount, dot, weapon, feedback = !dot) => {
        const f = find(id);
        if (!f) return null;
        if (f.b.phase === 'dormant' && f.b.def.ai === 'patrol') f.b.tick(0);
        return f.b.hurt(id, amount, dot, feedback, weapon);
      },
      corrupt: (id, seconds) => {
        const f = find(id);
        if (!f) return;
        const p = f.p as { corrupt?: number };
        p.corrupt = Math.max(p.corrupt ?? 0, seconds);
      },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // HUD

  private makeBar() {
    if (!document.getElementById('boss-bar-style')) {
      const style = document.createElement('style');
      style.id = 'boss-bar-style';
      style.textContent = `
#boss-bar { position: fixed; top: 18px; left: 50%; transform: translateX(-50%); width: min(560px, 70vw); pointer-events: none; display: none; font: 700 12px ui-monospace, Menlo, monospace; letter-spacing: 0.25em; color: #6f8; text-shadow: 0 0 8px #0f6; text-align: center; z-index: 6; }
#boss-bar .track { margin-top: 5px; height: 8px; background: rgba(0, 40, 20, 0.7); border: 1px solid #2a6; }
#boss-bar .fill { height: 100%; background: linear-gradient(90deg, #2f8, #8fc); box-shadow: 0 0 10px #0f8; }
#boss-bar .plates { display: flex; gap: 4px; justify-content: center; margin-top: 4px; }
#boss-bar .plate { width: 18px; height: 5px; background: #8fc; box-shadow: 0 0 6px #0f8; }
#boss-bar .plate.gone { background: #233; box-shadow: none; }
body.editing #boss-bar { display: none !important; }`;
      document.head.append(style);
    }
    const el = document.createElement('div');
    el.id = 'boss-bar';
    el.innerHTML = `<div class="name"></div><div class="track"><div class="fill"></div></div><div class="plates"></div>`;
    document.body.append(el);
    return el;
  }

  render(dt: number) {
    for (const b of this.bosses.values()) b.render(dt);
    if (this.debrisReader) {
      const xf = this.debrisReader.read();
      this.debris.forEach((d, i) => {
        d.mesh.position.set(xf[i * 7], xf[i * 7 + 1], xf[i * 7 + 2]);
        d.mesh.quaternion.set(xf[i * 7 + 3], xf[i * 7 + 4], xf[i * 7 + 5], xf[i * 7 + 6]);
      });
    }
    // Health bar for the first awake boss
    const active = this.activeBoss;
    this.bar.style.display = active ? 'block' : 'none';
    if (!active) return;
    const tag = active instanceof CreatureBoss ? active.hudSuffix() : active.phase === 'phase2' ? ' · CORE EXPOSED' : '';
    (this.bar.querySelector('.name') as HTMLElement).textContent = `${bossNames[active.def.boss].toUpperCase()}${tag}`;
    (this.bar.querySelector('.fill') as HTMLElement).style.width = `${(active.hp / active.maxHp) * 100}%`;
    const plates = this.bar.querySelector('.plates') as HTMLElement;
    const ps = active.parts.filter((p) => p.kind === 'plate');
    if (plates.children.length !== ps.length) plates.innerHTML = ps.map(() => '<div class="plate"></div>').join('');
    ps.forEach((p, i) => (plates.children[i] as HTMLElement).classList.toggle('gone', !p.alive));
  }

  state() {
    return [...this.bosses.values()].map((b) => ({
      id: b.id,
      phase: b.phase,
      hp: Math.round(b.hp),
      maxHp: b.maxHp,
      armor: b instanceof CreatureBoss ? b.armor : b.parts.reduce((sum, p) => sum + (p.kind === 'plate' ? p.hp : 0), 0),
      position: b.pos.toArray().map((n) => +n.toFixed(2)),
      parts: b.parts.map((p) => ({ id: p.id, kind: p.kind, hp: Math.round(p.hp), alive: p.alive })),
      stats: { ...this.stats },
      ...(b instanceof CreatureBoss ? b.extraState() : {}),
    }));
  }
}
