// Combat: inventory, firing, projectiles, splash + knockback, flames, beams, the BFG orb, pickups,
// and training dummies. Runs in the fixed 120 Hz tick (deterministic, scriptable); render() handles
// visuals and the HUD once per frame.
//
// Damage rules: armor absorbs 2/3 (Q3), own splash damage is scaled to 25% (knockback is not), the direct
// hit target is excluded from that projectile's splash. No fall or impact damage anywhere.

import * as THREE from 'three/webgpu';
import { BodyType, type Physics, type Hit } from '@game/box3d-wasm';
import { pickupVisual, type Entity, type PortalIndex, type ZoneSet } from '@game/engine';
import { capsule, playerCylinderDistance, type Player } from '../pmove';
import { objectBody, type PortalBody } from '../doorways';
import { Health, HEALTH_RULES } from './health';
import { CombatHud } from './hud';
import { Sfx, type ProjectileSound } from './sfx';
import { Vfx } from './vfx';
import { RailFx } from './rail';
import { LeakFx, type LeakHandle } from './leak';
import { BloodFx } from './blood';
import type { DeathCause } from '../death/kill-map';
import type { ParticleEffect, ParticleWorld } from 'elate-particles/three';
import {
  BOUNCE_LIFE,
  BOUNCE_MAX_ANGLE,
  BOUNCE_SCATTER,
  BOUNCE_SPEED,
  KNOCKBACK_PER_DAMAGE,
  MELEE_IDS,
  MELEES,
  ROCKET_DOWN_AIM,
  START_LOADOUT,
  WEAPON_ORDER,
  DISABLED_WEAPONS,
  WEAPONS,
  type BeamDef,
  type BfgDef,
  type FlameDef,
  type HitscanDef,
  type MeleeDef,
  type MeleeId,
  type ProjectileDef,
  type WeaponDef,
  type WeaponId,
} from './weapons';

type DummyDef = Extract<Entity, { type: 'dummy' }>;
type PickupDef = Extract<Entity, { type: 'pickup' }>;

export const PLAYER_TARGET = '@player';

/** Something weapons can hit (dummy, enemy, boss part). */
export interface CombatTarget {
  id: string;
  /** Aim / chain / knockback center. */
  center(): THREE.Vector3;
  /** Distance from a point to the target's surface (0 inside). */
  distance(p: THREE.Vector3): number;
  /** Where damage numbers appear. */
  labelPos(): THREE.Vector3;
  /** Props: take damage without damage numbers, hit markers, sounds or stats. */
  quiet?: boolean;
}

/** A group of targets combat can see and damage. Dummies are one; enemies register another. */
export interface TargetProvider {
  /** Living targets. */
  targets(): CombatTarget[];
  /** For a physics shape: the living target id, 'dead' (shots pass through), or null (not ours). */
  shapeOwner(shape: number): string | 'dead' | null;
  /**
   * Apply damage. Returns damage dealt and whether it killed, or null if not ours / already dead.
   * `dot`: damage over time (Memory Leak corrosion): no white hit flash or hit-marker ticks.
   * `weapon`: the weapon that dealt this damage (drives the death VFX style, e.g. Packet Burst → Bit Burn).
   * `feedback`: apply the rate-limited white hit flash now (Combat also plays the hit sound/marker on these ticks).
   */
  hurt(id: string, amount: number, dot?: boolean, weapon?: WeaponId, feedback?: boolean): { dealt: number; killed: boolean } | null;
  /** Memory Leak's corrosion: mark the target corrupted for `seconds` (refreshed by hits). Optional visual state. */
  corrupt?(id: string, seconds: number): void;
}

export interface AimSource {
  /** Camera position and forward direction for the player's current position. */
  ray(): { origin: THREE.Vector3; dir: THREE.Vector3 };
  /** Camera pitch in radians (negative = looking down). */
  pitch(): number;
}

interface DummyState {
  hp: number;
  max: number;
  deadUntil: number;
  flash: number;
}
interface Projectile {
  def: ProjectileDef | BfgDef;
  sound?: ProjectileSound;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mesh: THREE.Mesh;
  /** Particle trail following it (def.trail). */
  trail?: ParticleEffect;
  /** Radians per second a shaped projectile rolls around its axis in flight (crystal shards tumble). */
  spin: number;
  /** Its roll so far (radians). The aim is rebuilt each tick, so the angle has to be carried. */
  roll: number;
  /** Cube projectiles (Packet Burst): the body-space axis they tumble around (random per shot). */
  axis?: THREE.Vector3;
  /** It has ricocheted once already: the next surface it meets shatters it. */
  bounced?: boolean;
}
interface Flame {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  /** Glitch core at the head of the stream packet. */
  mesh: THREE.Mesh;
  /** The stream particles left behind it (memory-leak-stream), moved and aimed with the packet. */
  trail?: ParticleEffect;
  hit: Set<string>;
}
interface Patch {
  pos: THREE.Vector3;
  life: number;
  /** The corrupted-ground decal (combat/leak.ts). */
  decal: LeakHandle;
}
interface Corruption {
  remaining: number;
  dps: number;
  /** Damage pooled since the last damage tick. */
  acc: number;
  /** Countdown to the next rising glitch-pixel burst. */
  fxT: number;
}
interface Drop {
  /** Current pickup center (the object's origin); the spinning item is centered on it. */
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  grounded: boolean;
  item: PickupDef['item'];
  weapon?: WeaponId;
  /** Ammo drops: refill fraction of the chosen weapon's max (common 5% / rare 20%). */
  ammoFraction?: number;
  expires: number;
  object: THREE.Group;
  /** Falling this far below the spawn point means it dropped out of the world. */
  minY: number;
  /** Height (m) of the drop's center above the floor when resting (scaled so larger pickups don't sink). */
  rest: number;
}
type PickupCollect = Pick<PickupDef, 'item' | 'weapon'> & { ammoFraction?: number };

/** Particle effects (content/effects) the Memory Leak stream uses. */
export const LEAK_STREAM = 'memory-leak-stream';
export const LEAK_SPLAT = 'memory-leak-splat';
export const LEAK_CORRUPT = 'memory-leak-corrupt';
/** The decal's outer grid reaches a little past the damaging radius so the whole mark reads clearly at range. */
const LEAK_DECAL_SCALE = 1.2;

const PICKUP_RESPAWN: Record<PickupDef['item'], number> = {
  health: 35, healthSmall: 35, megaHealth: 35, armorShard: 25, armor: 25, heavyArmor: 25, weapon: Infinity, ammo: 40,
};

/** Enemy drops: fall from where the enemy died, pop slightly and bounce before settling at rest height (m). */
const DROP_GRAVITY = 24;
const DROP_REST_HEIGHT = 0.42;
const DROP_BOUNCE = 0.32;
const DROP_BOUNCE_MIN = 2.2;
const DROP_POP: [number, number] = [2.0, 3.2];
const DROP_KICK: [number, number] = [0.4, 1.1];
/**
 * Visual scale of dropped health/armor pickups (the old uniform drop scale was 0.8): small drops +25%, medium
 * drops +40% and mega drops +60% over old, so better drops stand out. Other item types keep 0.8.
 */
const DROP_SCALE: Partial<Record<PickupDef['item'], number>> = {
  healthSmall: 1.0, armorShard: 1.0,
  health: 1.12, armor: 1.12,
  megaHealth: 1.28, heavyArmor: 1.28,
};
const DROP_BASE_SCALE = 0.8;
/** Default refill fraction for an ammo pickup with no rolled quality (placed pickups): 5% of the weapon's max. */
const AMMO_PICKUP_FRACTION = 0.05;

const UP = new THREE.Vector3(0, 1, 0);
/** Packet cubes emit their trail this many cube-sizes behind their centre, so the glow starts behind the cube. */
export const CUBE_TRAIL_BACK = 0.7;
const leakDir = new THREE.Vector3();
const leakQ = new THREE.Quaternion();
/** Minimum seconds between player hurt sounds and pain callouts (stacked damage ticks share one sound). */
const HURT_SOUND_INTERVAL = 1;
/** Minimum seconds between one target's hit feedback (white flash, hit sound, hit marker): damage-over-time weapons stay readable. */
const HIT_FEEDBACK_INTERVAL = 1;
/** Seconds between Memory Leak patch self-damage ticks (fixed in time, even when patches stack). */
const PATCH_SELF_TICK = 0.25;

/** Small deterministic RNG so scripted tests are repeatable. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Combat {
  readonly health = new Health();
  owned = new Set<WeaponId>();
  ammo: Partial<Record<WeaponId, number>> = {};
  current: WeaponId = 'disintegrator';
  /** Give every weapon with full ammo on (re)spawn. For the sandbox. */
  devAllWeapons = false;
  /** A weapon was picked up that wasn't owned (`first`: the player had none before). */
  onWeaponGained?: (id: WeaponId, first: boolean) => void;
  /** A pickup with a `flag` was collected (the sandbox sets the flag). */
  onPickupFlag?: (flag: string) => void;
  /** Real gun model for weapon pickups and drops (HeldGun.preview); null leaves the placeholder capsule. */
  weaponModel?: (weapon: WeaponId) => { object: THREE.Object3D; length: number } | null;
  /** Clone of the generic ammo canister (AmmoModel), or null while it loads (the placeholder cube stays). */
  ammoModel?: () => THREE.Object3D | null;
  readonly vfx: Vfx;
  /** Kill Process rail: the beam, its fizzle and burn marks (combat/rail.ts). */
  readonly rail: RailFx;
  /** Memory Leak ground patches: the corrupted decal layer (combat/leak.ts). */
  readonly leak: LeakFx;
  /** Purple ichor splashes and floor splats for the sea creatures and the Emberclaw (combat/blood.ts). */
  readonly blood: BloodFx;
  readonly sfx = new Sfx();
  readonly hud = new CombatHud();
  /** Counters for tests and tuning. */
  stats = { shots: 0, damageDealt: 0, kills: 0, selfDamage: 0 };
  /** Called when the player dies: death message + the weapon/hazard that killed them (if known). */
  onPlayerDeath?: (reason: string, cause?: DeathCause) => void;

  private time = 0;
  /**
   * Refire timers per weapon (not shared like Q3), so switching to another weapon can fire it
   * right after the switch: needed for combos like railing your own Zero Day orb.
   */
  private cooldowns: Partial<Record<WeaponId, number>> = {};
  private switchT = 0;
  /** Weapon holstered: can't fire, camera centers behind the player. */
  stowed = false;
  /** Active melee weapon (the melee button uses this). */
  melee: MeleeId = 'killSwitch';
  private meleeCooldown = 0;
  private windup: { t: number; def: MeleeDef } | null = null;
  /** Guns can't fire for a moment after a melee swing. */
  private gunLock = 0;
  private hitSoundT = 0;
  /** Last fixed-tick time each target showed hit feedback (synced white flash, hit sound and hit marker). */
  private hitFeedbackAt = new Map<string, number>();
  /** Throttles the player's hurt sound so repeated damage ticks (or stacked hazards) make one sound per interval. */
  private hurtSoundT = 0;
  /** Throttles the ricochet sound: a burst of shards skipping off a wall is one sound, not fifteen. */
  private ricochetSoundT = 0;
  /** Throttles crystal shard shatters: a volley breaking together is one sound. */
  private shardImpactSoundT = 0;
  private projectiles: Projectile[] = [];
  /** See-through portals projectiles fly through. */
  portals?: PortalIndex;
  /** Particle effects (projectile trails and impacts). Unset in headless tests: those just don't draw. */
  particles?: ParticleWorld;
  /**
   * World position of the held gun's barrel tip for the current weapon (the player's body at `center`, aiming
   * along `dir`), or null when it has no model: shots leave the shoulder then.
   */
  gunMuzzle?: (weapon: WeaponId, center: THREE.Vector3, dir: THREE.Vector3) => THREE.Vector3 | null;
  private flames: Flame[] = [];
  private patches: Patch[] = [];
  /** Targets currently corrupted by Memory Leak (damage over time, refreshed by stream hits and patches). */
  private corruptions = new Map<string, Corruption>();
  /** Damage pooled while the player stands in Memory Leak patches (applied in fixed 0.25 s ticks). */
  private patchSelfAcc = 0;
  private patchSelfT = 0;
  private dummies = new Map<string, DummyState>();
  private pickupReady = new Map<string, number>();
  private rng = mulberry32(1);
  private providers: TargetProvider[] = [];
  private drops: Drop[] = [];
  /** Collision mask for drop placement rays (the sandbox excludes enemies). */
  groundMask = 0xffffffff;

  constructor(
    private physics: Physics,
    private world: ZoneSet,
    private player: Player,
    private aimSource: AimSource,
    scene: THREE.Scene,
  ) {
    this.vfx = new Vfx(scene);
    // Particles are asked for lazily: the sandbox hands combat its ParticleWorld after construction
    this.rail = new RailFx(scene, () => this.particles);
    this.leak = new LeakFx(scene);
    this.blood = new BloodFx(physics, scene);
    this.providers.push(this.dummyProvider());
    this.respawn();
  }

  /** Register more hittable things (enemies, boss parts). */
  addTargets(provider: TargetProvider) {
    this.providers.push(provider);
  }

  // ---------------------------------------------------------------------------------------------
  // Inventory

  /** True while Memory Leak is actively streaming (drives the firing loop bed). */
  leakStreamActive = false;

  /** Nearest active Memory Leak patch (drives its corrosion loop; fades out over the patch's last 1.2 s). */
  leakPatchSound: { at: THREE.Vector3; level: number } | null = null;

  /** Owns at least one weapon (gun). Unarmed: stowed, no melee, no combat HUD. */
  get armed() {
    return this.owned.size > 0;
  }

  /**
   * New game/load: the saved loadout (unarmed by default), then a fresh life; `state` restores saved health, armor,
   * ammo and equipped weapon when loading a save, and `stowed` restores the saved holster state. Without `state`
   * (new game) the fresh life defaults stay.
   */
  resetLoadout(weapons: readonly WeaponId[] = [], stowed = false, state: { health?: number; armor?: number; current?: string; ammo?: Partial<Record<WeaponId, number>> } = {}) {
    this.pickupReady.clear(); // new game / slot load: pickups fall back to owned-weapon state
    this.owned = new Set([...START_LOADOUT, ...weapons.filter((id) => id in WEAPONS && !DISABLED_WEAPONS.has(id))]);
    this.ammo = {};
    this.current = WEAPON_ORDER.find((id) => this.owned.has(id)) ?? this.current;
    this.respawn(true);
    for (const id of this.owned) {
      const a = WEAPONS[id].ammo;
      const saved = state.ammo?.[id];
      if (a && typeof saved === 'number' && Number.isFinite(saved)) this.ammo[id] = Math.min(a.max, Math.max(0, Math.round(saved)));
    }
    if (state.current && this.owned.has(state.current as WeaponId)) this.current = state.current as WeaponId;
    if (typeof state.health === 'number' && Number.isFinite(state.health) && state.health > 0) this.health.hp = Math.min(state.health, HEALTH_RULES.max);
    if (typeof state.armor === 'number' && Number.isFinite(state.armor)) this.health.armor = Math.min(Math.max(0, state.armor), HEALTH_RULES.armorMax);
    if (stowed) this.setStowed(true, true); // restoring a save: no equip cue
  }

  /**
   * Fresh life: 100 health, no armor. Weapons picked up stay (each topped up to its starting ammo); the one
   * equipped last is drawn again. Unarmed: stowed.
   */
  respawn(fresh = false) {
    this.health.reset();
    this.clearDrops();
    this.clearProjectiles();
    for (const id of this.owned) {
      const a = WEAPONS[id].ammo;
      if (a) this.ammo[id] = Math.max(this.ammo[id] ?? 0, a.start);
    }
    if (!this.owned.has(this.current)) this.current = WEAPON_ORDER.find((id) => this.owned.has(id)) ?? this.current;
    // A weapon put away before dying stays away (a new game or load starts drawn)
    this.stowed = (!fresh && this.stowed) || (!this.armed && !this.devAllWeapons);
    this.cooldowns = {};
    this.meleeCooldown = 0;
    this.windup = null;
    this.gunLock = 0;
    this.corruptions.clear();
    this.hitFeedbackAt.clear();
    this.patchSelfAcc = 0;
    this.patchSelfT = 0;
    this.hurtSoundT = 0;
    this.shardImpactSoundT = 0;
    this.leakStreamActive = false;
    this.leakPatchSound = null;
    for (const p of this.patches) this.leak.remove(p.decal);
    this.patches.length = 0;
    this.blood.clear();
    if (this.devAllWeapons) this.giveAll();
  }

  giveAll() {
    for (const id of WEAPON_ORDER) {
      this.owned.add(id);
      const a = WEAPONS[id].ammo;
      if (a) this.ammo[id] = a.max;
    }
  }

  giveWeapon(id: WeaponId) {
    if (DISABLED_WEAPONS.has(id)) return false;
    const isNew = !this.owned.has(id);
    const first = !this.armed;
    this.owned.add(id);
    if (isNew) this.onWeaponGained?.(id, first);
    const a = WEAPONS[id].ammo;
    if (a) this.addAmmo(id, isNew ? Math.max(a.start, a.pickup) : a.pickup);
    return isNew;
  }

  addAmmo(id: WeaponId, n: number) {
    const a = WEAPONS[id].ammo;
    if (!a) return false;
    const have = this.ammo[id] ?? 0;
    if (have >= a.max) return false;
    this.ammo[id] = Math.min(a.max, have + n);
    return true;
  }

  /** Med station: refill every owned weapon's finite ammo to its maximum. Returns whether anything changed. */
  restockAmmo() {
    let changed = false;
    for (const id of this.owned) {
      const a = WEAPONS[id].ammo;
      if (!a) continue;
      if ((this.ammo[id] ?? 0) < a.max) {
        this.ammo[id] = a.max;
        changed = true;
      }
    }
    return changed;
  }

  select(id: WeaponId) {
    if (!this.owned.has(id)) return false;
    this.hud.showBar();
    if (id === this.current && !this.stowed) return false;
    this.current = id;
    this.stowed = false;
    this.switchT = 0.15;
    this.sfx.playWeaponDraw();
    return true;
  }

  /** Holster / draw the current weapon. */
  setStowed(on: boolean, silent = false) {
    if (this.stowed === on || (!on && !this.owned.has(this.current))) return; // nothing to draw
    this.stowed = on;
    if (!on) this.switchT = 0.15; // drawing takes a moment, like switching
    if (!silent) this.sfx.playWeaponDraw();
  }

  selectSlot(slot: number) {
    const w = WEAPON_ORDER.find((id) => WEAPONS[id].slot === slot);
    return w ? this.select(w) : false;
  }

  /** Next/previous owned weapon that can fire. */
  cycle(dir: 1 | -1) {
    const list = WEAPON_ORDER.filter((id) => this.owned.has(id) && this.hasAmmo(id));
    if (!list.length) return;
    const i = list.indexOf(this.current);
    // From stowed, the first scroll just draws the current weapon
    this.select(this.stowed && i >= 0 ? this.current : list[(i + dir + list.length) % list.length]);
  }

  private hasAmmo(id: WeaponId) {
    return !WEAPONS[id].ammo || (this.ammo[id] ?? 0) > 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Tick

  /** Melee is disabled for now: `_meleePressed` is ignored (kept for scripted inputs / future re-enabling). */
  tick(dt: number, firing: boolean, _meleePressed = false) {
    this.time += dt;
    for (const id in this.cooldowns) {
      const k = id as WeaponId;
      // May dip below 0 for the tick it runs out, so fire() carries the remainder (exact fire rates at 120 Hz)
      const c = this.cooldowns[k]!;
      this.cooldowns[k] = c > 1e-9 ? c - dt : 0;
    }
    this.switchT = Math.max(0, this.switchT - dt);
    this.hitSoundT = Math.max(0, this.hitSoundT - dt);
    this.hurtSoundT = Math.max(0, this.hurtSoundT - dt);
    this.ricochetSoundT = Math.max(0, this.ricochetSoundT - dt);
    this.shardImpactSoundT = Math.max(0, this.shardImpactSoundT - dt);
    this.syncDummies();
    this.stepDrops(dt);
    this.touchPickups();

    this.meleeCooldown = Math.max(0, this.meleeCooldown - dt);
    this.gunLock = Math.max(0, this.gunLock - dt);
    if (this.windup) {
      this.windup.t -= dt;
      if (this.windup.t <= 0) {
        const def = this.windup.def;
        this.windup = null;
        this.strike(def);
      }
    }
    const activeWeapon = WEAPONS[this.current];
    this.leakStreamActive = firing && !this.stowed && !this.windup && this.gunLock <= 0 && this.switchT <= 0 &&
      activeWeapon.kind === 'flame' && this.hasAmmo(this.current);
    if (firing && !this.stowed && !this.windup && this.gunLock <= 0 && (this.cooldowns[this.current] ?? 0) <= 1e-9 && this.switchT <= 0) this.fire();

    this.stepProjectiles(dt);
    this.stepFlames(dt);
    this.stepPatches(dt);
    this.stepCorruptions(dt);
  }

  private fire() {
    const w = WEAPONS[this.current];
    if (!this.hasAmmo(this.current)) {
      this.sfx.playEmpty();
      this.cooldowns[this.current] = 0.3;
      this.cycle(-1); // Q3: out of ammo switches to something that can fire (the machine gun at worst)
      return;
    }
    this.cooldowns[this.current] = w.cooldown + Math.min(0, this.cooldowns[this.current] ?? 0);
    this.stats.shots++;
    switch (w.kind) {
      case 'hitscan':
        this.hitscan(w);
        break;
      case 'projectile':
        this.launchProjectiles(w);
        break;
      case 'flame':
        this.spawnFlame(w);
        break;
      case 'beam':
        this.beam(w);
        break;
      case 'bfg':
        this.launchBfg(w);
        break;
    }
    if (w.ammo) this.ammo[this.current] = (this.ammo[this.current] ?? 0) - 1;
  }

  // ---------------------------------------------------------------------------------------------
  // Aiming and queries

  private muzzle() {
    const p = this.player.position;
    return new THREE.Vector3(p.x, p.y + this.player.capsule.c2.y - 0.1, p.z); // 1.3 m standing, 0.4 m crouched
  }

  /**
   * The held gun's barrel tip when the current weapon has a model, else the shoulder. Not through a wall: if
   * something is between the body and the tip, shots leave the shoulder.
   */
  private gunTip(shoulder: THREE.Vector3, camDir: THREE.Vector3) {
    const p = this.player.position;
    const center = new THREE.Vector3(p.x, p.y + (this.player.capsule.c1.y + this.player.capsule.c2.y) / 2, p.z);
    const tip = this.gunMuzzle?.(this.current, center, camDir);
    if (!tip) return shoulder;
    const d = tip.clone().sub(shoulder);
    const len = d.length();
    if (len > 1e-3 && this.cast(shoulder, d.divideScalar(len), len)) return shoulder;
    return tip;
  }

  /** Muzzle and direction toward whatever is under the crosshair (or straight down for rocket jumps). */
  private aim(w: WeaponDef) {
    const muzzle = this.muzzle();
    if (w.kind === 'projectile' && w.straightDown && this.aimSource.pitch() <= THREE.MathUtils.degToRad(ROCKET_DOWN_AIM)) {
      return { muzzle, dir: new THREE.Vector3(0, -1, 0) };
    }
    return this.aimRay();
  }

  /** Muzzle and direction toward what's under the crosshair. */
  private aimRay() {
    const shoulder = this.muzzle();
    const { origin, dir: camDir } = this.aimSource.ray();
    // Start the aim ray level with the player: ignore things between the shoulder camera and the player
    const skip = Math.max(0, shoulder.clone().sub(origin).dot(camDir));
    const muzzle = this.gunTip(shoulder, camDir);
    const from = origin.clone().addScaledVector(camDir, skip);
    // Through a portal, the point under the crosshair is mapped back to this side: the shot aims at where it
    // appears, then follows the same bend through the portal
    const path = this.castPath(from, camDir, 500);
    let target = path.end.clone().applyMatrix4(path.toStart);
    // Zero Day cores aren't physics shapes, so the crosshair ray goes straight through them. If it
    // passes through one, aim at it: otherwise the shot (which leaves the shoulder, not the camera)
    // crosses the orb off-center because of parallax, and only hits when aiming at its left side.
    const orb = this.orbOnRay(from, camDir, target.distanceTo(from));
    if (orb) target = orb.p.pos.clone();
    const dir = target.sub(muzzle).normalize();
    if (dir.dot(camDir) < 0.2) dir.copy(camDir); // target behind/beside the muzzle: shoot where the camera looks
    return { muzzle, dir };
  }

  /**
   * Ray cast that passes through dead dummies. `visit` decides per hit whether to keep going
   * (piercing). Returns the hit that stopped the ray, or null.
   */
  private cast(origin: THREE.Vector3, dir: THREE.Vector3, range: number, visit?: (hit: Hit, target: string | null) => 'stop' | 'continue') {
    const o = origin.clone();
    let remaining = range;
    for (let i = 0; i < 16 && remaining > 0; i++) {
      const hit = this.physics.raycast(o, { x: dir.x * remaining, y: dir.y * remaining, z: dir.z * remaining });
      if (!hit) return null;
      const owner = this.shapeOwner(hit.shape);
      const target = owner && owner !== 'dead' ? owner : null;
      const decision = owner === 'dead' ? 'continue' : visit ? visit(hit, target) : 'stop';
      if (decision === 'stop') return hit;
      const step = hit.fraction * remaining + 0.02;
      o.addScaledVector(dir, step);
      remaining -= step;
    }
    return null;
  }

  /**
   * `cast` that follows the ray through portals: up to a portal it's a normal cast; past it, the ray continues from
   * the exit, turned with it. Returns the stopping hit, the segments travelled (tracers), the final direction (push),
   * the end point and `toStart`, which maps points at the end back to the start's side of the portals.
   */
  private castPath(origin: THREE.Vector3, dir: THREE.Vector3, range: number, visit?: (hit: Hit, target: string | null) => 'stop' | 'continue') {
    const o = origin.clone();
    const d = dir.clone();
    const segs: [THREE.Vector3, THREE.Vector3][] = [];
    const toStart = new THREE.Matrix4();
    let remaining = range;
    for (let k = 0; ; k++) {
      const crossing = k < 4 ? (this.portals?.cross(o, o.clone().addScaledVector(d, remaining)) ?? null) : null;
      const len = crossing ? remaining * crossing.t : remaining;
      const hit = this.cast(o, d, len, visit);
      if (hit || !crossing) {
        const end = hit ? v3(hit.point) : o.clone().addScaledVector(d, len);
        segs.push([o.clone(), end.clone()]);
        return { hit, segs, dir: d, end, toStart };
      }
      const at = o.clone().addScaledVector(d, len);
      segs.push([o.clone(), at.clone()]);
      o.copy(at).applyMatrix4(crossing.link.xf);
      d.applyQuaternion(crossing.link.turn);
      o.addScaledVector(d, 0.01); // just past the exit plane, so it doesn't cross straight back
      remaining -= len + 0.01;
      toStart.multiply(new THREE.Matrix4().copy(crossing.link.xf).invert());
    }
  }

  /** Projectiles, orbs and flames that can stand in a portal, as drawn this frame (see Doorways). */
  portalBodies(out: PortalBody[]) {
    for (const p of this.projectiles) out.push(objectBody(p.mesh));
    for (const f of this.flames) out.push(objectBody(f.mesh));
  }

  private shapeOwner(shape: number): string | 'dead' | null {
    for (const p of this.providers) {
      const o = p.shapeOwner(shape);
      if (o) return o;
    }
    return null;
  }

  private targetOfHit(hit: Hit): string | null {
    const o = this.shapeOwner(hit.shape);
    return o && o !== 'dead' ? o : null;
  }

  /** Distance from a point to the player's cylinder standing at `feet` (0 inside; playerCylinderDistance). */
  private surfaceDistance(p: THREE.Vector3, feet: { x: number; y: number; z: number }, cap = capsule) {
    return playerCylinderDistance(p, feet, cap);
  }

  /** Every living target from every provider. */
  private targets() {
    const out: CombatTarget[] = [];
    for (const p of this.providers) out.push(...p.targets());
    return out;
  }

  private findTarget(id: string) {
    for (const p of this.providers) {
      const t = p.targets().find((x) => x.id === id);
      if (t) return t;
    }
    return undefined;
  }

  private center(id: string) {
    if (id === PLAYER_TARGET) {
      const c = this.player.capsule;
      return this.muzzle().setY(this.player.position.y + (c.c1.y + c.c2.y) / 2);
    }
    return this.findTarget(id)?.center() ?? new THREE.Vector3();
  }

  private hasLineOfSight(a: THREE.Vector3, b: THREE.Vector3, targetId: string) {
    const d = b.clone().sub(a);
    const len = d.length();
    const hit = this.physics.raycast(a, d);
    return !hit || hit.fraction * len >= len - 0.05 || this.shapeOwner(hit.shape) === targetId;
  }

  /** Training dummies as a target provider. */
  private dummyProvider(): TargetProvider {
    const world = this.world;
    const feetOf = (def: DummyDef) => ({ x: def.position[0], y: def.position[1], z: def.position[2] });
    return {
      targets: () => {
        const out: CombatTarget[] = [];
        for (const { key, def } of world.entities()) {
          if (def.type !== 'dummy') continue;
          const st = this.dummies.get(key);
          if (!st || st.deadUntil > 0) continue;
          const feet = feetOf(def);
          out.push({
            id: key,
            center: () => new THREE.Vector3(feet.x, feet.y + 0.9, feet.z),
            distance: (p) => this.surfaceDistance(p, feet),
            labelPos: () => new THREE.Vector3(feet.x, feet.y + 2.2, feet.z),
          });
        }
        return out;
      },
      shapeOwner: (shape) => {
        const owner = world.entityOfShape(shape);
        const st = owner ? this.dummies.get(owner) : undefined;
        if (!st) return null;
        return st.deadUntil > 0 ? 'dead' : owner!;
      },
      hurt: (id, amount, dot, _weapon, feedback = !dot) => {
        const st = this.dummies.get(id);
        if (!st || st.deadUntil > 0) return null;
        const dealt = Math.min(amount, st.hp);
        st.hp -= amount;
        if (feedback) st.flash = 0.1;
        if (st.hp > 0) return { dealt, killed: false };
        const def = world.get(id)!.def as DummyDef;
        st.deadUntil = this.time + Math.max(def.respawn, 0.01);
        return { dealt, killed: true };
      },
    };
  }

  private pushBody(hit: Hit, dir: THREE.Vector3, impulse: number) {
    // Only dynamic bodies (crates, spawned boxes, debris): enemies and bosses are kinematic
    if (hit.body >= 0 && this.physics.getBodyType(hit.body) === BodyType.Dynamic) {
      this.physics.applyImpulse(hit.body, { x: dir.x * impulse, y: dir.y * impulse, z: dir.z * impulse });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Damage

  /**
   * Damage the player. `self` = from the player's own weapon: scaled by selfDamageScale (25%), knockback is applied by
   * the caller at full strength. Returns damage taken (health + armor).
   */
  damagePlayer(amount: number, self: boolean, reason = self ? 'fragged yourself' : 'you died', from?: THREE.Vector3, cause?: DeathCause) {
    if (amount <= 0 || this.health.dead) return 0;
    const dmg = self ? amount * HEALTH_RULES.selfDamageScale : amount;
    const { saved } = this.health.damage(dmg);
    const lethal = this.health.dead;
    if (self) this.stats.selfDamage += dmg;
    this.hud.hurtFlash(dmg);
    if (from && !self) this.hud.damageFrom(from, dmg);
    if (this.hurtSoundT <= 0) {
      // Energy shield absorption dominates the hit: play the approved shield cue instead of the body impact.
      if (saved > 0 && saved >= dmg - saved) this.sfx.playArmorHit();
      else {
        this.sfx.playPlayerImpact(self);
        if (!lethal) this.sfx.playPlayerHitVoice(); // non-lethal hit grunt; lethal hits get the death scream
      }
      this.hurtSoundT = HURT_SOUND_INTERVAL;
    }
    if (this.health.dead) this.onPlayerDeath?.(reason, cause);
    return dmg;
  }

  /** True once per target per HIT_FEEDBACK_INTERVAL, starting its new feedback window. */
  private hitFeedbackDue(id: string) {
    const last = this.hitFeedbackAt.get(id);
    if (last !== undefined && this.time - last < HIT_FEEDBACK_INTERVAL) return false;
    this.hitFeedbackAt.set(id, this.time);
    return true;
  }

  /** Apply damage to a target id (a dummy, or PLAYER_TARGET). Returns damage dealt. `dot` = corrosion tick. */
  damage(id: string, amount: number, dot = false, weapon?: WeaponId) {
    if (amount <= 0) return 0;
    if (id === PLAYER_TARGET) return this.damagePlayer(amount, false, undefined, undefined, weapon);
    const target = this.findTarget(id);
    if (!target) return 0;
    const feedback = !dot && this.hitFeedbackDue(id);
    let r: { dealt: number; killed: boolean } | null = null;
    for (const p of this.providers) if ((r = p.hurt(id, amount, dot, weapon, feedback))) break;
    if (!r) return 0;
    const dealt = r.dealt;
    if (target.quiet) return dealt;
    this.stats.damageDealt += dealt;
    this.hud.damageNumber(target.labelPos(), amount);
    if (r.killed) {
      this.stats.kills++;
      this.hud.hit(true);
    } else if (feedback) {
      this.hud.hit(false);
      if (this.hitSoundT <= 0) {
        this.sfx.playHitConfirm();
        this.hitSoundT = 0.05;
      }
    }
    return dealt;
  }

  /** Neon red blood shards sprayed from the player's hit point when no armor absorbs the hit. */
  playerHitFx(point: THREE.Vector3, dir: THREE.Vector3, armored = false) {
    if (armored) return;
    const rand = () => this.rng();
    const palette = [0xff1a3d, 0xff3355, 0xff5c7a, 0xd9002b, 0xff8fa3];
    const back = dir.clone().negate();
    const side = new THREE.Vector3().crossVectors(back, Math.abs(back.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const up = new THREE.Vector3().crossVectors(side, back).normalize();
    const n = 16;
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const spread = 0.35 + rand() * 0.8;
      const velocity = back.clone().addScaledVector(side, Math.cos(a) * spread).addScaledVector(up, Math.sin(a) * spread).normalize().multiplyScalar(2 + rand() * 4.5);
      velocity.y += 0.8 + rand() * 1.8;
      const pos = point.clone().addScaledVector(side, (rand() - 0.5) * 0.25).addScaledVector(up, (rand() - 0.5) * 0.25);
      this.vfx.shard(pos, velocity, 0.035 + rand() * 0.06, palette[i % palette.length]);
    }
  }

  /**
   * Reusable Packet Burst explosion visual (the layered blast plus its `packet-burst-blast` particle effect)
   * at a point, with no damage or physics: used when mechanical enemies break apart. `radius` is the blast size
   * in metres; the particle effect scales with it like the weapon's own impact.
   */
  packetBurstExplosion(point: THREE.Vector3, radius = 2.4) {
    const w = WEAPONS.packetBurst as ProjectileDef;
    this.vfx.blast(point, radius, w.color, UP);
    if (this.particles) {
      this.particles.spawn(w.impact ?? 'packet-burst-blast', {
        position: point,
        scale: radius / Math.max(w.splashRadius, 0.01),
      });
    }
  }

  /**
   * Radius damage with linear falloff and Q3 knockback on the player. `impact` = the weapon's particle blast
   * (`ProjectileDef.impact`, scaled to the radius) and the surface `normal` it was struck on (so the fire cones
   * and ground ring lie against it; omitted = open air / upward).
   */
  private splash(point: THREE.Vector3, amount: number, radius: number, color: number, exclude?: string, impact?: { effect: string; normal?: THREE.Vector3; scale?: number }, sound?: ProjectileSound, weapon?: WeaponId) {
    for (const t of this.targets()) {
      if (t.id === exclude) continue;
      const d = t.distance(point);
      if (d < radius) this.damage(t.id, amount * (1 - d / radius), false, weapon);
    }
    const pd = this.surfaceDistance(point, this.player.position, this.player.capsule);
    if (pd < radius) {
      const pts = amount * (1 - pd / radius);
      // Q3: push away from the blast, biased upward by 24 units, scaled by the full (unscaled) points
      const dir = this.center(PLAYER_TARGET).add(new THREE.Vector3(0, 0.75, 0)).sub(point).normalize();
      const v = this.player.velocity;
      v.x += dir.x * pts * KNOCKBACK_PER_DAMAGE;
      v.y += dir.y * pts * KNOCKBACK_PER_DAMAGE;
      v.z += dir.z * pts * KNOCKBACK_PER_DAMAGE;
      this.damagePlayer(pts, true, undefined, undefined, weapon);
    }
    this.physics.explode(point, radius, 1, amount * 0.2);
    // Rocket-sized blasts get the layered dome; a small plasma splash is just a brief glow under its particles
    if (radius >= 2) this.vfx.blast(point, radius, color, impact?.normal ?? UP);
    else this.vfx.burst(point, Math.max(0.3, radius * 0.6), color, 0.16);
    if (impact && this.particles) {
      const q = new THREE.Quaternion().setFromUnitVectors(UP, impact.normal?.clone().normalize() ?? UP);
      this.particles.spawn(impact.effect, { position: point, rotation: q, scale: impact.scale ?? radius / 3.75 });
    }
    if (sound) this.sfx.playProjectile(sound, 'Impact', point);
    else this.sfx.play('explode', point);
  }

  // ---------------------------------------------------------------------------------------------
  // Weapons

  /** Swap the active melee weapon (later: inventory / upgrades decide what's available). */
  setMelee(id: MeleeId) {
    this.melee = id;
    this.windup = null;
    this.hud.message(`Melee: ${MELEES[id].name}`);
  }

  cycleMelee() {
    this.setMelee(MELEE_IDS[(MELEE_IDS.indexOf(this.melee) + 1) % MELEE_IDS.length]);
  }

  private startMelee() {
    const def = MELEES[this.melee];
    this.meleeCooldown = def.cooldown;
    this.gunLock = Math.min(def.cooldown, 0.35) + def.windup;
    if (def.windup > 0) {
      this.windup = { t: def.windup, def }; // heavy swing: the hit lands after the windup
      this.sfx.play('zap');
    } else this.strike(def);
  }

  private strike(def: MeleeDef) {
    const p = this.player.position;
    const from = new THREE.Vector3(p.x, p.y + 1.0, p.z);
    this.sfx.play('melee');
    if (def.mode === 'aoe') {
      // Sweep: everything within range around the player
      for (const t of this.targets()) if (t.distance(from) <= def.range) this.damage(t.id, def.damage);
      this.vfx.burst(from, def.range, def.color, 0.25);
      return;
    }
    const { dir } = this.aimRay();
    const cone = Math.cos(THREE.MathUtils.degToRad(def.cone));
    let best: { id: string; d: number } | null = null;
    for (const t of this.targets()) {
      const dist = t.distance(from);
      if (dist > def.range) continue;
      const to = t.center().sub(from).normalize();
      if (dist > 0.3 && to.dot(dir) < cone) continue;
      if (!best || dist < best.d) best = { id: t.id, d: dist };
    }
    this.vfx.line(from.clone().add(new THREE.Vector3(0, 0.3, 0)), from.clone().addScaledVector(dir, def.range), def.color, 0.15);
    if (best) this.damage(best.id, def.damage);
  }

  private spread(dir: THREE.Vector3, amount: number) {
    if (amount <= 0) return dir.clone();
    const a = this.rng() * Math.PI * 2;
    const r = Math.sqrt(this.rng()) * amount;
    const side = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
    const up = new THREE.Vector3().crossVectors(side, dir);
    return dir.clone().addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
  }

  private hitscan(w: HitscanDef) {
    const { muzzle, dir: aimDir } = this.aim(w);
    const dir = this.spread(aimDir, w.spread);
    const pierced: string[] = [];
    const piercedHits: Hit[] = [];
    const path = this.castPath(muzzle, dir, w.range, (h, target) => {
      if (target && w.pierce) {
        pierced.push(target);
        piercedHits.push(h);
        return 'continue';
      }
      return 'stop';
    });
    const { hit, end } = path;
    if (w.pierce) {
      // Railgun through a Zero Day core: combo detonation (each straight piece of the path)
      for (const [a, b] of path.segs) {
        const orb = this.orbOnRay(a, b.clone().sub(a).normalize(), b.distanceTo(a));
        if (orb) this.detonateBfg(orb.p, orb.p.pos.clone(), true);
      }
    }
    if (w.pierce) {
      // Push every body the beam passed through (before damage: breaking a prop destroys its body)
      for (const h of piercedHits) this.pushBody(h, path.dir, w.push);
      for (const id of pierced) this.damage(id, w.damage, false, w.id);
      // Each body it went through gets a burst where it punched in (no scorch: only the level is marked)
      for (const h of piercedHits) this.rail.impact(w.color, { at: v3(h.point).clone(), normal: v3(h.normal), mark: false });
    }
    if (hit) {
      const target = this.targetOfHit(hit);
      // Push first: props are targets too, and a hit that breaks one destroys its body
      this.pushBody(hit, path.dir, w.push);
      if (target) this.damage(target, w.damage, false, w.id);
      // A rail burns a mark into the level it stops on; a body it pierced gets the burst but no scorch
      if (w.pierce) this.rail.impact(w.color, { at: v3(end).clone(), normal: v3(hit.normal), mark: !target });
      else this.vfx.burst(end, 0.25, w.color, 0.15);
    }
    if (w.pierce) {
      this.railShot(path.segs, w.color);
      if (hit) this.sfx.playRailImpact(end);
    }
    else {
      for (const [a, b] of path.segs) this.vfx.line(a, b, w.color, 0.06, 0.6);
      this.sfx.play('shoot');
    }
  }

  /** How a railgun shot looks and sounds: the player's Kill Process and the spider's rail, each in its own color. */
  railShot(segs: [THREE.Vector3, THREE.Vector3][], color: number, at?: THREE.Vector3) {
    this.rail.fire(segs, color);
    this.sfx.playRailFire(at);
  }

  private launchProjectiles(w: ProjectileDef) {
    const { muzzle, dir } = this.aim(w);
    const sound = w === WEAPONS.packetBurst ? 'packet' : w === WEAPONS.bufferOverflow ? 'buffer' : undefined;
    for (let i = 0; i < w.pellets; i++) {
      const d = this.spread(dir, w.spread);
      const cube = w.look === 'cube';
      const mesh =
        w.look === 'bolt' ? this.vfx.bolt(w.size, w.color, d)
          : w.look === 'shard' ? this.vfx.crystal(w.size, w.color, d)
            : cube ? this.vfx.cube(w.size, w.color)
              : this.vfx.packet(w.size, w.color);
      mesh.position.copy(muzzle);
      // The cube's trail starts at its rear face, not its centre: the glow never covers the cube itself
      const trailAt = cube ? muzzle.clone().addScaledVector(d, -w.size * CUBE_TRAIL_BACK) : muzzle;
      const projectile: Projectile = {
        def: w,
        sound,
        pos: muzzle.clone(),
        vel: d.multiplyScalar(w.speed),
        life: w.life,
        mesh,
        // The cube tumbles slowly around a random body axis; shards spin fast around their flight axis
        spin: cube ? 0.7 + this.rng() * 1.1 : (this.rng() - 0.5) * 26,
        roll: this.rng() * Math.PI * 2,
        axis: cube ? new THREE.Vector3(this.rng() - 0.5, this.rng() - 0.5, this.rng() - 0.5).normalize() : undefined,
        trail: this.startTrail(w, trailAt),
      };
      this.projectiles.push(projectile);
      if (sound) this.sfx.trackProjectile(mesh, sound, projectile.pos);
    }
    if (sound) this.sfx.playProjectile(sound, 'Fire');
    else if (w === WEAPONS.disintegrator) this.sfx.playAmberFire();
    else if (w === WEAPONS.bruteForce) this.sfx.playShardFire();
    else this.sfx.play(w.splashDamage > 50 ? 'heavy' : 'shoot');
  }

  private launchBfg(w: BfgDef) {
    const { muzzle, dir } = this.aim(w);
    this.projectiles.push({ def: w, pos: muzzle, vel: dir.multiplyScalar(w.speed), life: w.life, mesh: this.vfx.projectile(w.size, w.color), spin: 0, roll: 0 });
    this.sfx.play('heavy');
  }

  /** Zero Day blast. `combo` = detonated by a railgun shot through the core: 4x radius. */
  private detonateBfg(p: Projectile, at: THREE.Vector3, combo: boolean) {
    const w = p.def as BfgDef;
    const radius = w.splashRadius * (combo ? w.comboScale : 1);
    this.splash(at, w.damage * (combo ? w.comboDamageScale : 1), radius, w.color, undefined, undefined, undefined, w.id);
    if (combo) {
      this.vfx.burst(at, radius, 0xffffff, 0.5);
      this.hud.message('ZERO DAY COMBO');
    }
    this.vfx.remove(p.mesh);
    this.projectiles.splice(this.projectiles.indexOf(p), 1);
  }

  /** Nearest Zero Day core along a ray within maxDist (ray-sphere), or null. */
  private orbOnRay(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number) {
    let best: { p: Projectile; t: number } | null = null;
    for (const p of this.projectiles) {
      if (p.def.kind !== 'bfg') continue;
      const oc = p.pos.clone().sub(origin);
      const t = oc.dot(dir);
      if (t < 0 || t > maxDist) continue;
      const d2 = oc.lengthSq() - t * t;
      if (d2 <= p.def.coreRadius ** 2 && (!best || t < best.t)) best = { p, t };
    }
    return best;
  }

  private startTrail(w: ProjectileDef, at: THREE.Vector3) {
    return w.trail ? this.particles?.spawn(w.trail, { position: at, autoRelease: false }) : undefined;
  }

  /** Where a projectile's trail is emitted: at `at` (default its centre), or behind a packet cube's rear face. */
  private trailAnchor(p: Projectile, at: THREE.Vector3 = p.pos): THREE.Vector3 {
    const back = p.mesh.userData.vfxKind === 'cube' && p.def.kind === 'projectile' ? p.def.size * CUBE_TRAIL_BACK : 0;
    const len = p.vel.length();
    return back > 0 && len > 1e-6 ? at.clone().addScaledVector(p.vel, -back / len) : at.clone();
  }

  /** The projectile is gone: its trail stops emitting and frees itself once its last particles fade. */
  private endTrail(p: Projectile) {
    if (!p.trail) return;
    p.trail.stop();
    p.trail.autoRelease = true;
    p.trail = undefined;
  }

  /** World transitions and fresh lives discard projectiles and their attached effects. */
  clearProjectiles() {
    for (const p of this.projectiles) {
      this.sfx.forgetProjectile(p.mesh);
      this.endTrail(p);
      this.vfx.remove(p.mesh);
    }
    this.projectiles.length = 0;
  }

  private stepProjectiles(dt: number) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      const step = p.vel.clone().multiplyScalar(dt);
      const len = step.length();
      const dir = step.clone().divideScalar(len || 1);
      // Through a portal: only the part up to the portal can hit anything this tick
      const crossing = this.portals?.cross(p.pos, p.pos.clone().add(step)) ?? null;
      const hit = this.cast(p.pos, dir, crossing ? len * crossing.t : len);
      p.life -= dt;

      // Grazing hit: a shard skips off the surface instead of shattering on it
      if (hit && this.ricochet(p, hit)) {
        this.poseProjectile(p, dt);
        p.trail?.setTransform(this.trailAnchor(p));
        continue;
      }

      if (hit || p.life <= 0) {
        const at = hit ? v3(hit.point).addScaledVector(v3(hit.normal), 0.05) : p.pos.clone();
        const direct = hit ? this.targetOfHit(hit) : null;
        if (p.def.kind === 'bfg') {
          this.detonateBfg(p, at, false);
          continue;
        } else {
          if (hit) this.pushBody(hit, dir, p.def.push); // before damage: breaking a prop destroys its body
          if (direct) this.damage(direct, p.def.damage, false, p.def.id);
          if (p.def.splashRadius > 0) {
            // A blast's impact effect is sized for a Packet Burst blast; smaller splash weapons keep their own scale
            const impact = p.def.impact
              ? {
                  effect: p.def.impact,
                  normal: hit ? v3(hit.normal) : undefined,
                  scale: Math.max(1, p.def.splashRadius / 3.75) * (direct ? (p.def.hitScale ?? 1) : 1),
                }
              : undefined;
            this.splash(at, p.def.splashDamage, p.def.splashRadius, p.def.color, direct ?? undefined, impact, p.sound, p.def.id);
          }
          else if (p.def.impact && this.particles) {
            // Splatter oriented off the surface (the effect's cones point along +Y); a body hit bursts wider
            const q = new THREE.Quaternion().setFromUnitVectors(UP, hit ? v3(hit.normal).normalize() : UP.clone());
            this.particles.spawn(p.def.impact, { position: at, rotation: q, scale: direct ? (p.def.hitScale ?? 1) : 1 });
          } else if (hit) this.vfx.burst(at, 0.2, p.def.color, 0.12);
        }
        if (p.trail) p.trail.setTransform(at); // the trail reaches the impact
        if (p.def === WEAPONS.bruteForce && this.shardImpactSoundT <= 0) {
          this.sfx.playShardImpact(at);
          this.shardImpactSoundT = 0.05; // a volley of 15 shards breaking together is one crunch
        } else if (p.def === WEAPONS.disintegrator) {
          this.sfx.playAmberImpact(at);
        }
        this.sfx.forgetProjectile(p.mesh);
        this.endTrail(p);
        this.vfx.remove(p.mesh);
        this.projectiles.splice(i, 1);
        continue;
      }
      p.pos.add(step);
      if (crossing) {
        if (p.trail) p.trail.setTransform(this.trailAnchor(p, p.pos.clone().sub(step).addScaledVector(step, crossing.t)));
        p.pos.applyMatrix4(crossing.link.xf);
        p.vel.applyQuaternion(crossing.link.turn);
        // A new trail on the far side (one trail would draw a streak across the jump)
        if (p.trail && p.def.kind === 'projectile') {
          this.endTrail(p);
          p.trail = this.startTrail(p.def, this.trailAnchor(p));
        }
      }
      this.poseProjectile(p, dt);
      p.trail?.setTransform(this.trailAnchor(p));
    }
  }

  /**
   * Ricochet: a `bounce` projectile that meets a surface at a shallow angle (under BOUNCE_MAX_ANGLE from it) off it
   * once instead of shattering, throwing sparks where it skipped. Returns true if it bounced (the tick is spent).
   * Targets always take the hit: only level geometry ricochets.
   */
  private ricochet(p: Projectile, hit: Hit) {
    const def = p.def;
    if (def.kind !== 'projectile' || !def.bounce || p.bounced) return false;
    if (this.targetOfHit(hit)) return false;
    const n = v3(hit.normal).normalize();
    // Incidence measured from the surface: nearly parallel skips, a steep hit bites in and breaks
    if (-v3(p.vel).normalize().dot(n) > Math.sin(THREE.MathUtils.degToRad(BOUNCE_MAX_ANGLE))) return false;

    p.bounced = true;
    const speed = p.vel.length() * BOUNCE_SPEED;
    const vel = p.vel.clone().addScaledVector(n, -2 * p.vel.dot(n)).normalize();
    // A little scatter so a burst of shards doesn't skip off as one sheet
    vel.x += (this.rng() - 0.5) * BOUNCE_SCATTER;
    vel.y += (this.rng() - 0.5) * BOUNCE_SCATTER;
    vel.z += (this.rng() - 0.5) * BOUNCE_SCATTER;
    p.vel.copy(vel.normalize().multiplyScalar(speed));
    p.pos.copy(v3(hit.point)).addScaledVector(n, def.size + 0.03); // off the surface: it must not find it again
    p.life = Math.min(p.life, BOUNCE_LIFE);

    if (def.bounceImpact && this.particles) {
      const q = new THREE.Quaternion().setFromUnitVectors(UP, n);
      this.particles.spawn(def.bounceImpact, { position: p.pos.clone(), rotation: q });
    }
    if (this.ricochetSoundT <= 0) {
      if (p.def === WEAPONS.bruteForce) this.sfx.playShardSkip(p.pos);
      else this.sfx.play('ricochet', p.pos);
      this.ricochetSoundT = 0.05; // a burst of 15 shards skipping together is one sound
    }
    return true;
  }

  /**
   * Point a projectile mesh along its path and move it there: crystal shards tumble around their long axis, packet
   * cubes spin slowly around a random body axis (free of their flight direction) with their orbit rings turning.
   */
  private poseProjectile(p: Projectile, dt: number) {
    p.mesh.position.copy(p.pos);
    const kind = p.mesh.userData.vfxKind;
    if (kind === 'bolt' || kind === 'crystal') {
      Vfx.aimBolt(p.mesh, p.vel);
      if (kind === 'crystal') p.mesh.rotateZ((p.roll += p.spin * dt));
    } else if (kind === 'cube' && p.axis) Vfx.tumbleCube(p.mesh, p.axis, p.spin, dt);
  }

  private spawnFlame(w: FlameDef) {
    const { muzzle, dir } = this.aim(w);
    const v = this.player.velocity;
    const vel = this.spread(dir, 0.06).multiplyScalar(w.speed).add(new THREE.Vector3(v.x, v.y, v.z).multiplyScalar(0.5));
    const pos = muzzle.clone().addScaledVector(dir, 0.6);
    const mesh = this.vfx.leak(w.radius[0], w.color);
    mesh.position.copy(pos);
    // The stream effect's local +Y is aimed along the packet's velocity, so its cone throws particles down the stream.
    // It is born at the muzzle (not 0.6 m ahead): its first frame spreads births from the barrel to the packet, so the
    // liquid jet starts right at the nozzle.
    leakQ.setFromUnitVectors(UP, leakDir.copy(vel).normalize());
    const streamFrom = muzzle.clone().addScaledVector(dir, 0.08);
    const trail = this.particles?.spawn(LEAK_STREAM, { position: streamFrom, rotation: leakQ, autoRelease: false });
    this.flames.push({ pos, vel, life: w.life, mesh, trail, hit: new Set() });
  }

  private aimLeakTrail(f: Flame) {
    if (!f.trail) return;
    leakQ.setFromUnitVectors(UP, leakDir.copy(f.vel).normalize());
    f.trail.setTransform(f.pos, leakQ);
  }

  private endFlame(f: Flame, i: number) {
    if (f.trail) {
      f.trail.stop(); // let the spawned particles fade on their own
      f.trail.autoRelease = true;
      f.trail = undefined;
    }
    this.vfx.remove(f.mesh);
    this.flames.splice(i, 1);
  }

  private stepFlames(dt: number) {
    const w = WEAPONS.memoryLeak as FlameDef;
    for (let i = this.flames.length - 1; i >= 0; i--) {
      const f = this.flames[i];
      f.life -= dt;
      if (f.life <= 0) {
        this.endFlame(f, i);
        continue;
      }
      // Gravity pulls the stream down in an arc until it reaches the floor
      f.vel.y -= w.gravity * dt;
      const t = 1 - f.life / w.life;
      const radius = w.radius[0] + (w.radius[1] - w.radius[0]) * t;
      const step = f.vel.clone().multiplyScalar(dt);
      const len = step.length();
      const hit = len > 0 ? this.physics.raycast(f.pos, step) : null;
      // Corrupt every target the growing packet touches (once per packet per target)
      for (const tgt of this.targets()) {
        if (f.hit.has(tgt.id)) continue;
        if (tgt.distance(f.pos) < radius) {
          f.hit.add(tgt.id);
          this.damage(tgt.id, w.damage, false, w.id);
          this.applyCorruption(tgt.id, w.corrupt.dps, w.corrupt.duration);
        }
      }
      if (hit && !this.targetOfHit(hit)) {
        const point = v3(hit.point);
        const normal = v3(hit.normal);
        f.pos.copy(point);
        this.aimLeakTrail(f); // bring the stream particles up to the impact
        this.addPatch(point, normal, w); // any surface (floors, ramps, walls, ceilings) gets the corrupted decal
        this.endFlame(f, i);
        continue;
      }
      f.pos.add(step);
      f.mesh.position.copy(f.pos);
      this.aimLeakTrail(f);
      Vfx.setLeakSize(f.mesh, 0.16 + 0.28 * t);
      (f.mesh.material as THREE.MeshBasicMaterial).opacity = 0.68 * (1 - t * 0.65);
    }
  }

  /** Corrupt a target: it takes `dps` for `duration` seconds (a stream hit or standing in a patch refreshes it). */
  private applyCorruption(id: string, dps: number, duration: number) {
    if (dps <= 0 || duration <= 0) return;
    const cur = this.corruptions.get(id);
    if (cur) {
      cur.remaining = Math.max(cur.remaining, duration);
      cur.dps = Math.max(cur.dps, dps);
    } else {
      this.corruptions.set(id, { remaining: duration, dps, acc: 0, fxT: 0.05 });
    }
    for (const p of this.providers) p.corrupt?.(id, duration);
  }

  /** Damage over time from corruption: tick damage in chunks so the HUD shows readable numbers. */
  private stepCorruptions(dt: number) {
    if (!this.corruptions.size) return;
    for (const [id, c] of [...this.corruptions]) {
      c.remaining -= dt;
      const target = this.findTarget(id);
      if (c.remaining <= 0 || !target) {
        this.corruptions.delete(id);
        continue;
      }
      c.acc += c.dps * dt;
      c.fxT -= dt;
      if (c.fxT <= 0 && this.particles) {
        // Little glitch pixels lifting off the corrupted body
        c.fxT = 0.3 + this.rng() * 0.16;
        const at = target.center();
        at.x += (this.rng() - 0.5) * 0.7;
        at.y += (this.rng() - 0.35) * 0.6;
        at.z += (this.rng() - 0.5) * 0.7;
        this.particles.spawn(LEAK_CORRUPT, { position: at });
      }
      if (c.acc >= 0.25) {
        const amount = c.acc;
        c.acc = 0;
        this.damage(id, amount, true, 'memoryLeak'); // corruption only comes from Memory Leak
      }
    }
  }

  private addPatch(point: THREE.Vector3, normal: THREE.Vector3, w: FlameDef) {
    // The decal lingers at full size for the patch's life and fades out over its last moments
    const decalLife = w.patch.duration + (w.decalFade ?? 0);
    const near = this.patches.find((p) => p.pos.distanceToSquared(point) < 1.2);
    if (near) {
      near.life = w.patch.duration; // refresh instead of stacking
      this.leak.refresh(near.decal, decalLife);
      return;
    }
    if (this.patches.length >= w.patch.max) this.leak.remove(this.patches.shift()!.decal);
    const decal = this.leak.add(point, normal, w.patch.radius * LEAK_DECAL_SCALE, decalLife);
    this.patches.push({ pos: point.clone(), life: w.patch.duration, decal });
    this.sfx.playLeakSplat(point);
    if (this.particles) {
      const q = new THREE.Quaternion().setFromUnitVectors(UP, normal);
      this.particles.spawn(LEAK_SPLAT, { position: point.clone().addScaledVector(normal, 0.04), rotation: q, scale: w.patch.radius / 1.8 });
    }
  }

  private stepPatches(dt: number) {
    const w = WEAPONS.memoryLeak as FlameDef;
    const reach = w.patch.radius - 0.4;
    let playerInPatch = false;
    for (let i = this.patches.length - 1; i >= 0; i--) {
      const p = this.patches[i];
      p.life -= dt;
      // Corrodes anything standing in it (a target whose surface comes within the patch radius)
      for (const t of this.targets()) {
        if (t.distance(p.pos) < reach) {
          this.damage(t.id, w.patch.dps * dt, false, w.id);
          this.applyCorruption(t.id, w.corrupt.dps, w.corrupt.duration);
        }
      }
      // Corrodes the player too: own ground hazards hurt you if you stand in them (Q3 self-damage scale)
      if (this.surfaceDistance(p.pos, this.player.position, this.player.capsule) < reach) {
        playerInPatch = true;
        this.patchSelfAcc += w.patch.dps * dt;
      }
      if (p.life <= 0) this.patches.splice(i, 1); // the decal fades out on its own timer
    }
    let nearest: Patch | null = null;
    let nearestD = Infinity;
    for (const p of this.patches) {
      const d = p.pos.distanceToSquared(this.player.position);
      if (d < nearestD) {
        nearestD = d;
        nearest = p;
      }
    }
    this.leakPatchSound = nearest
      ? { at: nearest.pos, level: THREE.MathUtils.smoothstep(nearest.life, 0, 1.2) }
      : null;
    if (!playerInPatch) {
      this.patchSelfAcc = 0;
      this.patchSelfT = 0;
    } else {
      this.patchSelfT += dt;
      if (this.patchSelfT >= PATCH_SELF_TICK) {
        const amount = this.patchSelfAcc;
        this.patchSelfAcc = 0;
        this.patchSelfT = 0;
        this.damagePlayer(amount, true, 'corroded in your own Memory Leak', undefined, 'memoryLeak');
      }
    }
  }

  private beam(w: BeamDef) {
    const { muzzle, dir } = this.aim(w);
    const { hit, segs } = this.castPath(muzzle, dir, w.range);
    for (const [a, b] of segs) this.vfx.line(a, b, w.color, 0.06);
    const first = hit ? this.targetOfHit(hit) : null;
    if (!first) return;
    this.damage(first, w.damage, false, w.id);
    // Chain to nearby targets
    const visited = new Set([first]);
    let from = first;
    let dmg = w.damage;
    for (let j = 0; j < w.chain.jumps; j++) {
      const a = this.center(from);
      let next: { id: string; d: number } | null = null;
      for (const t of this.targets()) {
        if (visited.has(t.id)) continue;
        const c = t.center();
        const d = c.distanceTo(a);
        if (d <= w.chain.range && (!next || d < next.d) && this.hasLineOfSight(a, c, t.id)) next = { id: t.id, d };
      }
      if (!next) break;
      dmg *= w.chain.falloff;
      this.vfx.line(a, this.center(next.id), w.color, 0.06, 0.7);
      this.damage(next.id, dmg, false, w.id);
      visited.add(next.id);
      from = next.id;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Dummies and pickups

  private syncDummies() {
    const seen = new Set<string>();
    for (const { key, def } of this.world.entities()) {
      if (def.type !== 'dummy') continue;
      seen.add(key);
      let st = this.dummies.get(key);
      if (!st || st.max !== def.health) {
        st = { hp: def.health, max: def.health, deadUntil: 0, flash: 0 };
        this.dummies.set(key, st);
      }
      if (st.deadUntil > 0 && this.time >= st.deadUntil) {
        st.hp = st.max;
        st.deadUntil = 0;
      }
    }
    for (const id of this.dummies.keys()) if (!seen.has(id)) this.dummies.delete(id);
  }

  /**
   * Enemy loot: a temporary pickup thrown from `at` (the enemy's center), falls to the ground under gravity,
   * bounces and settles; collectible once landed, despawns after `lifetime` s.
   * A generic `ammo` drop stays a single ammo pickup: the weapon it refills is chosen when it is collected.
   */
  spawnDrop(at: THREE.Vector3, item: PickupDef['item'], weapon?: WeaponId, lifetime = 20, ammoFraction?: number) {
    const object = pickupVisual(item);
    object.scale.setScalar(DROP_SCALE[item] ?? DROP_BASE_SCALE);
    const itemNode = object.getObjectByName('item');
    if (itemNode) itemNode.position.y = 0; // the drop's origin is the item's center
    if (item === 'weapon' && weapon) this.attachWeaponModel(object, weapon, false);
    if (item === 'ammo') this.attachAmmoModel(object);
    // Keep the drop's center high enough that larger pickups rest on the floor instead of sinking into it.
    const bounds = new THREE.Box3().setFromObject(object);
    const rest = Math.max(DROP_REST_HEIGHT, (bounds.max.y - bounds.min.y) / 2 + 0.06);
    const pos = at.clone();
    const angle = this.rng() * Math.PI * 2;
    const kick = DROP_KICK[0] + this.rng() * (DROP_KICK[1] - DROP_KICK[0]);
    const vel = new THREE.Vector3(
      Math.cos(angle) * kick,
      DROP_POP[0] + this.rng() * (DROP_POP[1] - DROP_POP[0]),
      Math.sin(angle) * kick,
    );
    object.position.copy(pos);
    this.vfx.scene.add(object);
    this.drops.push({ pos, vel, grounded: false, item, weapon, ammoFraction, expires: this.time + lifetime, object, minY: pos.y - 100, rest });
  }

  /** Enemy loot ballistics in the fixed tick: gravity, wall stop, floor bounce and settling at rest height. */
  private stepDrops(dt: number) {
    for (const d of this.drops) {
      if (d.grounded) continue;
      const hx = d.vel.x * dt, hz = d.vel.z * dt;
      if (hx !== 0 || hz !== 0) {
        const hit = this.physics.raycast(d.pos, { x: hx, y: 0, z: hz }, this.groundMask);
        if (hit) {
          d.vel.x = 0;
          d.vel.z = 0;
        } else {
          d.pos.x += hx;
          d.pos.z += hz;
        }
      }
      d.vel.y -= DROP_GRAVITY * dt;
      const fall = d.vel.y * dt;
      const reach = d.rest + Math.max(0, -fall) + 0.2;
      const hit = this.physics.raycast(d.pos, { x: 0, y: -reach, z: 0 }, this.groundMask);
      if (hit) {
        const restY = hit.point.y + d.rest;
        if (d.pos.y + fall <= restY) {
          d.pos.y = restY;
          if (-d.vel.y > DROP_BOUNCE_MIN) {
            d.vel.y = -d.vel.y * DROP_BOUNCE;
            d.vel.x *= 0.55;
            d.vel.z *= 0.55;
          } else {
            d.vel.set(0, 0, 0);
            d.grounded = true;
          }
        } else d.pos.y += fall;
      } else {
        d.pos.y += fall;
        if (d.pos.y < d.minY) d.expires = Math.min(d.expires, 0); // fell out of the world
      }
      d.object.position.copy(d.pos);
    }
  }

  /** Length (m) a weapon pickup's real gun model is shown at. */
  private static readonly PICKUP_GUN_LENGTH = 1.0;

  /**
   * Replace a weapon pickup's placeholder capsule with the weapon's real gun model, centered on the `item`
   * node. `upright` points the barrel at the ceiling. Idempotent; returns false while the model isn't loaded
   * yet (the placeholder stays until then).
   */
  private attachWeaponModel(object: THREE.Object3D, weapon: WeaponId, upright: boolean): boolean {
    const tag = `${weapon}:${upright ? 'up' : 'flat'}`;
    if (object.userData.weaponModelTag === tag) return true;
    const preview = this.weaponModel?.(weapon);
    if (!preview) return false;
    const item = object.getObjectByName('item');
    if (!item) return false;
    for (const child of item.children) child.visible = false; // placeholder capsule
    const wrapper = new THREE.Group();
    wrapper.name = 'weaponModel';
    const model = preview.object;
    wrapper.add(model);
    wrapper.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(wrapper);
    const center = box.getCenter(new THREE.Vector3());
    model.position.sub(center);
    wrapper.scale.setScalar(Combat.PICKUP_GUN_LENGTH / Math.max(preview.length, 0.01));
    if (upright) wrapper.rotation.x = -Math.PI / 2; // barrel (+Z in the holder frame) -> +Y (ceiling)
    item.add(wrapper);
    object.userData.weaponModelTag = tag;
    return true;
  }

  /** Swap an ammo pickup's placeholder cube for the canister model. Idempotent; false until it's loaded. */
  private attachAmmoModel(object: THREE.Object3D): boolean {
    if (object.userData.ammoModel) return true;
    const item = object.getObjectByName('item');
    const model = item && this.ammoModel?.();
    if (!item || !model) return false;
    for (const child of item.children) child.visible = false; // placeholder cube
    model.name = 'ammoModel';
    item.add(model);
    object.userData.ammoModel = true;
    return true;
  }

  /** Attach real gun and ammo-canister models to pickups in loaded zones, drops and the editor (idempotent). */
  syncPickupModels() {
    for (const { def, object } of this.world.entities()) if (def.type === 'pickup' && def.item === 'ammo') this.attachAmmoModel(object);
    for (const d of this.drops) if (d.item === 'ammo') this.attachAmmoModel(d.object);
    for (const { def, object } of this.world.entities()) {
      if (def.type !== 'pickup' || def.item !== 'weapon' || !def.weapon || DISABLED_WEAPONS.has(def.weapon)) continue;
      this.attachWeaponModel(object, def.weapon, def.upright);
    }
    for (const d of this.drops) if (d.item === 'weapon' && d.weapon) this.attachWeaponModel(d.object, d.weapon, false);
  }

  private removeDrop(i: number) {
    this.drops[i].object.removeFromParent();
    this.drops.splice(i, 1);
  }

  clearDrops() {
    while (this.drops.length) this.removeDrop(0);
  }

  private touchPickups() {
    const feet = this.player.position;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      if (this.time > d.expires) {
        this.removeDrop(i);
        continue;
      }
      if (!d.grounded) continue; // let it land before it can be picked up
      if (this.surfaceDistance(d.pos, feet, this.player.capsule) > 0.7) continue;
      if (!this.collectPickup({ item: d.item, weapon: d.weapon, ammoFraction: d.ammoFraction })) continue;
      this.removeDrop(i);
    }
    const setFlags: string[] = [];
    for (const { key, def } of this.world.entities()) {
      if (def.type !== 'pickup') continue;
      if ((this.pickupReady.get(key) ?? 0) > this.time) continue;
      // An owned weapon's pickup is gone (save/load or already collected): never pick it up again.
      if (def.item === 'weapon' && def.weapon && !this.devAllWeapons && this.owned.has(def.weapon)) continue;
      const item = new THREE.Vector3(def.position[0], def.position[1] + 0.8, def.position[2]);
      if (this.surfaceDistance(item, feet) > 0.6) continue;
      if (!this.collectPickup(def)) continue;
      // Weapon pickups are one-time: once taken they never respawn.
      this.pickupReady.set(key, def.item === 'weapon' ? Infinity : this.time + (def.respawn ?? PICKUP_RESPAWN[def.item]));
      if (def.flag) setFlags.push(def.flag);
    }
    // After the entity loop: setting a flag can rebuild conditional entities (`when`) in the world.
    for (const flag of setFlags) this.onPickupFlag?.(flag);
  }

  private collectPickup(def: PickupCollect): boolean {
    const newWeapon = def.item === 'weapon' && def.weapon !== undefined && !this.owned.has(def.weapon);
    const message = this.applyPickup(def);
    if (!message) return false;
    this.hud.message(message);
    if (newWeapon) this.sfx.playWeaponPickup();
    else if (def.item === 'armor' || def.item === 'armorShard' || def.item === 'heavyArmor') this.sfx.playArmorPickup();
    else if (def.item === 'ammo' || def.item === 'weapon') this.sfx.playAmmoPickup(); // owned weapon adding reserves
    else this.sfx.playHealthPickup(); // health, healthSmall, megaHealth
    return true;
  }

  /**
   * Pick which owned finite-ammo weapon gets a single ammo pickup. Every non-full weapon has a base weight; weapons
   * below half their max get extra weight proportional to how far below half they are, so the emptiest percentage
   * is favored until it reaches half capacity, after which the roll is even among the half-full-or-better guns.
   */
  private pickAmmoWeapon(): WeaponId | null {
    const choices: { id: WeaponId; weight: number }[] = [];
    let total = 0;
    for (const id of WEAPON_ORDER) {
      if (DISABLED_WEAPONS.has(id) || !this.owned.has(id)) continue;
      const a = WEAPONS[id].ammo;
      if (!a) continue;
      const have = this.ammo[id] ?? 0;
      if (have >= a.max) continue;
      const missingToHalf = Math.max(0, 0.5 - have / a.max) / 0.5; // 0 at >= 50%, 1 at empty
      const weight = 1 + 4 * missingToHalf;
      choices.push({ id, weight });
      total += weight;
    }
    if (!choices.length) return null;
    let roll = this.rng() * total;
    for (const c of choices) {
      roll -= c.weight;
      if (roll <= 0) return c.id;
    }
    return choices[choices.length - 1]!.id;
  }

  private applyPickup(def: PickupCollect): string | null {
    const h = this.health;
    switch (def.item) {
      case 'health': return h.heal(25, HEALTH_RULES.standardMax) ? '+25 health' : null;
      case 'healthSmall': return h.heal(5, HEALTH_RULES.max) ? '+5 health' : null;
      case 'megaHealth': return h.heal(100, HEALTH_RULES.max) ? 'Mega health' : null;
      case 'armorShard': return h.addArmor(5) ? '+5 armor' : null;
      case 'armor': return h.addArmor(25) ? '+25 armor' : null;
      case 'heavyArmor': return h.addArmor(100) ? '+100 armor' : null;
      case 'weapon': {
        if (!def.weapon || DISABLED_WEAPONS.has(def.weapon)) return null;
        const w = WEAPONS[def.weapon];
        const had = this.owned.has(def.weapon);
        if (had && (!w.ammo || (this.ammo[def.weapon] ?? 0) >= w.ammo.max)) return null;
        const isNew = this.giveWeapon(def.weapon);
        if (isNew) this.select(def.weapon);
        return w.name;
      }
      case 'ammo': {
        const fraction = def.ammoFraction ?? AMMO_PICKUP_FRACTION;
        let id: WeaponId | null = null;
        if (def.weapon && this.owned.has(def.weapon) && !DISABLED_WEAPONS.has(def.weapon)) {
          const a = WEAPONS[def.weapon].ammo;
          if (a && (this.ammo[def.weapon] ?? 0) < a.max) id = def.weapon;
        }
        id ??= this.pickAmmoWeapon();
        if (!id) return null;
        const a = WEAPONS[id].ammo!;
        const amount = Math.max(1, Math.round(a.max * fraction));
        const before = this.ammo[id] ?? 0;
        if (!this.addAmmo(id, amount)) return null;
        const added = (this.ammo[id] ?? 0) - before;
        return `${WEAPONS[id].name} ammo +${added}`;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  render(dt: number, camera: THREE.Camera) {
    this.syncPickupModels();
    for (const { key, def, object } of this.world.entities()) {
      if (def.type === 'dummy') {
        const st = this.dummies.get(key);
        object.visible = !st || st.deadUntil === 0;
        const body = object.getObjectByName('body') as THREE.Mesh | undefined;
        if (st && body) {
          st.flash = Math.max(0, st.flash - dt);
          body.userData.flash = st.flash > 0 ? 1 : 0; // toon material reads it per object
          body.userData.corrupt = this.corruptions.has(key) ? 0.55 + 0.45 * Math.sin(this.time * 15) : 0;
          this.hpBar(object, st, camera);
        }
      } else if (def.type === 'pickup') {
        const ready = (this.pickupReady.get(key) ?? 0) <= this.time;
        const owned = def.item === 'weapon' && def.weapon !== undefined && !this.devAllWeapons && this.owned.has(def.weapon);
        const item = object.getObjectByName('item');
        if (item) {
          item.visible = ready && !owned && !(def.weapon && DISABLED_WEAPONS.has(def.weapon));
          item.rotation.y += dt * def.spinSpeed;
          item.position.y = 0.8 + Math.sin(this.time * def.bobSpeed) * 0.1;
        }
      }
    }
    for (const d of this.drops) {
      const item = d.object.getObjectByName('item');
      if (item) {
        item.rotation.y += dt * 3;
        item.position.y = d.grounded ? Math.sin(this.time * 4) * 0.06 : 0;
      }
      const left = d.expires - this.time;
      d.object.visible = left > 3 || Math.floor(left * 6) % 2 === 0; // blink before vanishing
    }
    this.vfx.update(dt);
    this.rail.update(dt);
    this.leak.update(dt, this.time);
    this.blood.update(dt);
    this.hud.frameIndicators(dt, camera, new THREE.Vector3(this.player.position.x, this.player.position.y, this.player.position.z));
    this.hud.update({
      hp: this.health.hp,
      armor: this.health.armor,
      current: this.current,
      owned: this.owned,
      ammo: this.ammo,
      stowed: this.stowed,
    });
    this.hud.frame(dt, camera);
  }

  private hpBar(object: THREE.Object3D, st: DummyState, camera: THREE.Camera) {
    let bar = object.getObjectByName('hpbar') as THREE.Group | undefined;
    if (!bar) {
      bar = new THREE.Group();
      bar.name = 'hpbar';
      bar.position.y = 2.1;
      const bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.08), new THREE.MeshBasicMaterial({ color: 0x220000, toneMapped: false }));
      const fg = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.08).translate(0.5, 0, 0.001), new THREE.MeshBasicMaterial({ color: 0x33ff66, toneMapped: false }));
      fg.name = 'fg';
      fg.position.x = -0.5;
      bar.add(bg, fg);
      object.add(bar);
    }
    bar.quaternion.copy(camera.quaternion);
    const parentQ = object.getWorldQuaternion(new THREE.Quaternion()).invert();
    bar.quaternion.premultiply(parentQ);
    const fg = bar.getObjectByName('fg')!;
    fg.scale.x = Math.max(0.001, st.hp / st.max);
  }
}

function v3(p: { x: number; y: number; z: number }) {
  return new THREE.Vector3(p.x, p.y, p.z);
}
