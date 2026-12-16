// Weapon definitions. Quake 3 roles with our changes (nailgun instead of shotgun, flamethrower
// instead of grenade launcher, a Quake 2 style BFG), named after hacking terms.
// Units: meters, seconds, damage points. Q3 conversions at 32 units per meter.

import type { WeaponId } from '@game/engine';
export type { WeaponId };

export interface AmmoDef {
  start: number;
  max: number;
  /** Given by an ammo pickup (and with the weapon pickup). */
  pickup: number;
}

interface Base {
  id: WeaponId;
  slot: number;
  name: string;
  /** One line for the HUD/tooltips. */
  blurb: string;
  /** Seconds between shots. */
  cooldown: number;
  /** null = unlimited. */
  ammo: AmmoDef | null;
  color: number;
}

export interface HitscanDef extends Base {
  kind: 'hitscan';
  damage: number;
  range: number;
  /** Spread in radians (random within this cone). */
  spread: number;
  /** Rail: passes through every target until it hits the world. */
  pierce: boolean;
  /** Impulse applied to a dynamic physics body it hits. */
  push: number;
}
export interface ProjectileDef extends Base {
  kind: 'projectile';
  pellets: number;
  spread: number;
  speed: number;
  damage: number;
  splashDamage: number;
  splashRadius: number;
  life: number;
  size: number;
  /** Looking down past ROCKET_DOWN_AIM fires straight down from the character (clean rocket jumps). */
  straightDown: boolean;
  /** Impulse a direct hit applies to a dynamic physics body (per pellet). */
  push: number;
  /** Look in flight: a glowing sphere (default), an elongated diamond bolt along its path, a crystal shard, or the Packet Burst energy cube. */
  look?: 'orb' | 'bolt' | 'shard' | 'cube';
  /** Particle effects (content/effects slugs): one that follows it in flight, one where it hits. */
  trail?: string;
  impact?: string;
  /** The impact effect is this much larger when the hit lands on a target (a shatter, not a chip). */
  hitScale?: number;
  /** Ricochets once off a surface met at a shallow angle instead of shattering there (see BOUNCE_*). */
  bounce?: boolean;
  /** Particle effect where a ricochet skips off a surface. */
  bounceImpact?: string;
}
export interface FlameDef extends Base {
  kind: 'flame';
  speed: number;
  life: number;
  /** Downward acceleration of the stream (m/s²): it arcs and falls to the ground. */
  gravity: number;
  /** Particle radius grows from start to end over its life. */
  radius: [number, number];
  damage: number;
  /** Caustic corruption: a hit corrupts the target, which then takes `dps` for `duration` seconds (refreshed by hits). */
  corrupt: { dps: number; duration: number };
  /** Corrupted patch left where the stream hits a surface: area denial, and it corrupts what stands in it. */
  patch: { radius: number; dps: number; duration: number; max: number };
  /** Seconds the ground decal takes to fade out once a patch expires (it lingers at full size while it fades). */
  decalFade?: number;
}
export interface BeamDef extends Base {
  kind: 'beam';
  range: number;
  damage: number;
  /** Jumps from the hit target to nearby targets (swarm killer). */
  chain: { jumps: number; range: number; falloff: number };
}
export interface BfgDef extends Base {
  kind: 'bfg';
  speed: number;
  size: number;
  damage: number;
  splashRadius: number;
  life: number;
  /** Railgun shot through the core detonates the orb with this radius multiplier... */
  comboScale: number;
  /** ...and this damage multiplier. */
  comboDamageScale: number;
  /** Radius of the core the rail has to hit (a bit larger than the visual for fairness). */
  coreRadius: number;
}

export type WeaponDef = HitscanDef | ProjectileDef | FlameDef | BeamDef | BfgDef;

/** Rockets fire straight down when looking further down than this (degrees). */
export const ROCKET_DOWN_AIM = -60;

/**
 * A ricocheting projectile (`ProjectileDef.bounce`) skips off a surface it meets at less than this angle measured
 * from the surface (45 = it grazes along the wall); a steeper hit bites in and shatters there.
 */
export const BOUNCE_MAX_ANGLE = 45;
/** Fraction of its speed a projectile keeps after a ricochet. */
export const BOUNCE_SPEED = 0.85;
/** A ricochet shortens the remaining life to at most this (seconds), so a shard can't skip around forever. */
export const BOUNCE_LIFE = 1.1;
/** Random scatter added to a ricochet's new direction (a fraction of its length), so a burst of shards doesn't skip as one sheet. */
export const BOUNCE_SCATTER = 0.12;

/** Q3 knockback: 1000 * damage / mass(200) units/s = 5 u/s per point -> 0.156 m/s per point. */
export const KNOCKBACK_PER_DAMAGE = 5 / 32;

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  disintegrator: {
    id: 'disintegrator', slot: 1, name: 'Disintegrator', blurb: 'Rapid amber bolts. Never runs out.',
    kind: 'projectile', cooldown: 1 / 7, ammo: null, color: 0xffb428, // 70 dmg/s
    // Fast enough to feel instant up close, slow enough to see each bolt fly (~0.23 s across 35 m). Flies straight
    // (projectiles have no gravity); life keeps the old hitscan's 250 m range
    pellets: 1, spread: 0.015, speed: 150, damage: 10, splashDamage: 0, splashRadius: 0, life: 250 / 150, size: 0.07,
    straightDown: false, push: 1.15, look: 'bolt', trail: 'amber-bolt-trail', impact: 'amber-bolt-impact',
  },
  bruteForce: {
    id: 'bruteForce', slot: 2, name: 'Brute Force', blurb: 'Flak: 15 crystal shards. They ricochet off walls.',
    kind: 'projectile', cooldown: 1.0, ammo: { start: 10, max: 40, pickup: 10 }, color: 0xffaa55,
    pellets: 15, spread: 0.11, speed: 60, damage: 15, splashDamage: 0, splashRadius: 0, life: 2, size: 0.09, straightDown: false, push: 0.9,
    look: 'shard', trail: 'brute-shard-trail', impact: 'brute-shard-shatter', hitScale: 1.4,
    bounce: true, bounceImpact: 'brute-shard-ricochet',
  },
  memoryLeak: {
    id: 'memoryLeak', slot: 3, name: 'Memory Leak', blurb: 'Corruption stream. Corrodes enemies and the ground it hits.',
    kind: 'flame', cooldown: 0.05, ammo: { start: 100, max: 300, pickup: 50 }, color: 0xff3ec8,
    // Twice the old range (was 18 m/s × 0.55 s): fired level from standing height it falls to the ground ~20 m away
    // (gravity 8.5, speed 36), while a longer life still lets an upward shot reach ~30 m.
    speed: 36, life: 0.8, gravity: 8.5, radius: [0.25, 1.6], damage: 3,
    corrupt: { dps: 24, duration: 3 },
    // Patches linger for 10 s (was 4 s); the decal stays at full size and fades out over its last moments.
    patch: { radius: 1.8, dps: 25, duration: 10, max: 28 },
    decalFade: 2.6,
  },
  packetBurst: {
    id: 'packetBurst', slot: 4, name: 'Packet Burst', blurb: 'Rocket launcher. Rocket jumps.',
    kind: 'projectile', cooldown: 0.8, ammo: { start: 10, max: 50, pickup: 5 }, color: 0xff8800,
    pellets: 1, spread: 0, speed: 28, damage: 100, splashDamage: 100, splashRadius: 3.75, life: 8, size: 0.34, straightDown: true, push: 3,
    look: 'cube', trail: 'packet-burst-trail', impact: 'packet-burst-blast',
  },
  liveWire: {
    id: 'liveWire', slot: 7, name: 'Live Wire', blurb: 'Beam that chains between nearby targets.',
    kind: 'beam', cooldown: 0.05, ammo: { start: 100, max: 200, pickup: 60 }, color: 0x66ccff,
    range: 24, damage: 8, chain: { jumps: 3, range: 6, falloff: 0.6 },
  },
  killProcess: {
    id: 'killProcess', slot: 5, name: 'Kill Process', blurb: 'Railgun. Pierces everything in line.',
    kind: 'hitscan', cooldown: 1.5, ammo: { start: 10, max: 50, pickup: 5 }, color: 0x33ff99,
    damage: 100, range: 500, spread: 0, pierce: true, push: 15,
  },
  bufferOverflow: {
    id: 'bufferOverflow', slot: 6, name: 'Buffer Overflow', blurb: 'Plasma bolts with a little splash.',
    kind: 'projectile', cooldown: 0.1, ammo: { start: 50, max: 200, pickup: 30 }, color: 0x8866ff,
    pellets: 1, spread: 0, speed: 60, damage: 20, splashDamage: 15, splashRadius: 0.8, life: 4, size: 0.15, straightDown: false, push: 0.6,
    trail: 'buffer-overflow-trail', impact: 'buffer-overflow-impact', hitScale: 1.25,
  },
  zeroDay: {
    id: 'zeroDay', slot: 8, name: 'Zero Day', blurb: 'Slow orb. Rail its core for a 4x blast.',
    kind: 'bfg', cooldown: 2.0, ammo: { start: 5, max: 15, pickup: 3 }, color: 0x44ff44,
    speed: 14, size: 0.6, damage: 200, splashRadius: 4.5, life: 10,
    comboScale: 4, comboDamageScale: 2, coreRadius: 0.9,
  },
};

/** Not in the game for now: no slot, no HUD entry, can't be picked up or given. Take one out of here to bring it back. */
export const DISABLED_WEAPONS: ReadonlySet<WeaponId> = new Set<WeaponId>(['liveWire', 'zeroDay']);

export const WEAPON_ORDER = (Object.values(WEAPONS) as WeaponDef[])
  .filter((w) => !DISABLED_WEAPONS.has(w.id))
  .sort((a, b) => a.slot - b.slot)
  .map((w) => w.id);

/** What you respawn with. */
/** A new game starts unarmed: weapons come from pickups (and stay through deaths; saved with the progress). */
export const START_LOADOUT: WeaponId[] = [];

// ---------------------------------------------------------------------------------------------
// Melee: its own button (F), not a gun slot. One melee weapon is active at a time; the others
// are swapped in (later: inventory / upgrades).

export const MELEE_IDS = ['killSwitch', 'wiper', 'kernelPanic'] as const;
export type MeleeId = (typeof MELEE_IDS)[number];

export interface MeleeDef {
  id: MeleeId;
  name: string;
  blurb: string;
  /** single: the nearest target in front. aoe: everything within `range` around you. */
  mode: 'single' | 'aoe';
  damage: number;
  /** Reach in meters (aoe: radius around the player). */
  range: number;
  /** Half-angle of the hit cone in degrees (single only). */
  cone: number;
  /** Seconds between attacks. */
  cooldown: number;
  /** Delay before the hit lands (heavy attacks telegraph). */
  windup: number;
  color: number;
}

export const MELEES: Record<MeleeId, MeleeDef> = {
  killSwitch: {
    id: 'killSwitch', name: 'Kill Switch', blurb: 'Balanced: single target, 200 damage.',
    mode: 'single', damage: 200, range: 2.2, cone: 40, cooldown: 0.6, windup: 0, color: 0xff3355,
  },
  wiper: {
    id: 'wiper', name: 'Wiper', blurb: 'Sweep: 50 damage to everything around you.',
    mode: 'aoe', damage: 50, range: 4, cone: 180, cooldown: 0.7, windup: 0, color: 0x33ddff,
  },
  kernelPanic: {
    id: 'kernelPanic', name: 'Kernel Panic', blurb: 'Heavy: slow, single target, 500 damage.',
    mode: 'single', damage: 500, range: 2.4, cone: 35, cooldown: 1.5, windup: 0.35, color: 0xffaa00,
  },
};
