// Drag and drop in the outliner: reorder rows and move entities into or out of groups. The outliner shows entities
// in zone order with each group's members gathered under its first member, so a drop is worked out on that model
// and flattened back into an entity order (plus the group each moved entity ends up in).

import { parseEntity, type Entity } from '@game/engine';
import type { Change } from './history';

export type Dragged = { group: string } | { ids: string[] };
export type Drop =
  | { at: 'before' | 'after'; id: string } // next to an entity row, joining its group (or none)
  | { at: 'before' | 'after' | 'into'; group: string } // next to a group as a whole, or into it
  | { at: 'end' };

type Item = { group: string; ids: string[] } | { group: null; ids: [string] };

function outline(defs: Entity[]) {
  const items: Item[] = [];
  const groups = new Map<string, Item & { group: string }>();
  for (const d of defs) {
    if (!d.group) items.push({ group: null, ids: [d.id] });
    else if (groups.has(d.group)) groups.get(d.group)!.ids.push(d.id);
    else {
      const item = { group: d.group, ids: [d.id] };
      groups.set(d.group, item);
      items.push(item);
    }
  }
  return items;
}

/** The undoable changes for dropping `what` at `drop`; empty if nothing would change. */
export function dropChanges(defs: Entity[], what: Dragged, drop: Drop): Change[] {
  const byId = new Map(defs.map((d) => [d.id, d]));
  let items = outline(defs);
  const before = defs.map((d) => d.id);
  let after: string[];
  let joined: { ids: string[]; group: string | null } | null = null;

  if ('group' in what) {
    // A whole group only moves between top-level items (groups don't nest)
    const moving = items.find((i) => i.group === what.group);
    if (!moving) return [];
    let ref: Item | undefined;
    if ('id' in drop) ref = items.find((i) => i.ids.includes(drop.id));
    else if ('group' in drop) ref = items.find((i) => i.group === drop.group);
    if (ref === moving) return [];
    items = items.filter((i) => i !== moving);
    const i = ref ? items.indexOf(ref) + (drop.at === 'before' ? 0 : 1) : items.length;
    items.splice(i, 0, moving);
  } else {
    const ids = before.filter((id) => what.ids.includes(id));
    if (!ids.length || ('id' in drop && ids.includes(drop.id))) return [];
    const target = 'id' in drop ? (byId.get(drop.id)?.group ?? null) : 'group' in drop && drop.at === 'into' ? drop.group : null;
    // Where the drop's reference sits before the moved ids leave it (they may be all there is of a group)
    let ref: Item | undefined;
    if ('id' in drop) ref = items.find((i) => i.ids.includes(drop.id));
    else if ('group' in drop) ref = items.find((i) => i.group === drop.group);
    for (const item of items) (item.ids as string[]) = item.ids.filter((id) => !ids.includes(id));
    if (target !== null) {
      const home = items.find((i) => i.group === target);
      if (!home) return [];
      const list = home.ids as string[];
      list.splice('id' in drop ? list.indexOf(drop.id) + (drop.at === 'before' ? 0 : 1) : list.length, 0, ...ids);
    } else {
      const i = ref ? items.indexOf(ref) + (drop.at === 'before' ? 0 : 1) : items.length;
      items.splice(i, 0, ...ids.map((id): Item => ({ group: null, ids: [id] })));
    }
    joined = { ids, group: target };
  }

  after = items.flatMap((i) => i.ids);
  const changes: Change[] = [];
  for (const id of joined?.ids ?? []) {
    const def = byId.get(id)!;
    if ((def.group ?? null) === joined!.group) continue;
    const { group: _drop, ...rest } = def;
    changes.push({ kind: 'set', id, before: def, after: parseEntity(joined!.group ? { ...rest, group: joined!.group } : rest) });
  }
  const shown = outline(defs).flatMap((i) => i.ids);
  if (!changes.length && after.join('\n') === shown.join('\n')) return [];
  changes.push({ kind: 'order', before, after });
  return changes;
}

/**
 * Wire one outliner row. `what()` is what dragging it moves (null: not draggable); `at(f, what)` turns the pointer's
 * height in the row (0 top .. 1 bottom) into a drop.
 */
export function dragRow(
  row: HTMLElement,
  state: { what: Dragged | null },
  what: () => Dragged | null,
  at: (f: number, what: Dragged) => Drop,
  commit: (what: Dragged, drop: Drop) => void,
) {
  row.draggable = true;
  const clear = () => row.classList.remove('ed-drop-before', 'ed-drop-after', 'ed-drop-into');
  const dropAt = (e: DragEvent) => {
    const r = row.getBoundingClientRect();
    return at((e.clientY - r.top) / r.height, state.what!);
  };
  row.addEventListener('dragstart', (e) => {
    state.what = what();
    if (!state.what) return e.preventDefault();
    e.dataTransfer!.effectAllowed = 'move';
    e.dataTransfer!.setData('text/plain', '');
  });
  row.addEventListener('dragend', () => (state.what = null));
  row.addEventListener('dragover', (e) => {
    if (!state.what) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = 'move';
    clear();
    row.classList.add(`ed-drop-${dropAt(e).at}`);
  });
  row.addEventListener('dragleave', clear);
  row.addEventListener('drop', (e) => {
    clear();
    const w = state.what;
    if (!w) return;
    e.preventDefault();
    e.stopPropagation();
    const d = dropAt(e);
    state.what = null;
    commit(w, d);
  });
}
