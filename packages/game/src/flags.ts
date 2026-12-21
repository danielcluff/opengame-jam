// Flags: what decides which entities exist (their `when` conditions, engine zone/conditions.ts).
//   normal / hard    the difficulty (chosen at the start of a new game, saved)
//   <zone>:done      that arena's boss was defeated (Progress)
//   anything else    custom flags: set by `flagTrigger` boxes or an arena's zone.json `completeFlags`, saved
// Any change re-applies the conditions to every zone (World.setShown). While the editor is open it shows its
// own difficulty preview instead (`suspended`).

import * as THREE from 'three/webgpu';
import { DIFFICULTIES, conditionMet, eulerQuat, type Difficulty, type Entity, type World } from '@game/engine';
import type { Player } from './pmove';
import type { Progress } from './progress';
import { DECK_COLLAPSED_FLAG, isDeckGroup } from './deck-collapse';

const tmp = new THREE.Vector3();

/**
 * Off for the jam launch: every game is Normal. No difficulty screen in the menu or prompt in game, and saves
 * made on Hard load as Normal. Hard content and the code for it stay (`?difficulty=hard`, MCP and the editor's
 * preview still switch it for testing). Set true to offer the choice again.
 */
export const DIFFICULTY_CHOICE = false;

export class Flags {
  readonly custom = new Set<string>();
  difficulty: Difficulty = 'normal';
  /** The difficulty was picked (or came from the save / URL): no start prompt needed. */
  chosen = !DIFFICULTY_CHOICE;
  /** Editor open: it controls which entities show (its difficulty preview). */
  suspended = false;
  private inside = new Set<string>();
  onChange?: () => void;
  /** Called for a live flag change before conditional geometry is rebuilt. */
  onSet?: (flag: string, value: boolean) => void;
  /** Called after a custom flag changed and the world was updated (story checkpoints / autosave). */
  onFlagSet?: (flag: string, value: boolean) => void;

  constructor(
    private world: World,
    private progress: Progress,
  ) {}

  has(flag: string): boolean {
    if (flag === 'normal' || flag === 'hard') return this.difficulty === flag;
    if (flag.endsWith(':done')) return this.progress.isComplete(flag.slice(0, -5));
    return this.custom.has(flag);
  }

  /** Does an entity exist with the current flags? (A ramp with `revealFlag` stays cloaked until its flag is set.) */
  shown = (def: Entity) => {
    if (def.type === 'surfRamp' && def.revealFlag && !this.has(def.revealFlag)) return false;
    if (isDeckGroup(def.group) && this.has(DECK_COLLAPSED_FLAG)) return false; // the Disintegrator deck fell away
    return conditionMet(def.when, (f) => this.has(f));
  };

  set(flag: string, value = true) {
    if ((DIFFICULTIES as readonly string[]).includes(flag)) {
      if (value) this.setDifficulty(flag as Difficulty);
      else this.setDifficulty(flag === 'hard' ? 'normal' : 'hard');
      return;
    }
    if (this.custom.has(flag) === value) return;
    if (value) this.custom.add(flag);
    else this.custom.delete(flag);
    this.onSet?.(flag, value);
    this.changed();
    this.onFlagSet?.(flag, value);
  }

  setDifficulty(d: Difficulty) {
    this.chosen = true;
    if (this.difficulty === d) return this.onChange?.(); // still save the choice
    this.difficulty = d;
    this.changed();
  }

  /** An arena was completed: its `<zone>:done` flag and its zone.json `completeFlags`. */
  arenaCompleted(zone: string) {
    for (const f of this.world.zoneData(zone)?.completeFlags ?? []) this.custom.add(f);
    this.changed();
  }

  /** Apply the conditions to the world (after loading a save, or when the editor closes). */
  apply() {
    if (!this.suspended) this.world.setShown(this.shown);
  }

  /** Flag triggers: walking into one sets its flag. Call each tick. */
  tick(player: Player) {
    const p = player.position;
    const c = player.capsule;
    const now = new Set<string>();
    for (const { key, def } of this.world.entitiesOf('flagTrigger')) {
      if (def.type !== 'flagTrigger') continue;
      tmp.set(p.x - def.position[0], p.y + (c.c1.y + c.c2.y) / 2 - def.position[1], p.z - def.position[2]).applyQuaternion(eulerQuat(def.rotation).invert());
      const [w, h, l] = def.size;
      const r = c.radius;
      if (def.shape === 'cylinder') {
        // Vertical cylinder: diameter `size[0]`, height `size[1]` (rotation ignored)
        if (Math.hypot(tmp.x, tmp.z) > w / 2 + r || Math.abs(tmp.y) > h / 2 + 0.9) continue;
      } else if (Math.abs(tmp.x) > w / 2 + r || Math.abs(tmp.y) > h / 2 + 0.9 || Math.abs(tmp.z) > l / 2 + r) continue;
      now.add(key);
      if (!this.inside.has(key)) this.set(def.flag, def.value);
    }
    this.inside = now;
  }

  load(saved: { flags?: string[]; difficulty?: Difficulty } | null) {
    for (const f of saved?.flags ?? []) this.custom.add(f);
    if (!DIFFICULTY_CHOICE) {
      this.difficulty = 'normal';
      return;
    }
    if (saved?.difficulty && (DIFFICULTIES as readonly string[]).includes(saved.difficulty)) {
      this.difficulty = saved.difficulty;
      this.chosen = true;
    }
  }

  /** New game: no custom flags, difficulty to be chosen again. */
  reset() {
    this.custom.clear();
    this.inside.clear();
    this.chosen = !DIFFICULTY_CHOICE;
    if (!DIFFICULTY_CHOICE) this.difficulty = 'normal';
    this.apply();
  }

  state() {
    return { difficulty: this.difficulty, chosen: this.chosen, flags: [...this.custom], completed: [...this.progress.completed].map((z) => `${z}:done`), suspended: this.suspended };
  }

  private changed() {
    this.apply();
    this.onChange?.();
  }
}
