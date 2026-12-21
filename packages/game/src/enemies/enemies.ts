// Trash mobs: Bit Crawlers (swarming ground chargers that explode) and Glitch Drones (flyers that
// hold a position and shoot slow bolts). Spawned in waves by `enemySpawn` zone entities.
//
// Spawner waves start unaware: they patrol (`waypoint` chain or `patrolVolume`) or idle near the spawn
// until one notices the player (in `aggro` range with line of sight, or hurt), which alerts the wave.
// Aware drones hover steadily; under fire they slowly drift sideways out of the line of fire.
//
// Enemies are kinematic Box3D spheres on their own collision category, so weapon rays and
// projectiles hit them but the player mover and camera ignore them. AI runs in the fixed tick.

import { absorbedDamage } from '../combat/health';
import * as THREE from 'three/webgpu';
import type { ParticleEffect } from 'elate-particles/three';
import { assets, warmModel, type AssetProvider } from '../assets';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { BodyType, type Physics } from '@game/box3d-wasm';
import { SENTINEL_GUNMETAL, SENTINEL_DEFAULT_SKIN, addCharacterOutlines, checkEnemyProfiles, colorNumber, cullBySphere, instancedCharacterOutline, isCharacterOutline, refreshInstancedOutline, supportsEnemySkin, type EnemyProfile, eulerQuat, pbrCharacterMaterial, sharedFractureCore } from '@game/engine';
import droneModelUrl from '../../../../art/optimized/characters/enemy-sentinel-game.glb?url';
import crimsonModelUrl from '../../../../art/optimized/characters/crimson-sentinel-game.glb?url';
import spiderModelUrl from '../../../../art/optimized/characters/crimson-sentinel-spider-game.glb?url';
import tripodModelUrl from '../../../../art/optimized/characters/crimson-tripod-sentinel-game.glb?url';
import crawlerModelUrl from '../../../../art/optimized/characters/celestial-shellcrab-game.glb?url';
import seahorseModelUrl from '../../../../art/optimized/characters/emberwing-spire-game.glb?url';
import type { Entity, EnemyKind, PortalIndex, ZoneSet } from '@game/engine';
import { yawOf } from '../pads';
import { RailTelegraph } from './rail-telegraph';
import { SPIDER_RAIL_COLOR } from '../combat/rail';
import { instanceBody, objectBody, type PortalBody } from '../doorways';
import { CUBE_TRAIL_BACK, type Combat, type CombatTarget, type TargetProvider } from '../combat/combat';
import { Vfx } from '../combat/vfx';
import { playerCylinderDistance, type Player } from '../pmove';
import { KNOCKBACK_PER_DAMAGE, WEAPONS, type HitscanDef, type ProjectileDef, type WeaponId } from '../combat/weapons';
import type { ProjectileSound } from '../combat/sfx';
import { fractureTuning, mergedRestGeometry, overkillFor, prefractureReady, readySet, type FractureSet, type FractureSystem } from '../fracture/fracture';
import type { EnemyDeathFx } from '../death/enemy-death-fx';
import { deathStyleForCause, type DeathCause } from '../death/kill-map';
import type { DeathStyleId } from '../death/styles';

/** Collision category bit for enemies (exclude it from the player mover / camera masks). */
export const ENEMY_CATEGORY = 0x4;
/** Collision category of broken-prop debris (see props.ts). */
export const DEBRIS_CATEGORY = 0x20;
/** Query mask for the player's mover, the camera and drops: ignores enemies and debris. */
export const NO_ENEMIES = (0xffffffff ^ ENEMY_CATEGORY ^ DEBRIS_CATEGORY) >>> 0;

/** The drone model is scaled so its widest side (the wingspan) is this many meters. */
const DRONE_MODEL_WIDTH = 4;
/**
 * Drone / crimson hitbox: the body sphere (enemyTuning.drone.radius) plus a flat box over the wings, on the same body.
 * Half extents (m) in the drone's frame: x across the wings (half the wingspan), y thickness, z front to back.
 */
const DRONE_WING_HALF = { x: DRONE_MODEL_WIDTH / 2, y: 0.12, z: 0.5 };
/** The body sphere's center sits this far above the drone's position (the model's hull is above its middle). */
const DRONE_BODY_Y = 0.1;

/**
 * Enemy hitboxes, in the enemy's own frame (x right, y up, -Z forward), built from each model's rest-pose geometry.
 * Ground kinds are measured with y = 0 at the model's feet and shifted by -radius into the body frame (e.pos sits
 * `radius` above the floor / out from a wall); fliers are relative to the model center at e.pos.
 * Every kind's first shape is its body sphere.
 */
type HitSphere = { type: 'sphere'; p: [number, number, number]; r: number };
type HitBox = { type: 'box'; p: [number, number, number]; half: [number, number, number]; q: [number, number, number, number] };
type HitShape = HitSphere | HitBox;
const ID_Q: [number, number, number, number] = [0, 0, 0, 1];
const hitSphere = (p: [number, number, number], r: number): HitSphere => ({ type: 'sphere', p, r });
const hitBox = (p: [number, number, number], half: [number, number, number], q: [number, number, number, number] = ID_Q): HitBox => {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return { type: 'box', p, half, q: [q[0] / l, q[1] / l, q[2] / l, q[3] / l] };
};
/** Rest-pose measurements (m, y from the floor, authored scale 1) for the ground models. */
const GROUND_HIT: Partial<Record<EnemyKind, HitShape[]>> = {
  // Celestial Shellcrab: carapace sphere plus the four outer legs.
  crawler: [
    hitSphere([0, 0.69, 0.03], 0.5),
    hitBox([0.41, 0.23, -0.53], [0.14, 0.23, 0.15]), hitBox([-0.41, 0.23, -0.53], [0.14, 0.23, 0.15]),
    hitBox([0.41, 0.23, 0.53], [0.14, 0.23, 0.15]), hitBox([-0.41, 0.23, 0.53], [0.14, 0.23, 0.15]),
  ],
  // Crimson Tripod Sentinel: chassis sphere, then thigh, shin and foot boxes on each leg (oriented along the limb).
  walker: [
    hitSphere([0, 1.76, -0.02], 0.5),
    hitBox([0.273, 1.286, 0.186], [0.099, 0.433, 0.109], [0.9628, 0, 0, 0.2701]),
    hitBox([0.271, 0.607, 0.146], [0.096, 0.513, 0.099], [0.9458, 0, 0, -0.3249]),
    hitBox([0.271, 0.153, -0.24], [0.08, 0.152, 0.257]),
    hitBox([-0.274, 1.286, 0.186], [0.099, 0.433, 0.109], [0.9628, 0, 0, 0.2701]),
    hitBox([-0.269, 0.607, 0.146], [0.096, 0.513, 0.099], [0.9458, 0, 0, -0.3249]),
    hitBox([-0.271, 0.153, -0.242], [0.079, 0.152, 0.258]),
  ],
  // Crimson Sentinel Spider: chassis sphere plus an upper and outer box for each of its four legs.
  spider: [
    hitSphere([0, 0.92, -0.08], 0.68),
    hitBox([0.702, 1.031, -0.374], [0.211, 0.232, 0.136], [0.67, 0.67, -0.2262, -0.2262]),
    hitBox([0.932, 0.463, -0.554], [0.22, 0.467, 0.224], [0.9817, 0.1617, -0.0163, -0.0992]),
    hitBox([0.612, 1.025, 0.456], [0.208, 0.228, 0.159], [0.6274, 0.6274, 0.3261, 0.3261]),
    hitBox([0.782, 0.464, 0.713], [0.17, 0.454, 0.226], [0.9842, 0.1194, 0.0158, 0.1301]),
    hitBox([-0.702, 1.029, -0.375], [0.212, 0.231, 0.139], [-0.67, 0.67, -0.2262, 0.2262]),
    hitBox([-0.925, 0.489, -0.548], [0.219, 0.437, 0.228], [0.9817, -0.1617, 0.0163, -0.0992]),
    hitBox([-0.626, 1.024, 0.459], [0.21, 0.238, 0.151], [-0.6274, 0.6274, 0.3261, -0.3261]),
    hitBox([-0.774, 0.485, 0.722], [0.176, 0.392, 0.207], [0.9842, -0.1194, -0.0158, 0.1301]),
  ],
};
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const _wv1 = new THREE.Vector3();
const _wv2 = new THREE.Vector3();
const _wv3 = new THREE.Vector3();
const _wm = new THREE.Matrix4();
const _bodyQuat = new THREE.Quaternion();
const _hitQuat = new THREE.Quaternion();
const _invHitQuat = new THREE.Quaternion();
const _boxInvQuat = new THREE.Quaternion();
const _hitLocal = new THREE.Vector3();
const _hitBoxLocal = new THREE.Vector3();
/** Emissive multiplier for the drone model (above the bloom threshold, so it glows). */
const DRONE_EMISSIVE_BOOST = 4;
/** Which way the drone model's nose points in the glTF (yaw, radians, added so it faces -Z). */
const DRONE_MODEL_YAW = 0;
/** Ink color of the enemy outlines (deep burgundy). */
const ENEMY_OUTLINE_COLOR = 0x3a1024;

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

export type { EnemyKind };

/** The AI each kind runs (ground chasers / fliers); kinds sharing one differ in model, size and speed. */
type Base = 'crawler' | 'drone';
const BASE: Record<EnemyKind, Base> = { crawler: 'crawler', drone: 'drone', crimson: 'drone', spider: 'crawler', walker: 'crawler', seahorse: 'drone' };
export const ALL_KINDS = Object.keys(BASE) as EnemyKind[];
const flies = (k: EnemyKind) => BASE[k] === 'drone';

// Median sRGB housing color shared by the four gunmetal sentinel textures.
const gunmetal = new THREE.Color(SENTINEL_GUNMETAL);
const inverseGunmetal = new THREE.Color(1 / gunmetal.r, 1 / gunmetal.g, 1 / gunmetal.b);

/** Sentinel eye glow by relation/alert state: amber on patrol, red when engaging, blue for friendlies. */
export const SENTINEL_EYE_COLORS = { patrol: 0xff8c1a, hostile: 0xff2414, friendly: 0x2f8cff } as const;
export type SentinelEyeState = keyof typeof SENTINEL_EYE_COLORS;
const SENTINEL_EYE_TINTS: Record<SentinelEyeState, THREE.Color> = {
  patrol: new THREE.Color(SENTINEL_EYE_COLORS.patrol),
  hostile: new THREE.Color(SENTINEL_EYE_COLORS.hostile),
  friendly: new THREE.Color(SENTINEL_EYE_COLORS.friendly),
};
/** Eye state: friendly Sentinel -> blue (always); hostile and aware -> red; otherwise (patrol / idle) -> amber. */
export function sentinelEyeState(e: { aware: boolean; friendly?: boolean }): SentinelEyeState {
  return e.friendly ? 'friendly' : e.aware ? 'hostile' : 'patrol';
}

/** One live sRGB housing swatch for the sentinel enemy family. */
export const enemySkinColors = { sentinel: SENTINEL_DEFAULT_SKIN };
// Earlier console commands used the model name. They now edit the same family swatch.
for (const kind of ALL_KINDS.filter(supportsEnemySkin)) {
  Object.defineProperty(enemySkinColors, kind, {
    get: () => enemySkinColors.sentinel,
    set: (color: number) => { enemySkinColors.sentinel = color; },
  });
}

/** Longer default detection ranges (m): drones, spiders and walkers notice the player from farther; all others use 25. */
export const enemyDetectRange: Partial<Record<EnemyKind, number>> = { drone: 50, crimson: 50, spider: 45, walker: 40 };
const defaultAggro = (kind: EnemyKind) => enemyDetectRange[kind] ?? 25;

/**
 * Every player kill drops one role (health 30%, armor 10%, ammo 60%), then rolls common 80% / rare 20%.
 * Before the player owns a finite-ammo weapon (the armory), ammo/weapon drops are skipped rather than rerolled,
 * so useless ammo doesn't clutter the early game and health/armor don't get inflated to fill its chance.
 */
export const enemyDropTuning = {
  roles: { health: 0.3, armor: 0.1, ammo: 0.6 },
  rareChance: 0.2,
  /** Per-kill chance (0.1%) for the drop to be mega health or mega armor instead (health:armor weighted 3:1). */
  megaChance: 0.001,
  /** Single ammo pickup refills this fraction of the chosen weapon's max: common 5%, rare 20%. */
  ammoFraction: { common: 0.05, rare: 0.2 },
};

/**
 * Flyer attack pacing: once a flyer can see the player it tries to attack almost right away, but flyers that notice
 * together or sit near each other spread their first shots out and wait for nearby flyers' bursts to finish.
 */
export const flyerAttackTuning = {
  /** First-shot delay range (s) after a flyer notices the player. */
  engageDelay: [0.2, 0.45] as [number, number],
  /** Extra delay (s) per already-aware nearby/grouped flyer, cycled over `staggerSlots`. */
  staggerGap: 0.45,
  staggerSlots: 4,
  /** Flyers within this distance (m) count as nearby for staggering shots. */
  nearbyRadius: 30,
};

/** Fleshy purple shared by the sea creatures' death derez, blood and fracture cut seams (crawler, seahorse). */
const ORGANIC_FLESH_COLOR = 0xb23cff;
const isOrganic = (kind: EnemyKind) => kind === 'crawler' || kind === 'seahorse';

export const enemyTuning = {
  crawler: {
    hp: 25,
    radius: 0.45,
    speed: 7,
    accel: 30,
    /** Starts its shimmy wind-up when this close to the player's center (m). */
    explodeRange: 3,
    explodeRadius: 2.5,
    explodeDamage: 15,
    knockback: 6,
    /** Walking speed while patrolling (unaware). */
    patrolSpeed: 3,
    /** Shimmy wind-up before leaping (s): the target point is locked when this starts. */
    windup: 0.25,
    /** Ballistic dive to the locked target: flight time (s), gravity (m/s²), and max air failsafe (s). */
    diveTime: 0.55,
    diveGravity: 25,
    diveMaxTime: 3,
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
    color: 0x33ccff,
  },
  /** Emberclaw add: a slow flying shooter that settles 20 m from the player and snipes with single bolts. */
  seahorse: {
    hp: 45,
    radius: 0.55,
    speed: 3.2,
    accel: 2.2,
    hover: [2.5, 4.5] as [number, number],
    /** Preferred distance from the player (it tries to stay at 20 m). */
    range: [20, 20] as [number, number],
    rangeSlack: 1.5,
    heightSlack: 2,
    reposition: 3.5,
    dodgeSpeed: 1.8,
    dodgeHeat: 1,
    dodgeHeatMax: 2.5,
    dodgeCool: 1,
    patrolSpeed: 2.5,
    patrolAccel: 2,
    turnRate: 2.5,
    spread: 6,
    spreadSpeed: 1.5,
    clearLine: 2,
    clearSpeed: 1.5,
    fireInterval: [1.8, 2.6] as [number, number],
    burst: 1,
    burstGap: 0.15,
    /** Brood blast (instead of a single bolt): a shotgun cone of pellets squirted from the stomach pouch. */
    pellets: 8,
    /** Cone half-angle (rad): at ~20 m only luck lands a few pellets; point-blank, most of them. */
    pelletSpread: 0.075,
    pelletSpeed: 34,
    /** 5-10 per pellet: a lucky handful hits hard, an unlucky spread does almost nothing. */
    pelletDamage: 6,
    pelletRadius: 0.16,
    pelletLife: 1.3,
    /** Origin below the body center, as a fraction of the body radius. */
    stomachDrop: 0.35,
    /** Hold-point clearance from level/boss colliders (m) and half-width (m) kept clear at the target for the cone. */
    clearRadius: 1.4,
    coneClear: 1.4,
    /** Seconds between hold-point re-checks (the boss moves and can block the line). */
    spotCheck: 0.25,
    /** Speed / acceleration multipliers while it has no clear shot and rushes to a firing spot. */
    pursueBoost: 1.8,
    pursueAccel: 1.5,
    /** Hold points sampled around the player when it needs a new one. */
    spotSamples: 28,
    relocate: [1.5, 3] as [number, number],
    relocateSpeed: 1.5,
    projectileDamage: 10,
    projectileRadius: 0.25,
    charge: 0.45,
    color: ORGANIC_FLESH_COLOR,
  },
  gravity: 25,
  /** Seconds between "can it see the player" checks while unaware. */
  senseInterval: 0.25,
};

/**
 * Ground sentinels that shoot instead of charging, each with one of the player's weapons. `attackRange` (m) is how
 * far they can open fire with line of sight (larger than their notice range, so being shot from afar lets them shoot
 * back from where they stand); `preferRange` (m) is the distance they want to fight at, closing in between shots
 * while still firing (`turns` = one of the kind at a time). A spider's `track` = seconds an `eye` gun tracks the
 * player with its laser before charging up; `charge` = charge-up seconds (the charge orbs gather around the eye);
 * `lock` = seconds before the shot that aim stops tracking (half of a 0.5 s charge-up = 0.25 s before the shot).
 */
const GUNS = {
  spider: { weapon: 'killProcess', damage: 25, color: SPIDER_RAIL_COLOR, attackRange: 90, preferRange: 24, track: 1, charge: 0.5, lock: 0.25, cooldown: [4, 6], turns: true,
    /** The eye, in the enemy's frame (m, at scale 1). */
    eye: [0, 0.2, -0.9] },
  walker: { weapon: 'packetBurst', damage: 50, attackRange: 80, preferRange: 28, track: 0, charge: 0.6, lock: 0, cooldown: null, turns: false,
    /** The chassis eyepiece, in the enemy's frame (m, at authored scale 1). */
    eye: [0, 0.88, -0.37] },
} as const;
/** Pause (s) between one spider's shot and the next one starting to aim. */
const TURN_GAP = 0.75;
type Gun = (typeof GUNS)[keyof typeof GUNS];
const gunOf = (k: EnemyKind): Gun | undefined => GUNS[k as keyof typeof GUNS];

/** Ground metres a Bit Crawler covers between step ticks (about 10 per second at full charge). */
const CRAWLER_STEP_DISTANCE = 0.7;
/** Ground metres a Sentinal Spider covers between light dainty foot taps. */
const SPIDER_STEP_DISTANCE = 0.6;

/** Ground kinds: the crawler's tuning with a bigger hit sphere (and a slower walk for the Walker). */
const GROUND_TUNING = {
  crawler: enemyTuning.crawler,
  spider: { ...enemyTuning.crawler, radius: 0.7 },
  walker: { ...enemyTuning.crawler, radius: 0.95, speed: enemyTuning.crawler.speed * 0.55, patrolSpeed: enemyTuning.crawler.patrolSpeed * 0.55 },
};
const groundTune = (k: EnemyKind) => GROUND_TUNING[k as keyof typeof GROUND_TUNING] ?? GROUND_TUNING.crawler;
/** Flier tuning: the sentinel drones share `enemyTuning.drone`; the seahorse has its own range/fire profile. */
const droneTune = (k: EnemyKind) => (k === 'seahorse' ? enemyTuning.seahorse : enemyTuning.drone);

/** Mechanical Sentinel kinds: their break-up plays the Packet Burst explosion effect. */
const MECHANICAL_KINDS: ReadonlySet<EnemyKind> = new Set(['drone', 'crimson', 'spider', 'walker']);
const isMechanical = (kind: EnemyKind) => MECHANICAL_KINDS.has(kind);
/** Blast radius (m) of the reused Packet Burst explosion on mechanical enemy break-up, and the overkill needed to explode on kill. */
const MECHANICAL_EXPLOSION_RADIUS = 2.4;
const MECHANICAL_OVERKILL = 25;
/** Electrical sparks and arcs that crawl over a mechanical corpse until its body explodes. */
const MECHANICAL_DEATH_FX = 'mechanical-death-sparks';
const authored: Partial<Record<EnemyKind, EnemyProfile>> = {};
const radiusOf = (k: EnemyKind) => authored[k]?.radius ?? (flies(k) ? droneTune(k).radius : groundTune(k).radius);
/** Hitboxes for `kind` in its body-local frame, scaled by the authored model scale (ground shapes offset by -radius). */
function hitShapesFor(kind: EnemyKind): HitShape[] {
  const s = authored[kind]?.scale ?? 1;
  const r = radiusOf(kind);
  if (!flies(kind)) {
    const off = -r;
    return (GROUND_HIT[kind] ?? GROUND_HIT.crawler!).map((shape): HitShape => shape.type === 'sphere'
      ? { ...shape, p: [shape.p[0] * s, shape.p[1] * s + off, shape.p[2] * s], r: shape.r * s }
      : { ...shape, p: [shape.p[0] * s, shape.p[1] * s + off, shape.p[2] * s], half: [shape.half[0] * s, shape.half[1] * s, shape.half[2] * s] });
  }
  if (kind === 'seahorse') {
    // Body sphere over mantle/neck/head; one box across the swept-back fins.
    return [
      hitSphere([0, 0.28 * s, -0.02 * s], r * s),
      hitBox([0, 0.15 * s, 0.37 * s], [0.51 * s, 0.29 * s, 0.27 * s]),
    ];
  }
  // Drone and crimson sentinel: body sphere plus a flat box over the wings.
  return [
    hitSphere([0, DRONE_BODY_Y * s, 0], r * s),
    hitBox([0, (DRONE_BODY_Y + r / 3) * s, 0], [DRONE_WING_HALF.x * s, DRONE_WING_HALF.y * s, DRONE_WING_HALF.z * s]),
  ];
}
const speedOf = (k: EnemyKind) => authored[k]?.speed ?? (flies(k) ? droneTune(k).speed : groundTune(k).speed);
const patrolSpeedOf = (k: EnemyKind) => authored[k]?.patrolSpeed ?? (flies(k) ? droneTune(k).patrolSpeed : groundTune(k).patrolSpeed);
const cooldownOf = (k: EnemyKind) => authored[k]?.cooldown ?? droneTune(k).fireInterval;
const tuningOf = (k: EnemyKind) => (k === 'seahorse' ? enemyTuning.seahorse : enemyTuning[BASE[k]]);

/**
 * Models (art/characters). Drones are instanced (`width` = wingspan). Rigged kinds use one clone and
 * AnimationMixer per enemy, with `scale` on top of the model's own size.
 * `yaw`: added so the model's front (its eye) faces -Z, like every entity.
 */
const MODELS: Record<EnemyKind, { url?: string; width?: number; scale?: number; yaw: number; emissive: number }> = {
  crawler: { url: crawlerModelUrl, scale: 0.8, yaw: Math.PI, emissive: 1 },
  drone: { url: droneModelUrl, width: DRONE_MODEL_WIDTH, yaw: Math.PI, emissive: DRONE_EMISSIVE_BOOST },
  crimson: { url: crimsonModelUrl, width: DRONE_MODEL_WIDTH, yaw: Math.PI, emissive: DRONE_EMISSIVE_BOOST },
  spider: { url: spiderModelUrl, scale: 1.25, yaw: Math.PI, emissive: DRONE_EMISSIVE_BOOST },
  walker: { url: tripodModelUrl, scale: 1.15, yaw: Math.PI, emissive: DRONE_EMISSIVE_BOOST },
  seahorse: { url: seahorseModelUrl, scale: 1.1, yaw: Math.PI, emissive: 1 },
};

function enemyModels(def: Entity): EnemyKind[] {
  if (def.type === 'enemySpawn' || def.type === 'enemy') return [def.enemy];
  if (def.type === 'boss' && def.boss === 'emberclawLeviathan') return ['crawler', 'seahorse'];
  if (def.type === 'boss' && def.boss === 'garbageCollector') return ['crawler'];
  return [];
}

/** Local travel baked into the Dive clip at 0..1 phase; subtract it from the holder so the visual tracks the hit sphere. */
function diveOffset(phase: number) {
  const p = THREE.MathUtils.clamp(phase, 0, 1);
  const t = THREE.MathUtils.clamp((p - 0.25) / 0.75, 0, 1);
  return new THREE.Vector3(0, 0.32 * 4 * t * (1 - t), -0.49 * THREE.MathUtils.smoothstep(p, 0.23, 1))
    .multiplyScalar(MODELS.crawler.scale! * (authored.crawler?.scale ?? 1));
}

type SpawnDef = Extract<Entity, { type: 'enemySpawn' | 'enemy' }>;
type PickupItem = Extract<Entity, { type: 'pickup' }>['item'];

export type Patrol =
  | { kind: 'path'; points: THREE.Vector3[]; waits: number[]; loop: boolean }
  | { kind: 'volume'; center: THREE.Vector3; size: THREE.Vector3; quat: THREE.Quaternion; wait: [number, number] };

interface ScriptedFlight {
  path: THREE.Vector3[];
  speed: number;
  /** Next waypoint to reach. */
  next: number;
  done: boolean;
  /** Hover anchor after arrival (the last waypoint) and hover bob amplitude. */
  base: THREE.Vector3 | null;
  doneT: number;
  bob: number;
}

export interface SpawnOptions {
  /** false: don't start streaming the kind's model (shader warm-up: draws what's loaded or the placeholder). */
  loadModel?: boolean;
  skinColor?: number;
  /** Friendly Sentinel (future): blue eye, never alerted by the player. */
  friendly?: boolean;
  /** Starts aware of the player (default: true without a spawner, false for spawner waves). */
  aware?: boolean;
  patrol?: Patrol | null;
  /** Notice distance (m). */
  aggro?: number;
  /** Never moves, notices or shoots (a display enemy). */
  frozen?: boolean;
  /** Wave hold (`enemyWave.releaseFlag`): frozen, unaware and invulnerable until released. */
  held?: boolean;
  /** Use `at` as the position (feet for ground kinds, body for fliers) instead of finding the ground / hover height. */
  exact?: boolean;
  /** Initial hold point for fliers (defaults to the spawn position), e.g. the firing spot a seahorse flies to. */
  anchor?: THREE.Vector3;
  /** Facing (radians, -Z forward at 0). */
  yaw?: number;
  /** Spider only: mount on a wall with this outward normal. `at` is the contact point ON the surface. */
  wallNormal?: THREE.Vector3;
  /** Specific item dropped on a player kill, instead of the kind's random drop table. */
  drop?: PickupItem;
  /** Weapon for a `drop` of weapon/ammo. */
  dropWeapon?: WeaponId;
}

interface Enemy {
  skinColor?: number;
  /** Specific item dropped on a player kill (overrides the kind's random drops). */
  drop?: PickupItem;
  /** Weapon for a `drop` of weapon/ammo. */
  dropWeapon?: WeaponId;
  /** Friendly Sentinel (future): blue eye, never alerted. */
  friendly: boolean;
  id: string;
  kind: EnemyKind;
  hp: number;
  armor: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  body: number;
  /** Physics shape handles on `body` (all mapped to this enemy in `byShape`). */
  shapes: number[];
  /** Local-space hitbox definitions matching `shapes` (body sphere first). */
  hitShapes: HitShape[];
  /** Placed with ai "idle": never moves, notices or shoots. */
  frozen: boolean;
  /** Held wave enemy: spawned frozen and invulnerable until `releaseWaveGroup`. */
  held: boolean;
  /** Scripted malfunctioning flier: never shoots, flickering eye, driven by `script` instead of AI. */
  broken: boolean;
  /** Scripted flight (see EnemySystem.scriptFlight): waypoints then a broken hover facing the player. */
  script: ScriptedFlight | null;
  spawner: string | null;
  fireT: number;
  hover: number;
  range: number;
  flash: number;
  /** Seconds of Memory Leak corrosion left (visual magenta wash; damage is ticked by Combat). */
  corrupt: number;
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
  /** Seahorse: seconds until the next hold-point validity check. */
  spotT?: number;
  /** Seahorse: obstacle-avoid slide timer and chosen side while steering around the boss. */
  avoidT?: number;
  avoidSide?: 1 | -1;
  yaw: number;
  /** Surface normal of a wall-crawling spider (world up for everyone else). */
  up: THREE.Vector3;
  /** True for a spider mounted on a wall/ceiling: it crawls in the plane of `up`, oriented with it. */
  wall: boolean;
  /** Wall spider forward tangent (unit, perpendicular to `up`; local -Z faces this way). */
  face: THREE.Vector3;
  /** Crawler tumble angle (rolls with distance travelled). */
  roll: number;
  phase: number;
  grounded: boolean;
  /** Ground distance accumulated toward the Walker's next heavy step. */
  stepDistance?: number;
  /** Crawler: attack phase — 'windup' shimmy dance, 'dive' airborne leap, null = not attacking. */
  crawlerPhase: 'windup' | 'dive' | null;
  /** Crawler: seconds left in the wind-up, then seconds elapsed since the dive launched. */
  attackT: number;
  /** Crawler: locked target point for the dive, captured when the shimmy starts. */
  diveTarget: THREE.Vector3 | null;
  stopFuseSound?: () => void;
  /** Drone: seconds left charging the next burst (-1 = not charging). */
  charging: number;
  /** Start of the seahorse's post-shot recoil, in simulation time. */
  releasedAt?: number;
  /** Wall spider: earliest simulation time it may cross another corner/edge onto a new surface. */
  wallCornerFreeAt: number;
  /** Drone: shots left in the current burst, seconds to the next one. */
  shots: number;
  shotT: number;
  /** Drone: where it slides to after a burst (null = staying put). */
  relocate: THREE.Vector3 | null;
  /** Rail: the point it locked onto, while the charge runs out. */
  aim: THREE.Vector3 | null;
}

interface Bolt {
  sound?: ProjectileSound;
  /** Where it was fired from (damage direction indicator). */
  origin: THREE.Vector3;
  damage: number;
  /** Hit radius. */
  radius: number;
  color: number;
  /** Splash where it hits the world (0 = none). */
  splashDamage: number;
  splashRadius: number;
  /** Death message (default: a glitch drone's). */
  by?: string;
  /** Weapon that fired it (drives the player's death VFX when it kills: e.g. Buffer Overflow → Memory Shard). */
  weapon?: WeaponId;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mesh: THREE.Mesh;
  /** Weapon projectile trail and impact effects matching the player's gun (Buffer Overflow / Packet Burst). */
  trailSlug?: string;
  trailScale?: number;
  trail?: ParticleEffect;
  /** Packet Burst cube: the body-space axis it tumbles around, spin rate (rad/s) and trail offset behind it (m). */
  axis?: THREE.Vector3;
  spin?: number;
  trailBack?: number;
  impact?: string;
  hitScale?: number;
  /** Brute Force-style crystal shard (seahorse brood): aim along velocity and tumble around its flight axis. */
  shard?: boolean;
  roll?: number;
}

interface SpawnerState {
  active: boolean;
  alive: Set<string>;
  readyAt: number;
  /** This wave was spawned and then wiped out for good (no respawn). */
  cleared: boolean;
  /** Owned by the wave system (WaveSystem): not auto-spawned or auto-cleaned by updateSpawners. */
  managed?: boolean;
}

const CAPACITY = 256;

/** A rigged enemy model: one clone per enemy, drawn instead of an instance. */
interface Rig {
  overrideMaterial?: THREE.MeshStandardNodeMaterial;
  root: THREE.Group;
  holder: THREE.Group;
  mixer: THREE.AnimationMixer;
  walk: THREE.AnimationAction;
  fire: THREE.AnimationAction | null;
  meshes: THREE.Mesh[];
}
interface RigTemplate {
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
  scale: number;
  /** Model-space offset that puts its feet on the ground and its middle over the origin. */
  center: THREE.Vector3;
  minY: number;
  yaw: number;
}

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
  /** Death pieces (set by the game; without it enemies just vanish). */
  fracture?: FractureSystem;
  /** Per-weapon derez bursts at the enemy's centre (set by the game; without it only the pieces remain). */
  deathFx?: EnemyDeathFx;
  /** A placed-enemy `clearFlag` group was wiped out (all its `enemy` entities killed). Main sets the flag. */
  onClearFlag?: (flag: string) => void;
  /** One or more hostile enemies just went from unaware to alerted (the player noticed/attacked them). */
  onAggro?: () => void;
  /** See-through portals enemies and their bolts pass through. */
  portals?: PortalIndex;
  /** Counters for tests and tuning. */
  stats = { spawned: 0, killed: 0, exploded: 0, boltsFired: 0, boltHits: 0, damageToPlayer: 0, drops: 0 };

  private byShape = new Map<number, string>();
  private spawners = new Map<string, SpawnerState>();
  private bolts: Bolt[] = [];
  private telegraph: RailTelegraph;
  private time = 0;
  private nextId = 1;
  private rng = mulberry32(7);
  /** Throttles crystal shard shatter sounds: a volley breaking together is one crunch. */
  private shardImpactT = 0;
  private meshes: Record<EnemyKind, THREE.InstancedMesh>;
  /** Inverted-hull outline companion for each instanced enemy mesh (placeholders and loaded flier models). */
  private outlines: Record<EnemyKind, THREE.InstancedMesh>;
  /** Rigged model templates and the clones in play. */
  private templates = new Map<EnemyKind, RigTemplate>();
  private rigs = new Map<string, Rig>();
  /** Instance slot each un-rigged enemy was drawn in this frame (render()). */
  private slotOf = new Map<string, number>();
  /** Kinds whose instanced placeholder has been swapped for the real model. */
  private modelReady = new Set<EnemyKind>();
  private skins = new Map<EnemyKind, { material: THREE.MeshStandardNodeMaterial; applied: number }>();
  /** Per-instance eye tint attribute of the baked (instanced) Sentinel fliers. */
  private eyeAttrs = new Map<EnemyKind, THREE.InstancedBufferAttribute>();
  /** Original glTF material per model (to build an uninstanced preview material for the fliers). */
  private sourceMaterials = new Map<EnemyKind, { src: THREE.MeshStandardMaterial; emissive: number }>();
  /** Non-instanced material for baked Sentinel flier death visuals (pieces/corpses lack the `aEmissive` attribute). */
  private deathMaterials = new Map<EnemyKind, THREE.Material>();
  /** Placed `enemy` entities: the live enemy (if any), what it was built from, and the respawn time. */
  private placed = new Map<string, { id: string | null; sig: string; pose: string; readyAt: number }>();
  private dummy = new THREE.Object3D();
  private tint = new THREE.Color();
  private white = new THREE.Color(0xffffff);
  /** Instance color of a flashing model (> 1 brightens its textured base color). */
  private hot = new THREE.Color(4, 4, 4);
  /** Magenta tint of a Memory Leak-corrupted enemy. */
  private readonly corruptTint = new THREE.Color(1.0, 0.22, 0.78);
  /** Flickering amber eye of a scripted broken flier. */
  private readonly brokenTint = new THREE.Color();
  /** Outline each enemy's hitboxes (debug). Toggled with H in dev builds. */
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
    const meshes = {} as Record<EnemyKind, THREE.InstancedMesh>;
    const outlines = {} as Record<EnemyKind, THREE.InstancedMesh>;
    for (const k of ALL_KINDS) {
      // Placeholders until the models load (and for kinds whose model failed to)
      const geo = flies(k) ? new THREE.OctahedronGeometry(droneTune(k).radius, 0) : new THREE.IcosahedronGeometry(radiusOf(k), 0);
      const m = make(geo, tuningOf(k).color);
      meshes[k] = m;
      const outline = instancedCharacterOutline(m, { color: ENEMY_OUTLINE_COLOR });
      scene.add(outline);
      outlines[k] = outline;
    }
    this.outlines = outlines;
    this.meshes = meshes;
    this.telegraph = new RailTelegraph(scene);
    combat.addTargets(this.provider());
    for (const k of ALL_KINDS) if (!MODELS[k].url) this.prefractureKind(k); // the rest fracture once their models load
  }

  private addHitShape(body: number, shape: HitShape) {
    const o = { category: ENEMY_CATEGORY, density: 0 };
    if (shape.type === 'sphere') return this.physics.addSphere(body, shape.r, o, { x: shape.p[0], y: shape.p[1], z: shape.p[2] });
    return this.physics.addBox(body, { x: shape.half[0], y: shape.half[1], z: shape.half[2] }, o, {
      p: { x: shape.p[0], y: shape.p[1], z: shape.p[2] },
      q: { x: shape.q[0], y: shape.q[1], z: shape.q[2], w: shape.q[3] },
    });
  }

  private rebuildHitShapes(e: Enemy) {
    for (const shape of e.shapes) {
      this.byShape.delete(shape);
      this.physics.destroyShape(shape);
    }
    e.hitShapes = hitShapesFor(e.kind);
    e.shapes = e.hitShapes.map((shape) => this.addHitShape(e.body, shape));
    for (const shape of e.shapes) this.byShape.set(shape, e.id);
    this.hitboxViews.get(e.id)?.removeFromParent();
    this.hitboxViews.delete(e.id);
  }

  profile(kind: EnemyKind): EnemyProfile & { hp: number; armor: number } {
    return {
      hp: authored[kind]?.hp ?? tuningOf(kind).hp, armor: authored[kind]?.armor ?? 0,
      scale: authored[kind]?.scale ?? 1, radius: radiusOf(kind), speed: speedOf(kind), patrolSpeed: patrolSpeedOf(kind),
      ...(flies(kind) ? { cooldown: [...cooldownOf(kind)] as [number, number] } : {}),
    };
  }

  get sentinelSkinColor() { return enemySkinColors.sentinel; }
  set sentinelSkinColor(color: number) { enemySkinColors.sentinel = color; }

  savedProfiles() { return { sentinelSkinColor: this.sentinelSkinColor, profiles: structuredClone(authored) }; }

  setProfile(kind: EnemyKind, profile: EnemyProfile) {
    checkEnemyProfiles({ [kind]: profile });
    const previous = this.profile(kind);
    authored[kind] = structuredClone(profile);

    for (const e of this.enemies.values()) {
      if (e.kind !== kind) continue;
      const hp = profile.hp ?? tuningOf(kind).hp;
      if (previous.hp !== hp) e.hp = Math.max(1, Math.round(e.hp * hp / (previous.hp ?? tuningOf(kind).hp)));
      e.armor = Math.max(0, (profile.armor ?? 0) - ((previous.armor ?? 0) - e.armor));
      const shapeChanged = previous.radius !== profile.radius || (previous.scale ?? 1) !== (profile.scale ?? 1);
      if (!shapeChanged) continue;
      const dRadius = profile.radius - previous.radius;
      if (!flies(kind) && dRadius !== 0) {
        e.pos.y += dRadius;
        e.home.y += dRadius;
      }
      this.rebuildHitShapes(e);
      this.placeBody(e);
    }
  }

  /** The preview owns its pose and mixer. Geometry and textures are shared with the game. Loads the model first. */
  async preview(kind: EnemyKind) {
    await this.ensure(kind);
    const t = this.templates.get(kind);
    const root = new THREE.Group();
    if (t) {
      const clone = SkeletonUtils.clone(t.scene);
      clone.position.sub(t.center);
      root.add(clone);
      root.scale.setScalar(t.scale);
    } else {
      const m = this.meshes[kind];
      root.add(new THREE.Mesh(m.geometry, m.material));
      root.rotation.y = -MODELS[kind].yaw; // undo the flier’s baked gameplay heading for the front preview
    }
    let surface: THREE.MeshStandardNodeMaterial | THREE.MeshBasicMaterial | undefined;
    root.traverse((object) => {
      const m = object as THREE.Mesh;
      if (!m.isMesh || isCharacterOutline(m)) return;
      surface ??= (m.material as THREE.MeshStandardNodeMaterial | THREE.MeshBasicMaterial).clone();
      m.material = surface;
    });
    if (!this.modelReady.has(kind)) surface?.color.setHex(tuningOf(kind).color);
    if (supportsEnemySkin(kind)) {
      if (t) {
        // Rigged Sentinel: object-tint material, show the unalerted patrol eye
        root.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !isCharacterOutline(m)) m.userData.emissiveTint = SENTINEL_EYE_TINTS.patrol;
        });
      } else if (this.modelReady.has(kind)) {
        // Baked instanced flier previewed on a single mesh: build an uninstanced material (no aEmissive attribute)
        const raw = this.sourceMaterials.get(kind);
        if (raw) {
          surface?.dispose();
          surface = pbrCharacterMaterial(raw.src, raw.emissive);
          surface.emissive.setHex(SENTINEL_EYE_COLORS.patrol);
          root.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh && !isCharacterOutline(m)) m.material = surface!;
          });
        }
      }
    }
    return { root, clips: t?.clips ?? [],
      setColor: (hex: number) => surface?.color.setHex(hex).multiply(inverseGunmetal),
      dispose: () => {
        surface?.dispose();
        root.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose(); });
      },
    };
  }

  private loading = new Map<EnemyKind, Promise<void>>();

  /**
   * Load a kind's model (art/characters) and swap it in for its placeholder, once. Zones ask for the kinds their
   * spawners use when they load (`assetProvider`), so this usually finishes before the player meets them; the
   * shaders compile in the background first. Models stay loaded (enemies appear everywhere). A model that fails
   * to load keeps its placeholder (and is tried again next time).
   */
  ensure(kind: EnemyKind): Promise<void> {
    if (!MODELS[kind].url || this.modelReady.has(kind)) return Promise.resolve();
    let p = this.loading.get(kind);
    if (!p) {
      p = this.loadModel(kind).catch((err) => {
        this.loading.delete(kind);
        console.error(`[enemies] ${kind} model failed to load`, err);
      });
      this.loading.set(kind, p);
    }
    return p;
  }

  /** Every kind's model (tools, warm-up of everything). */
  async load() {
    await Promise.all(ALL_KINDS.map((k) => this.ensure(k)));
  }

  /** Which models a zone's entities need (assets.ts). */
  readonly assetProvider: AssetProvider = {
    urls: (def) => enemyModels(def).flatMap(kind => MODELS[kind].url ?? []),
    prepare: (def) => {
      const kinds = enemyModels(def);
      if (kinds.length === 1) return this.ensure(kinds[0]);
      if (kinds.length) return Promise.all(kinds.map(kind => this.ensure(kind))).then(() => {});
    },
  };

  private async loadModel(kind: EnemyKind) {
    const def = MODELS[kind];
    const gltf = await assets.keep(def.url!);
    gltf.scene.updateMatrixWorld(true);
    let mesh: THREE.Mesh | undefined;
    gltf.scene.traverse((o) => {
      if (!mesh && (o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh;
    });
    if (!mesh) throw new Error(`${kind} model has no mesh`);
    const src = mesh.material as THREE.MeshStandardMaterial;
    const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh;
    const sentinel = supportsEnemySkin(kind);
    this.sourceMaterials.set(kind, { src, emissive: def.emissive });
    // Sentinels: eye color follows state (patrol amber / hostile red / friendly blue). Rigged kinds tint per
    // object; baked instanced fliers tint per instance through the `aEmissive` attribute.
    const material = sentinel
      ? pbrCharacterMaterial(src, def.emissive, skinned ? 'object' : 'instance', SENTINEL_EYE_COLORS.patrol)
      : pbrCharacterMaterial(src, def.emissive);
    if (sentinel && skinned) {
      this.skins.set(kind, { material, applied: SENTINEL_GUNMETAL });
      this.updateSkinColors();
    }
    if (!skinned) {
      // Static flier: bake into one geometry, centered, scaled to the wingspan, front toward -Z
      const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      geo.translate(-center.x, -center.y, -center.z);
      geo.rotateY(def.yaw);
      const k = (def.width ?? 1) / Math.max(size.x, size.z);
      geo.scale(k, k, k);
      if (sentinel) {
        const patrol = SENTINEL_EYE_TINTS.patrol;
        const arr = new Float32Array(CAPACITY * 3);
        for (let i = 0; i < CAPACITY; i++) arr.set([patrol.r, patrol.g, patrol.b], i * 3);
        const eyeAttr = new THREE.InstancedBufferAttribute(arr, 3);
        eyeAttr.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('aEmissive', eyeAttr);
        this.eyeAttrs.set(kind, eyeAttr);
      }
      // Compile its shaders off to the side before the swap (an instanced mesh with instance colors, like the real one)
      const probe = new THREE.InstancedMesh(geo, material, 1);
      probe.setColorAt(0, this.white);
      await warmModel(probe); // not disposed: that would release the pipeline it just compiled
      const im = this.meshes[kind];
      im.geometry.dispose(); // the placeholder is only used here
      im.geometry = geo;
      // Instance color multiplies the base color: white = as authored; the hit flash pushes it above 1
      im.material = material;
      for (let i = 0; i < CAPACITY; i++) im.setColorAt(i, this.white);
      const outline = this.outlines[kind];
      refreshInstancedOutline(outline, im, { color: ENEMY_OUTLINE_COLOR });
      await warmModel(outline);
    } else {
      // Keep the cached asset pristine. Preparing it twice would turn the first outline into a second skin.
      const scene = SkeletonUtils.clone(gltf.scene);
      const box = new THREE.Box3().setFromObject(scene);
      const center = box.getCenter(new THREE.Vector3());
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.material = material;
          m.frustumCulled = false; // skinned bounds don't follow the animation
          if (sentinel) m.userData.emissiveTint = SENTINEL_EYE_TINTS.patrol;
        }
      });
      addCharacterOutlines(scene, { color: ENEMY_OUTLINE_COLOR });
      await warmModel(scene);
      this.templates.set(kind, { scene, clips: gltf.animations, scale: def.scale ?? 1, center, minY: box.min.y, yaw: def.yaw });
      for (const e of this.enemies.values()) if (e.kind === kind) this.makeRig(e);
    }
    this.modelReady.add(kind);
    this.prefractureKind(kind);
  }

  /** Clone the template for `e` (a rigged kind whose model has loaded). */
  private makeRig(e: Enemy) {
    const t = this.templates.get(e.kind);
    if (!t || this.rigs.has(e.id)) return;
    const model = SkeletonUtils.clone(t.scene);
    model.position.set(-t.center.x, 0, -t.center.z);
    const holder = new THREE.Group();
    holder.rotation.y = t.yaw;
    holder.scale.setScalar(t.scale);
    holder.position.y = flies(e.kind) ? -t.center.y * t.scale : -radiusOf(e.kind) - t.minY * t.scale;
    holder.add(model);
    const root = new THREE.Group();
    root.add(holder);
    root.position.copy(e.pos);
    const mixer = new THREE.AnimationMixer(model);
    const clip = (n: string) => t.clips.find((c) => c.name.toLowerCase() === n);
    const walkClip = clip('walk') ?? clip('float') ?? t.clips[0];
    const fireClip = clip('fire') ?? clip('dive');
    const walk = mixer.clipAction(walkClip);
    walk.play();
    walk.paused = true;
    const fire = fireClip ? mixer.clipAction(fireClip) : null;
    if (fire) {
      fire.play();
      fire.weight = 0;
      fire.paused = true;
    }
    // Off-screen rigs aren't drawn: one sphere around the rest pose, with room for its animations and the hull outline
    root.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model).getBoundingSphere(new THREE.Sphere());
    cullBySphere(root, root.worldToLocal(bounds.center), bounds.radius * 1.6);
    const meshes: THREE.Mesh[] = [];
    model.traverse((o) => (o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh));
    if (supportsEnemySkin(e.kind)) {
      for (const m of meshes) if (!isCharacterOutline(m)) m.userData.emissiveTint = SENTINEL_EYE_TINTS[sentinelEyeState(e)];
    }
    this.scene.add(root);
    this.rigs.set(e.id, { root, holder, mixer, walk, fire, meshes });
    this.applyRigSkin(e);
  }

  private applyRigSkin(e: Enemy) {
    const rig = this.rigs.get(e.id);
    if (!rig || !supportsEnemySkin(e.kind)) return;
    const shared = this.skins.get(e.kind)!.material;
    if (e.skinColor !== undefined) {
      rig.overrideMaterial ??= shared.clone();
      rig.overrideMaterial.color.setHex(e.skinColor).multiply(inverseGunmetal);
    } else {
      rig.overrideMaterial?.dispose();
      rig.overrideMaterial = undefined;
    }
    for (const mesh of rig.meshes) if (!isCharacterOutline(mesh)) mesh.material = rig.overrideMaterial ?? shared;
  }

  // ---------------------------------------------------------------------------------------------
  // Spawning

  /** Draw one of each telegraph visual (shader warm-up; reset() clears them). */
  warmTelegraph(at: THREE.Vector3) {
    this.telegraph.begin();
    this.telegraph.laser(at, at.clone().setY(at.y + 1));
    this.telegraph.charge(at, 0.8, 1);
    this.telegraph.end();
  }

  /** Kill specific living enemies (e.g. an Emberclaw's remaining adds once it is defeated). No drops, no player damage. */
  killAdds(ids: Iterable<string>) {
    for (const id of [...ids]) {
      const e = this.enemies.get(id);
      if (e) this.kill(e, false, 0, undefined, false);
    }
  }

  /** Remove every enemy and bolt, and reset spawners (player death, zone reload, editor). */
  reset() {
    for (const id of [...this.enemies.keys()]) this.remove(id);
    while (this.bolts.length) this.removeBolt(this.bolts.length - 1);
    this.combat.sfx.setHoverSources([]);
    this.spawners.clear();
    this.placed.clear();
    this.turnFreeAt.clear();
    this.deathFx?.clear();
    this.telegraph.begin();
    this.telegraph.end();
  }

  /** Live enemy id spawned from a placed `enemy` entity key (e.g. "wake-chamber/drone-malfunctioning"), or null. */
  placedEnemyId(key: string): string | null {
    const st = this.placed.get(key);
    return st?.id && this.enemies.has(st.id) ? st.id : null;
  }

  /** Was this placed enemy killed for good (no respawn)? Distinct from "not spawned yet". */
  placedKilled(key: string): boolean {
    const st = this.placed.get(key);
    return !!st && st.id === null && st.readyAt === Infinity;
  }

  /** Pose of a live enemy for scripted events / sparks (null once killed). */
  enemyState(id: string): { pos: THREE.Vector3; yaw: number; scriptedDone: boolean } | null {
    const e = this.enemies.get(id);
    if (!e) return null;
    return { pos: e.pos.clone(), yaw: e.yaw, scriptedDone: e.script?.done ?? false };
  }

  /**
   * Turn an enemy into a scripted broken flier: follow `path` (world-space waypoints) at `speed` m/s, turning
   * along the way; once there, hover (gentle bob) facing the player. It never notices or shoots, and its eye
   * flickers; it stays a normal target the player can destroy.
   */
  scriptFlight(id: string, path: THREE.Vector3[], speed: number, opts: { bob?: number } = {}): boolean {
    const e = this.enemies.get(id);
    if (!e) return false;
    e.frozen = true;
    e.broken = true;
    e.aware = false;
    e.charging = -1;
    e.shots = 0;
    e.aim = null;
    e.goal = null;
    e.script = { path: path.map((p) => p.clone()), speed, next: 0, done: false, base: null, doneT: 0, bob: opts.bob ?? 0.15 };
    this.placeBody(e);
    return true;
  }

  /** Put a scripted broken flier straight at `at` in its hovering state (restoring a completed sequence). */
  placeBrokenDrone(id: string, at: THREE.Vector3): boolean {
    const e = this.enemies.get(id);
    if (!e) return false;
    e.frozen = true;
    e.broken = true;
    e.aware = false;
    e.charging = -1;
    e.shots = 0;
    e.aim = null;
    e.goal = null;
    e.pos.copy(at);
    e.vel.set(0, 0, 0);
    e.home.copy(at);
    e.anchor.copy(at);
    e.script = { path: [], speed: 0, next: 0, done: true, base: at.clone(), doneT: 0, bob: 0.15 };
    this.placeBody(e);
    return true;
  }

  /** Wave system: start a managed spawner group for one wave (all its enemies share `group` for alerting). */
  beginWaveGroup(group: string) {
    this.clearWaveGroup(group);
    this.spawners.set(group, { active: true, alive: new Set(), readyAt: Infinity, cleared: false, managed: true });
  }

  /** Wave system: spawn one `enemySpawn` definition into a managed wave group. Returns the enemy ids. */
  addWaveSpawner(group: string, spawnerKey: string, def: Extract<Entity, { type: 'enemySpawn' }>, held = false) {
    let st = this.spawners.get(group);
    if (!st) {
      this.spawners.set(group, { active: true, alive: new Set(), readyAt: Infinity, cleared: false, managed: true });
      st = this.spawners.get(group)!;
    }
    const ids = this.spawn(def.enemy, new THREE.Vector3(...def.position), def.count, def.radius, group, {
      aware: false,
      held,
      // Held enemies spawn at their authored point (behind debris, even where a pile sits over the floor);
      // released enemies use the usual ground/hover placement.
      exact: held,
      aggro: def.aggro,
      patrol: this.resolvePatrol(spawnerKey, def),
      yaw: (def.rotation[1] * Math.PI) / 180,
      drop: def.drop,
      dropWeapon: def.dropWeapon,
    });
    for (const id of ids) st.alive.add(id);
    return ids;
  }

  /** Wave system: release a held wave group (`enemyWave.releaseFlag` became set) so it patrols and fights. */
  releaseWaveGroup(group: string) {
    const st = this.spawners.get(group);
    if (!st) return;
    for (const id of st.alive) {
      const e = this.enemies.get(id);
      if (!e || !e.held) continue;
      e.held = false;
      e.frozen = false;
      e.senseT = 0;
      e.goal = null;
      e.pi = -1;
      e.pdir = 1;
      e.wait = 0;
    }
  }

  /** Living enemies left in a managed wave group. */
  waveGroupAlive(group: string) {
    return this.spawners.get(group)?.alive.size ?? 0;
  }

  hasWaveGroup(group: string) {
    return this.spawners.has(group);
  }

  /** Remove every living enemy of a managed wave group and forget it. */
  clearWaveGroup(group: string) {
    const st = this.spawners.get(group);
    if (!st) return;
    for (const id of [...st.alive]) this.remove(id);
    this.spawners.delete(group);
  }

  /** Spawn `count` enemies around a point (spawners and tools). Returns their ids. */
  spawn(kind: EnemyKind, at: THREE.Vector3, count = 1, radius = 0, spawner: string | null = null, opts: SpawnOptions = {}) {
    if (!this.modelReady.has(kind) && opts.loadModel !== false) void this.ensure(kind);
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const a = this.rng() * Math.PI * 2;
      const r = Math.sqrt(this.rng()) * radius;
      const p = new THREE.Vector3(at.x + Math.cos(a) * r, at.y, at.z + Math.sin(a) * r);
      const ground = this.groundBelow(p.clone().setY(at.y + 10), 40);
      const t = tuningOf(kind);
      const rad = radiusOf(kind);
      const wallN = opts.wallNormal && kind === 'spider' ? opts.wallNormal.clone().normalize() : null;
      if (wallN) p.copy(at).addScaledVector(wallN, rad); // body sits `rad` out from the wall surface
      else if (opts.exact) p.copy(at).y += flies(kind) ? 0 : rad;
      else if (!flies(kind)) p.y = (ground ?? at.y) + rad;
      else p.y = (ground ?? at.y) + droneTune(kind).hover[1];
      const id = `${kind}-${this.nextId++}`;
      const body = this.physics.createBody(BodyType.Kinematic, p);
      const hitShapes = hitShapesFor(kind);
      const shapes = hitShapes.map((shape) => this.addHitShape(body, shape));
      const spread = Math.min(radius, 2);
      const yaw = opts.yaw ?? this.rng() * Math.PI * 2;
      const aware = opts.aware ?? spawner === null;
      // Spiders are ready as soon as they notice the player; aware flyers get a short, staggered first shot.
      let fireT = this.between(cooldownOf(kind));
      if (kind === 'spider') fireT = 0;
      else if (kind === 'walker' && aware) fireT = 0.45 + this.rng() * 0.45;
      else if (flies(kind) && aware) fireT = this.flyerEngageDelay(undefined, p, spawner);
      const e: Enemy = {
        id, kind, skinColor: opts.skinColor, drop: opts.drop, dropWeapon: opts.dropWeapon, friendly: opts.friendly ?? false, hp: authored[kind]?.hp ?? t.hp, armor: authored[kind]?.armor ?? 0, pos: p, vel: new THREE.Vector3(), body, shapes, hitShapes, frozen: opts.frozen ?? opts.held ?? false, held: opts.held ?? false, broken: false, script: null, spawner,
        fireT, hover: this.between(droneTune(kind).hover),
        range: this.between(droneTune(kind).range), flash: 0, corrupt: 0, grounded: false, crawlerPhase: null, attackT: 0, diveTarget: null, charging: -1, shots: 0, shotT: 0, relocate: null, aim: null, wallCornerFreeAt: 0,
        aware, aggro: opts.aggro ?? defaultAggro(kind), senseT: this.rng() * enemyTuning.senseInterval,
        home: p.clone(), patrol: opts.patrol ?? null,
        offset: new THREE.Vector3((this.rng() * 2 - 1) * spread, flies(kind) ? (this.rng() * 2 - 1) * 1 : 0, (this.rng() * 2 - 1) * spread),
        pi: -1, pdir: 1, goal: null, goalT: 0, wait: this.rng() * 1.5,
        anchor: (opts.anchor ?? p).clone(), dodge: new THREE.Vector3(), heat: 0, blind: 0,
        yaw, up: wallN ? wallN.clone() : new THREE.Vector3(0, 1, 0), wall: !!wallN, face: new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)),
        roll: 0, phase: this.rng() * Math.PI * 2,
      };
      if (e.wall) this.initWallFace(e, yaw);
      this.enemies.set(id, e);
      this.makeRig(e);
      for (const shape of shapes) this.byShape.set(shape, id);
      this.placeBody(e);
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
    e.stopFuseSound?.();
    for (const shape of e.shapes) this.byShape.delete(shape);
    this.physics.destroyBody(e.body);
    const rig = this.rigs.get(id);
    if (rig) {
      rig.root.removeFromParent(); // (geometry and material are shared with the template: never disposed)
      rig.mixer.stopAllAction();
      rig.overrideMaterial?.dispose();
      this.rigs.delete(id);
    }
    this.enemies.delete(id);
    if (e.spawner) this.spawners.get(e.spawner)?.alive.delete(id);
  }

  private kill(e: Enemy, byPlayer: boolean, overkill = 0, cause?: DeathCause, harmPlayer = true) {
    // Weapon-driven death style: Cube Collapse by default, or the killing weapon's derez burst around the hull.
    const style = deathStyleForCause(cause);
    const center = this.bodyCenter(e);
    this.deathFx?.spawn({
      position: center, radius: radiusOf(e.kind) * (flies(e.kind) ? 1.9 : 1),
      color: isOrganic(e.kind) ? ORGANIC_FLESH_COLOR : tuningOf(e.kind).color,
      style, velocity: e.vel,
    });
    if (e.kind === 'crawler') {
      // Suicide crawlers always explode where they die, even when shot down (purple blood in the blast too).
      this.crawlerBlast(e, false, harmPlayer);
    } else if (e.kind === 'seahorse') {
      // An overkill hit (a rocket, etc.) bursts it with the same biological flash as a crawler; a plain kill just
      // pops and lets the corpse crash. Either way an overkill blast rains blood and guts.
      const overkillBlast = overkill >= overkillFor(this.profile(e.kind).hp);
      if (overkillBlast) this.combat.particles?.spawn('crawler-blast', { position: e.pos, scale: 1.25 });
      else this.combat.vfx.burst(e.pos, 1.6, ORGANIC_FLESH_COLOR, 0.25);
      this.combat.sfx.playCreatureDown(center);
      this.combat.blood.death(center, overkillBlast ? 1.3 : 1.0, { rain: overkillBlast });
    }
    // Mechanical enemies get no death burst here: the Packet Burst explosion plays when their body actually
    // breaks apart (the immediate overkill shatter, or the corpse/crash bursting after it lands).
    this.breakUp(e, overkill, style);
    if (byPlayer) {
      this.stats.killed++;
      const canDropAmmo = this.combat.hasFiniteAmmoWeapon; // before the armory everything only uses the infinite-ammo gun
      let dropped = false;
      if (e.drop) {
        // Authored specific drop: guaranteed, in addition to the regular role/quality roll below.
        const ammoItem = e.drop === 'ammo' || e.drop === 'weapon';
        if (!ammoItem || canDropAmmo) {
          this.combat.spawnDrop(e.pos.clone(), e.drop, e.dropWeapon);
          dropped = true;
        }
      }
      const d = enemyDropTuning;
      if (this.rng() < d.megaChance) {
        // Ultra-rare surprise: mega health or mega armor (heavy armor), weighted by the health/armor role split.
        const megaHealth = this.rng() < d.roles.health / (d.roles.health + d.roles.armor);
        this.combat.spawnDrop(e.pos.clone(), megaHealth ? 'megaHealth' : 'heavyArmor');
        dropped = true;
      } else {
        const roleRoll = this.rng();
        const rare = this.rng() < d.rareChance;
        if (roleRoll < d.roles.health) {
          this.combat.spawnDrop(e.pos.clone(), rare ? 'health' : 'healthSmall');
          dropped = true;
        } else if (roleRoll < d.roles.health + d.roles.armor) {
          this.combat.spawnDrop(e.pos.clone(), rare ? 'armor' : 'armorShard');
          dropped = true;
        } else if (canDropAmmo) {
          // No reroll to health/armor when ammo is unusable: that would inflate early-game sustain.
          this.combat.spawnDrop(e.pos.clone(), 'ammo', undefined, 20, rare ? d.ammoFraction.rare : d.ammoFraction.common);
          dropped = true;
        }
      }
      if (dropped) this.stats.drops++;
    }
    this.remove(e.id);
  }

  // ---------------------------------------------------------------------------------------------
  // Death: pieces (fracture/fracture.ts)

  private fractureKey(kind: EnemyKind, pieces: number, variant: number) {
    return `enemy:${kind}:${pieces}:${variant}:${this.modelReady.has(kind) ? 'model' : 'placeholder'}`;
  }

  /** Fracture a kind's model (or placeholder) in the background, ready for its deaths. */
  private prefractureKind(kind: EnemyKind) {
    const t = this.templates.get(kind);
    const geometry = t ? mergedRestGeometry(t.scene) : this.meshes[kind].geometry;
    const jobs: Promise<unknown>[] = [];
    for (const pieces of new Set([fractureTuning.overkillPieces, fractureTuning.corpsePieces]))
      for (let v = 0; v < fractureTuning.variants; v++)
        jobs.push(prefractureReady(this.fractureKey(kind, pieces, v), geometry, { count: pieces, seed: 1 + v * 7919 + pieces * 31 }));
    if (t) geometry.dispose(); // (copied for the worker)
    if (!MODELS[kind].url) return; // placeholders: plain basic materials, nothing to warm
    // Compile what a death draws (its material on a plain mesh: a piece with cut faces, a flier's corpse) in the background
    void jobs[0].then(async (set) => {
      const material = this.deathMaterial(kind);
      const probe = new THREE.Group();
      const pieces = set as FractureSet;
      if (pieces[0]) probe.add(new THREE.Mesh(pieces[0].geometry, [material, sharedFractureCore()]));
      if (!t) probe.add(new THREE.Mesh(this.meshes[kind].geometry, material));
      await warmModel(probe); // nothing disposed: shared geometry and materials
    }, () => {});
  }

  /**
   * Material for death visuals (fracture pieces and the corpse mesh). Rigged models keep their skinned material;
   * baked instanced Sentinel fliers swap their instance-attribute `aEmissive` material for a plain object-tint one,
   * since fracture piece geometries and single-mesh corpses don't carry that attribute.
   */
  private deathMaterial(kind: EnemyKind): THREE.Material {
    if (this.templates.has(kind)) return (this.skins.get(kind)?.material ?? this.templateMaterial(kind)) as THREE.Material;
    const shared = this.meshes[kind].material as THREE.Material;
    if (!supportsEnemySkin(kind)) return shared;
    const raw = this.sourceMaterials.get(kind);
    if (!raw) return shared; // placeholder before the model loads
    let material = this.deathMaterials.get(kind);
    if (!material) {
      material = pbrCharacterMaterial(raw.src, raw.emissive, 'object', SENTINEL_EYE_COLORS.patrol);
      this.deathMaterials.set(kind, material);
    }
    return material;
  }

  /** The material a rigged kind's template meshes share. */
  private templateMaterial(kind: EnemyKind) {
    let material: THREE.Material | undefined;
    this.templates.get(kind)?.scene.traverse((o) => {
      if (!material && (o as THREE.Mesh).isMesh && !isCharacterOutline(o)) material = (o as THREE.Mesh).material as THREE.Material;
    });
    return material!;
  }

  private fractureSet(kind: EnemyKind, pieces: number) {
    const first = Math.floor(this.rng() * fractureTuning.variants);
    for (let i = 0; i < fractureTuning.variants; i++) {
      const set = readySet(this.fractureKey(kind, pieces, (first + i) % fractureTuning.variants));
      if (set) return set;
    }
    return null;
  }

  /** Fracture look per death style: cut-face colour and how the pieces burn/fizzle away (scaled to the style). */
  private deathLook(style: DeathStyleId, fallbackCore: number) {
    const t = fractureTuning;
    switch (style) {
      case 'bit-burn':
        // Rocket kills: pieces glow orange from the cut faces, live briefly and shrink hard as they burn up.
        return { core: 0xff7a1f, life: 1.05, fizzle: 0.9, shrink: 0.92, speed: t.blastSpeed * 0.85, burstSpeed: t.burstSpeed * 0.9 };
      case 'stack-overflow':
        // Railgun kills: lime fizzle like the Kill Process beam breaking apart.
        return { core: 0x33ff99, life: 1.15, fizzle: 0.85, shrink: 0.7, speed: t.blastSpeed, burstSpeed: t.burstSpeed };
      case 'signal-static':
        // Memory Leak kills: magenta static, pieces flicker away quickly.
        return { core: 0xff3ec8, life: 1.1, fizzle: 0.55, shrink: 0.65, speed: t.blastSpeed, burstSpeed: t.burstSpeed };
      case 'memory-shard':
        // Buffer Overflow: icy cut faces, slightly longer-lived shards.
        return { core: 0x8fe8ff, life: 1.3, fizzle: 0.7, shrink: 0.55, speed: t.blastSpeed, burstSpeed: t.burstSpeed };
      default:
        return { core: fallbackCore, life: undefined, fizzle: undefined, shrink: undefined, speed: t.blastSpeed, burstSpeed: t.burstSpeed };
    }
  }

  /**
   * A killing hit `overkill` hp past 0: at least overkillFor(max hp) blows it apart at once; otherwise its
   * body drops (a corpse, fracture.ts) and bursts a couple of seconds later. Called before remove(): a corpse
   * takes over a rigged enemy's model.
   */
  /** Mechanical break-up: reuse the Packet Burst blast visual and its impact sound at the shatter point. */
  private mechanicalExplosion(point: THREE.Vector3) {
    this.combat.packetBurstExplosion(point, MECHANICAL_EXPLOSION_RADIUS);
    this.combat.sfx.playProjectile('packet', 'Impact', point);
  }

  private breakUp(e: Enemy, overkill: number, style: DeathStyleId = 'cube-collapse') {
    const fx = this.fracture;
    if (!fx) return;
    const kind = e.kind;
    const mechanical = isMechanical(kind);
    const organic = isOrganic(kind);
    const color = tuningOf(kind).color;
    const look = this.deathLook(style, color);
    // Organic enemies bleed fleshy purple from every cut seam, whatever weapon cracked them open.
    if (organic) look.core = ORGANIC_FLESH_COLOR;
    const rig = this.rigs.get(e.id);
    // Pieces keep the enemy's own skin (a per-enemy override included), so a destroyed enemy doesn't swap color.
    const shared = rig
      ? (this.skins.get(kind)?.material ?? this.templateMaterial(kind))
      : this.deathMaterial(kind);
    const override = rig?.overrideMaterial;
    const material = override ?? shared;
    let overrideDisposed = false;
    const releaseOverride = () => {
      if (overrideDisposed) return;
      overrideDisposed = true;
      override?.dispose();
    };
    if (override && rig) rig.overrideMaterial = undefined; // debris owns it until the last piece is gone
    // `space`: an object whose local space is the fracture set's source space
    let space: THREE.Object3D;
    let visual: THREE.Object3D;
    if (rig) {
      for (const m of rig.meshes) m.userData.flash = 0;
      visual = rig.root;
      space = rig.holder.children[0];
    } else {
      const mesh = new THREE.Mesh(this.meshes[kind].geometry, material);
      const slot = this.slotOf.get(e.id);
      if (slot !== undefined) this.meshes[kind].getMatrixAt(slot, mesh.matrix);
      else mesh.matrix.compose(e.pos, new THREE.Quaternion().setFromEuler(new THREE.Euler(0, e.yaw + DRONE_MODEL_YAW, 0)), new THREE.Vector3(1, 1, 1));
      mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      visual = space = mesh;
    }
    visual.updateMatrixWorld(true);
    const away = e.pos.clone().sub(this.player.position).setY(0);
    const origin = e.pos.clone().addScaledVector(away.lengthSq() > 1e-6 ? away.normalize() : away, -0.8);
    const onPieceLand = organic
      ? (at: THREE.Vector3) => this.combat.sfx.playOrganicFall(at)
      : (at: THREE.Vector3) => this.combat.sfx.playMechanicalFall(at);
    const overkillNeeded = mechanical ? MECHANICAL_OVERKILL : overkillFor(this.profile(kind).hp);
    if (overkill >= overkillNeeded) {
      const set = this.fractureSet(kind, fractureTuning.overkillPieces);
      this.combat.sfx.playEnemyDebris(origin);
      if (mechanical) this.mechanicalExplosion(this.bodyCenter(e));
      if (set) {
        fx.shatter(set, space.matrixWorld, material, look.core, {
          origin, speed: look.speed, velocity: e.vel.clone().multiplyScalar(0.5),
          life: look.life, fizzle: look.fizzle, shrink: look.shrink,
          onPieceLand,
          onGone: override ? releaseOverride : undefined,
        });
      } else releaseOverride();
      return; // remove() takes the rig away as usual
    }
    if (rig) this.rigs.delete(e.id); // the corpse owns it now
    const box = new THREE.Box3().setFromObject(visual);
    const center = box.getCenter(new THREE.Vector3());
    const half = box.getSize(new THREE.Vector3()).multiply(new THREE.Vector3(0.4, 0.5, 0.4));
    // Tall bodies (walkers) topple away from the player instead of dying on their feet
    const tall = half.y > Math.max(half.x, half.z) * 0.8;
    const fall = away.lengthSq() > 1e-6 ? away.clone().normalize() : new THREE.Vector3(0, 0, -1);
    const spin = tall ? new THREE.Vector3(fall.z, 0, -fall.x).multiplyScalar(3) : undefined;
    // Flyers go down like a shot-down plane, heading where they were going (or facing)
    const crash = flies(kind)
      ? (Math.hypot(e.vel.x, e.vel.z) > 1 ? e.vel.clone().setY(0) : new THREE.Vector3(-Math.sin(e.yaw), 0, -Math.cos(e.yaw)))
      : undefined;
    let debrisAdopted = false;
    // Mechanical bodies short-circuit as they fall: a few sparks and an occasional electrical arc over the hull.
    let deathSparks: ParticleEffect | null = null;
    const sparkScale = Math.min(1.5, Math.max(0.85, (radiusOf(kind) * (this.profile(kind).scale ?? 1)) / 0.6));
    if (mechanical && this.combat.particles) {
      deathSparks = this.combat.particles.spawn(MECHANICAL_DEATH_FX, {
        position: center, rotation: new THREE.Quaternion(), scale: sparkScale, autoRelease: false,
      });
    }
    fx.corpse({
      visual, center, half, quat: new THREE.Quaternion(), spin, crash,
      velocity: e.vel.clone().multiplyScalar(0.6).add(new THREE.Vector3(0, 1.5, 0)),
      onRender: deathSparks ? (holder) => deathSparks!.setTransform(holder.position, holder.quaternion, sparkScale) : undefined,
      burst: () => {
        const set = this.fractureSet(kind, fractureTuning.corpsePieces);
        const at = new THREE.Vector3().setFromMatrixPosition(space.matrixWorld);
        if (mechanical) this.mechanicalExplosion(at);
        else {
          this.combat.vfx.burst(at, flies(kind) ? 1.4 : 1, color, 0.2);
          if (kind !== 'crawler' && kind !== 'seahorse') this.combat.sfx.play('explode', at);
        }
        this.combat.sfx.playEnemyDebris(at);
        if (set) {
          debrisAdopted = true;
          fx.shatter(set, space.matrixWorld, material, look.core, {
            origin: at.clone().setY(at.y - 0.5), speed: look.burstSpeed, life: look.life, fizzle: look.fizzle, shrink: look.shrink,
            onPieceLand,
            onGone: override ? releaseOverride : undefined,
          });
        } else releaseOverride();
      },
      dispose: () => {
        deathSparks?.release();
        deathSparks = null;
        if (!rig) return;
        rig.mixer.stopAllAction();
        if (!debrisAdopted) releaseOverride();
      },
    });
  }

  private updateSpawners() {
    const feet = this.player.position;
    const seen = new Set<string>();
    for (const { key, def } of this.world.entitiesOf('enemySpawn')) {
      if (def.type !== 'enemySpawn' || def.encounter) continue; // wave spawners are driven by WaveSystem
      seen.add(key);
      let st = this.spawners.get(key);
      if (!st) {
        st = { active: false, alive: new Set(), readyAt: 0, cleared: false };
        this.spawners.set(key, st);
      }
      if (st.active) {
        if (st.alive.size === 0) {
          st.active = false;
          st.readyAt = def.respawn > 0 ? this.time + def.respawn : Infinity;
          if (def.respawn <= 0) st.cleared = true;
        }
        continue;
      }
      if (this.time < st.readyAt) continue;
      const d = Math.hypot(feet.x - def.position[0], feet.y - def.position[1], feet.z - def.position[2]);
      if (d > def.activation) continue;
      const ids = this.spawn(def.enemy, new THREE.Vector3(...def.position), def.count, def.radius, key, { aware: false, aggro: def.aggro, patrol: this.resolvePatrol(key, def), drop: def.drop, dropWeapon: def.dropWeapon });
      st.active = true;
      st.cleared = false;
      for (const id of ids) st.alive.add(id);
    }
    // Spawner gone (its zone streamed out, or deleted): remove its living enemies. A wave that was
    // still in progress starts over when the spawner comes back; a cleared one stays cleared.
    for (const [key, st] of this.spawners) {
      if (st.managed || seen.has(key)) continue; // WaveSystem owns its groups' cleanup
      if (st.alive.size) {
        for (const id of [...st.alive]) this.remove(id);
        st.active = false;
        st.readyAt = 0;
        st.cleared = false;
      } else if (st.cleared) {
        // The zone was hidden/unloaded: if it comes back without the `when` flag, the wave must run again.
        st.cleared = false;
      }
    }
  }

  /** All `enemySpawn` waves currently existing in `zoneId` have been defeated (true if there are none). */
  clearedInZone(zoneId: string): boolean {
    const prefix = `${zoneId}/`;
    for (const { key, def } of this.world.entitiesOf('enemySpawn')) {
      if (def.type !== 'enemySpawn' || def.encounter || !key.startsWith(prefix)) continue;
      if (!this.spawners.get(key)?.cleared) return false;
    }
    return true;
  }

  /** Use the same waypoint, volume and wait rules for a patrolling boss. */
  bossPatrol(key: string, patrol: string, pos: THREE.Vector3, flat: boolean) {
    const state = { pos, home: pos.clone(), offset: new THREE.Vector3(), patrol: this.resolvePatrol(key, { patrol }),
      wait: 0, goal: null, goalT: 0, pi: -1, pdir: 1 as const };
    return (dt: number, speed: number) => this.patrolGoal(state, speed, dt, 0.3, flat);
  }

  /** A spawner's `patrol` (waypoint chain or patrol volume in its zone), resolved to world points. */
  private resolvePatrol(spawnerKey: string, def: Pick<SpawnDef, 'patrol'>): Patrol | null {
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

  /** The player has been noticed: this enemy and the rest of its wave engage. Friendly Sentinels are never alerted. */
  private alert(e: Enemy) {
    if (e.friendly) return;
    if (!e.aware && !e.frozen) this.combat.sfx.playEnemyAlert(e.pos);
    const wake = (o: Enemy) => {
      if (o.friendly || o.aware || o.frozen) return false;
      // Spiders fire as soon as they are in range; flyers get a short, staggered first shot; walkers answer quickly.
      if (flies(o.kind)) o.fireT = this.flyerEngageDelay(o.id, o.pos, o.spawner);
      else if (o.kind === 'spider') o.fireT = 0;
      else if (o.kind === 'walker') o.fireT = 0.45 + this.rng() * 0.45;
      else o.fireT = Math.max(o.fireT, 0.6 + this.rng()); // a beat before the first shot
      o.aware = true;
      o.anchor.copy(o.pos);
      o.goal = null;
      return true;
    };
    let alerted = wake(e);
    if (e.spawner) for (const o of this.enemies.values()) if (o.spawner === e.spawner && wake(o)) alerted = true;
    if (alerted) this.onAggro?.();
  }

  /** Short first-shot delay for a flyer, offset for nearby or same-group flyers already aware. */
  private flyerEngageDelay(selfId: string | undefined, pos: THREE.Vector3, spawner: string | null) {
    const F = flyerAttackTuning;
    let nearby = 0;
    for (const o of this.enemies.values()) {
      if (o.id === selfId || !flies(o.kind) || o.frozen || !o.aware) continue;
      if ((spawner !== null && o.spawner === spawner) || o.pos.distanceToSquared(pos) <= F.nearbyRadius ** 2) nearby++;
    }
    return this.between(F.engageDelay) + (nearby % F.staggerSlots) * F.staggerGap;
  }

  /** A nearby flyer already charging/firing its burst holds this one back so their shots stay staggered. */
  private flyerCanAttack(e: Enemy) {
    const r2 = flyerAttackTuning.nearbyRadius ** 2;
    for (const o of this.enemies.values()) {
      if (o === e || !flies(o.kind) || o.frozen || !o.aware) continue;
      if ((o.charging >= 0 || o.shots > 0) && o.pos.distanceToSquared(e.pos) <= r2) return false;
    }
    return true;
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
  private patrolGoal(e: Pick<Enemy, 'pos' | 'home' | 'offset' | 'patrol' | 'wait' | 'goal' | 'goalT' | 'pi' | 'pdir'>, speed: number, dt: number, reach: number, flat: boolean) {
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
    e.yaw += d * Math.min(1, (flies(e.kind) ? droneTune(e.kind).turnRate : enemyTuning.drone.turnRate) * dt);
  }

  // ---------------------------------------------------------------------------------------------
  // Wall-crawling spiders (`wall: true`, `up` = outward surface normal)

  /** Two unit tangent axes of the plane with normal `up` (t1 horizontal for vertical walls, t2 vertical). */
  private wallTangents(up: THREE.Vector3) {
    const ref = Math.abs(up.y) > 0.9 ? new THREE.Vector3(0, 0, -1) : WORLD_UP;
    const t1 = new THREE.Vector3().crossVectors(up, ref);
    if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0);
    t1.normalize();
    const t2 = new THREE.Vector3().crossVectors(up, t1).normalize();
    return { t1, t2 };
  }

  /** Wall spider initial facing: project the entity yaw onto the wall plane (fallback: a tangent). */
  private initWallFace(e: Enemy, yaw: number) {
    const f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    f.addScaledVector(e.up, -f.dot(e.up));
    if (f.lengthSq() < 1e-4) f.copy(this.wallTangents(e.up).t1);
    e.face.copy(f.normalize());
  }

  /** Full world orientation: wall spiders align local +Y with their wall normal and -Z with `face`; others yaw. */
  private orient(e: Enemy, out = new THREE.Quaternion()) {
    if (!e.wall) return out.setFromAxisAngle(WORLD_UP, e.yaw);
    const up = e.up;
    const fwd = _wv1.copy(e.face).addScaledVector(up, -e.face.dot(up));
    if (fwd.lengthSq() < 1e-8) {
      const ref = Math.abs(up.y) > 0.9 ? _wv2.set(0, 0, -1) : _wv2.copy(WORLD_UP);
      fwd.crossVectors(up, ref);
      if (fwd.lengthSq() < 1e-8) fwd.set(1, 0, 0);
    }
    fwd.normalize();
    const z = _wv3.copy(fwd).negate();
    const x = _wv2.crossVectors(up, z).normalize();
    _wm.makeBasis(x, up, z);
    return out.setFromRotationMatrix(_wm);
  }

  /** Sync the kinematic body to the enemy's position and full facing (hitboxes rotate with it). */
  private placeBody(e: Enemy) {
    this.orient(e, _bodyQuat);
    this.physics.setTransform(e.body, e.pos, { x: _bodyQuat.x, y: _bodyQuat.y, z: _bodyQuat.z, w: _bodyQuat.w });
  }

  /** Turn a wall spider's facing toward `dir`, staying in its wall plane (shortest way around `up`). */
  private turnWallToward(e: Enemy, dir: THREE.Vector3, dt: number) {
    const d = dir.clone().addScaledVector(e.up, -dir.dot(e.up));
    if (d.lengthSq() < 1e-8) return;
    d.normalize();
    const cur = e.face.clone().addScaledVector(e.up, -e.face.dot(e.up));
    if (cur.lengthSq() < 1e-8) cur.copy(this.wallTangents(e.up).t1);
    cur.normalize();
    const cross = new THREE.Vector3().crossVectors(cur, d);
    const angle = Math.atan2(cross.dot(e.up), cur.dot(d));
    const step = enemyTuning.drone.turnRate * dt;
    e.face.copy(cur.applyAxisAngle(e.up, THREE.MathUtils.clamp(angle, -step, step))).normalize();
  }

  /** Unaware wall spider milling: pick goals around its home ON the wall plane (not off into the air). */
  private wallPatrolGoal(e: Enemy, dt: number): THREE.Vector3 | null {
    if (e.wait > 0) {
      e.wait -= dt;
      return null;
    }
    if (e.goal) {
      e.goalT -= dt;
      if (e.goal.distanceTo(e.pos) > 1 && e.goalT > 0) return e.goal;
      e.wait = this.between([2, 5]);
      e.goal = null;
      return null;
    }
    const { t1, t2 } = this.wallTangents(e.up);
    const a = this.rng() * Math.PI * 2;
    const r = 1 + this.rng() * 2.5;
    e.goal = e.home.clone().addScaledVector(t1, Math.cos(a) * r).addScaledVector(t2, Math.sin(a) * r);
    e.goalT = 4 + this.rng() * 4;
    return e.goal;
  }

  /**
   * Move a wall spider along its current surface. `desired` is a world-space velocity wish (projected onto the
   * surface tangent plane). A body-radius ray ahead catches walls/floors around corners before the spider sinks into
   * them; a ray back into the surface seats it; when the surface ends at an edge it searches for the adjacent face
   * (around convex corners / onto roofs/floors), and an aware spider with nothing to step onto walks off the wall and
   * drops into normal ground movement so it can reach the player.
   */
  private wallCrawl(e: Enemy, desired: THREE.Vector3, dt: number) {
    const t = groundTune(e.kind);
    const up = e.up;
    const rad = radiusOf(e.kind);
    desired.addScaledVector(up, -desired.dot(up));
    e.vel.addScaledVector(up, -e.vel.dot(up));
    const dv = desired.sub(e.vel);
    const maxStep = t.accel * dt;
    if (dv.length() > maxStep) dv.setLength(maxStep);
    e.vel.add(dv).addScaledVector(up, -e.vel.dot(up));
    e.grounded = true;
    const step = e.vel.clone().multiplyScalar(dt);
    const stepLen = step.length();
    if (stepLen < 1e-6) return;
    const dir = step.clone().divideScalar(stepLen);

    // Body-radius probe ahead: catch floor/wall/adjacent-face corners at contact distance and crawl over onto them.
    const ahead = this.physics.raycast(e.pos, dir.clone().multiplyScalar(rad + stepLen + 0.02), NO_ENEMIES);
    if (ahead) {
      const normal = new THREE.Vector3(ahead.normal.x, ahead.normal.y, ahead.normal.z).normalize();
      if (normal.dot(up) < 0.75) {
        if (this.time < e.wallCornerFreeAt) {
          e.vel.set(0, 0, 0); // corner-crossing cooldown: wait at the corner instead of flipping back over it
          return;
        }
        const point = new THREE.Vector3(ahead.point.x, ahead.point.y, ahead.point.z);
        this.transitionWallSurface(e, normal, point.addScaledVector(normal, rad));
        return;
      }
    }

    const next = e.pos.clone().add(step);
    const origin = next.clone().addScaledVector(up, 0.6);
    const hit = this.physics.raycast(origin, up.clone().multiplyScalar(-(rad + 1.8)), NO_ENEMIES);
    const normal = hit ? new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize() : null;
    if (hit && normal && normal.dot(up) > 0.75) {
      const point = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
      e.pos.copy(point).addScaledVector(normal, rad);
      return;
    }
    // No same-plane surface behind the next spot (edge/corner): try crawling around onto an adjacent face.
    const edge = this.findEdgeSurface(e, next);
    if (edge) {
      if (this.time < e.wallCornerFreeAt) {
        e.vel.set(0, 0, 0); // corner-crossing cooldown: hold position at the edge
        return;
      }
      this.transitionWallSurface(e, edge.normal, edge.point.clone().addScaledVector(edge.normal, rad));
      return;
    }
    if (e.aware) {
      // Walk off the edge: from here normal ground AI (gravity, ground following) takes over and drops to the player.
      e.pos.copy(next);
      this.leaveWall(e);
      return;
    }
    // Unaware: stay put and pick another patrol spot soon.
    e.vel.set(0, 0, 0);
    e.goal = null;
    e.wait = Math.max(e.wait, 0.4);
  }

  /** Seconds after crossing onto a new surface before a wall spider may cross a corner/edge again. */
  private static readonly WALL_CORNER_COOLDOWN = 2;

  /** Rotate the spider's surface frame onto a new face and seat it there; floors/roofs switch to ground movement. */
  private transitionWallSurface(e: Enemy, normal: THREE.Vector3, seat: THREE.Vector3) {
    const oldUp = e.up.clone();
    const n = normal.clone().normalize();
    if (n.dot(oldUp) < 0.75) {
      const q = new THREE.Quaternion().setFromUnitVectors(oldUp, n);
      e.face.applyQuaternion(q);
      e.vel.applyQuaternion(q);
      e.wallCornerFreeAt = this.time + EnemySystem.WALL_CORNER_COOLDOWN;
    }
    e.up.copy(n);
    e.face.addScaledVector(e.up, -e.face.dot(e.up));
    if (e.face.lengthSq() < 1e-6) e.face.copy(this.wallTangents(e.up).t1);
    e.face.normalize();
    e.vel.addScaledVector(e.up, -e.vel.dot(e.up));
    e.pos.copy(seat);
    if (!e.aware) e.home.copy(e.pos);
    // Floor / roof: continue as a normal ground spider with the same position and facing.
    if (n.y > 0.7) {
      e.wall = false;
      if (Math.hypot(e.face.x, e.face.z) > 1e-4) e.yaw = Math.atan2(-e.face.x, -e.face.z);
      e.up.set(0, 1, 0);
      e.vel.y = 0;
      e.grounded = true;
    }
  }

  /** Leave a wall for good: keep position and facing horizontal, let ground AI and gravity do the rest. */
  private leaveWall(e: Enemy) {
    e.wall = false;
    if (Math.hypot(e.face.x, e.face.z) > 1e-4) e.yaw = Math.atan2(-e.face.x, -e.face.z);
    e.up.set(0, 1, 0);
    e.vel.y = 0;
    e.grounded = false;
    if (!e.aware) e.home.copy(e.pos);
  }

  /**
   * Probe around an edge (current spot, and just past the edge toward the surface interior) in the surface tangent
   * and world directions for an adjacent face to crawl onto: a perpendicular wall around a convex building corner,
   * or a roof/floor. Returns the closest seat.
   */
  private findEdgeSurface(e: Enemy, next: THREE.Vector3): { normal: THREE.Vector3; point: THREE.Vector3 } | null {
    const up = e.up;
    const rad = radiusOf(e.kind);
    const dir = e.vel.lengthSq() > 1e-8 ? e.vel.clone().normalize() : e.face.clone();
    dir.addScaledVector(up, -dir.dot(up));
    if (dir.lengthSq() < 1e-8) dir.copy(e.face);
    if (dir.lengthSq() < 1e-8) return null;
    dir.normalize();
    const side = new THREE.Vector3().crossVectors(up, dir);
    if (side.lengthSq() < 1e-8) return null;
    side.normalize();
    const probe = next.clone().addScaledVector(up, -(rad + 0.05));
    const dirs = [
      dir, dir.clone().negate(),
      side, side.clone().negate(),
      up.clone(), up.clone().negate(),
      WORLD_UP, WORLD_UP.clone().negate(),
    ];
    const len = rad * 3 + 0.6;
    const maxSeat = rad * 2.4;
    let best: { normal: THREE.Vector3; point: THREE.Vector3; dist2: number } | null = null;
    for (const origin of [next, probe]) {
      for (const d of dirs) {
        const hit = this.physics.raycast(origin, d.clone().multiplyScalar(len), NO_ENEMIES);
        if (!hit || hit.fraction <= 1e-4) continue;
        const n = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z);
        if (n.lengthSq() < 1e-6) continue;
        n.normalize();
        if (n.dot(up) > 0.75) continue; // same surface
        if (n.dot(d) > 0.05) continue; // back face / ray leaving the solid
        const p = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
        const seat = p.clone().addScaledVector(n, rad);
        const dist2 = seat.distanceToSquared(next);
        if (dist2 > maxSeat * maxSeat) continue;
        if (!best || dist2 < best.dist2) best = { normal: n, point: p, dist2 };
      }
    }
    return best ? { normal: best.normal, point: best.point } : null;
  }

  // ---------------------------------------------------------------------------------------------
  // Tick

  /** Flying Glitch Drones and crimson feed their hover loops to the audio system. */
  private syncHoverSounds() {
    const list: { id: string; kind: 'drone' | 'crimson'; at: THREE.Vector3 }[] = [];
    for (const e of this.enemies.values()) {
      if (e.kind === 'drone' || e.kind === 'crimson') list.push({ id: e.id, kind: e.kind, at: e.pos });
    }
    this.combat.sfx.setHoverSources(list);
  }

  tick(dt: number) {
    this.time += dt;
    this.shardImpactT = Math.max(0, this.shardImpactT - dt);
    this.updateSpawners();
    this.syncPlaced(false);
    const playerCenter = new THREE.Vector3(this.player.position.x, this.player.position.y + 0.9, this.player.position.z);
    for (const e of [...this.enemies.values()]) {
      const before = e.pos.clone();
      if (e.script) this.scriptedFlight(e, playerCenter, dt);
      else if (e.frozen) e.vel.set(0, 0, 0);
      else if (flies(e.kind)) this.drone(e, playerCenter, dt);
      else this.crawler(e, playerCenter, dt);
      if (!this.enemies.has(e.id)) continue;
      const outY = Math.min(-60, e.home.y - 60);
      if (e.pos.y < outY) {
        this.remove(e.id); // fell out of the world (relative to where it spawned; zones can sit far below y=0)
        continue;
      }
      // Walked or flew through a portal: carried to the far side, turned with it
      const crossing = this.portals?.cross(before, e.pos);
      if (crossing) {
        e.pos.applyMatrix4(crossing.link.xf);
        e.vel.applyQuaternion(crossing.link.turn);
        if (e.wall) {
          e.up.applyQuaternion(crossing.link.turn).normalize();
          e.face.applyQuaternion(crossing.link.turn).addScaledVector(e.up, -e.face.dot(e.up)).normalize();
        } else e.yaw += yawOf(crossing.link.turn);
      }
      if (!flies(e.kind) && !e.frozen && (e.wall ? e.vel.lengthSq() : e.vel.x * e.vel.x + e.vel.z * e.vel.z) > 0.09) {
        if (e.wall) this.turnWallToward(e, e.vel, dt);
        else this.turnToward(e, e.vel.x, e.vel.z, dt);
      }
      this.placeBody(e);
      e.flash = Math.max(0, e.flash - dt);
      e.corrupt = Math.max(0, e.corrupt - dt);
    }
    this.syncHoverSounds();
    this.stepBolts(dt);
  }

  private groundBelow(p: THREE.Vector3, depth: number) {
    const hit = this.physics.raycast(p, { x: 0, y: -depth, z: 0 }, NO_ENEMIES);
    return hit ? hit.point.y : null;
  }

  private crawler(e: Enemy, target: THREE.Vector3, dt: number) {
    const t = groundTune(e.kind);
    const to = target.clone().sub(e.pos);
    if (e.wall && !e.aware) {
      this.sense(e, target, dt);
      const goal = this.wallPatrolGoal(e, dt);
      const desired = new THREE.Vector3();
      if (goal) {
        desired.subVectors(goal, e.pos);
        desired.addScaledVector(e.up, -desired.dot(e.up));
        if (desired.lengthSq() > 1e-6) desired.setLength(patrolSpeedOf(e.kind));
      }
      this.wallCrawl(e, desired, dt);
      return;
    }
    if (!e.aware) {
      this.sense(e, target, dt);
      const goal = this.patrolGoal(e, patrolSpeedOf(e.kind), dt, 1, true);
      const desired = goal ? new THREE.Vector3(goal.x - e.pos.x, 0, goal.z - e.pos.z).setLength(patrolSpeedOf(e.kind)) : new THREE.Vector3();
      this.crawlerMove(e, desired, dt);
      return;
    }
    const gun = gunOf(e.kind);
    if (gun) {
      this.gunner(e, gun, target, dt);
      return;
    }
    if (e.crawlerPhase) {
      this.crawlerAttack(e, dt);
      return;
    }
    if (to.length() < t.explodeRange) {
      // Stop, lock the player's current location, shimmy for a beat, then dive at the locked point.
      e.crawlerPhase = 'windup';
      e.attackT = t.windup;
      e.diveTarget = target.clone();
      e.vel.set(0, 0, 0);
      const flat = Math.hypot(to.x, to.z);
      if (flat > 1e-4) e.yaw = Math.atan2(-to.x, -to.z);
      e.stopFuseSound = this.combat.sfx.playCrawlerWarning(e.pos);
      return;
    }

    // Seek the player on the ground plane
    this.crawlerMove(e, new THREE.Vector3(to.x, 0, to.z).normalize().multiplyScalar(speedOf(e.kind)), dt);
  }

  /** Crawler attack: shimmy wind-up (target locked at its start), then a ballistic dive that bursts on any impact. */
  private crawlerAttack(e: Enemy, dt: number) {
    const t = enemyTuning.crawler;
    if (e.crawlerPhase === 'windup') {
      e.attackT -= dt;
      e.vel.set(0, 0, 0);
      if (e.attackT > 0) return;
      const target = e.diveTarget ?? new THREE.Vector3(this.player.position.x, this.player.position.y + 0.9, this.player.position.z);
      const flight = Math.max(0.05, t.diveTime);
      const dx = target.x - e.pos.x, dy = target.y - e.pos.y, dz = target.z - e.pos.z;
      const g = t.diveGravity;
      // Launch velocity to pass through the locked target after `flight` seconds under gravity.
      e.vel.set(dx / flight, dy / flight + 0.5 * g * flight, dz / flight);
      e.crawlerPhase = 'dive';
      e.attackT = 0;
      e.grounded = false;
      const flat = Math.hypot(dx, dz);
      if (flat > 1e-4) e.yaw = Math.atan2(-dx, -dz);
      return;
    }
    const prev = e.pos.clone();
    e.attackT += dt;
    e.vel.y -= t.diveGravity * dt;
    const next = prev.clone().addScaledVector(e.vel, dt);
    const step = next.clone().sub(prev);
    // Hit level geometry (floor, wall, ceiling/prop) anywhere along this tick's dive step.
    const levelHit = this.physics.raycast(prev, step, NO_ENEMIES);
    let impact: THREE.Vector3 | null = levelHit ? new THREE.Vector3(levelHit.point.x, levelHit.point.y, levelHit.point.z) : null;
    // Hit the player's upright cylinder anywhere along the step; take whichever impact comes first.
    const p = this.player.position, cap = this.player.capsule;
    const onCrawler = new THREE.Vector3(), onPlayer = new THREE.Vector3();
    closestSegmentSegment(prev, next, new THREE.Vector3(p.x, p.y, p.z), new THREE.Vector3(p.x, p.y + cap.c2.y + cap.radius, p.z), onCrawler, onPlayer);
    if (playerCylinderDistance(onCrawler, p, cap) <= radiusOf(e.kind) + 0.08) {
      if (!impact || prev.distanceToSquared(onCrawler) < prev.distanceToSquared(impact)) impact = onCrawler.clone();
    }
    if (impact) {
      e.pos.copy(impact);
      this.explode(e);
      return;
    }
    e.pos.copy(next);
    if (e.attackT > t.diveMaxTime) this.explode(e);
  }

  /**
   * An aware ground sentinel: it can open fire from anywhere within `attackRange` (so being shot from afar is
   * answered from where it stands), but prefers to fight within `preferRange`: it stops to telegraph/fire, then
   * moves in between shots while its cooldown runs.
   */
  private gunner(e: Enemy, gun: Gun, target: THREE.Vector3, dt: number) {
    const to = target.clone().sub(e.pos);
    const seen = this.canSee(e, target);
    e.blind = seen ? 0 : e.blind + dt;
    const hold = e.charging >= 0 || (seen && to.length() < gun.preferRange);
    if (e.wall) {
      const wish = new THREE.Vector3();
      if (!hold) {
        wish.copy(to).addScaledVector(e.up, -to.dot(e.up)); // crawl along the wall toward the player
        if (wish.lengthSq() > 1e-6) wish.setLength(speedOf(e.kind));
      }
      this.wallCrawl(e, wish, dt);
      if (hold) {
        const face = e.aim ? e.aim.clone().sub(e.pos) : to.clone();
        if (face.lengthSq() > 1e-8) this.turnWallToward(e, face, dt);
      }
    } else {
      this.crawlerMove(e, hold ? new THREE.Vector3() : new THREE.Vector3(to.x, 0, to.z).normalize().multiplyScalar(speedOf(e.kind)), dt);
      if (hold) {
        const face = e.aim ? e.aim.clone().sub(e.pos) : to;
        this.turnToward(e, face.x, face.z, dt);
      }
    }
    e.fireT -= dt;
    if (e.charging < 0) {
      if (e.fireT > 0 || !seen || to.length() > gun.attackRange) return;
      if (gun.turns && !this.hasTurn(e, target)) return;
      e.charging = gun.track + gun.charge;
      e.aim = null;
      if (e.kind === 'spider') this.combat.sfx.playSpiderTrack(e.pos);
      else this.combat.sfx.playMachineWarning(e.pos);
      return;
    }
    const before = e.charging;
    e.charging -= dt;
    if (gun.lock > 0 && !e.aim && e.charging <= gun.lock) e.aim = target.clone(); // where the laser was pointing
    if (gun.lock > 0 && before > gun.lock && e.charging <= gun.lock) this.combat.sfx.play('zap', e.pos);
    if (e.charging > 0) return;
    e.charging = -1;
    e.fireT = this.between(gun.cooldown ? [...gun.cooldown] : cooldownOf(e.kind));
    if (gun.weapon === 'killProcess') {
      this.fireRail(e, gun.damage, gun.color, target);
      this.turnFreeAt.set(e.kind, this.time + TURN_GAP);
    } else this.fireRocket(e, gun.damage, target);
    e.aim = null;
  }

  /** When each taking-turns kind may start its next shot. */
  private turnFreeAt = new Map<EnemyKind, number>();

  /** Nobody of its kind is mid-shot, and nobody ready to shoot has been waiting longer. */
  private hasTurn(e: Enemy, target: THREE.Vector3) {
    if (this.time < (this.turnFreeAt.get(e.kind) ?? 0)) return false;
    for (const o of this.enemies.values()) {
      if (o === e || o.kind !== e.kind || o.frozen || !o.aware) continue;
      if (o.charging >= 0) return false;
      if (o.fireT < e.fireT && o.blind === 0 && o.pos.distanceTo(target) < gunOf(o.kind)!.attackRange) return false;
    }
    return true;
  }

  private muzzleOf(e: Enemy, target: THREE.Vector3) {
    const r = radiusOf(e.kind);
    const eye = gunOf(e.kind)?.eye;
    let muzzle: THREE.Vector3;
    if (eye) {
      const size = authored[e.kind]?.scale ?? 1;
      muzzle = new THREE.Vector3(eye[0] * size, (eye[1] + r) * size - r, eye[2] * size).applyQuaternion(this.orient(e)).add(e.pos);
    } else {
      const flat = new THREE.Vector3(target.x - e.pos.x, 0, target.z - e.pos.z);
      if (flat.lengthSq() > 1e-6) flat.setLength(r);
      muzzle = e.pos.clone().add(flat);
      muzzle.y += r * 0.5;
    }
    // Against a wall: from the body instead, or the shot would start on the far side
    const out = muzzle.clone().sub(e.pos);
    return this.physics.raycast(e.pos, out, NO_ENEMIES) ? e.pos.clone() : muzzle;
  }

  /**
   * The player's railgun shot, fired at the player: instant, stopped by the level or by the player. Hits the player
   * at the first cylinder surface the ray reaches, knocks her back along the shot with the railgun's push and plays
   * the player hit indicator/blood spray.
   */
  private fireRail(e: Enemy, damage: number, color: number, target: THREE.Vector3) {
    const w = WEAPONS.killProcess as HitscanDef;
    const from = this.muzzleOf(e, target);
    const dir = (e.aim ?? target).clone().sub(from).normalize();
    const hit = this.physics.raycast(from, dir.clone().multiplyScalar(w.range), NO_ENEMIES);
    const levelDist = hit ? hit.fraction * w.range : w.range;
    const playerDist = this.playerRayEntry(from, dir, levelDist);
    if (playerDist !== null) {
      const at = from.clone().addScaledVector(dir, playerDist);
      this.combat.railShot([[from, at]], color, from);
      this.combat.sfx.playRailImpact(at);
      // Knockback along the beam's horizontal direction (with a small lift), like the player railgun's push.
      const h = Math.hypot(dir.x, dir.z);
      const pushDir = h > 1e-3 ? new THREE.Vector3(dir.x / h, 0.12, dir.z / h).normalize() : new THREE.Vector3(0, 0.4, 0).normalize();
      const v = this.player.velocity;
      v.x += pushDir.x * w.push;
      v.y += pushDir.y * w.push;
      v.z += pushDir.z * w.push;
      const hadArmor = this.combat.health.armor > 0;
      this.stats.boltHits++;
      this.stats.damageToPlayer += damage;
      this.combat.playerHitFx(at, dir, hadArmor);
      this.combat.damagePlayer(damage, false, 'railed by a spider', from, 'killProcess');
      return;
    }
    const end = hit ? new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z) : from.clone().addScaledVector(dir, w.range);
    this.combat.railShot([[from, end]], color, from);
    if (hit) {
      this.combat.sfx.playRailImpact(end);
      this.combat.vfx.burst(end, 0.4, color, 0.2);
    }
  }

  /** Distance along a normalized ray into the player's upright hit cylinder (within `maxDist`), or null. */
  private playerRayEntry(from: THREE.Vector3, dir: THREE.Vector3, maxDist: number): number | null {
    const p = this.player.position, cap = this.player.capsule;
    // Slight margin matches the old 0.08 m cylinder tolerance.
    const margin = 0.08;
    const R = cap.radius + margin;
    const y0 = p.y - margin;
    const y1 = p.y + cap.c2.y + cap.radius + margin;
    let best: number | null = null;
    const consider = (t: number) => {
      if (t >= 0 && t <= maxDist && (best === null || t < best)) best = t;
    };
    // Cylinder side
    const a = dir.x * dir.x + dir.z * dir.z;
    if (a > 1e-8) {
      const ox = from.x - p.x, oz = from.z - p.z;
      const b = 2 * (ox * dir.x + oz * dir.z);
      const c = ox * ox + oz * oz - R * R;
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        for (const t of [(-b - s) / (2 * a), (-b + s) / (2 * a)]) {
          const y = from.y + dir.y * t;
          if (y >= y0 && y <= y1) consider(t);
        }
      }
    }
    // Flat top/bottom caps
    if (Math.abs(dir.y) > 1e-8) {
      for (const plane of [y0, y1]) {
        const t = (plane - from.y) / dir.y;
        if (t < 0 || t > maxDist) continue;
        const x = from.x + dir.x * t - p.x, z = from.z + dir.z * t - p.z;
        if (x * x + z * z <= R * R) consider(t);
      }
    }
    return best;
  }

  /** A Packet Burst rocket at the player (leading them a little), with its damage scaled to `damage` on a direct hit. */
  private fireRocket(e: Enemy, damage: number, target: THREE.Vector3) {
    const w = WEAPONS.packetBurst as ProjectileDef;
    const from = this.muzzleOf(e, target);
    const pv = this.player.velocity;
    const lead = (target.distanceTo(from) / w.speed) * 0.5;
    const aim = target.clone().add(new THREE.Vector3(pv.x, 0, pv.z).multiplyScalar(lead)).sub(from).normalize();
    // The player's Packet Burst projectile: molten energy cube, tumbling with its orbit rings and comet trail.
    const mesh = this.combat.vfx.cube(w.size, w.color);
    mesh.position.copy(from);
    const trailBack = w.size * CUBE_TRAIL_BACK;
    const bolt: Bolt = {
      sound: 'packet',
      origin: from.clone(), pos: from.clone(), vel: aim.clone().multiplyScalar(w.speed), life: w.life,
      mesh,
      axis: new THREE.Vector3(this.rng() - 0.5, this.rng() - 0.5, this.rng() - 0.5).normalize(),
      spin: 0.7 + this.rng() * 1.1,
      trailSlug: w.trail,
      trailBack,
      trail: this.startBoltTrail(w.trail, from.clone().addScaledVector(aim, -trailBack), 1),
      impact: w.impact,
      damage, radius: w.size, color: w.color,
      splashDamage: w.splashDamage * (damage / w.damage), splashRadius: w.splashRadius,
      by: 'blasted by a Walker', weapon: w.id,
    };
    this.bolts.push(bolt);
    this.combat.sfx.trackProjectile(bolt.mesh, 'packet', bolt.pos);
    this.stats.boltsFired++;
    this.combat.sfx.playProjectile('packet', 'Fire', from);
  }

  /** Steer toward a horizontal velocity: keep apart from other crawlers, slide along walls, follow the ground. */
  private crawlerMove(e: Enemy, desired: THREE.Vector3, dt: number) {
    const t = groundTune(e.kind);
    for (const o of this.enemies.values()) {
      if (o === e || flies(o.kind)) continue;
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
    const ground = this.groundBelow(next.clone().setY(next.y + 1.2), 1.2 + radiusOf(e.kind) + 1.0);
    if (ground !== null && next.y - radiusOf(e.kind) <= ground + 0.3) {
      next.y = ground + radiusOf(e.kind);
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
    const distance = Math.hypot(next.x - e.pos.x, next.z - e.pos.z);
    if (e.kind === 'walker' && e.grounded && distance > dt * .35) {
      const walked = (e.stepDistance ?? 0) + distance;
      e.stepDistance = walked % 1.05;
      if (walked >= 1.05) {
        this.combat.sfx.playWalkerStep(next.clone().setY(next.y - radiusOf(e.kind)));
      }
    } else if (e.kind === 'crawler' && e.grounded && distance > dt * .35) {
      const walked = (e.stepDistance ?? 0) + distance;
      e.stepDistance = walked % CRAWLER_STEP_DISTANCE;
      if (walked >= CRAWLER_STEP_DISTANCE) {
        this.combat.sfx.playCrawlerStep(next.clone().setY(next.y - radiusOf(e.kind)));
      }
    } else if (e.kind === 'spider' && e.grounded && distance > dt * .35) {
      const walked = (e.stepDistance ?? 0) + distance;
      e.stepDistance = walked % SPIDER_STEP_DISTANCE;
      if (walked >= SPIDER_STEP_DISTANCE) {
        this.combat.sfx.playSpiderStep(next.clone().setY(next.y - radiusOf(e.kind)));
      }
    }
    e.roll += distance / radiusOf(e.kind);
    e.pos.copy(next);
  }

  private explode(e: Enemy) {
    this.crawlerBlast(e, true);
    this.remove(e.id);
  }

  /** A suicide crawler's detonation: hurts and flings a nearby player, biological blast, purple blood and floor splats. */
  private crawlerBlast(e: Enemy, completedFuse = false, harmPlayer = true) {
    e.stopFuseSound?.();
    e.stopFuseSound = undefined;
    const t = enemyTuning.crawler;
    const p = this.player.position;
    const d = playerCylinderDistance(e.pos, p, this.player.capsule);
    if (harmPlayer && d < t.explodeRadius) {
      const k = 1 - d / t.explodeRadius;
      const dir = new THREE.Vector3(p.x - e.pos.x, 0.5, p.z - e.pos.z).normalize();
      this.player.velocity.x += dir.x * t.knockback * k;
      this.player.velocity.y += dir.y * t.knockback * k;
      this.player.velocity.z += dir.z * t.knockback * k;
      const dmg = t.explodeDamage * k;
      this.stats.damageToPlayer += dmg;
      this.combat.damagePlayer(dmg, false, 'blown up by a bit crawler', e.pos.clone());
    }
    const center = this.bodyCenter(e);
    this.combat.particles?.spawn('crawler-blast', { position: e.pos, scale: t.explodeRadius / 2.5 });
    if (completedFuse) this.combat.sfx.playCrawlerBurst(center);
    else this.combat.sfx.playCreatureDown(center);
    this.combat.blood.death(center, 1.0);
    this.stats.exploded++;
  }

  /** Scripted broken flier: fly its waypoints, then hover facing the player (still frozen: never shoots). */
  private scriptedFlight(e: Enemy, target: THREE.Vector3, dt: number) {
    const s = e.script!;
    if (!s.done) {
      let left = s.speed * dt;
      while (left > 1e-6 && s.next < s.path.length) {
        const goal = s.path[s.next];
        const to = goal.clone().sub(e.pos);
        const d = to.length();
        if (d <= left + 1e-4) {
          e.pos.copy(goal);
          left -= d;
          s.next++;
        } else {
          e.pos.addScaledVector(to, left / d);
          e.vel.copy(to).setLength(s.speed);
          left = 0;
        }
      }
      if (s.next >= s.path.length) {
        s.done = true;
        s.base = e.pos.clone();
        e.vel.set(0, 0, 0);
      } else {
        const goal = s.path[s.next];
        this.turnToward(e, goal.x - e.pos.x, goal.z - e.pos.z, dt);
      }
    } else {
      s.doneT += dt;
      const base = s.base ?? e.pos;
      e.pos.set(
        base.x + Math.sin(this.time * 0.55 + e.phase) * 0.12,
        base.y + Math.sin((this.time + e.phase) * 1.7) * s.bob,
        base.z + Math.cos(this.time * 0.45 + e.phase) * 0.12,
      );
      e.vel.set(0, 0, 0);
      this.turnToward(e, target.x - e.pos.x, target.z - e.pos.z, dt);
    }
  }

  private drone(e: Enemy, target: THREE.Vector3, dt: number) {
    const t = droneTune(e.kind);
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
    const sea = e.kind === 'seahorse';
    const wantY = Math.max(target.y + e.hover, (ground ?? -Infinity) + 2);
    // Seahorse: the arena boss is a huge obstruction, so its hold point has to be somewhere the brood cone
    // actually reaches the player. It only shoots when the cone from its belly is clear, and while it isn't it
    // rushes to a valid spot around the player (chosen outside colliders, sliding around the boss's edge).
    const shotClear = sea ? this.seahorseShotClear(e, target) : seen;
    if (sea) {
      e.spotT = (e.spotT ?? 0) - dt;
      if (e.spotT <= 0) {
        e.spotT = enemyTuning.seahorse.spotCheck;
        if (!this.spotClear(e.anchor, target)) this.findSeahorseSpot(e, target, wantY);
      }
    }
    if (!sea && e.blind > 1.5 && dist > t.range[0]) move.addScaledVector(flat, -t.reposition);
    else if (Math.abs(off) > t.rangeSlack) move.addScaledVector(flat, Math.sign(off) * Math.min(t.reposition, (Math.abs(off) - t.rangeSlack) * 0.5));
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
    // Drones hold their hold point still while firing; the seahorse keeps drifting toward its 20 m spot.
    if (firing && e.kind !== 'seahorse') move.set(0, 0, 0);
    e.anchor.addScaledVector(move, dt);
    if (ground !== null) e.anchor.y = Math.max(e.anchor.y, ground + 2);

    // Ease toward the hold point (plus a gentle bob). A seahorse without a clear shot, or still making its way
    // from the boss to its firing spot around the player, rushes at a boosted speed.
    const anchorDist = sea ? e.pos.distanceTo(e.anchor) : 0;
    const approaching = sea && anchorDist > 2.5;
    const atSpot = !sea || anchorDist < 6;
    const hold = e.anchor.clone();
    hold.y += Math.sin(this.time * 1.3 + e.phase) * 0.2;
    const desired = hold.sub(e.pos).multiplyScalar(1.2);
    const maxSpeed = speedOf(e.kind) * (sea && (!shotClear || approaching) ? enemyTuning.seahorse.pursueBoost : 1);
    if (desired.length() > maxSpeed) desired.setLength(maxSpeed);
    const steered = sea ? this.avoidAhead(e, desired, dt) : desired;
    this.steer(e, steered, shotClear && !approaching ? t.accel : sea ? t.accel * enemyTuning.seahorse.pursueAccel : t.accel, dt);
    this.turnToward(e, target.x - e.pos.x, target.z - e.pos.z, dt);

    // Shoot only when the shot is clear: a drone needs line of sight; a seahorse needs its brood cone from the
    // belly pouch unobstructed by the boss or level, and must first have made its way to its firing spot (so one
    // spawned at the boss flies out around it instead of sniping from behind it). When blocked, stay ready
    // (fireT 0) so it attacks as soon as it gets a firing spot.
    e.fireT = Math.max(0, e.fireT - dt);
    if (!firing && e.fireT <= 0 && shotClear && atSpot && this.flyerCanAttack(e)) {
      e.fireT = this.between(cooldownOf(e.kind));
      e.charging = t.charge;
      if (e.kind === 'seahorse') this.combat.sfx.play('zap', e.pos);
      else this.combat.sfx.playMachineWarning(e.pos);
    }
    if (e.charging >= 0) {
      if (sea && !shotClear) {
        // Lost the line mid-charge (the boss moved across it): don't fire into it, reposition instead.
        e.charging = -1;
        e.fireT = 0;
      } else {
        e.charging -= dt;
        if (e.charging > 0) return;
        e.charging = -1;
        e.shots = t.burst;
        e.shotT = 0;
      }
    }
    if (e.shots > 0) {
      e.shotT -= dt;
      if (e.shotT > 0) return;
      e.shotT = t.burstGap;
      e.shots--;
      if (e.kind === 'seahorse') this.seahorseBlast(e, target);
      else this.dronePlasma(e, target);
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
    const pos = e.pos.clone().addScaledVector(aim, radiusOf(e.kind) + 0.1);
    const bolt: Bolt = {
      sound: 'buffer',
      origin: e.pos.clone(),
      pos,
      vel: aim.multiplyScalar(speed),
      life: w.life,
      // The player's Buffer Overflow projectile: sizzling plasma orb, flight trail and lightning impact.
      mesh: this.combat.vfx.packet(size, w.color),
      trailSlug: w.trail,
      trailScale: t.plasmaSizeScale,
      trail: this.startBoltTrail(w.trail, pos, t.plasmaSizeScale),
      impact: w.impact,
      hitScale: w.hitScale,
      damage: w.damage * t.plasmaDamageScale,
      radius: size,
      color: w.color,
      splashDamage: w.splashDamage * t.plasmaDamageScale,
      splashRadius: w.splashRadius,
      weapon: w.id,
    };
    this.bolts.push(bolt);
    this.combat.sfx.trackProjectile(bolt.mesh, 'buffer', bolt.pos);
    this.stats.boltsFired++;
    this.combat.sfx.playProjectile('buffer', 'Fire', e.pos);
  }

  private startBoltTrail(slug: string | undefined, at: THREE.Vector3, scale = 1) {
    return slug && this.combat.particles ? this.combat.particles.spawn(slug, { position: at, autoRelease: false, scale }) : undefined;
  }

  private endBoltTrail(b: Bolt) {
    if (!b.trail) return;
    b.trail.stop();
    b.trail.autoRelease = true;
    b.trail = undefined;
  }

  /** Trail anchor: at the bolt center, or behind a cube rocket's rear face along its velocity. */
  private boltTrailAnchor(b: Bolt): THREE.Vector3 {
    const back = b.trailBack ?? 0;
    if (!back) return b.pos.clone();
    const len = b.vel.length();
    return len > 1e-6 ? b.pos.clone().addScaledVector(b.vel, -back / len) : b.pos.clone();
  }

  /** Shard shatter crunch (throttled: a volley breaking together is one sound). */
  private shardShatterSound(at: THREE.Vector3) {
    if (this.shardImpactT > 0) return;
    this.shardImpactT = 0.05;
    this.combat.sfx.playShardImpact(at);
  }

  /** Spawn a bolt's impact particles where it hit (player direct hit, or the world along its normal). */
  private boltImpact(b: Bolt, at: THREE.Vector3, normal?: THREE.Vector3, direct = false) {
    if (!b.impact || !this.combat.particles) return;
    const q = new THREE.Quaternion().setFromUnitVectors(WORLD_UP, normal?.clone().normalize() ?? WORLD_UP);
    this.combat.particles.spawn(b.impact, {
      position: at,
      rotation: q,
      scale: Math.max(1, b.splashRadius / 3.75) * (direct ? (b.hitScale ?? 1) : 1),
    });
  }

  /**
   * Seahorse brood blast: like a male seahorse squirting its pouch, a shotgun cone of pellets bursts out of the
   * stomach toward the player. Each pellet does 5-10 damage, so the hit is a dice roll on the spread: a few
   * pellets at range, nearly all of them point-blank, nothing if the player keeps moving.
   */
  private seahorseBlast(e: Enemy, target: THREE.Vector3) {
    const t = enemyTuning.seahorse;
    if (!this.seahorseShotClear(e, target)) return;
    e.releasedAt = this.time;
    const rig = this.rigs.get(e.id);
    const socket = rig?.holder.getObjectByName('BellySocket');
    const origin = e.pos.clone();
    if (rig && socket) {
      // Use the exact release pose even when the simulation ticks between rendered frames.
      this.poseRig(e, rig, 0, false, 1);
      socket.getWorldPosition(origin);
    } else {
      const r = radiusOf(e.kind);
      origin.addScaledVector(target.clone().sub(e.pos).setY(0).normalize(), r * 0.4);
      origin.y -= r * t.stomachDrop;
    }
    const aim = target.clone().sub(origin).normalize();
    const helper = Math.abs(aim.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(aim, helper).normalize();
    const v = new THREE.Vector3().crossVectors(aim, u).normalize();
    // Same projectile as the player's Brute Force: a tumbling crystal shard with its streak trail, shatter
    // particles and fire/impact shard sounds.
    const w = WEAPONS.bruteForce as ProjectileDef;
    for (let i = 0; i < t.pellets; i++) {
      const a = this.rng() * Math.PI * 2;
      const rad = Math.sqrt(this.rng()) * t.pelletSpread;
      const dir = aim.clone().addScaledVector(u, Math.cos(a) * rad).addScaledVector(v, Math.sin(a) * rad).normalize();
      const pos = origin.clone().addScaledVector(dir, t.pelletRadius + 0.05);
      const mesh = this.combat.vfx.crystal(w.size, w.color, dir);
      mesh.position.copy(pos);
      const bolt: Bolt = {
        origin: origin.clone(),
        pos,
        vel: dir.multiplyScalar(t.pelletSpeed),
        life: t.pelletLife,
        mesh,
        shard: true,
        spin: (this.rng() - 0.5) * 26,
        roll: this.rng() * Math.PI * 2,
        trailSlug: w.trail,
        trail: this.startBoltTrail(w.trail, pos),
        impact: w.impact,
        hitScale: w.hitScale,
        damage: t.pelletDamage,
        radius: t.pelletRadius,
        color: w.color,
        splashDamage: 0,
        splashRadius: 0,
        by: 'peppered by a seahorse brood',
        weapon: w.id,
      };
      this.bolts.push(bolt);
      this.stats.boltsFired++;
    }
    this.combat.sfx.playSeahorseFire(origin);
  }

  /** After a burst: a new spot a few meters away, mostly sideways to the player (away from walls). */
  private pickRelocate(e: Enemy, target: THREE.Vector3) {
    const t = droneTune(e.kind);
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
    const t = droneTune(e.kind);
    const out = new THREE.Vector3();
    const line = target.clone().sub(e.pos);
    const len2 = line.lengthSq();
    const tmp = new THREE.Vector3();
    for (const o of this.enemies.values()) {
      if (o === e || !flies(o.kind) || !o.aware) continue;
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

  /** Unaware drone: drift between patrol points, facing where it's going (a placed guard with no patrol holds its post). */
  private droneSense(e: Enemy, target: THREE.Vector3, dt: number) {
    const t = droneTune(e.kind);
    this.sense(e, target, dt);
    if (e.aware) return;
    // Placed patrol drone with no patrol path (e.g. the armory drone-room pair): hold the authored spot and
    // facing until it notices the player, so it greets whoever comes through the hallway instead of milling away.
    if (!e.patrol && e.spawner === null) {
      e.vel.set(0, 0, 0);
      return;
    }
    const goal = this.patrolGoal(e, patrolSpeedOf(e.kind), dt, 1.2, false);
    const desired = new THREE.Vector3();
    if (goal) {
      desired.subVectors(goal, e.pos);
      const d = desired.length();
      desired.setLength(Math.min(patrolSpeedOf(e.kind), d * 0.8)); // ease in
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
    const mesh = this.combat.vfx.projectile(t.projectileRadius * 1.4, color);
    const bolt: Bolt = {
      origin: origin.clone(), pos: origin.clone(), vel: velocity.clone(), life: 5, mesh,
      damage: t.projectileDamage, radius: t.projectileRadius, color, splashDamage: 0, splashRadius: 0,
    };
    this.bolts.push(bolt);
    this.combat.sfx.trackProjectile(mesh, 'ember', bolt.pos);
    this.stats.boltsFired++;
  }

  /** True if a sphere of `radius` at `p` overlaps any collider in `mask` (NO_ENEMIES includes the boss and level). */
  private blockedAt(p: THREE.Vector3, radius: number, mask = NO_ENEMIES) {
    return this.physics.overlap(p, { c1: { x: 0, y: 0, z: 0 }, c2: { x: 0, y: 0, z: 0 }, radius }, mask).length > 0;
  }

  /** Clear straight ray from `from` to `to`: nothing in `mask` hit more than `pad` short of `to`. */
  private rayClear(from: THREE.Vector3, to: THREE.Vector3, pad = 1, mask = NO_ENEMIES) {
    const d = to.clone().sub(from);
    const len = d.length();
    if (len < 1e-4) return true;
    const hit = this.physics.raycast(from, d, mask);
    return !hit || hit.fraction * len > len - pad;
  }

  /** The line (and a cone half-width `halfWidth` at the target) from `origin` to `target` is unobstructed. */
  private coneClear(origin: THREE.Vector3, target: THREE.Vector3, halfWidth: number) {
    if (!this.rayClear(origin, target)) return false;
    const d = target.clone().sub(origin);
    const right = new THREE.Vector3(-d.z, 0, d.x);
    if (right.lengthSq() < 1e-6) return true;
    right.normalize().multiplyScalar(halfWidth);
    return this.rayClear(origin, target.clone().add(right)) && this.rayClear(origin, target.clone().sub(right));
  }

  /** Approximate world position of the seahorse's belly pouch (where the brood blast leaves). */
  private seahorseMuzzle(e: Enemy, target: THREE.Vector3, out = new THREE.Vector3()) {
    const r = radiusOf(e.kind);
    const flat = target.clone().sub(e.pos).setY(0);
    if (flat.lengthSq() < 1e-6) flat.set(0, 0, 1);
    flat.normalize();
    out.copy(e.pos).addScaledVector(flat, r * 0.4);
    out.y -= r * enemyTuning.seahorse.stomachDrop;
    return out;
  }

  /** A seahorse can fire: its belly pouch is clear of colliders and its whole brood cone reaches the player. */
  private seahorseShotClear(e: Enemy, target: THREE.Vector3) {
    const t = enemyTuning.seahorse;
    const origin = this.seahorseMuzzle(e, target);
    if (this.blockedAt(origin, 0.35)) return false;
    return this.coneClear(origin, target, t.coneClear);
  }

  /** A flying hold point is clear of colliders (boss hitboxes, walls) and its brood cone reaches the player. */
  private spotClear(p: THREE.Vector3, target: THREE.Vector3) {
    const t = enemyTuning.seahorse;
    return !this.blockedAt(p, t.clearRadius) && this.coneClear(p, target, t.coneClear);
  }

  /**
   * Pick a new hold point for a seahorse around the player (at its preferred range and hover height): clear of
   * colliders, with an unobstructed brood cone to the player, preferring one close to its current anchor and
   * position with a clear straight path (so it slides around the boss's edge instead of crossing through it).
   */
  private findSeahorseSpot(e: Enemy, target: THREE.Vector3, wantY: number): boolean {
    const t = enemyTuning.seahorse;
    let best: THREE.Vector3 | null = null;
    let bestCost = Infinity;
    const rings = [t.range[0], t.range[0] + t.rangeSlack, Math.max(4, t.range[0] - t.rangeSlack)];
    const cand = new THREE.Vector3();
    for (let i = 0; i < t.spotSamples; i++) {
      const a = (i / t.spotSamples) * Math.PI * 2 + e.phase;
      const d = rings[i % rings.length];
      cand.set(target.x + Math.cos(a) * d, wantY, target.z + Math.sin(a) * d);
      const g = this.groundBelow(cand.clone().setY(wantY + 6), 40);
      if (g !== null && cand.y < g + 2) cand.y = g + 2;
      if (!this.spotClear(cand, target)) continue;
      const pathBlocked = !this.rayClear(e.pos, cand, 0.5);
      const cost = cand.distanceTo(e.anchor) * 0.6 + cand.distanceTo(e.pos) * 0.4 + (pathBlocked ? 20 : 0);
      if (cost < bestCost) {
        bestCost = cost;
        best = cand.clone();
      }
    }
    if (!best) return false;
    e.anchor.copy(best);
    e.relocate = null;
    return true;
  }

  /**
   * Steer a flier around an obstruction straight ahead (the boss's legs, claws, torso): if the desired path is
   * blocked within a short lookahead, fan out left/right around it, keeping the chosen side for a moment so it
   * doesn't jitter between the two.
   */
  private avoidAhead(e: Enemy, desired: THREE.Vector3, dt: number) {
    const speed = desired.length();
    if (speed < 0.05) return desired;
    const dir = desired.clone().divideScalar(speed);
    const look = Math.max(2.2, Math.min(4.5, speed * 0.7));
    const hit = this.physics.raycast(e.pos, dir.clone().multiplyScalar(look), NO_ENEMIES);
    if (!hit) {
      e.avoidT = 0;
      return desired;
    }
    e.avoidT = Math.max(0, (e.avoidT ?? 0) - dt);
    if (e.avoidT <= 0) {
      e.avoidT = 0.55;
      // Slide around on the side the blocking surface's normal points away from
      const n = new THREE.Vector3(hit.normal.x, 0, hit.normal.z);
      if (n.lengthSq() < 1e-4) e.avoidSide = e.avoidSide ?? 1;
      else {
        const t1 = new THREE.Vector3(-n.z, 0, n.x).normalize();
        e.avoidSide = (Math.sign(t1.dot(dir)) || 1) as 1 | -1;
      }
    }
    const base = Math.atan2(dir.x, dir.z);
    const side = e.avoidSide ?? 1;
    for (const k of [0.7, 1.15, 1.6, 2.1, 2.7]) {
      for (const s of [side, -side]) {
        const a = base + k * s;
        const tryDir = new THREE.Vector3(Math.sin(a), dir.y, Math.cos(a)).normalize();
        if (!this.physics.raycast(e.pos, tryDir.clone().multiplyScalar(look), NO_ENEMIES)) return tryDir.multiplyScalar(speed);
      }
    }
    const n = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z);
    return desired.addScaledVector(n, -desired.dot(n)).multiplyScalar(0.5);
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
      // Player hit: the bolt's step point closest to the player's axis (feet to head), against the player's cylinder
      const a = new THREE.Vector3(p.x, p.y, p.z);
      const c = new THREE.Vector3(p.x, p.y + cap.c2.y + cap.radius, p.z);
      const seg = new THREE.Line3(b.pos, b.pos.clone().add(step));
      const onBolt = new THREE.Vector3(),
        onPlayer = new THREE.Vector3();
      closestSegmentSegment(seg.start, seg.end, a, c, onBolt, onPlayer);
      if (playerCylinderDistance(onBolt, p, cap) < b.radius) {
        this.stats.boltHits++;
        this.stats.damageToPlayer += b.damage;
        if (b.sound) this.combat.sfx.playProjectile(b.sound, 'Impact', onBolt);
        if (b.shard) this.shardShatterSound(onBolt);
        this.combat.damagePlayer(b.damage, false, b.by ?? 'shot down by a glitch drone', b.origin, b.weapon);
        if (b.splashRadius >= 2) this.combat.vfx.blast(onBolt, b.splashRadius, b.color, WORLD_UP);
        else if (!b.shard) this.combat.vfx.burst(onBolt, 0.5, b.color, 0.15);
        this.boltImpact(b, onBolt, undefined, true);
        this.removeBolt(i);
        continue;
      }
      const crossing = this.portals?.cross(b.pos, b.pos.clone().add(step)) ?? null;
      const hit = this.physics.raycast(b.pos, crossing ? step.clone().multiplyScalar(crossing.t) : step, NO_ENEMIES);
      if (hit || b.life <= 0) {
        if (hit) {
          const normal = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z);
          const at = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z).addScaledVector(normal, 0.05);
          if (b.sound) this.combat.sfx.playProjectile(b.sound, 'Impact', at);
          if (b.shard) this.shardShatterSound(at);
          if (b.splashRadius > 0) this.boltSplash(b, at, a, c, normal);
          else if (!b.shard) this.combat.vfx.burst(at, 0.4, b.color, 0.12);
          this.boltImpact(b, at, normal);
        }
        this.removeBolt(i);
        continue;
      }
      b.pos.add(step);
      if (crossing) {
        const crossPoint = b.pos.clone().sub(step).addScaledVector(step, crossing.t);
        if (b.trail) {
          const back = b.trailBack ?? 0;
          const len = step.length();
          b.trail.setTransform(len > 1e-6 ? crossPoint.addScaledVector(step, -back / len) : crossPoint);
        }
        b.pos.applyMatrix4(crossing.link.xf);
        b.vel.applyQuaternion(crossing.link.turn);
        // A new trail on the far side (one trail would draw a streak across the portal).
        if (b.trailSlug) {
          this.endBoltTrail(b);
          b.trail = this.startBoltTrail(b.trailSlug, this.boltTrailAnchor(b), b.trailScale ?? 1);
        }
      }
      b.mesh.position.copy(b.pos);
      if (b.axis && b.spin !== undefined) Vfx.tumbleCube(b.mesh, b.axis, b.spin, dt);
      if (b.shard) {
        // Crystal shard: point along its path and tumble around its long axis, like Brute Force's pellets
        Vfx.aimBolt(b.mesh, b.vel);
        b.mesh.rotateZ((b.roll = (b.roll ?? 0) + (b.spin ?? 0) * dt));
      }
      b.trail?.setTransform(this.boltTrailAnchor(b));
    }
  }

  /** Plasma splash on the player (linear falloff from the capsule surface, Q3-style knockback). */
  private boltSplash(b: Bolt, at: THREE.Vector3, c1: THREE.Vector3, c2: THREE.Vector3, normal: THREE.Vector3) {
    if (b.splashRadius >= 2) this.combat.vfx.blast(at, b.splashRadius, b.color, normal);
    else this.combat.vfx.burst(at, b.splashRadius * 0.7, b.color, 0.2);
    const onPlayer = new THREE.Line3(c1, c2).closestPointToPoint(at, true, new THREE.Vector3());
    const d = playerCylinderDistance(at, this.player.position, this.player.capsule);
    if (d >= b.splashRadius) return;
    const pts = b.splashDamage * (1 - d / b.splashRadius);
    const dir = onPlayer.clone().add(new THREE.Vector3(0, 0.75, 0)).sub(at).normalize();
    const v = this.player.velocity;
    v.x += dir.x * pts * KNOCKBACK_PER_DAMAGE;
    v.y += dir.y * pts * KNOCKBACK_PER_DAMAGE;
    v.z += dir.z * pts * KNOCKBACK_PER_DAMAGE;
    this.stats.damageToPlayer += pts;
    this.combat.damagePlayer(pts, false, b.by ?? 'shot down by a glitch drone', b.origin, b.weapon);
  }

  private removeBolt(i: number) {
    if (!this.bolts[i]) return;
    this.endBoltTrail(this.bolts[i]);
    this.combat.sfx.forgetProjectile(this.bolts[i].mesh);
    this.combat.vfx.remove(this.bolts[i].mesh);
    this.bolts.splice(i, 1);
  }

  // ---------------------------------------------------------------------------------------------
  // Combat targets

  /** World-space center of one hitbox shape. */
  private shapeCenter(e: Enemy, shape: HitShape, out = new THREE.Vector3()) {
    this.orient(e, _hitQuat);
    return out.set(shape.p[0], shape.p[1], shape.p[2]).applyQuaternion(_hitQuat).add(e.pos);
  }

  /** World-space center of the enemy's body sphere (first hitbox shape). */
  private bodyCenter(e: Enemy, out = new THREE.Vector3()) {
    return this.shapeCenter(e, e.hitShapes[0], out);
  }

  /** Distance from a world point to the enemy's nearest hitbox surface (0 inside; splash reaches every shape). */
  private hitDistance(e: Enemy, p: THREE.Vector3) {
    this.orient(e, _hitQuat);
    _invHitQuat.copy(_hitQuat).invert();
    _hitLocal.copy(p).sub(e.pos).applyQuaternion(_invHitQuat);
    let best = Infinity;
    for (const shape of e.hitShapes) {
      let d: number;
      if (shape.type === 'sphere') {
        d = Math.hypot(_hitLocal.x - shape.p[0], _hitLocal.y - shape.p[1], _hitLocal.z - shape.p[2]) - shape.r;
      } else {
        _boxInvQuat.set(shape.q[0], shape.q[1], shape.q[2], shape.q[3]).invert();
        _hitBoxLocal.set(_hitLocal.x - shape.p[0], _hitLocal.y - shape.p[1], _hitLocal.z - shape.p[2]).applyQuaternion(_boxInvQuat);
        d = Math.hypot(
          Math.max(Math.abs(_hitBoxLocal.x) - shape.half[0], 0),
          Math.max(Math.abs(_hitBoxLocal.y) - shape.half[1], 0),
          Math.max(Math.abs(_hitBoxLocal.z) - shape.half[2], 0),
        );
      }
      if (d < best) best = d;
    }
    return Math.max(0, best);
  }

  private provider(): TargetProvider {
    return {
      targets: () => {
        const out: CombatTarget[] = [];
        for (const e of this.enemies.values()) {
          if (e.held) continue;
          out.push({
            id: e.id,
            center: () => this.bodyCenter(e),
            distance: (p) => this.hitDistance(e, p),
            labelPos: () => {
              const body = e.hitShapes[0] as HitSphere;
              return this.shapeCenter(e, body).add(new THREE.Vector3(0, body.r + 0.5, 0));
            },
          });
        }
        return out;
      },
      shapeOwner: (shape) => this.byShape.get(shape) ?? null,
      hurt: (id, amount, dot, weapon, feedback = !dot) => {
        const e = this.enemies.get(id);
        if (!e || e.held) return null;
        const saved = absorbedDamage(amount, e.armor);
        e.armor -= saved;
        const damage = Math.min(amount - saved, e.hp);
        const overkill = amount - saved - e.hp; // how far below 0 this hit alone would take it
        e.hp -= damage;
        const dealt = saved + damage;
        if (feedback) e.flash = 0.08; // rate-limited by Combat with the hit sound/marker
        if (!dot) {
          // Purple ichor hit splash on the sea creatures
          if (dealt > 0 && (e.kind === 'crawler' || e.kind === 'seahorse')) {
            this.combat.blood.splash(this.bodyCenter(e), e.kind === 'seahorse' ? 1.0 : 0.85);
          }
        }
        if (e.hp > 0) {
          this.alert(e);
          if (flies(e.kind) && !e.frozen) e.heat = Math.min(droneTune(e.kind).dodgeHeatMax, e.heat + droneTune(e.kind).dodgeHeat);
          return { dealt, killed: false };
        }
        this.kill(e, true, overkill, weapon);
        return { dealt, killed: true };
      },
      corrupt: (id, seconds) => {
        const e = this.enemies.get(id);
        if (e) e.corrupt = Math.max(e.corrupt, seconds);
      },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Render

  private updateSkinColors() {
    for (const skin of this.skins.values()) {
      const color = this.sentinelSkinColor;
      if (color === skin.applied) continue;
      // Scale relative to the authored gunmetal so bright swatches can lift the dark albedo.
      skin.material.color.setHex(color).multiply(inverseGunmetal);
      skin.applied = color;
    }
  }

  private poseRig(e: Enemy, rig: Rig, dt: number, firing: boolean, scale: number) {
    const template = this.templates.get(e.kind)!;
    const size = template.scale * (authored[e.kind]?.scale ?? 1);
    const floating = e.kind === 'seahorse';
    rig.root.position.copy(e.pos);
    this.orient(e, rig.root.quaternion);
    // The organic attack clips provide their own anticipation and recoil.
    rig.root.scale.setScalar(floating || e.kind === 'crawler' ? 1 : scale);
    rig.holder.scale.setScalar(size);
    rig.holder.position.set(0, floating ? -template.center.y * size : -radiusOf(e.kind) - template.minY * size, 0);
    rig.holder.rotation.set(0, template.yaw, 0);
    if (e.kind === 'crawler') {
      const t = enemyTuning.crawler;
      if (e.crawlerPhase === 'windup') {
        // Anticipation shimmy: quick side-to-side wiggle and little rocking bounce before the leap.
        const k = 1 - THREE.MathUtils.clamp(e.attackT / Math.max(0.001, t.windup), 0, 1);
        const env = Math.sin(k * Math.PI);
        const osc = Math.sin(k * Math.PI * 4);
        rig.holder.position.x += osc * 0.22 * env;
        rig.holder.position.y += Math.abs(osc) * 0.04 * env;
        rig.holder.rotation.y += osc * 0.16 * env;
        rig.holder.rotation.z = osc * 0.16 * env;
        rig.holder.rotation.x = Math.abs(osc) * 0.06 * env;
      } else if (e.crawlerPhase === 'dive') {
        const phase = THREE.MathUtils.clamp(e.attackT / Math.max(0.001, t.diveTime), 0, 1);
        rig.holder.position.sub(diveOffset(phase));
      }
    }

    const speed = e.wall ? e.vel.length() : Math.hypot(e.vel.x, e.vel.z);
    const attack = rig.fire;
    if (attack) {
      // Sample the one-shots from simulation time. Sentinels loop Fire while charging.
      const duration = attack.getClip().duration;
      if (floating) {
        const charge = enemyTuning.seahorse.charge;
        // The clip releases halfway through. Both the wind-up and recovery last one charge interval.
        const recovery = e.releasedAt === undefined ? 1 : Math.min(1, (this.time - e.releasedAt) / charge);
        const phase = e.charging >= 0 ? 1 - e.charging / charge : 1 + recovery;
        attack.paused = true;
        attack.time = phase * duration / 2;
        attack.weight = THREE.MathUtils.smoothstep(phase, 0, 0.3) * (1 - THREE.MathUtils.smoothstep(phase, 1.6, 2));
      } else if (e.kind === 'crawler') {
        const phase = e.crawlerPhase === 'dive' ? THREE.MathUtils.clamp(e.attackT / Math.max(0.001, enemyTuning.crawler.diveTime), 0, 1) : 0;
        attack.paused = true;
        attack.time = phase * duration;
        attack.weight = e.crawlerPhase === 'dive' ? THREE.MathUtils.smoothstep(phase, 0, 0.16) : 0;
      } else {
        attack.paused = !firing;
        attack.weight = firing ? 1 : 0;
      }
    }
    rig.walk.weight = 1 - (attack?.weight ?? 0);
    rig.walk.paused = !floating && (rig.walk.weight === 0 || speed < 0.2);
    rig.walk.timeScale = floating ? 1 : THREE.MathUtils.clamp(speed / Math.max(groundTune(e.kind).speed * 0.5, 0.1), 0.5, 2);
    rig.mixer.update(dt);
  }

  /** Flickering amber eye for a broken flier (mostly dim, with occasional bright crackle bursts). */
  private brokenEyeColor(e: Enemy) {
    const crackle = Math.sin(this.time * 27 + e.phase * 3) * Math.sin(this.time * 11.3 + e.phase * 1.7);
    const k = crackle > 0.5 ? 0.95 + 0.6 * Math.max(0, crackle) : 0.18 + 0.15 * Math.max(0, crackle);
    return this.brokenTint.setHex(SENTINEL_EYE_COLORS.patrol).multiplyScalar(k);
  }

  render(dt: number) {
    this.updateSkinColors();
    const counts = Object.fromEntries(ALL_KINDS.map((k) => [k, 0])) as Record<EnemyKind, number>;
    this.slotOf.clear();
    this.telegraph.begin();
    const chest = new THREE.Vector3(this.player.position.x, this.player.position.y + 0.9, this.player.position.z);
    for (const e of this.enemies.values()) {
      const gun = gunOf(e.kind);
      if (gun?.eye && gun.weapon === 'killProcess' && e.charging >= 0) {
        const eye = this.muzzleOf(e, chest);
        // Laser tracks the player for `track` s, then the charge orbs gather over `charge` s while the laser keeps
        // tracking until `lock` s before the shot; it holds the locked point until the beam replaces it.
        if (e.charging <= gun.charge) this.telegraph.charge(eye, THREE.MathUtils.clamp(1 - e.charging / gun.charge, 0, 1), e.phase);
        const aimAt = e.aim ?? chest;
        const to = aimAt.clone().sub(eye);
        const hit = this.physics.raycast(eye, to, NO_ENEMIES);
        this.telegraph.laser(eye, hit ? new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z) : aimAt);
      }
      const fl = flies(e.kind);
      const base = tuningOf(e.kind);
      // Telegraphs: an armed ground enemy swells and strobes; a charging flier pulses white
      let scale = 1;
      let blink = false;
      let firing = false;
      if (e.kind === 'crawler' && e.crawlerPhase === 'windup') {
        const k = 1 - Math.max(0, e.attackT) / enemyTuning.crawler.windup;
        scale = 1 + k * 0.3;
        blink = Math.floor(this.time * 20) % 2 === 0;
        firing = true;
      } else if (e.charging >= 0 && (!gun || e.charging <= gun.charge)) {
        // Charge-up phase (for the spider, after its tracking laser phase): swell and strobe while charging.
        scale = 1 + (1 - e.charging / (gun?.charge ?? enemyTuning.drone.charge)) * (fl ? 0.35 : 0.12);
        blink = Math.floor(this.time * 14) % 2 === 0;
        firing = true;
      }
      const hot = e.flash > 0 || blink;
      // Memory Leak corrosion: a flickering magenta wash (0 = clean)
      const corrupt = e.corrupt > 0 ? 0.55 + 0.45 * Math.sin(this.time * 16 + e.pos.x * 2.1 + e.pos.z * 1.3) : 0;

      const rig = this.rigs.get(e.id);
      if (rig) {
        this.poseRig(e, rig, dt, firing, scale);
        const eyeTint = e.broken ? this.brokenEyeColor(e) : supportsEnemySkin(e.kind) ? SENTINEL_EYE_TINTS[sentinelEyeState(e)] : undefined;
        for (const m of rig.meshes) {
          m.userData.flash = hot ? 0.6 : 0;
          m.userData.corrupt = corrupt;
          if (eyeTint && !isCharacterOutline(m)) m.userData.emissiveTint = eyeTint;
        }
        continue;
      }

      const m = this.meshes[e.kind];
      const i = counts[e.kind]++;
      if (i >= CAPACITY) continue;
      this.slotOf.set(e.id, i);
      this.dummy.position.copy(e.pos);
      if (fl) {
        // Bank a little into its sideways drift
        const side = e.vel.x * Math.cos(e.yaw) - e.vel.z * Math.sin(e.yaw);
        this.dummy.rotation.set(0, e.yaw + DRONE_MODEL_YAW, THREE.MathUtils.clamp(-side * 0.06, -0.3, 0.3), 'YXZ');
      } else this.dummy.rotation.set(e.roll, Math.atan2(e.vel.x, e.vel.z), 0, 'YXZ'); // tumbling roll (placeholder)
      this.dummy.scale.setScalar(scale * (authored[e.kind]?.scale ?? 1));
      this.dummy.updateMatrix();
      m.setMatrixAt(i, this.dummy.matrix);
      if (this.modelReady.has(e.kind) && supportsEnemySkin(e.kind)) {
        if (corrupt > 0) {
          // Corroded: a bright flickering magenta wash (the skin's lifted base would drown a small lerp)
          const k = 1.5 + corrupt * 1.6;
          this.tint.setRGB(1.1 * k, 0.16 * k, 0.72 * k);
        } else this.tint.setHex(e.skinColor ?? this.sentinelSkinColor).multiply(inverseGunmetal);
        if (hot) this.tint.multiply(this.hot);
        m.setColorAt(i, this.tint);
        const eyeAttr = this.eyeAttrs.get(e.kind);
        if (eyeAttr) {
          const eye = e.broken ? this.brokenEyeColor(e) : SENTINEL_EYE_TINTS[sentinelEyeState(e)];
          eyeAttr.setXYZ(i, eye.r, eye.g, eye.b);
        }
      } else if (this.modelReady.has(e.kind)) {
        if (hot) m.setColorAt(i, this.hot);
        else if (corrupt > 0) m.setColorAt(i, this.tint.copy(this.corruptTint).multiplyScalar(0.55 + corrupt * 1.35));
        else m.setColorAt(i, this.white);
      } else {
        if (hot) m.setColorAt(i, this.white);
        else if (corrupt > 0) m.setColorAt(i, this.tint.setHex(base.color).lerp(this.corruptTint, corrupt * 0.7).multiplyScalar(0.8 + corrupt * 0.8));
        else m.setColorAt(i, this.tint.setHex(base.color));
      }
    }
    for (const kind of ALL_KINDS) {
      const m = this.meshes[kind];
      m.count = Math.min(counts[kind], CAPACITY);
      this.outlines[kind].count = m.count;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      const eyeAttr = this.eyeAttrs.get(kind);
      if (eyeAttr) eyeAttr.needsUpdate = true;
    }
    this.telegraph.end();
    this.drawHitboxes();
  }

  /** Everything of ours that can stand in a portal, as drawn this frame (see Doorways). Call after render(). */
  portalBodies(out: PortalBody[]) {
    for (const e of this.enemies.values()) {
      const r = radiusOf(e.kind) * 1.5 * (authored[e.kind]?.scale ?? 1); // models reach past the hit sphere
      const rig = this.rigs.get(e.id);
      if (rig) out.push(objectBody(rig.root, r));
      else {
        const i = this.slotOf.get(e.id);
        if (i !== undefined) out.push(instanceBody(this.meshes[e.kind], i, e.pos, r));
      }
    }
    for (const b of this.bolts) out.push(objectBody(b.mesh));
  }

  // ---------------------------------------------------------------------------------------------
  // Placed enemies (`enemy` entities)

  /**
   * Keep the `enemy` entities' live enemies in step with the world. In play they spawn near the player; in the editor
   * (`editing`) every one is shown, follows the entity as it is moved, and is rebuilt when its kind or AI changes.
   */
  syncPlaced(editing: boolean) {
    const feet = this.player.position;
    const currentZone = this.world.current?.id;
    const seen = new Set<string>();
    /** clearFlag -> zone, for groups that just lost their last member this tick. */
    const killedFlags = new Map<string, string>();
    for (const { key, def } of this.world.entitiesOf('enemy')) {
      if (def.type !== 'enemy') continue;
      seen.add(key);
      const zone = key.slice(0, key.indexOf('/'));
      const skinColor = supportsEnemySkin(def.enemy) && def.skinColor !== undefined ? colorNumber(def.skinColor) : undefined;
      const sig = [def.enemy, def.ai, def.patrol, def.aggro, def.clearFlag ?? '', def.wallNormal?.join(',') ?? '', def.drop ?? '', def.dropWeapon ?? ''].join('|');
      const pose = [...def.position, def.rotation[1]].join(',');
      let st = this.placed.get(key);
      if (!st) {
        st = { id: null, sig, pose, readyAt: 0 };
        this.placed.set(key, st);
      }
      const live = st.id ? this.enemies.get(st.id) : undefined;
      if (live && st.sig !== sig) {
        this.remove(live.id);
        st.id = null;
      } else if (live) {
        if (live.skinColor !== skinColor) {
          live.skinColor = skinColor;
          this.applyRigSkin(live);
        }
        if (st.pose !== pose) {
          // Moved (editor gizmo): follow in place
          st.pose = pose;
          live.pos.set(def.position[0], def.position[1], def.position[2]);
          if (live.wall) live.pos.addScaledVector(live.up, radiusOf(live.kind)); // def.position is the wall contact point
          else if (!flies(live.kind)) live.pos.y += radiusOf(live.kind);
          live.home.copy(live.pos);
          live.anchor.copy(live.pos);
          live.yaw = (def.rotation[1] * Math.PI) / 180;
          if (live.wall) this.initWallFace(live, live.yaw);
          this.placeBody(live);
        }
        continue;
      } else if (st.id) {
        // Killed
        st.id = null;
        st.readyAt = def.respawn > 0 ? this.time + def.respawn : Infinity;
        if (st.readyAt === Infinity && def.clearFlag) killedFlags.set(def.clearFlag, zone);
      }
      st.sig = sig;
      st.pose = pose;
      if (!editing) {
        if (currentZone && zone !== currentZone) continue; // only the player's zone runs placed enemies
        if (this.time < st.readyAt) continue;
        if (Math.hypot(feet.x - def.position[0], feet.y - def.position[1], feet.z - def.position[2]) > def.activation) continue;
      }
      const [id] = this.spawn(def.enemy, new THREE.Vector3(...def.position), 1, 0, null, {
        exact: true,
        skinColor,
        frozen: def.ai === 'idle',
        aware: def.ai === 'combat',
        aggro: def.aggro,
        patrol: def.ai === 'patrol' ? this.resolvePatrol(key, def) : null,
        yaw: (def.rotation[1] * Math.PI) / 180,
        wallNormal: def.wallNormal ? new THREE.Vector3(...def.wallNormal) : undefined,
        drop: def.drop,
        dropWeapon: def.dropWeapon,
      });
      st.id = id;
    }
    for (const [key, st] of this.placed) {
      if (seen.has(key)) continue;
      if (st.id) this.remove(st.id);
      this.placed.delete(key);
    }
    for (const [flag, zone] of killedFlags) {
      if (this.placedFlagCleared(flag, zone)) this.onClearFlag?.(flag);
    }
  }

  /** Every placed enemy of a `clearFlag` group in `zone` exists, was spawned and is dead for good. */
  private placedFlagCleared(flag: string, zone: string) {
    const prefix = `${zone}/`;
    let any = false;
    for (const { key, def } of this.world.entitiesOf('enemy')) {
      if (def.type !== 'enemy' || def.clearFlag !== flag || !key.startsWith(prefix)) continue;
      any = true;
      const st = this.placed.get(key);
      if (!st || st.id !== null || st.readyAt !== Infinity) return false;
    }
    return any;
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
        for (const shape of e.hitShapes) {
          const line = new THREE.LineSegments(shape.type === 'sphere' ? a.sphere : a.box, a.material);
          line.position.set(shape.p[0], shape.p[1], shape.p[2]);
          if (shape.type === 'sphere') line.scale.setScalar(shape.r);
          else {
            line.scale.set(shape.half[0] * 2, shape.half[1] * 2, shape.half[2] * 2);
            line.quaternion.set(shape.q[0], shape.q[1], shape.q[2], shape.q[3]);
          }
          g.add(line);
        }
        g.traverse((o) => ((o.frustumCulled = false), (o.renderOrder = 999)));
        this.scene.add(g);
        this.hitboxViews.set(e.id, g);
      }
      g.position.copy(e.pos);
      g.quaternion.copy(this.orient(e, _hitQuat));
    }
  }

  /** Spawner entities' editor markers and spawner state (tools). */
  state() {
    const byKind = Object.fromEntries(ALL_KINDS.map((k) => [k, 0])) as Record<EnemyKind, number>;
    let aware = 0;
    for (const e of this.enemies.values()) byKind[e.kind]++, (aware += +e.aware);
    const list = [...this.enemies.values()].map((e) => ({ id: e.id, hp: e.hp, armor: e.armor, pos: e.pos.toArray().map((n) => +n.toFixed(2)), aware: e.aware, eye: supportsEnemySkin(e.kind) ? sentinelEyeState(e) : undefined, heat: +e.heat.toFixed(2), speed: +e.vel.length().toFixed(2), broken: e.broken || undefined, held: e.held || undefined, drop: e.drop || undefined, script: e.script ? (e.script.done ? 'done' : 'flying') : undefined }));
    const spawners = Object.fromEntries([...this.spawners].map(([k, s]) => [k, { active: s.active, alive: s.alive.size, cleared: s.cleared, managed: !!s.managed }]));
    return { alive: byKind, aware, bolts: this.bolts.length, stats: { ...this.stats }, enemies: list, spawners };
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
