// Hub progression and save state.
//
// An arena is completed when its boss is defeated. Completion unlocks things that carry a requirement
// (`requires` = zone ids that must be completed, `requiresCount` = how many arenas in total):
//   gate             solid barrier until met, then it opens
//   teleporter       hidden and inactive until met (an arena's way back to the hub appears after the boss)
//   dialogueTrigger  doesn't fire until met (the companion's lines when you come back to the hub)
// Defeated bosses stay defeated (completed zones don't rebuild them).
//
// Saved in localStorage: completed arenas, fired once-only dialogue triggers, the Ink story state (choices,
// flags, which lines played) and finished tutorial prompts. `?save=off` plays without loading or saving; `?save=new` starts over.

import type { Difficulty, Entity, ZoneSet } from '@game/engine';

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
  savedAt: number;
}

type Requirement = { requires?: string[]; requiresCount?: number };

const KEY = 'ogj-save-v1';

export class Progress {
  readonly completed = new Set<string>();
  /** Loaded save (for restoring the story and triggers), or null. */
  loaded: SaveData | null = null;
  /** Gathers the rest of the save (story state, fired triggers) when saving. */
  collect?: () => Partial<Pick<SaveData, 'fired' | 'story' | 'tutorial' | 'flags' | 'difficulty'>>;
  /** An arena was just completed. */
  onComplete?: (zone: string) => void;
  lastSaved = 0;

  constructor(
    /** false: nothing is read or written (testing). */
    readonly persist = true,
    fresh = false,
  ) {
    if (fresh) this.clearStorage();
    if (persist) this.loaded = read();
    for (const z of this.loaded?.completed ?? []) this.completed.add(z);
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

  /** Mark an arena completed. Returns true the first time. Saves. */
  complete(zone: string) {
    if (this.completed.has(zone)) return false;
    this.completed.add(zone);
    this.onComplete?.(zone);
    this.save();
    return true;
  }

  /** Forget a completion (dev / tools). */
  uncomplete(zone: string) {
    this.completed.delete(zone);
    this.save();
  }

  save() {
    if (!this.persist) return;
    const data: SaveData = { version: 1, completed: [...this.completed], fired: [], story: null, tutorial: [], ...this.collect?.(), savedAt: Date.now() };
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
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
      localStorage.removeItem(KEY);
    } catch {
      /* storage blocked */
    }
  }

  state() {
    return { persist: this.persist, completed: [...this.completed], lastSaved: this.lastSaved ? new Date(this.lastSaved).toISOString() : null };
  }
}

function read(): SaveData | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as SaveData;
    return d && d.version === 1 && Array.isArray(d.completed) ? { ...d, fired: d.fired ?? [], story: d.story ?? null, tutorial: d.tutorial ?? [] } : null;
  } catch {
    return null;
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
    for (const { key, def } of this.world.entities()) {
      if (def.type === 'gate') this.world.setDisabled(key, this.progress.met(def)); // met: open
      else if (def.type === 'teleporter' && hasRequirement(def)) this.world.setDisabled(key, !this.progress.met(def));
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
