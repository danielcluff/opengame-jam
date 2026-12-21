// Dialogue triggers (zone entities) and game-event barks.

import * as THREE from 'three/webgpu';
import { eulerQuat, type Entity, type ZoneSet } from '@game/engine';
import type { BossSystem } from '../bosses/bosses';
import type { Combat } from '../combat/combat';
import type { Player } from '../pmove';
import type { Dialogue } from './dialogue';

const tmp = new THREE.Vector3();
const tmpPrev = new THREE.Vector3();

/** Does the segment a→b intersect an axis-aligned box of half extents hx/hy/hz centered at the origin? */
function segmentHitsBox(a: THREE.Vector3, b: THREE.Vector3, hx: number, hy: number, hz: number) {
  let t0 = 0;
  let t1 = 1;
  for (const [start, delta, half] of [
    [a.x, b.x - a.x, hx],
    [a.y, b.y - a.y, hy],
    [a.z, b.z - a.z, hz],
  ]) {
    if (Math.abs(delta) < 1e-9) {
      if (Math.abs(start) > half) return false;
      continue;
    }
    let lo = (-half - start) / delta;
    let hi = (half - start) / delta;
    if (lo > hi) [lo, hi] = [hi, lo];
    t0 = Math.max(t0, lo);
    t1 = Math.min(t1, hi);
    if (t0 > t1) return false;
  }
  return true;
}

/** After a room hint first plays, a death replays its line about one in three times (otherwise the respawn bark). */
const HINT_REPLAY_CHANCE = 1 / 3;

/** Fires `dialogueTrigger` entities when the player walks into them. */
export class DialogueTriggers {
  private inside = new Set<string>();
  /** Triggers that fired (once-only ones don't fire again this session). */
  readonly fired = new Set<string>();
  private warned = new Set<string>();
  /** Triggers with a requirement fire only once it's met (progress). */
  canFire?: (def: Extract<Entity, { type: 'dialogueTrigger' }>) => boolean;
  /** Room hints (bark triggers whose knot starts with `hint_`): the one the player is trying, last entered. */
  private roomHint: { key: string; knot: string } | null = null;

  constructor(
    private world: ZoneSet,
    private player: Player,
    private dialogue: Dialogue,
  ) {}

  tick() {
    const p = this.player.position;
    const prev = this.player.prevPosition;
    const c = this.player.capsule;
    const lift = (c.c1.y + c.c2.y) / 2;
    const now = new Set<string>();
    for (const { key, def } of this.world.entitiesOf('dialogueTrigger')) {
      // A conversation started this tick pauses the simulation: other triggers in the same box (e.g. the
      // holster prompt at the hub arrival cutscene) wait and fire after it ends.
      if (this.dialogue.active) break;
      if (def.type !== 'dialogueTrigger') continue;
      const hint = def.mode === 'bark' && def.knot.startsWith('hint_');
      // Capsule center in trigger space, swept from the previous tick's position to this one so a fast
      // flight (portals, surf/jump launches) can't tunnel through a small arrival trigger between ticks.
      const qInv = eulerQuat(def.rotation).invert();
      tmpPrev.set(prev.x - def.position[0], prev.y + lift - def.position[1], prev.z - def.position[2]).applyQuaternion(qInv);
      tmp.set(p.x - def.position[0], p.y + lift - def.position[1], p.z - def.position[2]).applyQuaternion(qInv);
      const [w, h, l] = def.size;
      const r = c.radius;
      if (!segmentHitsBox(tmpPrev, tmp, w / 2 + r, h / 2 + 0.9, l / 2 + r)) continue;
      now.add(key);
      if (this.inside.has(key)) continue;
      // Room hints fire once per playthrough on entry; repeated lines come only from death replays (replayHint).
      if ((def.once || hint) && this.fired.has(key)) continue;
      if (this.canFire && !this.canFire(def)) continue;
      if (!this.dialogue.has(def.knot)) {
        if (!this.warned.has(key)) console.warn(`[dialogue] trigger ${key}: no knot "${def.knot}" in the story`);
        this.warned.add(key);
        continue;
      }
      // Room hints (knot starts with hint_) are tracked for death replays; only the short gap between barks applies.
      if (hint) this.dialogue.clearBarkCooldown(key);
      // A bark knot with no line (e.g. one that only calls prompt()) still counts once it ran. A forced trigger
      // also re-shows its tutorial prompt even if the player finished it before (place-taught controls).
      const ok = def.mode === 'bark' ? this.dialogue.barkKnot(def.knot, key, def.force, def.force) !== null || this.dialogue.barkRan : this.dialogue.start(def.knot);
      if (ok) {
        this.fired.add(key);
        if (hint) this.roomHint = def.replayOnDeath === false ? null : { key, knot: def.knot };
      } else {
        now.delete(key); // couldn't play now (conversation running, bark cooldown / gap): try again while inside
      }
    }
    this.inside = now;
  }

  /**
   * Repeat the companion's hint for the room being tried (the last replayable room hint that fired), if any:
   * forced so it plays over a recent bark cooldown, and its control prompt is re-shown. After the hint first plays,
   * only about one in three deaths replays it so a bad run doesn't hear the same line every respawn. Returns false
   * if the hint wasn't replayed (no hint room, a one-time hint, or skipped this death: the caller falls back to the
   * respawn bark).
   */
  replayHint(): boolean {
    const h = this.roomHint;
    if (!h) return false;
    if (Math.random() >= HINT_REPLAY_CHANCE) return false;
    this.dialogue.barkKnot(h.knot, h.key, true, true);
    return true;
  }

  /** The player entered another zone: forget the room hint so a death elsewhere gets the generic respawn bark. */
  clearRoomHint() {
    this.roomHint = null;
  }

  /** Forget which triggers fired (dev / tools). */
  reset() {
    this.fired.clear();
    this.inside.clear();
    this.roomHint = null;
  }
}

/** Chance a later surf session gets one companion line (the first ever session always gets one). */
const SURF_LINE_CHANCE = 0.25;
/** Platforming/jump lines need a fast launch: horizontal speed above this (m/s), or a jump pad. */
const PLATFORM_LINE_MIN_SPEED = 20;
/** Enemy-aggro callouts play at most this often (s); waves alerting in quick succession share one line. */
const AGGRO_BARK_COOLDOWN = 10;
/** Minimum gap (s) since the last bark before a queued boss callout plays (never cuts off the wake line). */
const BOSS_CALLOUT_GAP = 4;
/** Priority window (s) a boss callout holds so kill/aggro/low-health barks don't talk over the mechanic cue. */
const BOSS_CALLOUT_LOCK = 4;

/**
 * Game events → barks (`bark_<event>` knots): kill, low_health, aggro, surf, jump, boss_wake, respawn and
 * enter_<zone> (zone id with - as _). The Dialogue applies cooldowns; missing knots are skipped.
 */
export class BarkEvents {
  private kills = 0;
  private lowHealth = false;
  private surfing = false;
  private surfSessions = 0;
  private bossPhases = new Map<string, string>();
  /** One-time boss mechanic callouts waiting for the subtitle/voice to be free. */
  private callouts: string[] = [];

  constructor(
    private dialogue: Dialogue,
    private player: Player,
    private combat: Combat,
    private bosses: BossSystem,
  ) {}

  tick() {
    const d = this.dialogue;
    if (this.combat.stats.kills > this.kills) d.bark('kill');
    this.kills = this.combat.stats.kills;
    const low = this.combat.health.hp > 0 && this.combat.health.hp < 30;
    if (low && !this.lowHealth) d.bark('low_health');
    this.lowHealth = low;
    // Surf lines belong to real ramp-surf sessions only (`surfEffect`, not a steep wall/box edge that merely
    // started surf air control). One roll per session: guaranteed the first session, then 25%; never re-triggered
    // while the player stays in surf state across several ramps.
    const surf = this.player.surfEffect;
    if (surf && !this.surfing) {
      this.surfSessions++;
      if (this.surfSessions === 1 || Math.random() < SURF_LINE_CHANCE) d.bark('surf');
    }
    this.surfing = surf;
    for (const b of this.bosses.bosses.values()) {
      const was = this.bossPhases.get(b.id);
      if (was === 'dormant' && b.phase !== 'dormant') {
        if (b.def.boss === 'emberclawLeviathan') d.priorityBark('bark_emberclaw_wake', 5);
        else d.bark(b.def.boss === 'garbageCollector' ? 'boss_wake' : 'creature_wake');
      }
      this.bossPhases.set(b.id, b.phase);
    }
    this.playCallouts();
  }

  /** Queue a one-time boss callout knot (e.g. the Emberclaw shell/beam/eye mechanics). */
  callout(knot: string) {
    if (!this.dialogue.has(knot) || this.callouts.includes(knot)) return;
    this.callouts.push(knot);
  }

  /** Play the next queued boss callout as a priority bark once the current line/priority lock clears. */
  private playCallouts() {
    if (!this.callouts.length || this.dialogue.active) return;
    if (!this.dialogue.canPriorityBarkNow(BOSS_CALLOUT_GAP)) return;
    this.dialogue.priorityBark(this.callouts.shift()!, BOSS_CALLOUT_LOCK);
  }

  /** Fresh session/zone/fight: clear pending callouts and tracked boss phases (the wake bark can play again). */
  reset() {
    this.callouts = [];
    this.bossPhases.clear();
    this.kills = this.combat.stats.kills;
    this.lowHealth = false;
    this.surfing = false;
    this.surfSessions = 0;
  }

  /** One or more hostile enemies just noticed the player (unaware → alerted). */
  aggroed() {
    this.dialogue.bark('aggro', false, AGGRO_BARK_COOLDOWN);
  }

  /** The player jumped this tick at `speed` horizontal m/s: comment only on fast platforming launches, not hops. */
  jumped(speed: number) {
    if (speed > PLATFORM_LINE_MIN_SPEED) this.dialogue.bark('jump');
  }

  /** A jump pad launched the player: always counts as platforming, whatever the speed. */
  jumpPad() {
    this.dialogue.bark('jump');
  }

  /** The player respawned after dying. */
  respawned() {
    this.dialogue.bark('respawn');
  }

  /** The player entered a zone. */
  enteredZone(id: string) {
    this.dialogue.bark(`enter_${id.replace(/-/g, '_')}`);
  }
}
