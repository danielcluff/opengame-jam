// Undo/redo over whole-entity snapshots. Every editor edit goes through here.

import type { Entity, ZoneRuntime } from '@game/engine';
import type { ZoneBounds } from './resize';

export type Change =
  | { kind: 'set'; id: string; before: Entity | null; after: Entity | null }
  | { kind: 'rename'; from: string; to: string }
  /** Entity order in the zone (outliner drag and drop): ids before and after. */
  | { kind: 'order'; before: string[]; after: string[] }
  /** Zone bounds resize (null = automatic bounds from the geometry, omitted in zone.json). */
  | { kind: 'zoneBounds'; before: ZoneBounds | null; after: ZoneBounds | null }
  /** An edit outside the edited zone (e.g. a portal partner in another zone): applied/undone by `run`. */
  | { kind: 'call'; run(reverse: boolean): void };

export class History {
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  onChange?: () => void;

  constructor(private zone: () => ZoneRuntime) {}

  /** Apply a group of changes as one undo step. */
  apply(changes: Change[]) {
    if (!changes.length) return;
    for (const c of changes) this.run(c, false);
    this.undoStack.push(changes);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.onChange?.();
  }

  /** Convenience: patch fields on one entity. Returns the new definition. */
  update(id: string, patch: Record<string, unknown>): Entity {
    const before = this.zone().entities.get(id)?.def ?? null;
    if (!before) throw new Error(`No entity "${id}"`);
    const after = this.zone().update(id, patch); // validates; throws before anything changes
    this.undoStack.push([{ kind: 'set', id, before, after }]);
    this.redoStack = [];
    this.onChange?.();
    return after;
  }

  /**
   * Record a change that was already applied live (e.g. while dragging a curve handle), so it
   * becomes one undo step from `before` to `after`.
   */
  record(id: string, before: Entity, after: Entity) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    this.undoStack.push([{ kind: 'set', id, before, after }]);
    this.redoStack = [];
    this.onChange?.();
  }

  /** Record a non-entity change that was already applied live (e.g. a zone bounds drag). */
  recordChange(change: Change) {
    if (change.kind === 'zoneBounds' && JSON.stringify(change.before) === JSON.stringify(change.after)) return;
    this.undoStack.push([change]);
    this.redoStack = [];
    this.onChange?.();
  }

  undo() {
    const group = this.undoStack.pop();
    if (!group) return false;
    for (const c of [...group].reverse()) this.run(c, true);
    this.redoStack.push(group);
    this.onChange?.();
    return true;
  }

  redo() {
    const group = this.redoStack.pop();
    if (!group) return false;
    for (const c of group) this.run(c, false);
    this.undoStack.push(group);
    this.onChange?.();
    return true;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.onChange?.();
  }

  private run(c: Change, reverse: boolean) {
    if (c.kind === 'call') return c.run(reverse);
    const zone = this.zone();
    if (c.kind === 'order') return zone.reorder(reverse ? c.before : c.after);
    if (c.kind === 'zoneBounds') return zone.setMeta({ bounds: reverse ? c.before : c.after });
    if (c.kind === 'set') zone.replace(c.id, reverse ? c.before : c.after);
    else if (reverse) zone.rename(c.to, c.from);
    else zone.rename(c.from, c.to);
  }
}
