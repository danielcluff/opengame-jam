// Armory catalog and hidden-currency rules. Shared by the station logic, the UI and the preview scene.
// The armory's free weapons (rocket launcher / railgun) are never in the stock list: they are granted once
// when the terminal is first activated. Only the three paid weapons are ever shown for sale, and only while
// the player does not own them.

import type { WeaponId } from '../combat/weapons';

/** Default hidden currency units granted by clearing a hub wave encounter (`enemyWave.reward`). */
export const HUB_CLEAR_CURRENCY = 1;
/** Requisition cost of one armory stock weapon. */
export const ARMORY_COST = 1;
/** Given free the first time the armory terminal is activated. */
export const ARMORY_FREE_WEAPONS: readonly WeaponId[] = ['packetBurst', 'killProcess'];
/** Weapons the armory offers for requisition (flamethrower / shotgun / plasma cannon). */
export const ARMORY_STOCK: readonly WeaponId[] = ['memoryLeak', 'bruteForce', 'bufferOverflow'];

/** What each stock weapon is called as a role in the armory. */
export const ARMORY_ROLE: Record<string, string> = {
  memoryLeak: 'Flamethrower',
  bruteForce: 'Shotgun',
  bufferOverflow: 'Plasma cannon',
};

/** Custom flag set when the hub's initial wave encounter is cleared (terminals use it as `unlockFlag`). */
export const HUB_CLEAR_FLAG = 'hub-cleared';
/** Custom flag set when the hub's placed pre-wave enemies are all killed; gates `hub-wave-initial`. */
export const HUB_PREWAVE_FLAG = 'hub-prewave-cleared';
