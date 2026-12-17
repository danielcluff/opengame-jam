// Which derez style a death gets. Cube Collapse is the default for everything unless a killing weapon (or a
// kill plane) asks for a specific look. Used for the player (via Combat.onPlayerDeath → main.ts) and for enemies
// (EnemySystem.hurt → kill/breakUp/EnemyDeathFx). Glitch Tear has no assignment here; it stays in DEATH_STYLES for
// debug previews and future use.

import type { WeaponId } from '../combat/weapons';
import { DEFAULT_DEATH_STYLE, type DeathStyleId } from './styles';

/** A weapon or hazard that can cause a death. */
export type DeathCause = WeaponId | 'killPlane' | 'sun';

/** Killing weapon → style. Anything missing falls back to DEFAULT_DEATH_STYLE (Cube Collapse). */
export const WEAPON_DEATH_STYLE: Partial<Record<WeaponId, DeathStyleId>> = {
  memoryLeak: 'signal-static',
  killProcess: 'stack-overflow',
  packetBurst: 'bit-burn',
  bufferOverflow: 'memory-shard',
};

/** Falling through a kill plane (or touching deadly terrain via PadSystem) is always Void Uplift. */
export const KILL_PLANE_DEATH_STYLE: DeathStyleId = 'void-uplift';
/** Flying through a burning sun disc: the player burns up (Bit Burn). */
export const SUN_DEATH_STYLE: DeathStyleId = 'bit-burn';

/** Style from an explicit cause. Unknown/absent causes use Cube Collapse. */
export function deathStyleForCause(cause?: DeathCause | null): DeathStyleId {
  if (!cause) return DEFAULT_DEATH_STYLE;
  if (cause === 'killPlane') return KILL_PLANE_DEATH_STYLE;
  if (cause === 'sun') return SUN_DEATH_STYLE;
  return WEAPON_DEATH_STYLE[cause] ?? DEFAULT_DEATH_STYLE;
}

/**
 * Style from a death message plus optional cause. The reason-string fallbacks keep old/simple call sites (and enemy
 * attacks that don't carry a weapon id) in step with the mapping; an explicit cause always wins.
 */
export function deathStyleForReason(reason: string, cause?: DeathCause | null): DeathStyleId {
  if (cause) return deathStyleForCause(cause);
  const r = reason.toLowerCase();
  if (r.includes('memory leak')) return WEAPON_DEATH_STYLE.memoryLeak!;
  if (r.includes('railed by a spider')) return WEAPON_DEATH_STYLE.killProcess!;
  if (r.includes('blasted by a walker')) return WEAPON_DEATH_STYLE.packetBurst!;
  if (r.includes('glitch drone')) return WEAPON_DEATH_STYLE.bufferOverflow!;
  if (r === 'you fell') return KILL_PLANE_DEATH_STYLE;
  if (r.includes('sun')) return SUN_DEATH_STYLE;
  return DEFAULT_DEATH_STYLE;
}
