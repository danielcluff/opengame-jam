// Inspector form generated from the zone schema (zod → JSON Schema), so new entity types and fields
// get an editor UI without extra code.

import { z } from 'zod';
import { BossKind, bossNames, EnemyKind, supportsEnemySkin, Entity, colorNumber, type Entity as EntityT } from '@game/engine';

type JsonSchema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  prefixItems?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  default?: unknown;
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  exclusiveMaximum?: number;
  pattern?: string;
  items?: JsonSchema;
};

const entitySchemas: Record<string, JsonSchema> = {};
{
  const js = z.toJSONSchema(Entity, { io: 'input' }) as { oneOf?: JsonSchema[]; anyOf?: JsonSchema[] };
  for (const s of js.oneOf ?? js.anyOf ?? []) entitySchemas[String(s.properties!.type.const)] = s;
}

export interface InspectorCallbacks {
  defaultSkin?(kind: EnemyKind): number | undefined;
  /** Commit a field change. Throw to show a validation error. */
  patch(id: string, patch: Record<string, unknown>): void;
  rename(from: string, to: string): void;
  /** Start picking a world point in the viewport for a Vec3 field. */
  pick(id: string, key: string): void;
}

const LABELS: Record<string, string> = {
  when: 'when (flags)',
  skinColor: 'Skin color',
  halfWidth: 'half width',
  apex: 'apex height',
  speed: 'speed (m/s)',
  angle: 'side angle (°)',
  rotation: 'rotation (° YXZ)',
};

/** Per entity type overrides (same key, different meaning). */
const TYPE_LABELS: Record<string, Record<string, string>> = {
  teleporter: { size: 'size (cube edge, m)', target: 'target (id or zone/id)', requires: 'requires (zone ids)', requiresCount: 'requires N arenas' },
  checkpoint: { spawn: 'spawn (checkpointSpawn id)' },
  gate: { requires: 'requires (zone ids)', requiresCount: 'requires N arenas' },
  dialogueTrigger: { requires: 'requires (zone ids)', requiresCount: 'requires N arenas' },
};

export function renderInspector(el: HTMLElement, def: EntityT | null, cb: InspectorCallbacks) {
  el.replaceChildren();
  if (!def) {
    el.append(div('ed-empty', 'Nothing selected.\nClick an object or pick one in the outliner.'));
    return;
  }
  const schema = entitySchemas[def.type];
  el.append(div('ed-insp-type', def.type));
  const err = div('ed-error', '');

  const commit = (fn: () => void) => {
    try {
      err.textContent = '';
      fn();
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  };

  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (key === 'type' || (key === 'skinColor' && def.type === 'enemy' && !supportsEnemySkin(def.enemy))) continue;
    if (key === 'texture' && def.type === 'surfRamp' && def.shader !== 'glass') continue; // glass only
    const stringList = prop.type === 'array' && prop.items?.type === 'string';
    if (prop.type === 'array' && !prop.prefixItems && !stringList) continue; // lists of objects get custom UIs (e.g. curve points)
    const value = (def as Record<string, unknown>)[key];
    const row = div('ed-row', '');
    row.append(div('ed-label', TYPE_LABELS[def.type]?.[key] ?? LABELS[key] ?? key));
    const field = div('ed-field', '');
    row.append(field);

    if (key === 'id') {
      const input = textInput(String(value));
      input.onchange = () => commit(() => cb.rename(def.id, input.value.trim()));
      field.append(input);
    } else if (stringList) {
      // Comma-separated (e.g. requires: arena-1, arena-2)
      const input = textInput(((value as string[]) ?? []).join(', '));
      input.placeholder = 'comma-separated';
      input.onchange = () =>
        commit(() =>
          cb.patch(def.id, {
            [key]: input.value
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean),
          }),
        );
      field.append(input);
    } else if (prop.prefixItems) {
      const values = (value as number[]) ?? prop.prefixItems.map(() => 0);
      const inputs = values.map((v, i) => {
        const input = numberInput(v, prop.prefixItems![i]);
        input.onchange = () =>
          commit(() => cb.patch(def.id, { [key]: inputs.map((n) => Number(n.value)) }));
        return input;
      });
      field.append(...inputs);
      if (key === 'target') {
        const b = button('pick', 'Click a point in the viewport to set this');
        b.onclick = () => cb.pick(def.id, key);
        field.append(b);
      }
    } else if (prop.enum) {
      const sel = document.createElement('select');
      for (const v of prop.enum) sel.append(new Option(key === 'boss' ? bossNames[BossKind.parse(v)] : String(v), String(v), false, v === value));
      sel.onchange = () => commit(() => cb.patch(def.id, {
        [key]: sel.value,
        ...(key === 'enemy' && def.type === 'enemy' && !supportsEnemySkin(EnemyKind.parse(sel.value)) ? { skinColor: undefined } : {}),
      }));
      field.append(sel);
    } else if (prop.anyOf?.some((s) => s.pattern?.startsWith('^#'))) {
      // color
      const input = document.createElement('input');
      input.type = 'color';
      const fallback = def.type === 'enemy' ? cb.defaultSkin?.(def.enemy) : undefined;
      input.value = '#' + colorNumber((value ?? fallback ?? 0xffffff) as number | string).toString(16).padStart(6, '0');
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.value }));
      field.append(input);
      if (key === 'skinColor' && def.type === 'enemy') {
        const inherit = button('Use default', 'Inherit the sentinel family skin color');
        inherit.disabled = value === undefined;
        inherit.onclick = () => commit(() => cb.patch(def.id, { skinColor: undefined }));
        field.append(inherit);
      }
    } else if (prop.type === 'number' || prop.type === 'integer') {
      const input = numberInput(value as number, prop);
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: Number(input.value) }));
      field.append(input);
    } else if (prop.type === 'boolean') {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(value);
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.checked }));
      field.append(input);
    } else if (prop.type === 'string') {
      const input = textInput(value === undefined ? '' : String(value));
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.value || undefined }));
      field.append(input);
    } else {
      field.append(div('ed-muted', JSON.stringify(value)));
    }
    el.append(row);
  }

  // Derived hints
  if (def.type === 'surfRamp' && (def.profile === 'surf' || def.profile === 'oneSided')) {
    const normalY = Math.cos((def.angle * Math.PI) / 180);
    el.append(
      div(
        normalY < 0.7 ? 'ed-hint ok' : 'ed-hint warn',
        normalY < 0.7
          ? `Surfable (normal.y ${normalY.toFixed(2)} < 0.70)`
          : `Walkable, not surfable (normal.y ${normalY.toFixed(2)} ≥ 0.70). Use > 45.6° to surf.`,
      ),
    );
  }
  el.append(err);
}

function div(cls: string, text: string) {
  const d = document.createElement('div');
  d.className = cls;
  d.textContent = text;
  return d;
}

function textInput(v: string) {
  const i = document.createElement('input');
  i.type = 'text';
  i.value = v;
  return i;
}

function numberInput(v: number, s: JsonSchema) {
  const i = document.createElement('input');
  i.type = 'number';
  i.step = s.type === 'integer' ? '1' : '0.1';
  i.value = String(Math.round(v * 1000) / 1000);
  const min = s.minimum ?? s.exclusiveMinimum;
  const max = s.maximum ?? s.exclusiveMaximum;
  if (min !== undefined && Math.abs(min) < 1e9) i.min = String(min);
  if (max !== undefined && Math.abs(max) < 1e9) i.max = String(max);
  return i;
}

export function button(text: string, title = '') {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  return b;
}
