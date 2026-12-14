// Mover paths (`mover` entities, schema.ts): the offset of its targets at a distance along the path. Shared by the
// game (packages/game/src/movers.ts) and the editor (path drawing, preview slider).

import type { Entity } from './schema';

export type MoverDef = Extract<Entity, { type: 'mover' }>;
type V3 = [number, number, number];

export class MoverPath {
  /** Stops: [0, 0, 0] then the def's path (loop: back to [0, 0, 0] at the end). */
  readonly points: V3[];
  /** Distance along the path at each point. */
  readonly at: number[];
  readonly length: number;

  constructor(def: Pick<MoverDef, 'path' | 'mode'>) {
    this.points = [[0, 0, 0], ...def.path.map((p) => [p[0], p[1], p[2]] as V3)];
    if (def.mode === 'loop') this.points.push([0, 0, 0]);
    this.at = [0];
    for (let i = 1; i < this.points.length; i++) {
      const [a, b] = [this.points[i - 1], this.points[i]];
      this.at.push(this.at[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    }
    this.length = this.at[this.at.length - 1];
  }

  /** Offset at distance `s` along the path (clamped), into `out`. */
  offsetAt(s: number, out: V3 = [0, 0, 0]): V3 {
    const pts = this.points;
    if (this.length <= 0) return ((out[0] = pts[0][0]), (out[1] = pts[0][1]), (out[2] = pts[0][2]), out);
    s = Math.min(Math.max(s, 0), this.length);
    let i = 1;
    while (i < pts.length - 1 && this.at[i] < s) i++;
    const seg = this.at[i] - this.at[i - 1];
    const k = seg > 0 ? (s - this.at[i - 1]) / seg : 1;
    const [a, b] = [pts[i - 1], pts[i]];
    out[0] = a[0] + (b[0] - a[0]) * k;
    out[1] = a[1] + (b[1] - a[1]) * k;
    out[2] = a[2] + (b[2] - a[2]) * k;
    return out;
  }

  /** Seconds for one trip along the whole path. */
  tripTime(def: Pick<MoverDef, 'speed' | 'duration'>) {
    return def.duration > 0 ? def.duration : this.length / def.speed;
  }
}

/** Ease in and out (smootherstep) of a trip's progress 0..1. */
/** Ids a mover moves: its `targets`, then every member of its `groups` (looked up in `zone`, the mover's zone). */
export function moverTargetIds(def: MoverDef, zone: { entities: Map<string, { def: Entity }> } | undefined): string[] {
  if (!def.groups.length || !zone) return def.targets;
  const ids = [...def.targets];
  for (const { def: e } of zone.entities.values()) if (e.group && def.groups.includes(e.group) && !ids.includes(e.id)) ids.push(e.id);
  return ids;
}

export function moverEase(u: number) {
  u = Math.min(Math.max(u, 0), 1);
  return u * u * u * (u * (u * 6 - 15) + 10);
}
