// Emberclaw Leviathan: a giant crab with five breakable shell plates over a glowing meat layer, a weak-point
// glowing eye in its head (the model's own eye) and two invulnerable claws that shield it from the front.
//
// Parts (all shapes ride the boss's one kinematic body; coordinates below are boss-root local, already scaled):
//   core        HP pool of the creature (only the eye and flesh damage feed it). Not a shape.
//   shell1..5   walkable shell decks: each plate is a grid of sloped slab hulls following the top of its ShellN
//               mesh (so the player can stand and walk on the carapace), all mapped to that plate part. Each
//               plate has its own HP pool; breaking it hides its mesh, destroys every slab and exposes the
//               flesh sphere underneath. There is no separate convex shell collider: the slabs are the shell's
//               hitboxes too, so looking and standing on the shell always agree. Only heavy single hits
//               (> armorMinHit) hurt plates: light weapons bounce off the shell.
//   flesh1..5   soft tissue under each plate. Only targetable while that plate is broken; regular damage, or
//               double once every plate is gone (fleshBrokenMult). Under every shell deck is a permanent,
//               full-plate flesh deck (following the Flesh mesh) that stays when the armour breaks: the player
//               can stand on it (no falling through) but it burns them while they do (fleshBurn), and shots on it
//               hurt the flesh weak point.
//   eye         critical spot on the crab's own glowing eye in the head: 2x damage from all weapons. Once
//               eyeCapFraction of the core's max HP has been dealt through it, the crab covers the eye with a
//               claw (eyeCovered): the claw shields it while closed and opens into a look-through pincer pose
//               during the beam attack, exposing the eye as a weak point again (no damage cap once exposed).
//               Doubles as the laser-beam origin (Part.local).
//   claw1..2    boxes over the pincers. Invulnerable blockers: shots stop on them with no damage.
//   body        torso sphere (not a part): blocks shots. A rider on any shape of this boss is carried with it
//               as it creeps and turns.
//
// Behaviour & animation (procedural rig in ember-rig.ts; the glTF clips are not used):
// The boss holds the arena center through phase 1 (turning to face the player, walking back after a pincer
// lunge). After the initial (66% HP) slam it retreats for phases 2-3 around a ring of ~0.65 × arenaRadius from
// the arena center, staying on the opposite side of the arena from the player and strafing sideways with a
// crab-leg scuttle while facing the player.
// Attacks:
//   beam    from range: charge 0.9 s with light-gathering motes at the eye (no ground warning line), then the
//           beam fires. If the player is on the ground it starts right in front of the crab's feet and slowly sweeps
//           outward across the floor to the arena edge, ending as it reaches the edge; if the player is airborne it
//           locks onto their position at fire time (no tracking, so moving dodges it). The beam ends at geometry
//           contact when it hits, otherwise runs far past the visible arena; standing in the beam ticks damage. If the eye is covered, the blocking claw opens into its look-through pose
//           around the eye for the whole beam attack, exposing the eye as a weak point while it fires.
//   pincer  when the player comes inside pincer.trigger: the crab scuttles forward a little, opens the chosen claw
//           wide, swings it across the front and snaps the jaws shut to squish the player (damage + knockback).
//   smash   every time it loses a third of its health (66%, 33%, and death): scuttles to the arena center, tips
//           back looking up with both claws raised, then slams them down into the floor (ground shockwave hurts
//           players near the center). Every arena slam launches the player on a guided arc to the nearest
//           lower-level ramp circling the arena, aimed at the center. The final (death) slam also smashes the
//           glass floor and drops the crab onto the grinder below before the arena completes.
// Once the eye has taken its cover threshold of damage a claw shields it, alternating left/right throughout the
// fight and opening into a look-through pose whenever the crab fires its eye beam.
// While the player stands on the crab it makes no normal attacks: instead it spawns crawlers on the shell near
// them and an extra seahorse, and regular 10 s waves (crawlers + seahorses) scale with the HP phase (100-66, 66-33, 33-0).

import * as THREE from 'three/webgpu';
import { BOSS_CATEGORY, type BossCalloutEvent, type BossSystem } from './bosses';
import { CreatureBoss, type BossPart } from './creature';
import { EmberRig, makePose, resetPose, type EmberClawPose } from './ember-rig';
import { isCharacterOutline, type Entity } from '@game/engine';
import { WEAPONS, type WeaponId } from '../combat/weapons';
import { NO_ENEMIES, closestSegmentSegment } from '../enemies/enemies';
import { mergedRestGeometry, prefractureReady, readySet, type FractureSet } from '../fracture/fracture';
import { tuning as moveTuning } from '../pmove';
import { planEmberRampLaunch } from './emberclaw-ramp';
import { warmModel, type GLTF } from '../assets';
import type { ParticleEffect } from 'elate-particles/three';

type BossDef = Extract<Entity, { type: 'boss' }>;

export const emberclawTuning = {
  plates: 5,
  /** Center of the crab's own glowing eye in raw model units (X right, Y back, Z up, front = -Y) and the hit
   *  sphere radius around it; scaled by the model scale. The laser beam also starts from this point. */
  eyeRaw: [0, -0.315, 0.042] as [number, number, number],
  eyeRadiusRaw: 0.085,
  /** Damage multipliers on the core pool. The eye is the critical spot (2x); once eyeCapFraction of the core's
   *  max HP has been dealt through it, a claw covers the eye (shielding it while closed and opening while the
   *  crab beams). Soft tissue under a broken plate takes regular damage, doubled once every plate is gone. */
  eyeMult: 2.0,
  fleshMult: 1.0,
  fleshBrokenMult: 2.0,
  eyeCapFraction: 1 / 3,
  /** Single hits at or below this (machine gun 10, shotgun pellets 15, plasma 20, flame ticks) bounce off the
   *  shell plates: only heavy hits (railgun, rockets, melee) break armor. Weak spots take any weapon. */
  armorMinHit: 20,
  /** High-ground hint: in fight phases 2-3, shots into a claw build heat (1 per hit tick) and decay per second.
   *  At `heat`, the companion suggests the pink ramp jump pads; only while the player is low (boss pos + height). */
  highGroundHint: { heat: 8, decay: 2.5, playerHeight: 12 },
  attacks: {
    firstDelay: 2.4,
    /** Beam cooldown: after a beam ends, the next beam waits a random roll in this 10-15 s window. */
    beamDelay: [10, 15] as [number, number],
    /** Idle gap after a pincer attempt (s). */
    pincerDelay: [1.7, 2.7] as [number, number],
    /** Idle gap after a smash or cancelled attack (s). */
    delay: [3.5, 5.5] as [number, number],
    /** When the player comes inside claw range while idle, the next pincer starts within this many seconds. */
    rushDelay: 0.5,
  },
  /**
   * Arena positioning after the initial 66% HP slam (phases 2-3): the boss backs away from the player around a
   * ring of `fraction` × arenaRadius from the arena center, staying on the opposite side of the arena from the
   * player, facing the player (a sideways crab strafe) while its legs scuttle. 0.65 of the 59 m arena radius is
   * ≈ 38 m. During phase 1 it holds the arena center instead.
   */
  ring: {
    fraction: 0.65,
    /** Tangential strafe speed around the ring (m/s). */
    speed: 4.25,
    /** How quickly it corrects its radius back onto the ring (m/s). */
    radialSpeed: 4.25,
    /** Tangential speed per radian of angle error (1 = full speed at ~0.45 rad error). */
    angularGain: 2.2,
    /** Facing turn rate toward the player (rad/s). */
    turnRate: 1.15,
    /** The player within this distance of the arena center does not pick a new opposite side. */
    centerDeadzone: 3,
  },
  beam: {
    charge: 0.9, // eye-gather particle charge (no aiming warning line)
    sweep: 2.2, // entire beam fire: grounded contact sweeps slowly from startDistance to the arena edge, then ends
    /** Grounded sweep starts this far in front of the crab's feet (m). */
    startDistance: 14,
    /** If the beam doesn't hit geometry, draw it this far (m): past the arena and visible space. */
    maxLength: 5000,
    radius: 0.75, // damage radius around the beam line (m)
    tick: 0.25, // seconds between damage ticks while the player is in the beam
    damage: 10, // per tick
  },
  /**
   * Pincer grab when the player runs in close: the crab scuttles a little forward during the wind-up, opens
   * the chosen claw wide, swings it across the front and snaps the jaws shut to squish the player.
   */
  pincer: {
    /** Distance from boss center that counts as "too close" (× model scale; 0.6 = 25 m). */
    trigger: 0.6,
    telegraph: 0.95,
    swing: 0.34,
    close: 0.28,
    recover: 0.5,
    /** Turn rate toward the locked lunge direction during the wind-up (rad/s). */
    turnRate: 3.0,
    /** Forward scuttle during the wind-up (× model scale; 0.22 ≈ 9 m). */
    lunge: 0.22,
    damage: 32,
    knockback: 14,
    up: 7,
    /** Pincer volume in boss-local horizontal space, × model scale: forward from 0.15 to `reach`; on the
     *  attacking claw's side from sideMin (past the centerline) to sideMax; only below maxHeight. */
    reach: 1.12,
    sideMin: -0.12,
    sideMax: 0.72,
    maxHeight: 0.55,
  },
  /**
   * Phase-change and death smash: the crab scuttles to the center of the arena, tips back looking up with both
   * claws raised, then slams them down into the floor. Every slam launches the player on a guided arc onto the
   * nearest lower-level ramp aimed at the center; if no ramps are loaded, a phase slam falls back to its ground
   * shockwave. On death the slam also breaks the glass and drops the crab onto the grinder below.
   */
  smash: {
    moveSpeed: 22, // m/s back to the arena center
    moveMax: 3,
    rear: 1.15,
    finalRear: 1.45,
    slam: 0.2,
    recover: 0.7,
    damage: 35,
    radius: 22, // shockwave radius around the arena center (m)
    maxHeight: 14, // player above floor + this is safe (e.g. riding the shell)
    knockback: 15,
    up: 8,
    fallGravity: 30, // dying fall toward the grinder (m/s²)
    fallDepth: 29, // drop from the floor to the grinder wheels (m)
    grindTime: 0.7, // seconds ground up in the pit before the boss is removed
  },
  /** After the eye takes its cover threshold, a claw shields it (alternating left/right throughout the fight). */
  eyeBlock: {
    swapEvery: 7,
    blendRate: 3.2,
    /** Blend rate into/out of the open look-through pose while the beam attack runs. */
    openBlendRate: 6.5,
    /**
     * Closed shield pose per claw. The rig's left/right pincers are not exact mirrors, so each side has its own
     * angles: L (player's right) folds across the eye from the side; R (player's left) comes in at an angle and
     * twists so its jaws face the player instead of turning sideways into the head.
     */
    closed: {
      L: { raise: 0.55, inward: -0.15, roll: 0, open: 0.06, palmPitch: 0.55, palmYaw: 1.15 },
      R: { raise: 1.261, inward: 0.144, roll: 1.45, open: 0.06, palmPitch: -0.756, palmYaw: -0.506 },
    },
    /**
     * Open look-through pose per claw for the beam attack: the pincer sits beside the eye with its mouth facing
     * the player, jaws open in the screen plane so the eye is visible and shootable through the gap.
     */
    open: {
      // Jaws closed down around the eye (small open value) so each pincer hugs the eye in a tight ring/gap.
      // L is the approved pose; R sits further inside with its wrist rotated so the top of the claw tips down.
      L: { raise: 0.019, inward: -0.235, roll: -0.594, open: 0.1, palmPitch: 0.112, palmYaw: 0.698 },
      R: { raise: 1.385, inward: 0.28, roll: 1.02, open: 0.05, palmPitch: -1.24, palmYaw: -0.878 },
    },
  },
  adds: {
    waveEvery: 10,
    /** Regular waves by fight phase (HP above 66% / 33% / 0%): crawlers + seahorses. */
    waves: [
      { crawlers: 2, seahorses: 1 },
      { crawlers: 4, seahorses: 2 },
      { crawlers: 8, seahorses: 3 },
    ],
    /** While the player stands on the shell: crawlers on the deck near them, plus an extra seahorse. */
    topCrawlersEvery: 2,
    topCrawlers: 2,
    topSeahorsesEvery: 5,
    topSeahorses: 1,
    /** Spawn ring radius around the boss (× model scale) for regular-wave crawlers and the seahorse fallback. */
    spawnRing: { crawlers: 0.6, seahorses: 0.9 },
    /**
     * Seahorses spawn around the boss itself (never behind the player around the arena), then fly out around it
     * to their firing spots: horizontal distance from the boss center × model scale, height above the basin floor,
     * and the sector around the boss facing the player that is skipped (`sideAngle` rad away from it) so they
     * emerge from its flanks/back rather than popping in between it and the player.
     */
    seahorseSpawn: {
      radius: [0.55, 0.95] as [number, number], // ≈23–40 m from the boss center (around its body and legs)
      height: [5, 14] as [number, number], // m above the floor: roughly the seahorse's flying altitude
      sideAngle: 1.05, // rad from the boss->player direction kept clear
      playerClear: 16, // m: extra cost for spawning within this of the player
      tries: 64,
    },
  },
  /** Claw hit boxes in raw model units: X ranges of the two pincers, shared Y (front) and Z (height) ranges. */
  clawX: [[0.15, 0.61], [-0.61, -0.15]] as [number, number][],
  clawY: [-0.94, -0.42] as [number, number],
  clawZ: [-0.34, 0.07] as [number, number],
  /** Torso blocker sphere (raw model units). */
  torsoRaw: [0, 0.28, -0.02] as [number, number, number],
  torsoRadiusRaw: 0.3,
  /** Leg colliders: capsule segments [head x,y,z, tail x,y,z] in raw model units (from the rig's leg bones, rest
   *  pose) and the capsule radius. Colliders block the player; they are not standable (landing on one bounces). */
  legSegmentsRaw: [
    [0.422, 0.021, -0.053, 0.62, -0.199, -0.192], // Leg.1 upper L
    [0.62, -0.199, -0.192, 0.743, -0.345, -0.457], // Leg.1 lower L
    [0.404, 0.303, -0.054, 0.684, 0.147, -0.15], // Leg.2 upper L
    [0.684, 0.147, -0.15, 0.871, 0.193, -0.423], // Leg.2 lower L
    [0.405, 0.239, -0.107, 0.627, 0.355, -0.173], // Leg.3 upper L
    [0.627, 0.355, -0.173, 0.781, 0.454, -0.355], // Leg.3 lower L
    [0.435, 0.467, -0.085, 0.534, 0.627, -0.221], // Leg.4 upper L
    [0.534, 0.627, -0.221, 0.609, 0.76, -0.395], // Leg.4 lower L
    [-0.418, 0.024, -0.06, -0.624, -0.198, -0.19], // Leg.1 upper R
    [-0.624, -0.198, -0.19, -0.741, -0.344, -0.461], // Leg.1 lower R
    [-0.395, 0.312, -0.054, -0.687, 0.153, -0.148], // Leg.2 upper R
    [-0.687, 0.153, -0.148, -0.877, 0.193, -0.433], // Leg.2 lower R
    [-0.411, 0.4, -0.074, -0.628, 0.356, -0.173], // Leg.3 upper R
    [-0.628, 0.356, -0.173, -0.773, 0.449, -0.345], // Leg.3 lower R
    [-0.436, 0.479, -0.081, -0.536, 0.624, -0.218], // Leg.4 upper R
    [-0.536, 0.624, -0.218, -0.605, 0.755, -0.386], // Leg.4 lower R
  ] as [number, number, number, number, number, number][],
  legRadiusRaw: 0.055,
  /** Landing on a leg or pincer: bounce up and outward (m/s) away from the boss instead of standing on it. */
  limbBounce: { up: 8.5, out: 7.0 },
  fleshPulse: { base: 1.25, amp: 0.25, speed: 4.2 },
  /** Walkable shell deck: grid cell size, slab thickness and upward bias in raw model units (× model scale). */
  deckCellRaw: 0.06,
  deckThicknessRaw: 0.02,
  deckBiasRaw: 0.004,
  /** Permanent flesh deck under each shell plate: slab thickness/bias, fallback drop below the shell, and
   *  the minimum gap kept under the intact shell deck (raw model units, × model scale). */
  fleshDeckThicknessRaw: 0.02,
  fleshDeckBiasRaw: 0.004,
  fleshDeckDropRaw: 0.05,
  fleshDeckMinGapRaw: 0.012,
  /** Radius around a grid node used to sample the Flesh mesh surface (raw model units, × model scale). */
  fleshSampleRadiusRaw: 0.08,
  /** Standing on exposed flesh: damage per second applied in ticks of `tick` s. */
  fleshBurn: { dps: 30, tick: 0.4 },
  /** A broken shell plate fractures into Voronoi pieces (prefractured in the worker) that blast outward, then
   *  shrink and fizzle away instead of dropping giant debris boxes. */
  plateShatter: {
    pieces: 12,
    seed: 17,
    speed: 7.5,
    up: 5.5,
    spin: 3.5,
    life: 2.3,
    fizzle: 0.8,
    shrink: 1,
    core: 0xff8a4a,
    density: 0.8,
  },
};

/**
 * True for weapons whose direct hit is heavy enough to break shell plates (Packet Burst rockets, Kill Process
 * railgun, Zero Day). Reduced hits from them (e.g. Packet Burst splash falloff) are still heavy-weapon hits and
 * must never trigger the light-arms hint.
 */
function isHeavyWeapon(weapon: WeaponId | undefined) {
  if (!weapon) return false;
  const w = WEAPONS[weapon];
  const hit = w.kind === 'flame' ? 0 : w.kind === 'projectile' ? Math.max(w.damage, w.splashDamage) : w.damage;
  return hit > emberclawTuning.armorMinHit;
}

const smooth01 = (k: number) => {
  const x = THREE.MathUtils.clamp(k, 0, 1);
  return x * x * (3 - 2 * x);
};
const lerp = THREE.MathUtils.lerp;

/** A small reusable easing helper for the claw-smash stages. */
const easeIn2 = (k: number) => {
  const x = THREE.MathUtils.clamp(k, 0, 1);
  return x * x;
};

/** Raw model space (X right, Y back, Z up) to boss-root local space (after glTF Y-up, scale, lift and the
 *  model's π yaw: local = (-x·s, z·s + lift, y·s)). */
export function emberRawToLocal(x: number, y: number, z: number, scale: number, lift: number) {
  return new THREE.Vector3(-x * scale, z * scale + lift, y * scale);
}

/** Yield to the next animation frame (or a macrotask when there is no rAF, e.g. headless script runs). */
const nextFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });

/** Uniform XZ spatial hash over flat xyz triples for the boss deck sampling (O(1) local neighbourhoods). */
interface PointGrid {
  minX: number;
  minZ: number;
  cell: number;
  bw: number;
  bh: number;
  buckets: Map<number, number[]>;
}

function buildPointGrid(pts: number[], cell: number): PointGrid {
  const c = Math.max(cell, 1e-4);
  if (!pts.length) return { minX: 0, minZ: 0, cell: c, bw: 0, bh: 0, buckets: new Map() };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let k = 0; k < pts.length; k += 3) {
    if (pts[k] < minX) minX = pts[k];
    if (pts[k] > maxX) maxX = pts[k];
    if (pts[k + 2] < minZ) minZ = pts[k + 2];
    if (pts[k + 2] > maxZ) maxZ = pts[k + 2];
  }
  const bw = Math.max(1, Math.ceil((maxX - minX) / c));
  const bh = Math.max(1, Math.ceil((maxZ - minZ) / c));
  const buckets = new Map<number, number[]>();
  const n = pts.length / 3;
  for (let p = 0; p < n; p++) {
    const bx = Math.min(bw - 1, Math.max(0, Math.floor((pts[p * 3] - minX) / c)));
    const bz = Math.min(bh - 1, Math.max(0, Math.floor((pts[p * 3 + 2] - minZ) / c)));
    const key = bz * bw + bx;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(p);
  }
  return { minX, minZ, cell: c, bw, bh, buckets };
}

function forEachNearPoint(g: PointGrid, x: number, z: number, r: number, fn: (p: number) => void) {
  if (!g.bw || !g.bh) return;
  const bx0 = Math.max(0, Math.floor((x - r - g.minX) / g.cell));
  const bx1 = Math.min(g.bw - 1, Math.floor((x + r - g.minX) / g.cell));
  const bz0 = Math.max(0, Math.floor((z - r - g.minZ) / g.cell));
  const bz1 = Math.min(g.bh - 1, Math.floor((z + r - g.minZ) / g.cell));
  for (let bz = bz0; bz <= bz1; bz++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const list = g.buckets.get(bz * g.bw + bx);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) fn(list[i]);
    }
  }
}

/** Append source positions transformed by `m` to `out` (xyz triples), optionally expanding `box`. */
function appendTransformedPositions(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  m: THREE.Matrix4,
  out: number[],
  box?: THREE.Box3,
  scratch?: THREE.Vector3,
) {
  const e = m.elements;
  const count = attr.count;
  const pa = attr as THREE.BufferAttribute;
  const interleaved = (attr as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute === true;
  const arr = interleaved ? null : (pa.array as ArrayLike<number> | undefined);
  for (let i = 0; i < count; i++) {
    const x = arr ? arr[i * 3] : attr.getX(i);
    const y = arr ? arr[i * 3 + 1] : attr.getY(i);
    const z = arr ? arr[i * 3 + 2] : attr.getZ(i);
    const wx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const wy = e[1] * x + e[5] * y + e[9] * z + e[13];
    const wz = e[2] * x + e[6] * y + e[10] * z + e[14];
    out.push(wx, wy, wz);
    if (box && scratch) box.expandByPoint(scratch.set(wx, wy, wz));
  }
}

interface EmberPart extends BossPart {
  /** Plate index 0..4 on plate and flesh parts. */
  plate?: number;
  /** Shell meshes of this plate (a glTF multi-primitive mesh loads as a group with one skinned mesh per material). */
  meshes?: THREE.Mesh[];
  /** First shell material (the textured one, not ShellSeam) for the hit flash. */
  material?: THREE.MeshStandardMaterial;
  material0?: { emissive: THREE.Color; intensity: number };
  /** Every cloned material on the mesh (main + dark ShellSeam), for disposal. */
  materials?: THREE.Material[];
  size?: THREE.Vector3;
  /** Dedicated material for the broken-plate fracture pieces (outlives the boss's plate materials). */
  shatterMaterial?: THREE.MeshStandardMaterial;
  /** Prefracture cache key for this plate's raw rest geometry, and its prefracture job. */
  shatterKey?: string;
  shatterPromise?: Promise<FractureSet>;
  shatterUsed?: boolean;
  shatterDisposed?: boolean;
}

interface DeckGrid {
  minX: number;
  minZ: number;
  nx: number;
  nz: number;
  cx: number;
  cz: number;
  nodes: (number | null)[];
}

const FLASH = new THREE.Color(0xffe2b0);
const UP_Y = new THREE.Vector3(0, 1, 0);
/** Everything except the crab's own colliders (beam clipping rays). Computed lazily: BOSS_CATEGORY lives in
 *  bosses.ts, which imports this module (reading it at module top level would hit the import cycle's TDZ). */
const notBossMask = () => (0xffffffff ^ BOSS_CATEGORY) >>> 0;

export class EmberclawBoss extends CreatureBoss {
  declare parts: EmberPart[];
  private fleshMaterial?: THREE.MeshStandardMaterial;
  private fleshBase = emberclawTuning.fleshPulse.base;
  // Assigned by buildParts (called from the base constructor, before subclass field initializers would run).
  declare private torsoShape: number;
  declare private legShapes: number[];
  private burnT = 0;
  // ---- fight mechanics ----
  /** Core HP taken through the eye so far (threshold at maxHp * eyeCapFraction triggers the claw shield). */
  private eyeDamage = 0;
  private eyeCovered = false;
  private attackMode: 'idle' | 'beam' | 'pincer' | 'smash' | 'dying' = 'idle';
  private attackStage: 'charge' | 'fire' | 'windup' | 'swing' | 'close' | 'recover' | 'move' | 'rear' | 'slam' | 'fall' = 'charge';
  /** Seconds until the next attack starts. */
  private attackT = 2.4;
  /** Seconds until the next beam attack is allowed (10-15 s rolled after each beam). */
  private beamCooldown = 0;
  private attackClock = 0;
  private swipeSide: 1 | -1 = 1;
  private swipeHit = false;
  private pincerDir = new THREE.Vector3(0, 0, 1);
  private pincerMoved = 0;
  // Smash / death
  private pendingSmash = false;
  /** The active arena smash is one of the boss's normalized slams (all of them launch the player to a ramp). */
  private smashLaunch = false;
  /** The current non-final smash's floor slam has already impacted (set in smashImpact, cleared in startSmash). */
  private smashSlamDone = false;
  private phaseSmashes = 0;
  /**
   * Which phase HP floor is in force: 1 = 66% until the phase-2 slam lands, 2 = 33% until the phase-3 slam lands,
   * 3 = 0% (death). Core HP is clamped at the floor until the matching slam impacts (`smashImpact` advances it).
   */
  private phaseStage: 1 | 2 | 3 = 1;
  /** True after the initial (66% HP) slam finishes: from then on (phases 2-3) the crab backs away around the ring. */
  private retreating = false;
  private dying = false;
  private deathDone = false;
  private deathDrop = 0;
  private fallV = 0;
  private grinderHit = false;
  private grindT = 0;
  // Eye-block claw (alternates when covered)
  private blockSide: 1 | -1 = 1;
  private blockSwapT = 0;
  private blockBlendL = 0;
  private blockBlendR = 0;
  /** 0 = closed block pose over the eye, 1 = open look-through pincer pose (beam attack). */
  private blockOpenBlend = 0;
  // Procedural skeleton animation
  private rig?: EmberRig;
  private readonly pose = makePose();
  private gaitPhase = 0;
  private gaitAmt = 0;
  private baseModelY = 0;
  private baseModelRotX = 0;
  private baseModelRotZ = 0;
  private beamMode: 'ground' | 'air' = 'ground';
  private beamDir = new THREE.Vector3(1, 0, 0);
  private beamStartDist = 0;
  private beamEdgeDist = 0;
  private beamFloorY = 0;
  /** Airborne beam: player position locked at fire time (never tracks after the shot starts). */
  private beamAim = new THREE.Vector3();
  /** Light-gathering particle effect at the eye during the charge (follows the eye, released at fire). */
  private eyeChargeFx?: ParticleEffect;
  /** World-space end of the beam this tick (contact point, or far past the arena when it hits nothing). */
  private beamTip = new THREE.Vector3();
  private beamTickT = 0;
  private stopBeamSound?: () => void;
  private stopMeltSound?: () => void;
  private beamGroup = new THREE.Group();
  private beamOuter!: THREE.Mesh;
  private beamCore!: THREE.Mesh;
  private beamGeom!: THREE.CylinderGeometry;
  private waveT = 10;
  private topCrawlerT = 1.2;
  private topSeahorseT = 2.5;
  /** Adds waiting to spawn, drained one per fixed tick (see updateAdds). */
  private pendingCrawlers = 0;
  private pendingSeahorses = 0;
  private pendingTopCrawlers = 0;
  private pendingTopSeahorses = 0;
  private addsDrainT = 0;
  /** Counters for tests and tuning (BossSystem.state() → stats). */
  fightStats = { beams: 0, beamHits: 0, swipes: 0, swipeHits: 0, smashes: 0, smashHits: 0, rampLaunches: 0, crawlers: 0, seahorses: 0, topCrawlers: 0, topSeahorses: 0 };
  /** Live add ids spawned by the fight (killed together once the boss is ground up below the arena). */
  private addIds = new Set<string>();
  /** One-time companion mechanic callouts already sent this fight. */
  private calloutsSent = new Set<BossCalloutEvent>();
  /** Eye-shield callout deferred until the phase smash's floor slam has hit and the player has landed. */
  private eyeShieldCalloutPending = false;
  private eyeShieldSlamSeen = false;
  /** Sustained fire into a claw in phases 2-3 (high-ground suggestion heat; decays each tick). */
  private clawHeat = 0;
  private lastClawHitTime = -Infinity;

  /** Tell the game a one-time boss mechanic beat happened (the companion queues the matching bark). */
  private callout(event: BossCalloutEvent) {
    if (this.calloutsSent.has(event)) return;
    this.calloutsSent.add(event);
    this.sys.onCallout?.(event);
  }

  /** Emit the eye-shield callout held back for a phase smash once its slam has landed and the player is grounded. */
  private updatePendingCallouts() {
    if (!this.eyeShieldCalloutPending || !this.eyeShieldSlamSeen) return;
    if (this.sys.player.state === 'air') return;
    this.eyeShieldCalloutPending = false;
    this.callout('emberclaw_eye_shield');
  }

  /**
   * A player shot hit a claw (an invulnerable blocker). In phases 2-3, sustained fire into the claw (not once
   * per pellet and only while low) builds heat until the companion suggests the pink ramp jump pads for higher ground.
   */
  noteClawHit() {
    if (this.phase === 'dormant' || this.phase === 'defeated' || this.dying || this.fightPhase < 2) return;
    if (this.time === this.lastClawHitTime) return; // one count per fixed tick (shapeOwner is called twice per hit)
    this.lastClawHitTime = this.time;
    const t = emberclawTuning.highGroundHint;
    if (this.sys.player.position.y >= this.pos.y + t.playerHeight) return; // already up on a ramp or the shell
    this.clawHeat += 1;
    if (this.clawHeat >= t.heat) {
      this.clawHeat = 0;
      this.callout('emberclaw_high_ground');
    }
  }

  constructor(id: string, def: BossDef, sys: BossSystem) {
    super(id, def, 'emberclawLeviathan', sys);
    // Beam visuals (world space, shown only while the beam attack runs): an additive glowing cylinder + core.
    this.beamGeom = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    const beamMat = (color: number, opacity: number) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.beamOuter = new THREE.Mesh(this.beamGeom, beamMat(0xffb347, 0.85));
    this.beamCore = new THREE.Mesh(this.beamGeom, beamMat(0xfff3d0, 1));
    for (const m of [this.beamOuter, this.beamCore]) {
      m.frustumCulled = false;
      m.visible = false;
      m.renderOrder = 5;
    }
    this.beamGroup.add(this.beamOuter, this.beamCore);
    this.beamGroup.visible = false;
    this.sys.scene.add(this.beamGroup);
  }

  protected override awake() {
    super.awake();
    this.sys.combat.sfx.playEmberWake(this.pos);
    const t = emberclawTuning;
    this.attackT = t.attacks.firstDelay;
    this.beamCooldown = 0;
    this.retreating = false;
    this.pendingSmash = false;
    this.smashSlamDone = false;
    this.eyeShieldCalloutPending = false;
    this.eyeShieldSlamSeen = false;
    this.phaseStage = 1;
    this.waveT = t.adds.waveEvery;
    this.topCrawlerT = 1.2;
    this.topSeahorseT = 2.5;
    this.pendingCrawlers = this.pendingSeahorses = this.pendingTopCrawlers = this.pendingTopSeahorses = 0;
    this.addsDrainT = 0;
    this.clawHeat = 0;
    this.lastClawHitTime = -Infinity;
  }

  protected override buildParts() {
    const p = this.profile, stats = this.stats, t = emberclawTuning;
    const plateHp = Math.max(1, Math.round(stats.armor / t.plates));
    const parts: EmberPart[] = [];
    // parts[0] is the core HP pool (CreatureBoss.hp reads parts[0].hp)
    parts.push({ id: this.id + ':core', kind: 'core', hp: stats.hp, max: stats.hp, shape: -1, local: new THREE.Vector3(0, p.lift, 0), radius: p.radius, alive: true, flash: 0, corrupt: 0 });
    for (let i = 0; i < t.plates; i++) {
      parts.push({ id: `${this.id}:shell${i + 1}`, kind: 'plate', plate: i, hp: plateHp, max: plateHp, shape: -1, local: new THREE.Vector3(), radius: 0, alive: true, flash: 0, corrupt: 0 });
      parts.push({ id: `${this.id}:flesh${i + 1}`, kind: 'flesh', plate: i, hp: stats.hp, max: stats.hp, shape: -1, local: new THREE.Vector3(), radius: 0, alive: true, flash: 0, corrupt: 0 });
    }
    // Eye weak point (always hittable from the front)
    const eyeLocal = emberRawToLocal(t.eyeRaw[0], t.eyeRaw[1], t.eyeRaw[2], p.scale, p.lift);
    const eyeR = t.eyeRadiusRaw * p.scale;
    const eyeShape = this.sys.physics.addSphere(this.body, eyeR, { category: BOSS_CATEGORY, density: 0 }, eyeLocal);
    parts.push({ id: this.id + ':eye', kind: 'eye', hp: stats.hp, max: stats.hp, shape: eyeShape, local: eyeLocal, radius: eyeR, alive: true, flash: 0, corrupt: 0 });
    // Claws: invulnerable blockers in front of the body
    const [y0, y1] = t.clawY, [z0, z1] = t.clawZ;
    t.clawX.forEach(([x0, x1], i) => {
      const center = emberRawToLocal((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, p.scale, p.lift);
      const half = { x: Math.abs(x1 - x0) * 0.5 * p.scale, y: Math.abs(z1 - z0) * 0.5 * p.scale, z: Math.abs(y1 - y0) * 0.5 * p.scale };
      const shape = this.sys.physics.addBox(this.body, half, { category: BOSS_CATEGORY, density: 0 }, { p: center, q: { x: 0, y: 0, z: 0, w: 1 } });
      parts.push({ id: `${this.id}:claw${i + 1}`, kind: 'claw', hp: stats.hp, max: stats.hp, shape, local: center, radius: Math.max(half.x, half.z), alive: true, flash: 0, corrupt: 0 });
    });
    this.parts = parts;
    this.armor = plateHp * t.plates;
    // Torso blocker (invisible shape): stops shots
    const torso = emberRawToLocal(t.torsoRaw[0], t.torsoRaw[1], t.torsoRaw[2], p.scale, p.lift);
    this.torsoShape = this.sys.physics.addSphere(this.body, t.torsoRadiusRaw * p.scale, { category: BOSS_CATEGORY, density: 0 }, torso);
    // Legs: capsule per bone segment. Solid colliders for the player (no damage, not standable: see limbBounce).
    this.legShapes = [];
    const legRadius = t.legRadiusRaw * p.scale;
    for (const [ax, ay, az, bx, by, bz] of t.legSegmentsRaw) {
      const c1 = emberRawToLocal(ax, ay, az, p.scale, p.lift);
      const c2 = emberRawToLocal(bx, by, bz, p.scale, p.lift);
      const shape = this.sys.physics.addCapsule(this.body, { c1, c2, radius: legRadius }, { category: BOSS_CATEGORY, density: 0 });
      if (shape >= 0) this.legShapes.push(shape);
    }
  }

  /** A leg capsule or a pincer box: the player collides with it but can't stand on it (landing bounces off). */
  private isLimbShape(shape: number) {
    if (shape < 0) return false;
    if (this.legShapes.includes(shape)) return true;
    return this.parts.some((p) => p.kind === 'claw' && p.alive && p.shape === shape);
  }

  private limbBounce() {
    const player = this.sys.player;
    const feet = player.position, v = player.velocity;
    const t = emberclawTuning.limbBounce;
    let ox = feet.x - this.pos.x, oz = feet.z - this.pos.z;
    const len = Math.hypot(ox, oz);
    if (len < 1e-3) {
      ox = 0;
      oz = 1;
    } else {
      ox /= len;
      oz /= len;
    }
    // Kick up and away from the boss (so you slide off the nearest outer edge); keep a little of the motion
    // you came in with.
    v.x = v.x * 0.35 + ox * t.out;
    v.z = v.z * 0.35 + oz * t.out;
    v.y = Math.max(v.y, 0) + t.up;
    player.state = 'air';
    player.groundShape = -1;
  }

  /** Every mesh of plate `i` (excluding its outline hulls). */
  private shellMeshes(model: THREE.Group, i: number): THREE.Mesh[] {
    const node = model.getObjectByName('Shell' + (i + 1));
    const out: THREE.Mesh[] = [];
    node?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !isCharacterOutline(m)) out.push(m);
    });
    return out;
  }

  /** Per-plate material clones (so one plate can flash alone) and the pulsing flesh material. Before warm-up. */
  protected override prepareModel(model: THREE.Group, _gltf: GLTF) {
    for (let i = 0; i < emberclawTuning.plates; i++) {
      const plate = this.plate(i);
      if (!plate) continue;
      // ShellN carries two materials: the shell texture and the dark ShellSeam band (a glTF mesh with two
      // primitives loads as a group holding one skinned mesh per material). Clone everything so one plate can
      // flash on its own; only the textured shell material flashes.
      for (const mesh of this.shellMeshes(model, i)) {
        const src = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean) as THREE.MeshStandardMaterial[];
        const cloned = src.map((m) => m.clone() as THREE.MeshStandardMaterial);
        mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
        for (let k = 0; k < cloned.length; k++) {
          if (!plate.material && src[k].name !== 'ShellSeam') {
            plate.material = cloned[k];
            plate.material0 = { emissive: cloned[k].emissive.clone(), intensity: cloned[k].emissiveIntensity };
          }
        }
        (plate.meshes ??= []).push(mesh);
        (plate.materials ??= []).push(...cloned);
      }
      if (plate.material && !plate.shatterMaterial) {
        plate.shatterMaterial = plate.material.clone();
        plate.shatterMaterial.name = (plate.material.name || 'Shell') + 'Shards';
      }
      // Key set now; the geometry extraction + worker job run in the background a plate per frame below so the
      // model-load turn never merges 5 shell meshes in one main-thread block.
      if (!plate.shatterKey) {
        const shatter = emberclawTuning.plateShatter;
        const seed = shatter.seed + i * 131;
        plate.shatterKey = `emberclaw:plate${i + 1}:${shatter.pieces}:${seed}`;
      }
    }
    const flesh = model.getObjectByName('Flesh') as THREE.Mesh | undefined;
    if (flesh) {
      const src = (Array.isArray(flesh.material) ? flesh.material[0] : flesh.material) as THREE.MeshStandardMaterial;
      const mat = src.clone() as THREE.MeshStandardMaterial;
      flesh.material = mat;
      mat.emissive.setHex(0xffffff);
      mat.emissiveIntensity = this.fleshBase;
      this.fleshMaterial = mat;
    }
    // Start prefracture in the background: one plate per frame while warm-up compiles the model.
    void this.prefracturePlates(model);
  }

  /** Extract each shell plate's raw rest geometry one per frame and start its Voronoi fracture worker job. */
  private async prefracturePlates(model: THREE.Group) {
    await nextFrame();
    for (let i = 0; i < emberclawTuning.plates; i++) {
      if (this.disposed) return;
      const plate = this.plate(i);
      const node = model.getObjectByName('Shell' + (i + 1));
      if (!plate?.shatterKey || !node || plate.shatterPromise) continue;
      const shatter = emberclawTuning.plateShatter;
      const seed = shatter.seed + i * 131;
      const geometry = mergedRestGeometry(node);
      plate.shatterPromise = prefractureReady(plate.shatterKey, geometry, { count: shatter.pieces, seed });
      plate.shatterPromise.catch(() => {});
      geometry.dispose();
      await nextFrame();
    }
  }

  /**
   * Build the walkable shell deck (and hitboxes) of every plate and the permanent flesh deck under it.
   * Deck sampling uses spatial point grids and the work yields to the next frame whenever ~4 ms is spent, so
   * preloading at checkpoint 2 / spawning at the cutscene cue never blocks one frame for the whole build.
   */
  protected override async setupModel(model: THREE.Group, _gltf: GLTF) {
    if (this.disposed) return;
    // Compile the beam now, not in the first shot's frame (a visible copy: hidden objects aren't compiled)
    const beam = this.beamGroup.clone(true);
    beam.traverse((o) => (o.visible = true));
    void warmModel(beam);
    const budget = { deadline: performance.now() + 4 };
    const breathe = async () => {
      if (performance.now() < budget.deadline) return;
      await nextFrame();
      budget.deadline = performance.now() + 4;
    };
    // Cache the skeleton's rest pose for our procedural animation (the glTF clips are not used).
    this.rig = new EmberRig(model);
    this.baseModelY = model.position.y;
    this.baseModelRotX = model.rotation.x;
    this.baseModelRotZ = model.rotation.z;
    const rootInv = this.root.matrixWorld.clone().invert();
    const rel = new THREE.Matrix4();
    const scratch = new THREE.Vector3();
    // Flesh mesh vertices in root-local space: the permanent underlayer follows the visible meat surface.
    const fleshPts: number[] = [];
    const fleshMesh = model.getObjectByName('Flesh') as THREE.Mesh | undefined;
    if (fleshMesh) {
      rel.multiplyMatrices(rootInv, fleshMesh.matrixWorld);
      appendTransformedPositions(fleshMesh.geometry.getAttribute('position'), rel, fleshPts);
    }
    const t = emberclawTuning, s = this.profile.scale;
    const fleshGrid = fleshPts.length ? buildPointGrid(fleshPts, t.fleshSampleRadiusRaw * s * 2) : null;
    for (let i = 0; i < t.plates; i++) {
      if (this.disposed) return;
      const meshes = this.shellMeshes(model, i);
      const plate = this.plate(i), flesh = this.fleshOf(i);
      if (!meshes.length || !plate || !flesh) continue;
      const pts: number[] = [];
      const box = new THREE.Box3();
      for (const mesh of meshes) {
        rel.multiplyMatrices(rootInv, mesh.matrixWorld);
        appendTransformedPositions(mesh.geometry.getAttribute('position'), rel, pts, box, scratch);
      }
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      plate.local.copy(center);
      plate.radius = Math.max(size.x, size.z) * 0.5;
      plate.size = size;
      plate.meshes ??= meshes;
      const grid = this.deckGrid(pts, t.deckCellRaw * s);
      await breathe();
      if (this.disposed) return;
      // Safe top layer: shell deck, destroyed with the armoured plate.
      const deck = await this.addDeckShapes(grid, t.deckThicknessRaw * s, t.deckBiasRaw * s, undefined, budget);
      if (this.disposed) return;
      if (deck.length) {
        plate.shape = deck[0];
        plate.shapes = deck.slice(1);
      } else {
        // Fallback for a degenerate plate: one flat box at the top of its bounds
        const shape = this.sys.physics.addBox(this.body, { x: size.x / 2, y: Math.max(0.2, size.y * 0.06), z: size.z / 2 }, { category: BOSS_CATEGORY, density: 0 }, { p: { x: center.x, y: box.max.y - size.y * 0.06, z: center.z }, q: { x: 0, y: 0, z: 0, w: 1 } });
        plate.shape = shape;
      }
      // Permanent layer under the shell: same footprint grid, top following the Flesh mesh; catches the player
      // (and shots) when the armour breaks, covering the whole plate instead of just one small sphere.
      const fleshTops = this.fleshDeckNodes(grid, fleshPts, fleshGrid, t, s);
      await breathe();
      if (this.disposed) return;
      flesh.shapes = await this.addDeckShapes(grid, t.fleshDeckThicknessRaw * s, 0, fleshTops, budget);
      if (this.disposed) return;
      // Flesh weak point: a sphere tucked under the middle of this plate, revealed when the plate breaks.
      flesh.local.set(center.x, center.y - size.y * 0.12, center.z);
      flesh.radius = Math.max(s * 0.12, Math.min(size.x, size.z) * 0.4);
      await breathe();
    }
  }

  /**
   * Grid over a plate's XZ bounds (root-local xyz vertices): each node is the mean height of vertices within
   * 0.8 cells (smooth roof height) or null where the plate has no coverage.
   */
  private deckGrid(pts: number[], cell: number): DeckGrid {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < pts.length; k += 3) {
      if (pts[k] < minX) minX = pts[k];
      if (pts[k] > maxX) maxX = pts[k];
      if (pts[k + 2] < minZ) minZ = pts[k + 2];
      if (pts[k + 2] > maxZ) maxZ = pts[k + 2];
    }
    const nx = Math.max(1, Math.ceil((maxX - minX) / cell));
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    const cx = (maxX - minX) / nx, cz = (maxZ - minZ) / nz;
    const r = Math.max(cx, cz) * 0.8, r2 = r * r;
    const nodes: (number | null)[] = new Array((nx + 1) * (nz + 1)).fill(null);
    const pointGrid = buildPointGrid(pts, Math.max(cx, cz, 1e-4));
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x0 = minX + i * cx, z0 = minZ + j * cz;
        let sum = 0, cnt = 0;
        forEachNearPoint(pointGrid, x0, z0, r, (pi) => {
          const k = pi * 3;
          const dx = pts[k] - x0, dz = pts[k + 2] - z0;
          if (dx * dx + dz * dz <= r2) {
            sum += pts[k + 1];
            cnt++;
          }
        });
        nodes[j * (nx + 1) + i] = cnt >= 6 ? sum / cnt : null;
      }
    }
    return { minX, minZ, nx, nz, cx, cz, nodes };
  }

  /** Permanent flesh-deck heights: sample the Flesh mesh at each covered grid node (fallback: below the shell). */
  private fleshDeckNodes(
    grid: DeckGrid,
    fleshPts: number[],
    fleshGrid: PointGrid | null,
    t: typeof emberclawTuning,
    s: number,
  ): (number | null)[] {
    const drop = t.fleshDeckDropRaw * s;
    const sampleR = t.fleshSampleRadiusRaw * s;
    const sampleR2 = sampleR * sampleR;
    const nearestR2 = sampleR2 * 4;
    const reach = Math.sqrt(nearestR2 + 1) * 1.000001;
    const shellBias = t.deckBiasRaw * s;
    const minGap = t.fleshDeckMinGapRaw * s;
    const bias = t.fleshDeckBiasRaw * s;
    const out: (number | null)[] = new Array(grid.nodes.length).fill(null);
    for (let idx = 0; idx < grid.nodes.length; idx++) {
      const shellY = grid.nodes[idx];
      if (shellY === null) continue;
      const i = idx % (grid.nx + 1), j = Math.floor(idx / (grid.nx + 1));
      const x = grid.minX + i * grid.cx, z = grid.minZ + j * grid.cz;
      let sumW = 0, sumY = 0, nearestD = nearestR2 + 1, nearestY = shellY - drop;
      if (fleshGrid) {
        forEachNearPoint(fleshGrid, x, z, reach, (pi) => {
          const k = pi * 3;
          const dx = fleshPts[k] - x, dz = fleshPts[k + 2] - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < nearestD) {
            nearestD = d2;
            nearestY = fleshPts[k + 1];
          }
          if (d2 <= sampleR2) {
            const w = 1 / (d2 + 0.25);
            sumW += w;
            sumY += fleshPts[k + 1] * w;
          }
        });
      }
      let y = sumW > 0 ? sumY / sumW : nearestD <= nearestR2 ? nearestY : shellY - drop;
      // Keep the permanent layer just below the intact shell deck so the safe top is always what you walk on.
      const maxTop = shellY + shellBias - minGap;
      if (y > maxTop) y = maxTop;
      out[idx] = y + bias;
    }
    return out;
  }

  /** Slab hulls for a deck grid (top heights from `tops`, or the grid's own heights + bias); returns shape handles. */
  private async addDeckShapes(
    grid: DeckGrid,
    thickness: number,
    bias: number,
    tops: (number | null)[] | undefined,
    budget: { deadline: number },
  ): Promise<number[]> {
    const { minX, minZ, nx, nz, cx, cz, nodes } = grid;
    const ys = tops ?? nodes;
    const shapes: number[] = [];
    const hull = new Float32Array(24);
    let made = 0;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const a = ys[j * (nx + 1) + i], b = ys[j * (nx + 1) + i + 1], c = ys[(j + 1) * (nx + 1) + i + 1], d = ys[(j + 1) * (nx + 1) + i];
        if (a === null || b === null || c === null || d === null) continue;
        const x0 = minX + i * cx, x1 = x0 + cx, z0 = minZ + j * cz, z1 = z0 + cz;
        const ya = tops ? a : a + bias, yb = tops ? b : b + bias, yc = tops ? c : c + bias, yd = tops ? d : d + bias;
        const bottom = Math.min(ya, yb, yc, yd) - thickness;
        hull.set([x0, ya, z0, x1, yb, z0, x1, yc, z1, x0, yd, z1, x0, bottom, z0, x1, bottom, z0, x1, bottom, z1, x0, bottom, z1]);
        const shape = this.sys.physics.addHull(this.body, hull, { category: BOSS_CATEGORY, density: 0 });
        if (shape >= 0) shapes.push(shape);
        if ((++made & 7) === 0 && performance.now() >= budget.deadline) {
          await nextFrame();
          budget.deadline = performance.now() + 4;
          if (this.disposed) return shapes;
        }
      }
    }
    return shapes;
  }

  override targetable(p: BossPart) {
    if (!p.alive || this.phase === 'defeated' || this.dying) return false;
    if (p.kind === 'flesh') {
      const plate = this.plate((p as EmberPart).plate ?? 0);
      return !!plate && !plate.alive;
    }
    // The eye shape itself is never flagged invulnerable; the covering claw shields it while closed and opens
    // into the look-through pose during the beam, exposing it as a weak point (see hurt()).
    if (p.kind === 'eye') return true;
    return p.kind === 'plate';
  }

  /** The covering claw is in front of the eye right now (not during the two-claw smash / dying rear). */
  private get eyeBlocking() {
    return this.eyeCovered && !this.dying && this.phase !== 'defeated' && this.attackMode !== 'smash' && this.attackMode !== 'dying';
  }

  /** Covered eye is currently opened in its look-through pincer pose for the beam attack. */
  private get eyeOpenForBeam() {
    return this.eyeBlocking && this.attackMode === 'beam';
  }

  /** Every shell plate is gone (the soft tissue under them then takes double damage). */
  get shellBroken() {
    return this.parts.every((p) => p.kind !== 'plate' || !p.alive);
  }

  /** 1: HP above 66%, 2: above 33%, 3: at or below 33%. */
  get fightPhase() {
    return this.phase === 'phase3' ? 3 : this.phase === 'phase2' ? 2 : 1;
  }

  /** The boss HUD shows only the boss's name — no mechanic status tag (eye cover, exposed, shell). */
  override hudSuffix() {
    return '';
  }

  override extraState() {
    return {
      eyeCovered: this.eyeCovered,
      eyeExposed: !this.eyeBlocking || this.eyeOpenForBeam,
      eyeDamage: Math.round(this.eyeDamage),
      shellBroken: this.shellBroken,
      attack: this.attackMode === 'idle' ? 'idle' : `${this.attackMode}:${this.attackStage}`,
      dying: this.dying,
      blockClaw: this.eyeCovered ? (this.blockSide === 1 ? 'L' : 'R') : null,
      blockOpen: +this.blockOpenBlend.toFixed(2),
      fight: { ...this.fightStats },
    };
  }

  /** Lowest core HP allowed right now: the current phase point stays frozen until that phase's slam hits. */
  private hpFloor() {
    const core = this.parts[0];
    return this.phaseStage === 1 ? core.max * (2 / 3) : this.phaseStage === 2 ? core.max / 3 : 0;
  }

  private updatePhase() {
    if (this.phase === 'dormant' || this.phase === 'defeated' || this.dying) return;
    const core = this.parts[0];
    // Thresholds 66% and 33%: HP is clamped at the floor until the queued slam impacts (smashImpact advances
    // phaseStage); only then can damage push toward the next phase point.
    if (this.phaseStage === 1 && this.phase === 'phase1' && core.hp <= core.max * (2 / 3) + 1e-6) {
      this.phase = 'phase2';
      this.pendingSmash = true;
      this.sys.combat.hud.message('GARBAGE COLLECTION LEVIATHAN ENRAGED');
    } else if (this.phaseStage === 2 && this.phase === 'phase2' && core.hp <= core.max / 3 + 1e-6) {
      this.phase = 'phase3';
      this.pendingSmash = true;
      this.sys.combat.hud.message('GARBAGE COLLECTION LEVIATHAN CRITICAL');
    }
  }

  private isShellShape(shape: number) {
    if (shape < 0) return false;
    for (const p of this.parts) if (p.kind === 'plate' && p.alive && (p.shape === shape || p.shapes?.includes(shape))) return true;
    return false;
  }

  /**
   * A phase-transition smash is queued, imminent (the current hit is about to cross a phase HP threshold) or
   * already running. Used to defer the eye-shield callout until the slam lands and the player is grounded.
   */
  private smashIsPendingOrActive() {
    if (this.pendingSmash || this.attackMode === 'smash') return true;
    if (this.phase === 'dormant' || this.phase === 'defeated' || this.dying) return false;
    const core = this.parts[0];
    return (
      (this.phaseStage === 1 && this.phase === 'phase1' && core.hp <= core.max * (2 / 3) + 1e-6) ||
      (this.phaseStage === 2 && this.phase === 'phase2' && core.hp <= core.max / 3 + 1e-6)
    );
  }

  /** The eye has taken its cover threshold: a claw comes up over it as a shield (opens during the beam). */
  private coverEye() {
    if (this.eyeCovered) return;
    this.eyeCovered = true;
    this.blockSide = 1;
    this.blockSwapT = emberclawTuning.eyeBlock.swapEvery;
    const at = this.partWorld(this.eye);
    this.sys.combat.hud.message('EYE COVERED — SHOOT IT WHEN IT FIRES ITS BEAM');
    this.sys.combat.sfx.play('heavy', at);
    if (this.smashIsPendingOrActive()) {
      // Met during a phase transition / smash launch: only the visual claw cover happens now; the companion line
      // waits until the floor slam has hit and the player has landed (see updatePendingCallouts).
      this.eyeShieldCalloutPending = true;
      this.eyeShieldSlamSeen = this.attackMode === 'smash' && this.smashSlamDone;
    } else {
      this.callout('emberclaw_eye_shield');
    }
  }

  /** Keep a shielded eye covered, swapping which claw shields it every eyeBlock.swapEvery seconds. */
  private updateEyeBlock(dt: number) {
    if (!this.eyeCovered || this.dying || this.phase === 'defeated') return;
    // Keep the look-through claw in place while the beam is open, rather than swapping mid-shot.
    if (this.attackMode === 'beam') return;
    this.blockSwapT -= dt;
    if (this.blockSwapT <= 0) {
      this.blockSwapT = emberclawTuning.eyeBlock.swapEvery;
      this.blockSide = -this.blockSide as 1 | -1;
    }
  }

  private plate(i: number) {
    return this.parts.find((p) => p.kind === 'plate' && p.plate === i);
  }

  private fleshOf(i: number) {
    return this.parts.find((p) => p.kind === 'flesh' && p.plate === i);
  }

  private get eye() {
    return this.parts.find((p) => p.kind === 'eye')!;
  }

  /** True if `shape` is any live collider of this boss (shell deck, flesh, eye, claw, torso). */
  private ownsShape(shape: number) {
    if (shape < 0) return false;
    if (shape === this.torsoShape) return true;
    for (const p of this.parts) {
      if (!p.alive) continue;
      if (p.shape === shape || p.shapes?.includes(shape)) return true;
    }
    return false;
  }

  override tick(dt: number) {
    if (this.phase === 'defeated' || !this.mixer || this.disposed) return;
    this.time += dt;
    if (this.phase === 'dormant') this.awake();
    this.updatePendingCallouts();
    const t = emberclawTuning;
    const player = this.sys.player;
    const feet = player.position;
    const x0 = this.pos.x, z0 = this.pos.z, yaw0 = this.root.rotation.y;
    // The ground the player is standing on this tick (set by Player.tick just before BossSystem.tick).
    // A rider on any of the boss's shapes is carried along with its move and turn below.
    const riding = this.ownsShape(player.groundShape);
    const onShell = this.isShellShape(player.groundShape);
    const dx = feet.x - this.pos.x, dz = feet.z - this.pos.z;
    const dist = Math.hypot(dx, dz);

    this.updateEyeBlock(dt);
    this.beamCooldown = Math.max(0, this.beamCooldown - dt);
    this.clawHeat = Math.max(0, this.clawHeat - t.highGroundHint.decay * dt);

    // A phase threshold queues the arena smash: interrupt the current attack and go to the center.
    if (this.pendingSmash && !this.dying && this.attackMode !== 'smash' && this.attackMode !== 'dying') {
      this.pendingSmash = false;
      this.startSmash(false);
    }

    // A player standing on the crab is safe from its normal attacks: any wind-up is cancelled and it holds still.
    if (riding && (this.attackMode === 'beam' || this.attackMode === 'pincer')) this.endAttack();

    if (this.attackMode === 'idle') {
      if (!riding) {
        const trigger = t.pincer.trigger * this.profile.scale;
        let ready: boolean;
        if (this.retreating) {
          // Phases 2-3: back away around the assigned ring, always facing the player, and shoot from range.
          const onRing = this.steerRing(dt, feet, dist);
          ready = onRing || dist <= trigger;
        } else {
          // Phase 1: hold the arena center, facing the player.
          if (dist > 0.01) this.turnToward(feet, t.ring.turnRate, dt);
          this.steerCenter(dt);
          ready = true;
        }
        if (dist <= trigger && this.attackT > t.attacks.rushDelay) this.attackT = t.attacks.rushDelay;
        if (ready) this.attackT -= dt;
        if (this.attackT <= 0) {
          this.attackT = 0;
          this.chooseAttack(dist);
        }
      }
    } else {
      this.stepAttack(dt);
      if (this.deathDone) {
        this.finishDeath();
        return;
      }
    }
    this.sync();

    // Carry a rider: rotate its offset around the boss center by the yaw change, then translate.
    const dyaw = this.root.rotation.y - yaw0;
    const mx = this.pos.x - x0, mz = this.pos.z - z0;
    if (riding && (mx !== 0 || mz !== 0 || dyaw !== 0)) {
      const rx = feet.x - x0, rz = feet.z - z0;
      const c = Math.cos(dyaw), s = Math.sin(dyaw);
      feet.x = this.pos.x + rx * c + rz * s;
      feet.z = this.pos.z - rx * s + rz * c;
    }
    // Landing on a leg or a pincer doesn't let you stand there: bounce up and outward off it instead.
    if (this.isLimbShape(player.groundShape)) this.limbBounce();

    // Update the scuttle gait from the actual movement and turning this tick.
    if (dt > 0) {
      const moved = Math.hypot(this.pos.x - x0, this.pos.z - z0) / dt;
      const turned = Math.abs(dyaw) / dt;
      const effective = moved + turned * 2.4;
      this.gaitPhase += dt * Math.min(10, effective * 0.78);
      const target = THREE.MathUtils.clamp(effective / 4.5, 0, 1);
      this.gaitAmt += (target - this.gaitAmt) * Math.min(1, dt * 8);
    }

    if (!this.dying) {
      this.updatePhase();
      this.updateAdds(dt, onShell);
      this.burnTick(dt);
    }
    this.updateBeam();
  }

  // ---------------------------------------------------------------------------------------------
  // Movement & attacks: ring strafing (beam from range, pincer up close) and the arena smash

  /** Turn the crab smoothly toward a world point. */
  private turnToward(feet: { x: number; z: number }, rate: number, dt: number) {
    const dx = feet.x - this.pos.x, dz = feet.z - this.pos.z;
    if (dx * dx + dz * dz < 1e-6) return;
    const want = Math.atan2(-dx, -dz);
    const diff = Math.atan2(Math.sin(want - this.root.rotation.y), Math.cos(want - this.root.rotation.y));
    this.root.rotation.y += THREE.MathUtils.clamp(diff, -rate * dt, rate * dt);
  }

  /** Keep the boss inside the arena bounds. */
  private clampArena() {
    const limit = this.def.arenaRadius;
    if (limit === undefined) return;
    const [ax, , az] = this.def.position;
    const ox = this.pos.x - ax, oz = this.pos.z - az;
    const len = Math.hypot(ox, oz);
    if (len > limit) {
      this.pos.x = ax + (ox / len) * limit;
      this.pos.z = az + (oz / len) * limit;
    }
  }

  /** Phase 1-2: walk back to the arena center after a pincer lunge and hold there. */
  private steerCenter(dt: number) {
    const t = emberclawTuning.ring;
    const [cx, , cz] = this.def.position;
    const ox = cx - this.pos.x, oz = cz - this.pos.z;
    const d = Math.hypot(ox, oz);
    if (d < 0.05) return;
    const step = Math.min(d, t.radialSpeed * dt);
    this.pos.x += (ox / d) * step;
    this.pos.z += (oz / d) * step;
  }

  /**
   * Hold the ring: the target is the point on a circle of ring.fraction × arenaRadius around the arena center on
   * the opposite side of the center from the player (if the player is near the middle, keep the current angle).
   * Move tangentially around the ring (the crab strafe) plus a radial correction, always facing the player.
   */
  private steerRing(dt: number, feet: { x: number; z: number }, dist: number): boolean {
    const t = emberclawTuning.ring;
    const [cx, , cz] = this.def.position;
    const R = this.def.arenaRadius ?? 60;
    const ringR = Math.min(R, t.fraction * R);
    const bx = this.pos.x - cx, bz = this.pos.z - cz;
    const br = Math.hypot(bx, bz);
    const px = feet.x - cx, pz = feet.z - cz;
    const pr = Math.hypot(px, pz);
    let bAng = br > 0.5 ? Math.atan2(bz, bx) : 0;
    let targetAng = bAng;
    if (pr > t.centerDeadzone) targetAng = Math.atan2(pz, px) + Math.PI;
    if (br <= 0.5) bAng = targetAng;
    let delta = targetAng - bAng;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    const vTang = THREE.MathUtils.clamp(delta * t.angularGain, -1, 1) * t.speed;
    const vRad = THREE.MathUtils.clamp((ringR - br) * 0.5, -1, 1) * t.radialSpeed;
    // Polar (cos/sin in XZ) → world velocity: radial out + tangential (counter-clockwise).
    let vx = Math.cos(bAng) * vRad - Math.sin(bAng) * vTang;
    let vz = Math.sin(bAng) * vRad + Math.cos(bAng) * vTang;
    const maxSpd = Math.max(t.speed, t.radialSpeed);
    const mag = Math.hypot(vx, vz);
    if (mag > maxSpd) {
      vx *= maxSpd / mag;
      vz *= maxSpd / mag;
    }
    this.pos.x += vx * dt;
    this.pos.z += vz * dt;
    this.clampArena();
    if (dist > 0.01) this.turnToward(feet, t.turnRate, dt);
    return br >= ringR * 0.8;
  }

  private chooseAttack(dist: number) {
    const trigger = emberclawTuning.pincer.trigger * this.profile.scale;
    if (dist <= trigger) this.startPincer();
    else if (this.beamCooldown <= 0) this.startBeam();
    // Beam on cooldown: stay idle and keep strafing until the cooldown runs out.
  }

  /** Where the charge motes gather: just in front of the boss's eye. */
  private eyeChargePoint() {
    const eye = this.partWorld(this.eye);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.root.quaternion);
    return eye.addScaledVector(fwd, 1.5);
  }

  /** Stop spawning charge motes; the live ones fade out on their own. */
  private stopEyeCharge() {
    if (!this.eyeChargeFx) return;
    this.eyeChargeFx.stop();
    this.eyeChargeFx.autoRelease = true;
    this.eyeChargeFx = undefined;
  }

  /** Stop the beam loops and hide the beam meshes. */
  private clearBeam() {
    this.stopEyeCharge();
    this.stopBeamSound?.();
    this.stopBeamSound = undefined;
    this.stopMeltSound?.();
    this.stopMeltSound = undefined;
    this.beamGroup.visible = false;
  }

  private endAttack() {
    const wasPincer = this.attackMode === 'pincer';
    const wasBeam = this.attackMode === 'beam';
    const wasSmash = this.attackMode === 'smash';
    // After the initial (66% HP) slam finishes, phases 2-3 back away around the arena ring; phase 1 holds center.
    if (wasSmash && this.phase !== 'phase1') this.retreating = true;
    this.clearBeam();
    this.attackMode = 'idle';
    this.attackStage = 'charge';
    this.attackClock = 0;
    const t = emberclawTuning.attacks;
    if (wasBeam) {
      this.attackT = 0; // next beam is gated by beamCooldown
      const [min, max] = t.beamDelay;
      this.beamCooldown = min + Math.random() * (max - min);
    } else {
      const [min, max] = wasPincer ? t.pincerDelay : t.delay;
      this.attackT = min + Math.random() * (max - min);
    }
  }

  private startBeam() {
    this.attackMode = 'beam';
    this.attackStage = 'charge';
    this.attackClock = 0;
    this.beamTickT = 0;
    this.beamGroup.visible = false; // no aiming warning line: the eye-gather particles telegraph the shot
    const at = this.eyeChargePoint();
    const fx = this.sys.combat.particles?.spawn('ember-eye-charge', { position: at, autoRelease: false });
    if (fx && !fx.rejected) {
      fx.setTransform(at);
      this.eyeChargeFx = fx;
    }
    const eye = this.partWorld(this.eye);
    this.sys.combat.sfx.play('zap', eye);
    this.fightStats.beams++;
    // Laser callout: the second beam, after the wake line's priority window and the player has seen one sweep.
    if (this.fightStats.beams === 2) this.callout('emberclaw_beam');
  }

  /** Distance from the boss along (dx,dz) to the end of the floor at floorY (the arena edge). */
  private findArenaEdgeDist(dx: number, dz: number, floorY: number, startDist: number) {
    const mask = (notBossMask() & NO_ENEMIES) >>> 0;
    let last = startDist;
    for (let d = startDist; d <= 240; d += 2) {
      const x = this.pos.x + dx * d, z = this.pos.z + dz * d;
      const hit = this.sys.physics.raycast({ x, y: floorY + 5, z }, { x: 0, y: -12, z: 0 }, mask);
      if (!hit || Math.abs(hit.point.y - floorY) > 2.4) break;
      last = d;
    }
    return Math.max(startDist + 10, last);
  }

  /** Start the fired beam: ground sweep out to the arena edge for a grounded player, direct tracking if airborne. */
  private beginBeamFire() {
    const b = emberclawTuning.beam;
    this.attackStage = 'fire';
    this.attackClock = 0;
    this.beamTickT = 0;
    this.stopEyeCharge();
    const player = this.sys.player;
    const p = player.position;
    const mask = (notBossMask() & NO_ENEMIES) >>> 0;
    const groundHit = this.sys.physics.raycast({ x: this.pos.x, y: this.pos.y + 12, z: this.pos.z }, { x: 0, y: -40, z: 0 }, mask);
    const floorY = groundHit ? groundHit.point.y : p.y;
    const grounded = player.state !== 'air' && Math.abs(p.y - floorY) <= 3.5;
    this.beamMode = grounded ? 'ground' : 'air';
    this.beamFloorY = floorY;
    if (grounded) {
      let dx = p.x - this.pos.x, dz = p.z - this.pos.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.5) {
        dx /= len;
        dz /= len;
      } else {
        dx = -Math.sin(this.root.rotation.y);
        dz = -Math.cos(this.root.rotation.y);
      }
      this.beamDir.set(dx, 0, dz);
      this.beamStartDist = b.startDistance;
      this.beamEdgeDist = this.findArenaEdgeDist(dx, dz, floorY, b.startDistance);
    } else {
      // Lock the airborne target at fire time; it does not track, so moving dodges the beam.
      this.beamAim.set(p.x, p.y + 0.9, p.z);
    }
    this.updateBeamFireAim();
    this.stopBeamSound = this.sys.combat.sfx.playEmberBeam();
    this.stopMeltSound = this.sys.combat.sfx.playEmberMelt(this.beamTip.clone());
  }

  /**
   * Aim this tick's fired beam: ground mode sweeps the floor contact from in front of the crab's feet out to the
   * arena edge; air mode stays on the player's fire-time locked point (no tracking). The beam always runs to its
   * geometry contact when it hits, otherwise out to maxLength so it never ends visibly in mid-air.
   */
  private updateBeamFireAim() {
    const b = emberclawTuning.beam;
    const eye = this.partWorld(this.eye);
    let ax: number, ay: number, az: number;
    if (this.beamMode === 'air') {
      ax = this.beamAim.x;
      ay = this.beamAim.y;
      az = this.beamAim.z;
    } else {
      const k = Math.min(1, this.attackClock / b.sweep);
      const dist = lerp(this.beamStartDist, this.beamEdgeDist, smooth01(k));
      ax = this.pos.x + this.beamDir.x * dist;
      ay = this.beamFloorY;
      az = this.pos.z + this.beamDir.z * dist;
    }
    const dir = new THREE.Vector3(ax - eye.x, ay - eye.y, az - eye.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, -1, 0);
    else dir.normalize();
    const maxLen = b.maxLength;
    const hit = this.sys.physics.raycast(eye, dir.clone().multiplyScalar(maxLen), notBossMask());
    if (hit) this.beamTip.copy(eye).addScaledVector(dir, hit.fraction * maxLen);
    else this.beamTip.copy(eye).addScaledVector(dir, maxLen);
  }

  /** Start the pincer grab: lock the direction to the player, pick a claw and scuttle in during the wind-up. */
  private startPincer() {
    const t = emberclawTuning;
    this.attackMode = 'pincer';
    this.attackStage = 'windup';
    this.attackClock = 0;
    this.swipeSide = -this.swipeSide as 1 | -1; // alternate pincers
    // With the eye covered, the free claw grabs while the other shields the eye.
    if (this.eyeCovered && this.swipeSide === this.blockSide) this.swipeSide = -this.swipeSide as 1 | -1;
    this.swipeHit = false;
    this.pincerMoved = 0;
    const p = this.sys.player.position;
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) this.pincerDir.set(dx / len, 0, dz / len);
    else this.pincerDir.set(-Math.sin(this.root.rotation.y), 0, -Math.cos(this.root.rotation.y));
    this.fightStats.swipes++;
    this.clearBeam();
  }

  /** Queue the arena smash (phase transitions) or the final collapse (dying). Every slam launches the player. */
  private startSmash(final: boolean) {
    this.clearBeam();
    this.pendingSmash = false;
    this.smashSlamDone = false;
    if (this.eyeShieldCalloutPending) this.eyeShieldSlamSeen = false;
    this.smashLaunch = true;
    this.attackMode = final ? 'dying' : 'smash';
    this.attackClock = 0;
    this.swipeHit = false;
    const [cx, , cz] = this.def.position;
    const d = Math.hypot(cx - this.pos.x, cz - this.pos.z);
    this.attackStage = d > 0.8 ? 'move' : 'rear';
    if (this.attackStage === 'rear') {
      this.pos.x = cx;
      this.pos.z = cz;
      this.sys.combat.sfx.play('heavy', this.pos);
    }
    this.fightStats.smashes++;
  }

  /** The frame the claws hit the arena center: ground shockwave, or (on death) broken glass and the fall. */
  private smashImpact(final: boolean) {
    const s = emberclawTuning.smash;
    const [cx, , cz] = this.def.position;
    const hit = this.sys.physics.raycast({ x: cx, y: this.pos.y + 8, z: cz }, { x: 0, y: -40, z: 0 }, notBossMask());
    const gy = hit ? hit.point.y : this.pos.y;
    const at = new THREE.Vector3(cx, gy + 0.12, cz);
    const smash = (final ? 3 : Math.min(2, ++this.phaseSmashes)) as 1 | 2 | 3;
    this.sys.combat.sfx.playEmberSlam(smash);
    // A phase smash has landed: release the HP hold at that phase point (66% → 33% → 0%).
    if (!final) {
      if (this.phaseStage === 1) this.phaseStage = 2;
      else if (this.phaseStage === 2) this.phaseStage = 3;
      this.smashSlamDone = true;
      if (this.eyeShieldCalloutPending) this.eyeShieldSlamSeen = true;
    }
    if (final) {
      this.smashGlass(at, gy);
      if (this.smashLaunch) this.launchToRamp(cx, cz);
      return;
    }
    const vfx = this.sys.combat.vfx;
    vfx.blast(at, s.radius * 0.9, 0xffb060, UP_Y);
    vfx.burst(at.clone().setY(gy + 1.2), s.radius * 0.75, 0xffc070, 0.45);
    this.sys.combat.particles?.spawn('explosion', { position: at.clone().setY(gy + 1.8), scale: 3.6 });
    if (this.smashLaunch && this.launchToRamp(cx, cz)) return;
    const player = this.sys.player;
    const p = player.position;
    const dx = p.x - cx, dz = p.z - cz;
    const d = Math.hypot(dx, dz);
    if (d <= s.radius && p.y <= gy + s.maxHeight) {
      const nx = d > 0.01 ? dx / d : 0, nz = d > 0.01 ? dz / d : 1;
      const v = player.velocity;
      v.x += nx * s.knockback;
      v.z += nz * s.knockback;
      v.y = Math.max(v.y, s.up);
      this.fightStats.smashHits++;
      this.sys.combat.damagePlayer(s.damage, false, "crushed by the Emberclaw's arena slam", new THREE.Vector3(p.x, p.y + 0.8, p.z));
    }
  }

  /**
   * Arena-slam payoff: throw the player on a guided arc to the nearest lower-level arena ramp and aim them back
   * at the arena center. The arc ignores the crab's own colliders while guided so a player under it isn't stopped
   * mid-flight. Returns false if no ramps are loaded so a phase slam falls back to its normal shockwave.
   */
  private launchToRamp(cx: number, cz: number): boolean {
    if (this.sys.combat.health.dead) return false;
    const slash = this.id.indexOf('/');
    const zoneId = slash >= 0 ? this.id.slice(0, slash) : this.id;
    const player = this.sys.player;
    const plan = planEmberRampLaunch(this.sys.world, zoneId, player.position, { x: cx, z: cz }, moveTuning.gravity);
    if (!plan) return false;
    player.launch(plan.velocity, true, notBossMask());
    this.fightStats.rampLaunches++;
    this.sys.onRampLaunch?.(plan);
    return true;
  }

  /**
   * Dying smash: the arena glass floor itself shatters into Voronoi shards (bowl.ts `floorShatterTuning`, triggered
   * by `onFinalSlamGlass` → the floor-broken flag), accent shards and blast fly, and the crab falls to the grinder.
   * No dark hole overlay: the real floor is gone, so the exposed grinder bed stays visible under the debris.
   */
  private smashGlass(at: THREE.Vector3, gy: number) {
    const vfx = this.sys.combat.vfx;
    const colors = [0xcbb4ff, 0xffe1c0, 0xffa460, 0x9e8cff];
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 2 + Math.random() * 22;
      const pos = new THREE.Vector3(at.x + Math.cos(a) * r, gy + 0.5 + Math.random() * 1.2, at.z + Math.sin(a) * r);
      const out = (3 + Math.random() * 10) * (0.5 + r / 30);
      const vel = new THREE.Vector3(Math.cos(a) * out, 7 + Math.random() * 13, Math.sin(a) * out);
      vfx.shard(pos, vel, 0.8 + Math.random() * 2.4, colors[i % colors.length]);
    }
    vfx.blast(at, 26, 0xffd0a0, UP_Y);
    vfx.burst(at.clone().setY(gy + 1.5), 20, 0xffb060, 0.6);
    this.sys.combat.particles?.spawn('explosion', { position: at.clone().setY(gy + 2), scale: 5 });
    this.sys.combat.sfx.playBowlShatter();
    this.sys.combat.blood.death(at.clone().setY(gy + 1), 3, { rain: true });
    this.sys.onFinalSlamGlass?.(at);
  }

  /** The crab reaches the grinder wheels below the arena: grinders bite in and a huge blood/guts geyser sprays up. */
  private grinderImpact() {
    const [cx, , cz] = this.def.position;
    const at = new THREE.Vector3(cx, -27, cz);
    const vfx = this.sys.combat.vfx;
    vfx.burst(at, 18, 0xff8a4a, 0.6);
    vfx.blast(at, 16, 0xffb060, UP_Y);
    this.sys.combat.particles?.spawn('explosion', { position: at, scale: 5 });
    this.sys.combat.sfx.play('explode', at);
    this.sys.combat.sfx.play('heavy', at);
    const blood = this.sys.combat.blood;
    blood.death(at, 2.5);
    // Huge upward spray through the broken floor: a main geyser plus bursts off both grinder wheels.
    blood.eruption(new THREE.Vector3(cx, -27, cz), { radius: 15, drops: 200, guts: 54, up: 34, spread: 13 });
    blood.eruption(new THREE.Vector3(cx, -29, cz + 17), { radius: 9, drops: 60, guts: 16, up: 32, spread: 9 });
    blood.eruption(new THREE.Vector3(cx, -29, cz - 17), { radius: 9, drops: 60, guts: 16, up: 32, spread: 9 });
  }

  /** Kill every remaining add spawned by this fight (no drops or player damage: the fight is over). */
  killAddsNow() {
    if (!this.addIds.size) return;
    this.sys.enemies.killAdds(this.addIds);
    this.addIds.clear();
  }

  private finishDeath() {
    this.deathDone = false;
    this.dying = false;
    this.phase = 'defeated';
    this.killAddsNow();
    this.dispose();
    this.sys.onDefeated?.(this.id);
  }

  private stepAttack(dt: number) {
    const t = emberclawTuning;
    this.attackClock += dt;
    if (this.attackMode === 'beam') {
      const b = t.beam;
      const eye = this.partWorld(this.eye);
      if (this.attackStage === 'charge') {
        this.eyeChargeFx?.setTransform(this.eyeChargePoint());
        if (this.attackClock >= b.charge) this.beginBeamFire();
        return;
      }
      this.updateBeamFireAim();
      // Damage ticks: the player's capsule against the beam segment from the eye to its tip.
      this.beamTickT -= dt;
      const p = this.sys.player.position;
      const onBeam = new THREE.Vector3(), onPlayer = new THREE.Vector3();
      closestSegmentSegment(eye, this.beamTip, new THREE.Vector3(p.x, p.y + 0.35, p.z), new THREE.Vector3(p.x, p.y + 1.5, p.z), onBeam, onPlayer);
      if (onBeam.distanceTo(onPlayer) <= b.radius + 0.35 && this.beamTickT <= 0) {
        this.beamTickT = b.tick;
        this.fightStats.beamHits++;
        this.sys.combat.damagePlayer(b.damage, false, 'cut down by the Emberclaw beam', onPlayer.clone());
      }
      if (this.attackClock >= b.sweep) this.endAttack();
    } else if (this.attackMode === 'pincer') {
      const p = t.pincer;
      if (this.attackStage === 'windup') {
        // Turn quickly toward the locked lunge direction and scuttle forward a little.
        const want = Math.atan2(-this.pincerDir.x, -this.pincerDir.z);
        const diff = Math.atan2(Math.sin(want - this.root.rotation.y), Math.cos(want - this.root.rotation.y));
        this.root.rotation.y += THREE.MathUtils.clamp(diff, -p.turnRate * dt, p.turnRate * dt);
        const total = p.lunge * this.profile.scale * smooth01(this.attackClock / p.telegraph);
        const step = total - this.pincerMoved;
        if (step > 0) {
          this.pincerMoved = total;
          this.pos.x += this.pincerDir.x * step;
          this.pos.z += this.pincerDir.z * step;
          this.clampArena();
        }
        if (this.attackClock >= p.telegraph) {
          this.attackStage = 'swing';
          this.attackClock = 0;
          this.swipeHit = false;
          this.sys.combat.sfx.play('heavy', this.pos);
        }
      } else if (this.attackStage === 'swing') {
        // Wide open swing across the front; it hits as the claw passes through the player.
        if (!this.swipeHit && this.swipeTouchesPlayer()) {
          this.swipeHit = true;
          this.fightStats.swipeHits++;
          this.swipeHitPlayer();
        }
        if (this.attackClock >= p.swing) {
          this.attackStage = 'close';
          this.attackClock = 0;
        }
      } else if (this.attackStage === 'close') {
        // Jaws snap shut on anything still inside the pincer.
        if (!this.swipeHit && this.swipeTouchesPlayer()) {
          this.swipeHit = true;
          this.fightStats.swipeHits++;
          this.swipeHitPlayer();
        }
        if (this.attackClock >= p.close) {
          this.attackStage = 'recover';
          this.attackClock = 0;
        }
      } else if (this.attackStage === 'recover') {
        if (this.attackClock >= p.recover) this.endAttack();
      }
    } else if (this.attackMode === 'smash' || this.attackMode === 'dying') {
      const s = t.smash;
      const dying = this.attackMode === 'dying';
      if (this.attackStage === 'move') {
        const [cx, , cz] = this.def.position;
        const dx = cx - this.pos.x, dz = cz - this.pos.z;
        const d = Math.hypot(dx, dz);
        this.turnToward(this.sys.player.position, t.ring.turnRate * 1.5, dt);
        if (d <= 0.6 || this.attackClock >= s.moveMax) {
          this.pos.x = cx;
          this.pos.z = cz;
          this.attackStage = 'rear';
          this.attackClock = 0;
          this.sys.combat.sfx.play('heavy', this.pos);
        } else {
          const step = Math.min(d, s.moveSpeed * dt);
          this.pos.x += (dx / d) * step;
          this.pos.z += (dz / d) * step;
        }
      } else if (this.attackStage === 'rear') {
        this.turnToward(this.sys.player.position, t.ring.turnRate * 1.4, dt);
        if (this.attackClock >= (dying ? s.finalRear : s.rear)) {
          this.attackStage = 'slam';
          this.attackClock = 0;
        }
      } else if (this.attackStage === 'slam') {
        if (this.attackClock >= s.slam) {
          this.smashImpact(dying);
          if (dying) {
            this.attackStage = 'fall';
            this.attackClock = 0;
            this.deathDrop = 0;
            this.fallV = 2;
            this.grinderHit = false;
            this.grindT = 0;
            // Anyone riding the carapace drops free as it goes through the floor.
            const p = this.sys.player;
            if (this.ownsShape(p.groundShape)) {
              p.groundShape = -1;
              p.state = 'air';
            }
          } else {
            this.attackStage = 'recover';
            this.attackClock = 0;
          }
        }
      } else if (this.attackStage === 'recover') {
        if (this.attackClock >= s.recover) this.endAttack();
      } else if (this.attackStage === 'fall') {
        this.fallV += s.fallGravity * dt;
        this.deathDrop += this.fallV * dt;
        if (!this.grinderHit && this.deathDrop >= s.fallDepth) {
          this.grinderHit = true;
          this.grindT = 0;
          this.grinderImpact();
        }
        if (this.grinderHit) {
          this.grindT += dt;
          if (this.grindT >= s.grindTime) this.deathDone = true;
        }
      }
    }
  }

  /** Is the player in the grabbing claw's hit volume (boss-local forward/side box on that claw's side)? */
  private swipeTouchesPlayer() {
    const t = emberclawTuning.pincer, s = this.profile.scale;
    const p = this.sys.player.position;
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    const yaw = this.root.rotation.y;
    const fwd = -dx * Math.sin(yaw) - dz * Math.cos(yaw); // forward distance (local -Z)
    const lat = dx * Math.cos(yaw) - dz * Math.sin(yaw); // lateral distance (local +X)
    if (fwd < 0.15 * s || fwd > t.reach * s) return false;
    if (p.y - this.pos.y > t.maxHeight * s) return false; // up on the shell/surfing above the pincer
    const side = lat * this.swipeSide;
    return side >= t.sideMin * s && side <= t.sideMax * s;
  }

  private swipeHitPlayer() {
    const t = emberclawTuning.pincer;
    const player = this.sys.player;
    const p = player.position, v = player.velocity;
    let ox = p.x - this.pos.x, oz = p.z - this.pos.z;
    const len = Math.hypot(ox, oz) || 1;
    ox /= len;
    oz /= len;
    v.x += ox * t.knockback;
    v.z += oz * t.knockback;
    v.y = Math.max(v.y, t.up);
    const at = new THREE.Vector3(p.x, p.y + 0.8, p.z);
    this.sys.combat.damagePlayer(t.damage, false, "crushed by the Emberclaw's claw", at);
    this.sys.combat.vfx.burst(at, 1.5, 0xffb060, 0.3);
  }

  /** Point the beam meshes from the eye to this tick's beam tip (only while firing; the charge uses eye particles). */
  private updateBeam() {
    if (this.attackMode !== 'beam' || this.attackStage !== 'fire') {
      this.beamGroup.visible = false;
      return;
    }
    const eye = this.partWorld(this.eye);
    const tip = this.beamTip;
    const len = Math.max(0.05, eye.distanceTo(tip));
    const dir = tip.clone().sub(eye).divideScalar(len);
    const mid = eye.clone().addScaledVector(dir, len * 0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(UP_Y, dir);
    const r = emberclawTuning.beam.radius * 0.8;
    const outer = this.beamOuter, core = this.beamCore;
    outer.visible = true;
    outer.position.copy(mid);
    outer.quaternion.copy(q);
    outer.scale.set(r, len, r);
    (outer.material as THREE.MeshBasicMaterial).opacity = 0.85;
    core.visible = true;
    core.position.copy(mid);
    core.quaternion.copy(q);
    core.scale.set(r * 0.45, len, r * 0.45);
    this.beamGroup.visible = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Adds: regular waves scale with the HP phase; standing on the shell brings crawlers + a seahorse

  private updateAdds(dt: number, onShell: boolean) {
    // Drain queued adds one per fixed tick: a full wave (up to 8 rigged crawlers + 3 seahorses, the latter
    // running hundreds of placement raycasts and overlap tests each) used to spawn in a single tick, a periodic
    // 10-second hitch during the fight. Spreading over a few ticks is visually identical.
    this.addsDrainT -= dt;
    if (this.addsDrainT <= 0) {
      if (this.pendingCrawlers > 0) {
        this.pendingCrawlers--;
        this.spawnCrawlers(1);
        this.addsDrainT = 0.03;
      } else if (this.pendingSeahorses > 0) {
        this.pendingSeahorses--;
        this.spawnSeahorses(1);
        this.addsDrainT = 0.05;
      } else if (this.pendingTopSeahorses > 0) {
        this.pendingTopSeahorses--;
        this.spawnSeahorses(1);
        this.addsDrainT = 0.05;
      } else if (this.pendingTopCrawlers > 0) {
        this.pendingTopCrawlers--;
        this.spawnTopCrawlers(1);
        this.addsDrainT = 0.03;
      }
    }
    const t = emberclawTuning.adds;
    if (onShell) {
      this.topCrawlerT -= dt;
      if (this.topCrawlerT <= 0) {
        this.topCrawlerT = t.topCrawlersEvery;
        this.pendingTopCrawlers += t.topCrawlers;
      }
      this.topSeahorseT -= dt;
      if (this.topSeahorseT <= 0) {
        this.topSeahorseT = t.topSeahorsesEvery;
        this.pendingTopSeahorses += t.topSeahorses;
        this.fightStats.topSeahorses += t.topSeahorses;
      }
      return;
    }
    this.waveT -= dt;
    if (this.waveT <= 0) {
      this.waveT = t.waveEvery;
      const w = t.waves[Math.min(t.waves.length - 1, this.fightPhase - 1)];
      this.pendingCrawlers += w.crawlers;
      this.pendingSeahorses += w.seahorses;
    }
  }

  private spawnCrawlers(count: number) {
    if (count <= 0) return;
    const at = new THREE.Vector3(this.pos.x, this.pos.y, this.pos.z);
    for (const id of this.sys.enemies.spawn('crawler', at, count, emberclawTuning.adds.spawnRing.crawlers * this.profile.scale)) this.addIds.add(id);
    this.fightStats.crawlers += count;
  }

  /**
   * Seahorses emerge around the boss itself (flanks/back/underside, clear of its hitboxes and the level), not at
   * firing spots around the player — spawning behind the player felt cheap. Each gets a valid firing spot around
   * the player as its initial hold point and flies out around the boss to it (its AI boosts while approaching and
   * only fires once it is at the spot with a clear brood cone). A fallback ring around the boss covers a full miss.
   */
  private spawnSeahorses(count: number) {
    if (count <= 0) return;
    const t = emberclawTuning.adds.seahorseSpawn;
    const feet = this.sys.player.position;
    const mask = NO_ENEMIES;
    // Ground under a spawn point: ignore the boss and enemies (the basin floor is the only floor we want).
    const groundMask = (notBossMask() & NO_ENEMIES) >>> 0;
    const toPlayerX = feet.x - this.pos.x, toPlayerZ = feet.z - this.pos.z;
    const playerAng = Math.atan2(toPlayerZ, toPlayerX);
    const target = new THREE.Vector3(feet.x, feet.y + 0.9, feet.z);
    const placed: THREE.Vector3[] = [];
    const dests: THREE.Vector3[] = [];
    const pick = (sMin: number, sMax: number, hMin: number, hMax: number, sideAngle: number, tries: number): THREE.Vector3 | null => {
      let best: THREE.Vector3 | null = null;
      let bestCost = Infinity;
      for (let i = 0; i < tries; i++) {
        const a = Math.random() * Math.PI * 2;
        // Angular offset from the player's side of the boss (0 = between it and the player, π = behind it).
        const da = Math.abs(Math.atan2(Math.sin(a - playerAng), Math.cos(a - playerAng)));
        if (da < sideAngle) continue;
        const rr = sMin + Math.random() * (sMax - sMin);
        const d = rr * this.profile.scale;
        const x = this.pos.x + Math.cos(a) * d, z = this.pos.z + Math.sin(a) * d;
        const gHit = this.sys.physics.raycast({ x, y: 60, z }, { x: 0, y: -120, z: 0 }, groundMask);
        if (!gHit) continue;
        const gy = gHit.point.y;
        if (Math.abs(gy - this.pos.y) > 4) continue; // keep to the basin floor, not catwalks/rim
        const y = gy + hMin + Math.random() * (hMax - hMin);
        const cand = new THREE.Vector3(x, y, z);
        if (this.sys.physics.overlap(cand, { c1: { x: 0, y: 0, z: 0 }, c2: { x: 0, y: 0, z: 0 }, radius: 1.6 }, mask).length) continue;
        if (placed.some((p) => p.distanceToSquared(cand) < 16)) continue;
        const distPlayer = Math.hypot(x - feet.x, z - feet.z);
        const playerCost = distPlayer < t.playerClear ? (t.playerClear - distPlayer) * 2 : 0;
        // Prefer a spot around the boss's outer body (neither inside its belly nor out at the rim), on its flanks
        // rather than a single line behind it, away from the player's side.
        const flank = Math.max(0, Math.sin(da));
        const cost = Math.abs(rr - 0.72) + playerCost - flank * 0.05 + Math.random() * 0.1;
        if (cost < bestCost) {
          bestCost = cost;
          best = cand;
        }
      }
      return best;
    };
    // Destination firing spot around the player at seahorse range: clear of colliders and with a clear brood cone,
    // preferring a short trip from the spawn (and one with a clear straight path so it doesn't have to cross the boss).
    const findSpot = (spawn: THREE.Vector3): THREE.Vector3 | null => {
      let best: THREE.Vector3 | null = null;
      let bestCost = Infinity;
      for (let i = 0; i < 48; i++) {
        const a = Math.random() * Math.PI * 2;
        const d = 20 + Math.random() * 6;
        const x = feet.x + Math.cos(a) * d, z = feet.z + Math.sin(a) * d;
        // Use the basin floor, not the boss's shell, for the height under the spot (the boss can move under it).
        const gHit = this.sys.physics.raycast({ x, y: 60, z }, { x: 0, y: -120, z: 0 }, groundMask);
        if (!gHit) continue;
        const y = Math.max(gHit.point.y + 5.5, feet.y + 5);
        const cand = new THREE.Vector3(x, y, z);
        if (this.sys.physics.overlap(cand, { c1: { x: 0, y: 0, z: 0 }, c2: { x: 0, y: 0, z: 0 }, radius: 1.6 }, mask).length) continue;
        if (!this.seahorseConeClear(cand, target)) continue;
        if (dests.some((p) => p.distanceToSquared(cand) < 25)) continue;
        const to = cand.clone().sub(spawn);
        const len = to.length();
        const hit = len > 1e-3 ? this.sys.physics.raycast(spawn, to, mask) : null;
        const blocked = !!hit && hit.fraction * len < Math.max(0, len - 1);
        const cost = len + (blocked ? 18 : 0) + Math.random() * 5;
        if (cost < bestCost) {
          bestCost = cost;
          best = cand;
        }
      }
      return best;
    };
    for (let n = 0; n < count; n++) {
      const cand = pick(t.radius[0], t.radius[1], t.height[0], t.height[1], t.sideAngle, t.tries)
        ?? pick(0.35, 0.95, 6, 28, 0.7, t.tries); // relaxed retry (closer in and skips less of the player's side)
      if (!cand) continue;
      const dest = findSpot(cand);
      if (dest) {
        dests.push(dest);
        for (const id of this.sys.enemies.spawn('seahorse', cand, 1, 0, null, { exact: true, anchor: dest })) this.addIds.add(id);
      } else {
        for (const id of this.sys.enemies.spawn('seahorse', cand, 1, 0, null, { exact: true })) this.addIds.add(id);
      }
      placed.push(cand);
    }
    if (placed.length < count) {
      // Fallback: still a ring at the boss itself (not around the player); the AI finds its way out.
      const at = new THREE.Vector3(this.pos.x, this.pos.y, this.pos.z);
      for (const id of this.sys.enemies.spawn('seahorse', at, count - placed.length, emberclawTuning.adds.spawnRing.seahorses * this.profile.scale)) this.addIds.add(id);
    }
    this.fightStats.seahorses += count;
  }

  /** Line from `from` to the player (and the brood cone's side rays) is unobstructed by the boss or level. */
  private seahorseConeClear(from: THREE.Vector3, target: THREE.Vector3) {
    const clear = (to: THREE.Vector3) => {
      const d = to.clone().sub(from);
      const len = d.length();
      if (len < 1e-3) return true;
      const hit = this.sys.physics.raycast(from, d, NO_ENEMIES);
      return !hit || hit.fraction * len > len - 1;
    };
    if (!clear(target)) return false;
    const d = target.clone().sub(from);
    const right = new THREE.Vector3(-d.z, 0, d.x);
    if (right.lengthSq() < 1e-6) return true;
    right.normalize().multiplyScalar(1.4);
    return clear(target.clone().add(right)) && clear(target.clone().sub(right));
  }

  /** Crawlers on the shell deck around the player, a few metres away on walkable slabs. */
  private spawnTopCrawlers(count: number) {
    const feet = this.sys.player.position;
    for (let n = 0; n < count; n++) {
      for (let tries = 0; tries < 10; tries++) {
        const a = Math.random() * Math.PI * 2;
        const r = 6 + Math.random() * 6;
        const x = feet.x + Math.cos(a) * r, z = feet.z + Math.sin(a) * r;
        const hit = this.sys.physics.raycast({ x, y: feet.y + 20, z }, { x: 0, y: -28, z: 0 }, NO_ENEMIES);
        if (!hit || !this.isShellShape(hit.shape)) continue;
        if (Math.abs(hit.point.y - feet.y) > 5) continue; // stay on the player's plate, not another one far below
        for (const id of this.sys.enemies.spawn('crawler', new THREE.Vector3(x, hit.point.y, z), 1, 0, null, { exact: true })) this.addIds.add(id);
        this.fightStats.topCrawlers++;
        break;
      }
    }
  }

  /** Standing on exposed flesh hurts: damage in ticks while the player's ground shape is an exposed flesh shape. */
  private burnTick(dt: number) {
    this.burnT = Math.max(0, this.burnT - dt);
    const player = this.sys.player;
    const g = player.groundShape;
    if (g < 0) return;
    const flesh = this.parts.find((p) => p.kind === 'flesh' && (p.shape === g || p.shapes?.includes(g)));
    if (!flesh || !this.targetable(flesh) || this.burnT > 0) return;
    const t = emberclawTuning.fleshBurn;
    this.burnT = t.tick;
    const at = new THREE.Vector3(player.position.x, player.position.y + 0.2, player.position.z);
    this.sys.combat.damagePlayer(t.dps * t.tick, false, "boiled in the Emberclaw's exposed flesh", at);
    this.sys.combat.vfx.burst(at, 1.0, 0xff7a3a, 0.25);
  }

  override hurt(id: string, amount: number, dot = false, feedback = !dot, weapon?: WeaponId) {
    if (this.phase === 'dormant' || this.phase === 'defeated' || this.dying) return null;
    const part = this.parts.find((p) => p.id === id);
    if (!part || !part.alive || !this.targetable(part)) return null;
    const t = emberclawTuning;
    const core = this.parts[0];
    if (part.kind === 'plate') {
      // Light single hits (<= armorMinHit) bounce off the shell: only heavy weapons break armor. The light-arms
      // hint only plays for genuinely light weapons: a heavy weapon's reduced splash (Packet Burst falloff) on a
      // plate bounces silently and never says the line.
      if (amount <= t.armorMinHit) {
        if (!isHeavyWeapon(weapon)) this.callout('emberclaw_hull');
        return null;
      }
      const dealt = Math.min(amount, part.hp);
      part.hp -= amount;
      if (feedback) {
        part.flash = 0.08;
        if (dealt > 0) this.bloodHit(part, 0.9);
      }
      this.armor = this.parts.reduce((sum, p) => sum + (p.kind === 'plate' ? Math.max(0, p.hp) : 0), 0);
      if (part.hp > 0) return { dealt, killed: false };
      part.hp = 0;
      part.alive = false;
      this.breakPlate(part);
      return { dealt, killed: true };
    }
    if (part.kind === 'eye') {
      // The blocking claw shields the eye while closed; while the beam attack runs the claw opens into its
      // look-through pose and the eye is an exposed weak point again (no cap on damage dealt while exposed).
      if (this.eyeBlocking && !this.eyeOpenForBeam) return null;
      const floor = this.hpFloor();
      const dealt = Math.max(0, Math.min(amount * t.eyeMult, core.hp - floor));
      core.hp -= dealt;
      this.eyeDamage += dealt;
      if (feedback) {
        part.flash = 0.08;
        core.flash = 0.12;
        if (dealt > 0) this.bloodHit(part, 1.4);
      }
      if (dot) part.corrupt = Math.max(part.corrupt ?? 0, 3);
      if (core.hp <= 0) {
        core.hp = 0;
        this.defeat();
        return { dealt, killed: true };
      }
      if (!this.eyeCovered && this.eyeDamage >= core.max * t.eyeCapFraction - 1e-6) this.coverEye();
      this.updatePhase();
      return { dealt, killed: false };
    }
    if (part.kind === 'flesh') {
      // Soft tissue: regular weapon damage; double once every shell plate is gone.
      const mult = this.shellBroken ? t.fleshBrokenMult : t.fleshMult;
      const floor = this.hpFloor();
      const dealt = Math.max(0, Math.min(amount * mult, core.hp - floor));
      core.hp -= dealt;
      if (feedback) {
        part.flash = 0.08;
        core.flash = 0.12;
        if (dealt > 0) this.bloodHit(part, 1.5);
      }
      if (dot) part.corrupt = Math.max(part.corrupt ?? 0, 3);
      if (core.hp <= 0) {
        core.hp = 0;
        this.defeat();
        return { dealt, killed: true };
      }
      this.updatePhase();
      return { dealt, killed: false };
    }
    return null;
  }

  /** Purple ichor splash from a part's near surface toward the player (Emberclaw blood). */
  private bloodHit(part: BossPart, scale: number) {
    const p = this.partWorld(part);
    const feet = this.sys.player.position;
    const dir = new THREE.Vector3(feet.x - p.x, feet.y + 0.9 - p.y, feet.z - p.z);
    const len = dir.length();
    if (len > 0.01) p.addScaledVector(dir.divideScalar(len), Math.min(part.radius * 0.8, len * 0.8));
    this.sys.combat.blood.splash(p, scale);
  }

  private breakPlate(plate: EmberPart) {
    const physics = this.sys.physics;
    if (plate.shape >= 0) {
      physics.destroyShape(plate.shape);
      plate.shape = -1;
    }
    for (const s of plate.shapes ?? []) physics.destroyShape(s);
    plate.shapes = [];
    for (const m of plate.meshes ?? []) m.visible = false;
    const flesh = this.fleshOf(plate.plate ?? 0);
    if (flesh && flesh.shape < 0) {
      flesh.shape = physics.addSphere(this.body, flesh.radius, { category: BOSS_CATEGORY, density: 0 }, flesh.local);
    }
    const world = this.partWorld(plate);
    this.shatterPlate(plate, world);
    this.sys.combat.vfx.burst(world, Math.max(2.5, plate.radius * 0.5), 0xff8a4a, 0.45);
    // No separate armor-crack effect: the weapon impact does the talking, and the boss cries out in pain
    // with the approved shell-break take (slate-batch ember.armor idea 1 take A).
    this.sys.combat.sfx.playEmberArmor(world);
    this.sys.combat.blood.death(world, 1.1);
    if (this.shellBroken) {
      this.sys.combat.hud.message('SHELL DESTROYED — SOFT TISSUE ×2');
      this.callout('emberclaw_shell_broken');
    } else {
      this.sys.combat.hud.message('SHELL PLATE BROKEN');
    }
  }

  /**
   * Replace a broken plate with its prefractured Voronoi pieces (the same model-destruction tool enemies use).
   * Shell vertices are skinned 100% to Body_1, so the raw rest geometry maps to its current visible world pose
   * with bodyBoneWorld · inverseBind(Body_1) · bindMatrix (with the procedural rig's tilt/scuttle included).
   */
  private shatterPlate(plate: EmberPart, world: THREE.Vector3) {
    const fx = this.sys.fracture;
    const key = plate.shatterKey;
    const outer = plate.shatterMaterial ?? plate.material;
    if (!fx || !key || !outer) return;
    const s = emberclawTuning.plateShatter;
    this.root.updateMatrixWorld(true);
    const shellMesh = (plate.meshes ?? []).find((m) => (m as THREE.SkinnedMesh).isSkinnedMesh) as THREE.SkinnedMesh | undefined;
    const bone = this.model?.getObjectByName('Body_1') as THREE.Bone | undefined;
    const matrix = new THREE.Matrix4();
    if (bone && shellMesh?.skeleton) {
      const skeleton = shellMesh.skeleton;
      const bi = skeleton.bones.findIndex((b) => b.name === 'Body_1');
      const inv = bi >= 0 ? skeleton.boneInverses[bi] : new THREE.Matrix4();
      matrix.multiplyMatrices(bone.matrixWorld, inv).multiply(shellMesh.bindMatrix);
    } else if (this.model) matrix.copy(this.model.matrixWorld);
    else matrix.copy(this.root.matrixWorld);
    plate.shatterUsed = true;
    const fire = (set: FractureSet) => {
      if (this.disposed) {
        if (plate.shatterDisposed) return;
        plate.shatterDisposed = true;
        plate.shatterMaterial?.dispose();
        plate.shatterMaterial = undefined;
        return;
      }
      fx.shatter(set, matrix, outer, s.core, {
        origin: world,
        speed: s.speed,
        up: s.up,
        spin: s.spin,
        life: s.life,
        fizzle: s.fizzle,
        shrink: s.shrink,
        density: s.density,
        onGone: () => {
          if (plate.shatterDisposed) return;
          plate.shatterDisposed = true;
          plate.shatterMaterial?.dispose();
          plate.shatterMaterial = undefined;
        },
      });
    };
    const set = readySet(key);
    if (set) fire(set);
    else if (plate.shatterPromise) {
      // Worker still finishing (rare, e.g. a plate broken the instant the boss loads): shatter as soon as it's ready.
      void plate.shatterPromise.then(fire, () => {
        if (plate.shatterDisposed) return;
        plate.shatterDisposed = true;
        plate.shatterMaterial?.dispose();
        plate.shatterMaterial = undefined;
      });
    }
  }

  /**
   * Death starts the final smash sequence: scuttle to the arena center, rear up, slam through the glass floor,
   * drop onto the grinder below, then dispose and complete the arena. Damage stops immediately.
   */
  private defeat() {
    if (this.dying || this.phase === 'defeated') return;
    // Boss ends while an eye-shield callout was still waiting on a slam/landing: deliver it instead of dropping it.
    if (this.eyeShieldCalloutPending) {
      this.eyeShieldCalloutPending = false;
      this.callout('emberclaw_eye_shield');
    }
    this.dying = true;
    this.pendingSmash = false;
    this.smashLaunch = true;
    this.clearBeam();
    this.attackMode = 'dying';
    this.attackClock = 0;
    this.swipeHit = false;
    const [cx, , cz] = this.def.position;
    const d = Math.hypot(cx - this.pos.x, cz - this.pos.z);
    this.attackStage = d > 0.8 ? 'move' : 'rear';
    if (this.attackStage === 'rear') {
      this.pos.x = cx;
      this.pos.z = cz;
      this.sys.combat.sfx.play('heavy', this.pos);
    }
    this.fightStats.smashes++;
    const at = this.partWorld(this.parts[0]);
    this.sys.combat.sfx.playEmberDefeat(at);
    this.sys.combat.blood.death(at, 1.6, { rain: true });
    this.sys.combat.hud.message('GARBAGE COLLECTION LEVIATHAN DOWN');
  }

  override dispose() {
    if (this.disposed) return;
    this.clearBeam();
    this.eyeShieldCalloutPending = false;
    this.beamGroup.removeFromParent();
    this.beamGeom?.dispose();
    (this.beamOuter?.material as THREE.Material | undefined)?.dispose();
    (this.beamCore?.material as THREE.Material | undefined)?.dispose();
    for (const p of this.parts) {
      for (const m of p.materials ?? [p.material]) m?.dispose();
      // Fracture pieces own their shatter material until their onGone callback frees it.
      if (p.shatterMaterial && !p.shatterUsed) p.shatterMaterial.dispose();
    }
    this.fleshMaterial?.dispose();
    super.dispose();
  }

  /** Build and apply this frame's procedural skeleton pose from the current attack/animation state. */
  private updatePose(dt: number) {
    const rig = this.rig, model = this.model;
    if (!rig || !model) return;
    const t = emberclawTuning;
    const p = this.pose;
    resetPose(p);
    p.time = this.time;
    p.gait = THREE.MathUtils.clamp(this.gaitAmt, 0, 1);
    p.gaitPhase = this.gaitPhase;
    const rdt = Math.min(Math.max(dt, 0), 0.1);

    // Eye-shield blend: smoothly raise the blocking claw, cross-fade when the claws swap, and open the pincer
    // into its look-through pose while the boss fires its eye beam.
    const canBlock = this.eyeBlocking;
    const wantL = canBlock && this.blockSide === 1 ? 1 : 0;
    const wantR = canBlock && this.blockSide === -1 ? 1 : 0;
    const kb = 1 - Math.exp(-rdt * t.eyeBlock.blendRate);
    this.blockBlendL += (wantL - this.blockBlendL) * kb;
    this.blockBlendR += (wantR - this.blockBlendR) * kb;
    const wantOpen = this.eyeOpenForBeam ? 1 : 0;
    this.blockOpenBlend += (wantOpen - this.blockOpenBlend) * (1 - Math.exp(-rdt * t.eyeBlock.openBlendRate));

    const clamp01 = (k: number) => THREE.MathUtils.clamp(k, 0, 1);
    if (this.attackMode === 'pincer') {
      const pn = t.pincer;
      const claw = this.swipeSide === 1 ? p.claws.L : p.claws.R;
      if (this.attackStage === 'windup') {
        const k = smooth01(this.attackClock / pn.telegraph);
        claw.raise = 0.75 * k;
        claw.inward = -0.7 * k;
        claw.open = k;
        claw.palmPitch = 0.15 * k;
      } else if (this.attackStage === 'swing') {
        const k = clamp01(this.attackClock / pn.swing);
        const e = 1 - Math.pow(1 - k, 2.2);
        claw.raise = 0.75 - 0.2 * k;
        claw.inward = -0.7 + 1.55 * e;
        claw.open = 1;
        claw.palmPitch = 0.15 - 0.1 * k;
      } else if (this.attackStage === 'close') {
        const k = clamp01(this.attackClock / pn.close);
        const snap = smooth01(Math.min(1, k * 2.4));
        claw.raise = 0.55 - 0.35 * snap;
        claw.inward = 0.85 + 0.1 * k;
        claw.open = 1 - 2.05 * snap;
        claw.palmPitch = 0.05 - 0.2 * snap;
      } else if (this.attackStage === 'recover') {
        const k = smooth01(this.attackClock / pn.recover);
        claw.raise = 0.2 * (1 - k);
        claw.inward = 0.95 * (1 - k);
        claw.open = -1.05 * (1 - k);
        claw.palmPitch = -0.15 * (1 - k);
      }
    } else if (this.attackMode === 'beam') {
      // Pull both claws slightly outward to clear the eye's line of fire.
      const spread = this.attackStage === 'charge' ? 0.12 : 0.08;
      p.claws.L.inward = p.claws.R.inward = -spread;
      p.claws.L.raise = p.claws.R.raise = -0.04;
    } else if (this.attackMode === 'smash' || this.attackMode === 'dying') {
      const s = t.smash;
      const dying = this.attackMode === 'dying';
      const setClaws = (fn: (c: EmberClawPose) => void) => {
        fn(p.claws.L);
        fn(p.claws.R);
      };
      if (this.attackStage === 'move') {
        p.rootPitch = 0;
      } else if (this.attackStage === 'rear') {
        const k = smooth01(this.attackClock / (dying ? s.finalRear : s.rear));
        p.rootPitch = 0.26 * k;
        p.rootLift = 0.035 * k;
        p.rootPush = -0.015 * k;
        p.brace = 0.85 * k;
        setClaws((c) => {
          c.raise = 1.05 * k;
          c.inward = -0.18 * k;
          c.open = 0.55 * k;
          c.palmPitch = 0.25 * k;
          c.palmYaw = -0.1 * k;
        });
      } else if (this.attackStage === 'slam') {
        const e = easeIn2(this.attackClock / s.slam);
        p.rootPitch = lerp(0.26, -0.11, e);
        p.rootLift = lerp(0.035, -0.025, e);
        p.rootPush = lerp(-0.015, 0.03, e);
        p.brace = 0.85 * (1 - 0.4 * e);
        setClaws((c) => {
          c.raise = lerp(1.05, -0.42, e);
          c.inward = lerp(-0.18, 0.38, e);
          c.open = lerp(0.55, -0.05, e);
          c.palmPitch = lerp(0.25, -0.35, e);
          c.palmYaw = lerp(-0.1, 0.15, e);
        });
      } else if (this.attackStage === 'recover') {
        const q = 1 - smooth01(this.attackClock / s.recover);
        p.rootPitch = -0.11 * q;
        p.rootLift = -0.025 * q;
        p.rootPush = 0.03 * q;
        p.brace = 0.3 * q;
        setClaws((c) => {
          c.raise = -0.42 * q;
          c.inward = 0.38 * q;
          c.open = -0.05 * q;
          c.palmPitch = -0.35 * q;
          c.palmYaw = 0.15 * q;
        });
      } else if (this.attackStage === 'fall') {
        // Flailing legs and claws while dropping onto the grinder; blend out of the slam pose.
        const k = smooth01(this.attackClock / 0.28);
        const sway = Math.sin(this.time * 9);
        p.gait = 1;
        p.gaitPhase = this.time * 12;
        p.brace = 0.3 * (1 - k);
        p.rootPitch = lerp(-0.11, 0.08 * sway, k);
        p.rootLift = lerp(-0.025, 0, k);
        p.rootPush = lerp(0.03, 0, k);
        setClaws((c) => {
          const ph = c === p.claws.L ? 0 : 1.7;
          c.raise = lerp(-0.42, 0.32 + 0.26 * Math.sin(this.time * 8 + ph), k);
          c.inward = lerp(0.38, -0.22, k);
          c.open = lerp(-0.05, 0.65, k);
          c.palmPitch = lerp(-0.35, 0.15, k);
          c.palmYaw = lerp(0.15, 0, k);
        });
      }
    }

    // Shield the eye with the chosen claw (per-side closed pose over whatever the action set), opening the
    // pincer into its per-side look-through pose around the eye while the beam attack runs.
    const block = t.eyeBlock;
    const o = this.blockOpenBlend;
    const applyBlock = (c: EmberClawPose, w: number, closed: EmberClawPose, open: EmberClawPose) => {
      if (w <= 0.001) return;
      c.raise = lerp(c.raise, lerp(closed.raise, open.raise, o), w);
      c.inward = lerp(c.inward, lerp(closed.inward, open.inward, o), w);
      c.roll = lerp(c.roll, lerp(closed.roll, open.roll, o), w);
      c.open = lerp(c.open, lerp(closed.open, open.open, o), w);
      c.palmPitch = lerp(c.palmPitch, lerp(closed.palmPitch, open.palmPitch, o), w);
      c.palmYaw = lerp(c.palmYaw, lerp(closed.palmYaw, open.palmYaw, o), w);
    };
    applyBlock(p.claws.L, this.blockBlendL, block.closed.L, block.open.L);
    applyBlock(p.claws.R, this.blockBlendR, block.closed.R, block.open.R);

    rig.apply(p);

    // Dying fall: drop and tip the whole model down through the broken glass floor.
    if (this.attackMode === 'dying' && this.attackStage === 'fall') {
      model.position.y = this.baseModelY - this.deathDrop;
      const k = Math.min(1, this.deathDrop / 18);
      model.rotation.x = this.baseModelRotX - 0.42 * k;
      model.rotation.z = this.baseModelRotZ + 0.16 * k;
    }
  }

  override render(dt: number) {
    if (this.disposed) return;
    this.updatePose(dt);
    if (this.fleshMaterial) {
      const f = emberclawTuning.fleshPulse;
      this.fleshMaterial.emissiveIntensity = this.fleshBase + f.amp * Math.sin(this.time * f.speed);
    }
    for (const p of this.parts) {
      p.flash = Math.max(0, (p.flash ?? 0) - dt);
      p.corrupt = Math.max(0, (p.corrupt ?? 0) - dt);
      if (p.kind === 'plate' && p.material && p.material0) {
        const hit = (p.flash ?? 0) > 0;
        p.material.emissive.copy(hit ? FLASH : p.material0.emissive);
        p.material.emissiveIntensity = hit ? p.material0.intensity + 2.5 : p.material0.intensity;
      }
    }
  }
}
