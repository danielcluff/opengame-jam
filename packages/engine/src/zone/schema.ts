// Zone file format (content/zones/<id>/zone.json).
// Shared by the runtime, the editor and the MCP server. Imports zod only, so Node can load it.
//
// Conventions: meters, +Y up, rotations are Euler degrees applied in YXZ order (yaw, then pitch, then roll).

import { z } from 'zod';

export const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3>;

/** Hex color as a number (0xff00ff) or a "#rrggbb" string. */
export const Color = z.union([z.number().int(), z.string().regex(/^#[0-9a-fA-F]{6}$/)]);

const base = {
  id: z.string().min(1),
  name: z.string().optional(),
  position: Vec3,
  rotation: Vec3.default([0, 0, 0]),
};

/** Static box (floors, walls, platforms). surface "skate" = zero friction. */
export const BoxEntity = z.object({
  ...base,
  type: z.literal('box'),
  size: Vec3,
  color: Color.default(0x4060ff),
  surface: z.enum(['default', 'skate']).default('default'),
});

/** Surf ramp: triangular prism along local Z. Sides at `angle` degrees; > ~46° is surfable. */
export const RampEntity = z.object({
  ...base,
  type: z.literal('ramp'),
  length: z.number().positive(),
  halfWidth: z.number().positive(),
  angle: z.number().gt(0).lt(90).default(60),
  color: Color.default(0xff00ff),
});

/**
 * Jump pad: launches the player to land on `target` (world space), peaking `apex` meters above
 * the higher of the pad and the target (Q3 trigger_push style).
 */
export const JumpPadEntity = z.object({
  ...base,
  type: z.literal('jumpPad'),
  radius: z.number().positive().default(1.5),
  target: Vec3,
  apex: z.number().positive().default(4),
  color: Color.default(0xffff00),
});

/**
 * Accel zone: a volume (centered on `position`, `size` = full extents) you pass through. While the
 * player overlaps it, their speed along the zone's facing (local -Z after rotation, tilt included)
 * is raised to at least `speed`. Not solid: place them on surf ramps for boosts.
 */
export const AccelZoneEntity = z.object({
  ...base,
  type: z.literal('accelZone'),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([4, 4, 8]),
  speed: z.number().positive().default(25),
  color: Color.default(0x00ff88),
});

export const SpawnEntity = z.object({
  ...base,
  type: z.literal('spawn'),
});

/** Dynamic physics box (props, debris tests). */
export const DynamicBoxEntity = z.object({
  ...base,
  type: z.literal('dynamicBox'),
  size: Vec3.default([1, 1, 1]),
  density: z.number().positive().default(1),
  color: Color.default(0xff3366),
});

export const Entity = z.discriminatedUnion('type', [
  BoxEntity,
  RampEntity,
  JumpPadEntity,
  AccelZoneEntity,
  SpawnEntity,
  DynamicBoxEntity,
]);
export type Entity = z.infer<typeof Entity>;
export type EntityInput = z.input<typeof Entity>;
export type EntityType = Entity['type'];

export const Zone = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  /** Neighbouring zone ids (streaming). */
  neighbours: z.array(z.string()).default([]),
  entities: z.array(Entity),
});
export type Zone = z.infer<typeof Zone>;
export type ZoneInput = z.input<typeof Zone>;

/** Validate and fill defaults. Throws a readable error listing every problem. */
export function parseZone(data: unknown): Zone {
  const r = Zone.safeParse(data);
  if (!r.success) throw new Error('Invalid zone:\n' + z.prettifyError(r.error));
  const ids = new Set<string>();
  for (const e of r.data.entities) {
    if (ids.has(e.id)) throw new Error(`Invalid zone: duplicate entity id "${e.id}"`);
    ids.add(e.id);
  }
  return r.data;
}

export function parseEntity(data: unknown): Entity {
  const r = Entity.safeParse(data);
  if (!r.success) throw new Error('Invalid entity:\n' + z.prettifyError(r.error));
  return r.data;
}

// ---------------------------------------------------------------------------------------------
// Canonical file format: default values dropped, stable key order, number arrays on one line.
// Every writer (editor save, MCP zone tools) goes through this so diffs stay small.

const FIRST_KEYS = ['id', 'name', 'type', 'position', 'rotation'];

const defaultsByType: Record<string, Record<string, unknown>> = (() => {
  const js = z.toJSONSchema(Entity, { io: 'input' }) as {
    oneOf?: { properties: Record<string, { const?: unknown; default?: unknown }> }[];
  };
  const out: Record<string, Record<string, unknown>> = {};
  for (const s of js.oneOf ?? []) {
    const d: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(s.properties)) if (p.default !== undefined) d[k] = p.default;
    out[String(s.properties.type.const)] = d;
  }
  return out;
})();

export function serializeZone(zone: Zone): string {
  const entities = zone.entities.map((e) => {
    const rec = e as Record<string, unknown>;
    const defaults = defaultsByType[e.type] ?? {};
    const keys = [...FIRST_KEYS, ...Object.keys(rec).filter((k) => !FIRST_KEYS.includes(k))];
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      const v = rec[k];
      if (v === undefined) continue;
      if (k in defaults && JSON.stringify(defaults[k]) === JSON.stringify(v)) continue;
      out[k] = v;
    }
    return out;
  });
  const json = JSON.stringify(
    { version: zone.version, id: zone.id, name: zone.name, neighbours: zone.neighbours, entities },
    null,
    2,
  );
  // Collapse arrays of plain numbers onto one line: [0, 0.05, 15]
  return json.replace(/\[\n\s+(-?[\d.eE+-]+(?:,\n\s+-?[\d.eE+-]+)*)\n\s+\]/g, (_, inner: string) => `[${inner.split(/,\n\s+/).join(', ')}]`) + '\n';
}

export function colorNumber(c: z.infer<typeof Color>): number {
  return typeof c === 'number' ? c : parseInt(c.slice(1), 16);
}
