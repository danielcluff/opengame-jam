// Moving geometry (`mover` entities, engine zone/mover.ts): each mover slides its targets (boxes, cylinders, ramps…)
// along its path, visuals and colliders together (World.setOffset). Runs in the fixed tick, before the player moves:
//   - the player rides whatever they stand on (moved by the same step);
//   - geometry that moves into the player pushes them along;
//   - leaving a moving platform (jumping or walking off) keeps its velocity.
// On/off: the mover's `active` flags and its switch state (`on`, toggled by a `switch` that targets it).
// Mode `occupied`: rises while the player stands on its geometry, waits at the end while they stay, and goes back
// to the start once they leave (or respawn / teleport away).

import { MoverPath, conditionMet, keyOfTarget, moverEase, moverTargetIds, type MoverDef, type World } from '@game/engine';
import type { Physics } from '@game/box3d-wasm';
import type { Player } from './pmove';

interface MoverState {
  /** The path it was built from (rebuilt when the def changes). */
  def: MoverDef;
  path: MoverPath;
  /** Trip progress 0 (start) .. 1 (end of the path). */
  u: number;
  /** pingpong: +1 toward the end, -1 back. */
  dir: 1 | -1;
  /** Seconds left to wait at a stop. */
  wait: number;
  /** Switch state. */
  on: boolean;
  /** Offset now, and its change this tick (m). */
  offset: [number, number, number];
  /** The zone's entity version `moved` was listed at (relisted when anything in the zone changes). */
  listed: number;
  /** Keys of what it moved last tick (put back on reset). */
  moved: string[];
  delta: [number, number, number];
}

type Vec = { x: number; y: number; z: number };

/** Moved further than this in one tick (m): a teleport, not movement. */
const TELEPORT_STEP = 3;
/** Moving movers only drive the audible drive loop while the player is within this distance (m): no sound from other chambers. */
const MOVER_SOUND_RANGE = 34;

export class MoverSystem {
  private movers = new Map<string, MoverState>();
  /** Target entity key → the mover key moving it (this tick). */
  private targetOf = new Map<string, string>();
  /** Velocity of the platform the player stood on last tick (null = not on one), and where they were then. */
  private ride: Vec | null = null;
  private rideFrom: Vec = { x: 0, y: 0, z: 0 };
  /** Player position at the last tick: a jump since then is a teleport (respawn, travel, scripted run). */
  private lastPos: Vec | null = null;
  /** Off while the editor is open: targets sit where they're placed. */
  enabled = true;
  /** True while an enabled mover advanced this tick within earshot of the player (false at stops/dwell or far away). */
  private moving = false;
  /** Keys of every mover that advanced this tick, regardless of distance (special-purpose loops e.g. catwalks). */
  private advancing = new Set<string>();

  get anyMoving() {
    return this.moving;
  }

  get movingKeys(): ReadonlySet<string> {
    return this.advancing;
  }

  constructor(
    private world: World,
    private physics: Physics,
    /** Is a flag set (the game's Flags.has)? */
    private has: (flag: string) => boolean,
    /** Collision mask of the player (what can push them). */
    private mask = 0xffffffff,
  ) {}

  /** Switch a mover on/off (a `switch` targeting it). */
  toggle(key: string) {
    const m = this.world.get(key);
    if (m?.def.type !== 'mover') return false;
    const s = this.state(key, m.def);
    s.on = !s.on;
    return true;
  }

  isOn(key: string) {
    return this.movers.get(key)?.on ?? false;
  }

  /** Fixed tick, before the player moves. */
  tick(player: Player, dt: number) {
    this.advancing.clear();
    if (!this.enabled) {
      this.moving = false;
      return;
    }
    // Ground contact from the last player tick, before targetOf is rebuilt (teleports leave a stale groundShape).
    const p0 = player.position;
    const teleported = this.lastPos !== null && Math.hypot(p0.x - this.lastPos.x, p0.y - this.lastPos.y, p0.z - this.lastPos.z) > TELEPORT_STEP;
    this.lastPos = { x: p0.x, y: p0.y, z: p0.z };
    const grounded = !teleported && player.state === 'ground' && player.groundShape >= 0;
    const groundKey = grounded ? this.world.entityOfShape(player.groundShape) : undefined;
    const riderKey = groundKey ? this.targetOf.get(groundKey) : undefined;
    this.targetOf.clear();
    let moving = false;
    for (const { key, def } of this.world.entitiesOf('mover')) {
      if (def.type !== 'mover') continue;
      const s = this.state(key, def);
      const running = s.on && conditionMet(def.active, this.has);
      if (teleported && def.mode === 'occupied') s.u = 0; // respawn/teleport: back at the start at once
      const uBefore = s.u;
      this.advance(s, def, running, dt, riderKey === key);
      if (s.u !== uBefore) this.advancing.add(key);
      const [ox, oy, oz] = s.path.offsetAt((def.ease ? moverEase(s.u) : s.u) * s.path.length);
      s.delta = [ox - s.offset[0], oy - s.offset[1], oz - s.offset[2]];
      s.offset = [ox, oy, oz];
      if (Math.abs(s.delta[0]) + Math.abs(s.delta[1]) + Math.abs(s.delta[2]) > 1e-6) {
        // Distance from the player to this mover's current position: only nearby chambers hear its drive loop.
        const dx = def.position[0] + ox - player.position.x;
        const dy = def.position[1] + oy - player.position.y;
        const dz = def.position[2] + oz - player.position.z;
        if (dx * dx + dy * dy + dz * dz <= MOVER_SOUND_RANGE * MOVER_SOUND_RANGE) moving = true;
      }
      const zone = this.world.zones.get(key.slice(0, key.indexOf('/')));
      const version = zone?.entities.version ?? -1;
      if (s.listed !== version) {
        s.listed = version;
        s.moved = moverTargetIds(def, zone).map((id) => keyOfTarget(key, id));
      }
      for (const t of s.moved) {
        this.world.setOffset(t, ox, oy, oz); // no-op unless it changed (or the target was rebuilt)
        this.targetOf.set(t, key);
      }
    }
    this.moving = moving;
    this.movePlayer(player, dt, teleported);
  }

  /** Editor opens / new game: everything back where it's placed, movers start over. */
  reset() {
    for (const s of this.movers.values()) for (const t of s.moved) this.world.setOffset(t, 0, 0, 0);
    this.movers.clear();
    this.targetOf.clear();
    this.advancing.clear();
    this.ride = null;
    this.lastPos = null;
    this.moving = false;
  }

  /** For debugging (`__sandbox.movers.snapshot()`). */
  snapshot() {
    return [...this.movers].map(([key, s]) => ({ key, on: s.on, u: s.u, offset: s.offset }));
  }

  private state(key: string, def: MoverDef): MoverState {
    let s = this.movers.get(key);
    if (s && s.def !== def) {
      // Edited: keep where it is along the trip, new path
      s.def = def;
      s.listed = -1;
      s.path = new MoverPath(def);
    }
    if (!s) {
      const path = new MoverPath(def);
      // `once` movers that are already on when first seen (saved flag, zone streaming in) start at the end
      const u = def.mode === 'once' && def.on && conditionMet(def.active, this.has) ? 1 : 0;
      const o = path.offsetAt((def.ease ? moverEase(u) : u) * path.length);
      s = { def, path, u, dir: 1, wait: 0, on: def.on, offset: [...o], delta: [0, 0, 0], listed: -1, moved: [] };
      this.movers.set(key, s);
    }
    return s;
  }

  private advance(s: MoverState, def: MoverDef, running: boolean, dt: number, occupied: boolean) {
    const trip = s.path.tripTime(def);
    if (!(trip > 0)) return;
    const step = dt / trip;
    if (def.mode === 'once') {
      s.u = running ? Math.min(1, s.u + step) : Math.max(0, s.u - step);
      return;
    }
    if (def.mode === 'occupied') {
      if (!running) return; // stops where it is while off
      const target = occupied ? 1 : 0;
      s.u = s.u < target ? Math.min(target, s.u + step) : Math.max(target, s.u - step);
      return;
    }
    if (!running) return; // stops where it is
    if (s.wait > 0) {
      s.wait = Math.max(0, s.wait - dt);
      return;
    }
    if (def.mode === 'loop') {
      s.u += step;
      if (s.u >= 1) {
        s.u = 0; // the end of a loop path is its start
        s.wait = def.wait;
      }
      return;
    }
    s.u += step * s.dir;
    if (s.u >= 1 || s.u <= 0) {
      s.u = Math.min(1, Math.max(0, s.u));
      s.dir = s.dir > 0 ? -1 : 1;
      s.wait = def.wait;
    }
  }

  /** Ride the ground, get pushed by what moves into you, keep a platform's speed when leaving it. */
  private movePlayer(player: Player, dt: number, teleported: boolean) {
    const p = player.position;
    // Left a moving platform last tick (jumped, walked off): carry its velocity
    const grounded = !teleported && player.state === 'ground' && player.groundShape >= 0;
    const groundKey = grounded ? this.world.entityOfShape(player.groundShape) : undefined;
    const under = groundKey ? this.targetOf.get(groundKey) : undefined;
    // Teleported since (respawn, travel, scripted run): not a jump off the platform
    const r = this.rideFrom;
    if (teleported || (this.ride && Math.hypot(p.x - r.x, p.y - r.y, p.z - r.z) > TELEPORT_STEP)) this.ride = null;
    if (this.ride && !under) {
      player.velocity.x += this.ride.x;
      player.velocity.y += Math.max(0, this.ride.y); // only upward: a jump off a sinking platform is still a full jump
      player.velocity.z += this.ride.z;
    }
    this.ride = null;
    let moved: string | undefined;
    if (under) {
      const d = this.movers.get(under)!.delta;
      p.x += d[0];
      p.y += d[1];
      p.z += d[2];
      this.ride = { x: d[0] / dt, y: d[1] / dt, z: d[2] / dt };
      this.rideFrom = { x: p.x, y: p.y, z: p.z };
      moved = under;
    }
    // Pushed: geometry of another mover now overlapping the player moves them by its step
    if (this.targetOf.size === 0) return;
    for (const shape of this.physics.overlap(p, player.capsule, this.mask)) {
      const key = this.world.entityOfShape(shape);
      const mover = key ? this.targetOf.get(key) : undefined;
      if (!mover || mover === moved) continue;
      const d = this.movers.get(mover)!.delta;
      if (d[0] === 0 && d[1] === 0 && d[2] === 0) continue;
      p.x += d[0];
      p.y += d[1];
      p.z += d[2];
      moved = mover;
    }
  }
}
