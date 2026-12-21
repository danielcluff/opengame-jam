// Hub progression and save state.
//
// An arena is completed when its boss is defeated. Completion unlocks things that carry a requirement
// (`requires` = zone ids that must be completed, `requiresCount` = how many arenas in total):
//   gate             solid barrier until met, then it opens
//   teleporter       hidden and inactive until met (an arena's way back to the hub appears after the boss)
//   dialogueTrigger  doesn't fire until met (the companion's lines when you come back to the hub)
// Defeated bosses stay defeated (completed zones don't rebuild them).
//
// Saved in localStorage, in one of SLOTS save slots (`ogj-save-v1:<slot>`; the last one played is `ogj-save-last`):
// completed arenas, fired once-only dialogue triggers, the Ink story state (choices, flags, which lines played),
// finished tutorial prompts, flags and difficulty, the respawn checkpoint, the zone to continue in, and the
// character's health/armor/weapons/ammo/currency/stations. Progress is written when reaching a checkpoint, or when a story event
// fires (checkpoints.ts story checkpoints: dialogue end, weapon pickup, flag/arena change) — both save the full
// snapshot and its respawn point. Continuing loads it (respawning at that checkpoint). `?save=off` plays without
// loading or saving; `?save=new` starts the current slot over.

import type { Difficulty, Entity, WeaponId, ZoneSet } from '@game/engine';

export interface SaveData {
  version: 1;
  completed: string[];
  /** Once-only dialogue triggers that fired (entity keys). */
  fired: string[];
  /** Ink story state (Story.state.ToJson()), or null before any conversation. */
  story: string | null;
  /** Finished tutorial prompts (ids). */
  tutorial: string[];
  /** Custom flags that are set (flags.ts); difficulty once chosen. */
  flags?: string[];
  difficulty?: Difficulty;
  /** Zone to continue in (the zone of the last saved checkpoint, or the start zone for a new game). */
  zone?: string;
  /** Key of the checkpoint to respawn at when loading ("<zone>/<id>"); absent = the zone's spawn. */
  checkpoint?: string;
  /** Weapons picked up (ids); a new game starts unarmed. */
  weapons?: string[];
  /** Whether the equipped weapon was holstered when saved (false/absent = drawn). */
  stowed?: boolean;
  /** Player health when saved (absent = default starting health, e.g. older saves). */
  health?: number;
  /** Player armor when saved (absent = 0). */
  armor?: number;
  /** Equipped weapon when saved (absent = first owned weapon). */
  current?: WeaponId;
  /** Ammo reserves per owned weapon when saved (absent = each weapon's starting ammo). */
  ammo?: Partial<Record<WeaponId, number>>;
  /** Hidden requisition currency granted by tasks (stations/armory). */
  currency?: number;
  /** Activated service terminal keys (e.g. "hub/armory-terminal"). */
  stations?: string[];
  savedAt: number;
}

/** Number of save slots (1..SLOTS). */
export const SLOTS = 3;

/** The arena whose boss ends the game for now; beating it unlocks the shipped Level Editor. */
export const FINAL_ARENA = 'garbage-collector-arena';
/**
 * Earned once, kept across new games / save resets: the Level Editor stays unlocked on this device after the
 * first win. Older saves that already completed the final arena also count (Progress.editorUnlocked).
 */
export const EDITOR_UNLOCK_KEY = 'ogj-editor-unlocked-v1';

type Requirement = { requires?: string[]; requiresCount?: number };

const LEGACY_KEY = 'ogj-save-v1'; // the single save before slots: becomes slot 1
const LAST_KEY = 'ogj-save-last';
const keyOf = (slot: number) => `ogj-save-v1:${slot}`;

export class Progress {
  readonly completed = new Set<string>();
  /** Loaded save (for restoring the story and triggers), or null. */
  loaded: SaveData | null = null;
  /** Gathers the rest of the save (story state, fired triggers) when saving. */
  collect?: () => Partial<Pick<SaveData, 'fired' | 'story' | 'tutorial' | 'flags' | 'difficulty' | 'zone' | 'checkpoint' | 'weapons' | 'stowed' | 'health' | 'armor' | 'current' | 'ammo' | 'currency' | 'stations'>>;
  /** An arena was just completed. */
  onComplete?: (zone: string) => void;
  lastSaved = 0;

  /** The save slot being played (1..SLOTS). */
  slot = 1;

  constructor(
    /** false: nothing is read or written (testing). */
    readonly persist = true,
    fresh = false,
  ) {
    migrateLegacy();
    this.use(Progress.lastSlot(), fresh);
  }

  /** Play `slot`: load it (or wipe it first, `fresh` = a new game there). */
  use(slot: number, fresh = false) {
    this.slot = slot;
    this.completed.clear();
    if (fresh) this.clearStorage();
    this.loaded = this.persist ? read(keyOf(slot)) : null;
    for (const z of this.loaded?.completed ?? []) this.completed.add(z);
    if (this.persist) store(LAST_KEY, String(slot));
  }

  /** Every slot's save (null = empty), for the menu. */
  static slots(): (SaveData | null)[] {
    migrateLegacy();
    return Array.from({ length: SLOTS }, (_, i) => read(keyOf(i + 1)));
  }

  /** Has the player beaten the final arena on this device (any slot, or the permanent unlock key)? */
  static editorUnlocked() {
    try {
      if (localStorage.getItem(EDITOR_UNLOCK_KEY) === '1') return true;
    } catch {
      /* storage blocked */
    }
    return Progress.slots().some((s) => !!s?.completed.includes(FINAL_ARENA));
  }

  /** The slot played last (1 if none). */
  static lastSlot() {
    let n = 1;
    try {
      n = Number(localStorage.getItem(LAST_KEY)) || 1;
    } catch {
      /* storage blocked */
    }
    return Math.min(SLOTS, Math.max(1, n));
  }

  get count() {
    return this.completed.size;
  }

  isComplete(zone: string) {
    return this.completed.has(zone);
  }

  /** Is an entity's requirement met? (No requirement: always.) */
  met(r: Requirement) {
    return (r.requires ?? []).every((z) => this.completed.has(z)) && this.completed.size >= (r.requiresCount ?? 0);
  }

  /** Mark an arena completed. Returns true the first time. Persisted at the next checkpoint save. */
  complete(zone: string) {
    if (this.completed.has(zone)) return false;
    this.completed.add(zone);
    if (zone === FINAL_ARENA && this.persist) store(EDITOR_UNLOCK_KEY, '1');
    this.onComplete?.(zone);
    return true;
  }

  /** Forget a completion (dev / tools). */
  uncomplete(zone: string) {
    this.completed.delete(zone);
  }

  save() {
    if (!this.persist) return;
    const data: SaveData = { version: 1, completed: [...this.completed], fired: [], story: null, tutorial: [], ...this.collect?.(), savedAt: Date.now() };
    try {
      localStorage.setItem(keyOf(this.slot), JSON.stringify(data));
      this.lastSaved = data.savedAt;
    } catch (e) {
      console.warn('[save] could not write', e);
    }
  }

  /** Wipe the save and in-memory progress. The caller resets the story and triggers. */
  reset() {
    this.completed.clear();
    this.loaded = null;
    this.clearStorage();
  }

  private clearStorage() {
    try {
      localStorage.removeItem(keyOf(this.slot));
    } catch {
      /* storage blocked */
    }
  }

  state() {
    return { persist: this.persist, slot: this.slot, completed: [...this.completed], lastSaved: this.lastSaved ? new Date(this.lastSaved).toISOString() : null };
  }
}

function read(key: string): SaveData | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as SaveData;
    if (!d || d.version !== 1 || !Array.isArray(d.completed)) return null;
    const difficulty = (d.difficulty as string) === 'easy' ? 'normal' : d.difficulty; // renamed
    return {
      ...d, difficulty, fired: d.fired ?? [], story: d.story ?? null, tutorial: d.tutorial ?? [],
      currency: Math.max(0, Math.floor(d.currency ?? 0)), stations: d.stations ?? [],
      checkpoint: typeof d.checkpoint === 'string' && d.checkpoint ? d.checkpoint : undefined,
      health: typeof d.health === 'number' && Number.isFinite(d.health) ? d.health : undefined,
      armor: typeof d.armor === 'number' && Number.isFinite(d.armor) ? d.armor : undefined,
      current: typeof d.current === 'string' && d.current ? (d.current as WeaponId) : undefined,
      ammo: d.ammo && typeof d.ammo === 'object' && !Array.isArray(d.ammo) ? d.ammo : undefined,
    };
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked */
  }
}

/** The save from before slots becomes slot 1 (once). */
function migrateLegacy() {
  try {
    const old = localStorage.getItem(LEGACY_KEY);
    if (old === null) return;
    if (localStorage.getItem(keyOf(1)) === null) localStorage.setItem(keyOf(1), old);
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* storage blocked */
  }
}

/** Keeps gates and locked teleporters in step with progress (each tick; cheap). */
export class ProgressGates {
  /** Off while editing: everything shows as authored. */
  enabled = true;

  constructor(
    private world: ZoneSet & { setDisabled(key: string, off: boolean): void },
    private progress: Progress,
  ) {}

  tick() {
    if (!this.enabled) return;
    for (const { key, def } of this.world.entitiesOf('gate')) {
      if (def.type === 'gate') this.world.setDisabled(key, this.progress.met(def)); // met: open
    }
    for (const { key, def } of this.world.entitiesOf('teleporter')) {
      if (def.type === 'teleporter' && hasRequirement(def)) this.world.setDisabled(key, !this.progress.met(def));
    }
  }

  /** Show everything as authored (editor). */
  restoreAll() {
    for (const { key, def } of this.world.entities()) if (def.type === 'gate' || def.type === 'teleporter') this.world.setDisabled(key, false);
  }
}

export function hasRequirement(def: Entity) {
  const r = def as Requirement;
  return !!(r.requires?.length || r.requiresCount);
}
