import type { EntityInstance } from './runtime';
import type { Entity } from './schema';

/**
 * A zone's entities by id, with an index by type. Game systems each look for one kind of entity every tick, and
 * walking the whole zone for it (hundreds of entities, ~25 systems, two ticks a frame) was most of the simulation cost.
 */
export class EntityMap extends Map<string, EntityInstance> {
  /** Goes up whenever an entity is added, removed or rebuilt. */
  version = 0;
  private indexed = -1;
  private byType = new Map<Entity['type'], string[]>();

  override set(id: string, inst: EntityInstance) {
    this.version++;
    return super.set(id, inst);
  }

  override delete(id: string) {
    this.version++;
    return super.delete(id);
  }

  override clear() {
    this.version++;
    super.clear();
  }

  /** Entities of one type, in zone order. Looked up as it goes, so the caller may rebuild or remove entities. */
  *ofType(type: Entity['type']): Generator<EntityInstance> {
    for (const id of this.ids(type)) {
      const inst = this.get(id);
      if (inst && inst.def.type === type) yield inst;
    }
  }

  private ids(type: Entity['type']): readonly string[] {
    if (this.indexed !== this.version) {
      this.indexed = this.version;
      this.byType = new Map(); // new arrays: a loop still running over the old ones isn't disturbed
      for (const [id, inst] of this) {
        const list = this.byType.get(inst.def.type);
        if (list) list.push(id);
        else this.byType.set(inst.def.type, [id]);
      }
    }
    return this.byType.get(type) ?? NONE;
  }
}

const NONE: readonly string[] = [];
