// Inspector form generated from the zone schema (valibot schemas → field descriptions, schema-info.ts), so new entity types and fields
// get an editor UI without extra code.

import { bossNames, parseBossKind, parseEnemyKind, supportsEnemySkin, colorNumber, type EnemyKind, type Entity as EntityT } from '@game/engine';
import { entitySchemas, type JsonSchema } from './schema-info';

export interface InspectorCallbacks {
  defaultSkin?(kind: EnemyKind): number | undefined;
  /** Commit a field change. Throw to show a validation error. */
  patch(id: string, patch: Record<string, unknown>): void;
  rename(from: string, to: string): void;
  /** Start picking a world point in the viewport for a Vec3 field. */
  pick(id: string, key: string): void;
  /** Id of the zone being edited (portal targets in it are bare ids). */
  zone?: string;
  /** Every portal in the game (any zone, loaded or not), for the portal `target` dropdown. */
  portals?(): PortalOption[];
  /** Link portal `id` (in the edited zone) to `key` ("zone/id"), both ways; null unlinks. Throw to show an error. */
  linkPortal?(id: string, key: string | null): void;
  /** Ids of the surf ramps in the edited zone (ramp boost `ramp` dropdown). */
  ramps?(): string[];
  /** Profile of a surf ramp in the edited zone (undefined if there's none by that id). */
  rampProfile?(id: string): string | undefined;
  /** Turn accel zone `id` into a ramp boost on the nearest surf ramp. Throw to show an error. */
  attachToRamp?(id: string): void;
  /** Show mover `id`'s targets at trip progress t (0 = start .. 1 = end); 0 puts them back. */
  previewMover?(id: string, t: number): void;
  /** Shipped geometry editor: hide story/dev-only fields (flags, hub facade options, ...). */
  restricted?: boolean;
}

export interface PortalOption {
  /** "zone/id". */
  key: string;
  zone: string;
  id: string;
  /** "zone/id" it links to now ('' = none). */
  target: string;
}

const LABELS: Record<string, string> = {
  when: 'when (flags)',
  skinColor: 'Skin color',
  halfWidth: 'half width',
  halfWidthEnd: 'end half width',
  tipFade: 'tip fade (m)',
  occludeOnly: 'occlude geometry only (not sky)',
  apex: 'apex height',
  speed: 'speed (m/s)',
  angle: 'side angle (°)',
  rotation: 'rotation (° YXZ)',
};

/** Fields an entity type doesn't use (hidden in the inspector). */
const UNUSED: Record<string, string[]> = {
  mover: ['rotation'], // its path is in world axes
  rampBoost: ['position', 'rotation'], // it lives on its ramp: from/to and the viewport handles place it
  teleporter: ['size'], // internal pad scale, not exposed in the editor
};

/** Fields hidden in the shipped geometry editor (no flags/story/hub-specific options). */
const RESTRICTED_HIDE: Record<string, string[]> = {
  '*': ['when'],
  box: ['fence', 'facade', 'glasslessRows', 'hologram', 'hologramTopOnly'],
  jumpPad: ['muteBark'],
  surfRamp: ['revealFlag', 'revealTime'],
};

/** Per entity type overrides (same key, different meaning). */
const TYPE_LABELS: Record<string, Record<string, string>> = {
  teleporter: { oneWay: 'one way (exit only; only the white ring shows in game)', target: 'target (id or zone/id)', requires: 'requires (zone ids)', requiresCount: 'requires N arenas' },
  checkpoint: { spawn: 'spawn (checkpointSpawn id)', story: 'story events (blank = walk-in)' },
  gate: { requires: 'requires (zone ids)', requiresCount: 'requires N arenas' },
  dialogueTrigger: { requires: 'requires (zone ids)', requiresCount: 'requires N arenas', replayOnDeath: 'repeat on death (room hints)' },
  rampBoost: { from: 'start (m along ramp)', to: 'end (m along ramp)', height: 'height above surface (m)' },
  cylinder: { anchor: 'vertical anchor (top = position is the top face)' },
  waypoint: { label: 'hint label', objective: 'objective id', next: 'next patrol point', wait: 'patrol wait (s)', color: 'hint color' },
};

/** Hub objective ids accepted by a waypoint's `objective` field (datalist suggestions in the inspector). */
const OBJECTIVE_OPTIONS: [string, string][] = [
  ['travel', 'Make your way to Central Processing'],
  ['clear', 'Clear out Central Processing'],
  ['gc', 'Garbage Collection gate'],
  ['fw', 'Firewall gate'],
  ['ac', 'Access Control gate'],
  ['rooftops', 'Clear the rooftops (optional)'],
  ['armory', 'Visit the armory'],
  ['repair', 'Repair station (optional)'],
  ['head', 'Head to Central Processing'],
  ['siege', 'Defend Central Processing'],
  ['breach', 'Repel the portal breach'],
  ['garbage-collection', 'Clear out Garbage Collection'],
  ['garbage-collection-laser', 'Activate the Disintegrator'],
  ['briefing', 'Talk to your companion'],
];

function objectiveDatalist() {
  if (document.getElementById('ed-objective-list')) return 'ed-objective-list';
  const list = document.createElement('datalist');
  list.id = 'ed-objective-list';
  for (const [id, label] of OBJECTIVE_OPTIONS) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.label = label;
    list.append(opt);
  }
  document.body.append(list);
  return list.id;
}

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
    if (cb.restricted && (RESTRICTED_HIDE['*']?.includes(key) || RESTRICTED_HIDE[def.type]?.includes(key))) continue;
    if (key === 'texture' && def.type === 'surfRamp' && def.shader !== 'glass') continue; // glass only
    if (key === 'drift' && def.type === 'surfRamp' && def.shader !== 'glass' && def.shader !== 'stream') continue; // glass/stream flow
    if (key === 'neonTexture' && def.type === 'surfRamp' && def.shader !== 'neon') continue; // neon only
    if (key === 'glow' && def.type === 'cylinder' && def.glass) continue;
    if (UNUSED[def.type]?.includes(key)) continue;
    if (key === 'faces' && def.type === 'rampBoost' && cb.rampProfile?.(def.ramp) !== 'surf') continue; // two-sided ramps only
    const stringList = prop.type === 'array' && prop.items?.type === 'string';
    if (prop.type === 'array' && !prop.prefixItems && !stringList) continue; // lists of objects get custom UIs (e.g. curve points)
    const value = (def as Record<string, unknown>)[key];
    const row = div('ed-row', '');
    row.append(div('ed-label', TYPE_LABELS[def.type]?.[key] ?? LABELS[key] ?? key));
    const field = div('ed-field', '');
    row.append(field);

    if (key === 'target' && def.type === 'portal' && cb.portals && cb.linkPortal) {
      field.append(portalSelect(def.id, String(value ?? ''), cb, commit));
    } else if (key === 'ramp' && def.type === 'rampBoost' && cb.ramps) {
      const sel = document.createElement('select');
      const ids = cb.ramps();
      if (!ids.includes(def.ramp)) sel.append(new Option(`${def.ramp} (missing)`, def.ramp, false, true));
      for (const id of ids) sel.append(new Option(id, id, false, id === def.ramp));
      sel.title = 'The surf ramp it lies on (start and end stay at the same distances along it)';
      sel.onchange = () => commit(() => cb.patch(def.id, { ramp: sel.value }));
      field.append(sel);
    } else if (key === 'id') {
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
      for (const v of prop.enum) sel.append(new Option(key === 'boss' ? bossNames[parseBossKind(v)] : String(v), String(v), false, v === value));
      sel.onchange = () => commit(() => cb.patch(def.id, {
        [key]: sel.value,
        ...(key === 'enemy' && def.type === 'enemy' && !supportsEnemySkin(parseEnemyKind(sel.value)) ? { skinColor: undefined } : {}),
      }));
      field.append(sel);
    } else if (prop.anyOf?.some((s) => s.pattern?.startsWith('^#'))) {
      // color
      const input = document.createElement('input');
      input.type = 'color';
      const fallback = def.type === 'enemy' ? cb.defaultSkin?.(def.enemy) : undefined;
      input.value = '#' + colorNumber((value ?? fallback ?? 0xffffff) as number | string).toString(16).padStart(6, '0');
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.value }));
      field.append(input, hexInput(input, (hex) => commit(() => cb.patch(def.id, { [key]: hex }))));
      if (key === 'skinColor' && def.type === 'enemy') {
        const inherit = button('Use default', 'Inherit the sentinel family skin color');
        inherit.disabled = value === undefined;
        inherit.onclick = () => commit(() => cb.patch(def.id, { skinColor: undefined }));
        field.append(inherit);
      }
    } else if (prop.type === 'number' || prop.type === 'integer') {
      const input = numberInput(value as number | undefined, prop);
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.value === '' ? undefined : Number(input.value) }));
      field.append(input);
    } else if (prop.type === 'boolean') {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(value);
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.checked }));
      field.append(input);
    } else if (prop.type === 'string') {
      const input = textInput(value === undefined ? '' : String(value));
      if (def.type === 'waypoint' && key === 'objective') {
        input.setAttribute('list', objectiveDatalist());
        input.placeholder = 'e.g. travel, gc, armory (blank = when only)';
        input.title = 'Objective id from the hub objective chain: ' + OBJECTIVE_OPTIONS.map(([id, label]) => `${id} (${label})`).join(', ');
      } else if (def.type === 'waypoint' && key === 'label') {
        input.placeholder = 'Shown beside the marker (blank = objective name)';
      }
      input.onchange = () => commit(() => cb.patch(def.id, { [key]: input.value || undefined }));
      field.append(input);
    } else {
      field.append(div('ed-muted', JSON.stringify(value)));
    }
    el.append(row);
  }

  if (def.type === 'accelZone' && cb.attachToRamp) {
    const b = button('Attach to ramp', 'Turn it into a ramp boost on the nearest surf ramp: it then lies on the ramp surface and follows it');
    b.onclick = () => commit(() => cb.attachToRamp!(def.id));
    const row = div('ed-field', '');
    row.append(b);
    el.append(row);
  }
  styleButtons(el, def, schema, cb, commit);
  if (def.type === 'rampBoost') el.append(div('ed-hint ok', 'Drag the sphere (start), cone (end) or cube (slide) on the ramp in the viewport.'));
  if (def.type === 'waypoint') {
    if (!def.label && !def.objective) {
      el.append(div('ed-hint', 'Patrol point only. Set a hint label and/or objective id to show this waypoint as a navigation hint in game (press Q).'));
    } else {
      const about = [
        def.objective ? `while objective "${def.objective}" is active` : 'whenever its when flags hold',
        def.when ? `and when flags "${def.when}" hold` : '',
      ].filter(Boolean).join(' ');
      el.append(div('ed-hint ok', `Navigation hint: shown in game when Q is pressed ${about}. Occluded markers draw as an outline; off-screen ones as an edge arrow.`));
    }
  }
  if (def.type === 'mover') moverPath(el, def, cb, commit);
  if (def.type === 'bowlShell') {
    const [baseRadius, foot] = def.profile[0];
    const height = def.profile[def.profile.length - 1][1] - foot;
    const dimension = (label: string, value: number, patch: (ratio: number) => Record<string, unknown>) => {
      const row = div('ed-row', '');
      const field = div('ed-field', '');
      const input = numberInput(value, { exclusiveMinimum: 0 });
      input.setAttribute('aria-label', label);
      input.onchange = () => commit(() => {
        const next = input.valueAsNumber;
        if (!Number.isFinite(next) || next <= 0) throw new Error(`${label} must be greater than zero`);
        cb.patch(def.id, patch(next / value));
      });
      field.append(input);
      row.append(div('ed-label', label), field);
      el.append(row);
    };
    dimension('base radius (m)', baseRadius, (ratio) => ({
      profile: def.profile.map(([radius, y]) => [radius * ratio, y]),
    }));
    dimension('height (m)', height, (ratio) => ({
      profile: def.profile.map(([radius, y]) => [radius, foot + (y - foot) * ratio]),
      jagged: def.jagged * ratio,
      liquidLevel: def.liquidLevel === undefined ? undefined : foot + (def.liquidLevel - foot) * ratio,
    }));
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

/**
 * Portal `target`: pick any portal in the game, grouped by zone. Picking links both ends (the old partners of
 * either end are unlinked); "(none)" unlinks.
 */
function portalSelect(id: string, value: string, cb: InspectorCallbacks, commit: (fn: () => void) => void) {
  const all = cb.portals!();
  const here = cb.zone ?? '';
  const full = value ? (value.includes('/') ? value : `${here}/${value}`) : '';
  const sel = document.createElement('select');
  sel.append(new Option('(none)', '', false, !full));
  const byZone = new Map<string, PortalOption[]>();
  for (const p of all) {
    if (p.zone === here && p.id === id) continue; // not itself
    (byZone.get(p.zone) ?? byZone.set(p.zone, []).get(p.zone)!).push(p);
  }
  // This zone first, then the rest by name
  const zones = [...byZone.keys()].sort((a, b) => (a === here ? -1 : b === here ? 1 : a.localeCompare(b)));
  for (const zone of zones) {
    const group = document.createElement('optgroup');
    group.label = zone === here ? `${zone} (this zone)` : zone;
    for (const p of byZone.get(zone)!) {
      const busy = p.target && p.target !== `${here}/${id}` ? `  (linked to ${p.target})` : '';
      group.append(new Option(p.id + busy, p.key, false, p.key === full));
    }
    sel.append(group);
  }
  if (full && !all.some((p) => p.key === full)) sel.append(new Option(`${full} (missing)`, full, false, true));
  sel.title = 'Links both ends: the chosen portal is set to target this one (its old partner, and this one\'s, are unlinked)';
  sel.onchange = () => commit(() => cb.linkPortal!(id, sel.value || null));
  return sel;
}

/**
 * Hex text box beside a color picker: shows #rrggbb, takes a pasted or typed hex (# optional, 3 or 6 digits), and
 * keeps the picker in step while it's dragged.
 */
function hexInput(picker: HTMLInputElement, set: (hex: string) => void) {
  const input = textInput(picker.value);
  input.className = 'ed-hex';
  input.spellcheck = false;
  input.title = 'Hex color: copy it, or paste one in';
  picker.addEventListener('input', () => (input.value = picker.value));
  input.onfocus = () => input.select();
  input.onchange = () => {
    const hex = parseHex(input.value);
    if (!hex) {
      input.value = picker.value;
      return;
    }
    input.value = picker.value = hex;
    set(hex);
  };
  return input;
}

function parseHex(text: string) {
  let h = text.trim().replace(/^#|^0x/i, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = [...h].map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(h) ? '#' + h.toLowerCase() : null;
}

/** Look fields copied by Copy style (besides every color field): how it's drawn, not where it is or how it plays. */
const STYLE_KEYS = ['shader', 'texture', 'neonTexture', 'drift', 'glow'];
/** Last copied style (kept across selections; Paste applies the fields the target has). */
let copiedStyle: { from: string; values: Record<string, unknown> } | null = null;

function styleKeys(schema: JsonSchema) {
  return Object.entries(schema.properties ?? {})
    .filter(([key, prop]) => STYLE_KEYS.includes(key) || prop.anyOf?.some((s) => s.pattern?.startsWith('^#')))
    .map(([key]) => key);
}

/** Copy style / Paste style: carry the colors and look (shader, texture, drift, glow) from one entity to another. */
function styleButtons(el: HTMLElement, def: EntityT, schema: JsonSchema, cb: InspectorCallbacks, commit: (fn: () => void) => void) {
  const keys = styleKeys(schema);
  if (!keys.length) return;
  const row = div('ed-field', '');
  const copy = button('Copy style', `Copy ${keys.join(', ')}`);
  const paste = button('Paste style', '');
  const pastable = () => (copiedStyle ? keys.filter((k) => k in copiedStyle!.values) : []);
  const refresh = () => {
    const ks = pastable();
    paste.disabled = !ks.length || copiedStyle?.from === def.id;
    paste.title = copiedStyle ? `Paste ${ks.join(', ') || 'nothing (no shared fields)'} from ${copiedStyle.from}` : 'Copy a style first';
  };
  copy.onclick = () => {
    const values: Record<string, unknown> = {};
    for (const k of keys) values[k] = (def as Record<string, unknown>)[k];
    copiedStyle = { from: def.id, values };
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = 'Copy style'), 900);
    refresh();
  };
  paste.onclick = () => {
    const patch: Record<string, unknown> = {};
    for (const k of pastable()) patch[k] = copiedStyle!.values[k];
    commit(() => cb.patch(def.id, patch));
  };
  refresh();
  row.append(copy, paste);
  el.append(row);
}

/**
 * Mover path: one row per stop (offset from where the targets are placed, m), add / remove stops, and a preview
 * slider that slides the targets along it in the editor. A curved path (`curve`) is edited with the pen section.
 */
function moverPath(el: HTMLElement, def: Extract<EntityT, { type: 'mover' }>, cb: InspectorCallbacks, commit: (fn: () => void) => void) {
  const set = (path: number[][]) => commit(() => cb.patch(def.id, { path }));
  const num = { type: 'number' } as JsonSchema;
  if (def.curve?.length) {
    const row = div('ed-row', '');
    row.append(div('ed-label', 'path'));
    const field = div('ed-field', '');
    field.append(div('ed-muted', `curved · ${def.curve.length} anchors`));
    const flat = button('Use stops', 'Drop the curved handles and keep the anchors as straight stops');
    flat.onclick = () => {
      const first = def.curve![0].p;
      const stops = def.curve!.slice(1).map((pt) => pt.p.map((v, k) => Math.round((v - first[k]) * 1000) / 1000));
      commit(() => cb.patch(def.id, { curve: undefined, path: stops.length ? stops : [[0, 0, 0]] }));
    };
    field.append(flat);
    row.append(field);
    el.append(row);
  } else {
    def.path.forEach((p, i) => {
      const row = div('ed-row', '');
      row.append(div('ed-label', i === def.path.length - 1 ? `end (m)` : `stop ${i + 1} (m)`));
      const field = div('ed-field', '');
      const inputs = p.map((v) => numberInput(v, num));
      for (const input of inputs)
        input.onchange = () => set(def.path.map((q, j) => (j === i ? inputs.map((n) => Number(n.value)) : [...q])));
      field.append(...inputs);
      if (def.path.length > 1) {
        const del = button('×', 'Remove this stop');
        del.onclick = () => set(def.path.filter((_, j) => j !== i).map((q) => [...q]));
        field.append(del);
      }
      row.append(field);
      el.append(row);
    });
    const ops = div('ed-field', '');
    const add = button('+ stop', 'Add a stop after the end (4 m further the same way)');
    add.onclick = () => {
      const last = def.path[def.path.length - 1];
      const prev = def.path.length > 1 ? def.path[def.path.length - 2] : [0, 0, 0];
      const step = last.map((v, k) => v - prev[k]);
      const len = Math.hypot(...step) || 1;
      set([...def.path.map((q) => [...q]), last.map((v, k) => Math.round((v + (step[k] / len) * 4) * 100) / 100)]);
    };
    ops.append(add);
    el.append(ops);
  }
  if (cb.previewMover) {
    const row = div('ed-row', '');
    row.append(div('ed-label', 'preview'));
    const field = div('ed-field', '');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.01';
    slider.value = '0';
    slider.title = 'Slide the targets along the path (editor only; they go back when you let go)';
    slider.oninput = () => cb.previewMover!(def.id, Number(slider.value));
    slider.onchange = () => {
      slider.value = '0';
      cb.previewMover!(def.id, 0);
    };
    field.append(slider);
    row.append(field);
    el.append(row);
  }
  if (!def.targets.length && !def.groups.length)
    el.append(div('ed-hint warn', 'No targets: list the ids it moves in `targets` or the groups in `groups` (or select them, then add a Mover from the palette).'));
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

function numberInput(v: number | undefined, s: JsonSchema) {
  const i = document.createElement('input');
  i.type = 'number';
  i.step = s.type === 'integer' ? '1' : '0.1';
  i.value = v === undefined || !Number.isFinite(v) ? '' : String(Math.round(v * 1000) / 1000);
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
