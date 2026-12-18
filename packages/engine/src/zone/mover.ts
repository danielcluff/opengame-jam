// Mover paths (`mover` entities, schema.ts): the offset of its targets at a distance along the path. Shared by the
// game (packages/game/src/movers.ts) and the editor (path drawing, preview slider).
//
// A mover uses its simple stop list `path` (straight segments between offsets, the origin [0, 0, 0] implied) or,
// when set, its cubic Bézier `curve` (anchors including the start, with in/out handles). Curves are sampled to an
// arc-length table once per path build; offsetAt() walks that table so speed is even along the curve.

import { sampleCurve, type CurvePointDef } from './curve';
import type { Entity, MoverCurvePoint } from './schema';

export type MoverDef = Extract<Entity, { type: 'mover' }>;
type V3 = [number, number, number];

/** Anchors of a mover's path as curve points (legacy `path`: origin + each stop, zero handles). Local offsets. */
export function moverCurvePoints(def: Pick<MoverDef, 'curve' | 'path'>): CurvePointDef[] {
  if (def.curve?.length) {
    return def.curve.map((pt) => ({
      p: [pt.p[0], pt.p[1], pt.p[2]],
      in: pt.in ? [pt.in[0], pt.in[1], pt.in[2]] : [0, 0, 0],
      out: pt.out ? [pt.out[0], pt.out[1], pt.out[2]] : [0, 0, 0],
      roll: 0,
    }));
  }
  return [
    { p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0], roll: 0 },
    ...def.path.map((p) => ({ p: [p[0], p[1], p[2]] as V3, in: [0, 0, 0] as V3, out: [0, 0, 0] as V3, roll: 0 })),
  ];
}

/** Encode curve points as the schema's compact `mover.curve` anchors. */
export function encodeMoverCurve(points: CurvePointDef[]): MoverCurvePoint[] {
  return points.map((pt) => ({
    p: [pt.p[0], pt.p[1], pt.p[2]],
    in: [pt.in[0], pt.in[1], pt.in[2]],
    out: [pt.out[0], pt.out[1], pt.out[2]],
  }));
}

export class MoverPath {
  /** Offsets along the path (legacy: the stops; curve: sampled points; loop: ends back at the start). */
  readonly points: V3[];
  /** Distance along the path at each point. */
  readonly at: number[];
  readonly length: number;

  constructor(def: Pick<MoverDef, 'path' | 'mode' | 'curve'>) {
    if (def.curve && def.curve.length >= 2) {
      const anchors = moverCurvePoints(def);
      if (def.mode === 'loop' && anchors.length === 2) {
        // A loop with one stop: go out and straight back (matching the legacy path behaviour).
        this.points = [anchors[0].p, anchors[1].p, anchors[0].p].map((p) => [...p] as V3);
      } else {
        const closed = def.mode === 'loop' && anchors.length > 2;
        const samples = sampleCurve(anchors, 2, closed);
        const pts = samples.map((s) => [s.pos.x, s.pos.y, s.pos.z] as V3);
        if (closed && pts.length) pts.push([...pts[0]] as V3); // close the loop back onto the start
        this.points = pts;
      }
    } else {
      this.points = [[0, 0, 0], ...def.path.map((p) => [p[0], p[1], p[2]] as V3)];
      if (def.mode === 'loop') this.points.push([0, 0, 0]);
    }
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
    let lo = 1,
      hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.at[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    const i = lo;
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
