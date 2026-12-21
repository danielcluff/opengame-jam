// Hub objective chain + on-screen objective tracker.
//
// The tracker is present from the start of a game and follows the hub's progression flags:
//   briefing  talk to the companion (Ink VAR met_companion)
//   travel    make your way to Central Processing (until the player reaches the hub's main platform)
//   clear     clear out Central Processing: one sub-objective per gate area (Garbage Collection, Firewall,
//             Access Control), plus the optional rooftop objective (three rooftop walkers)
//   armory    arm yourself at the armory with the primary checkbox "Visit the armory" (gate areas secured;
//             terminals unlock via HUB_CLEAR_FLAG), plus an optional "Repair station" objective while injured
//   head      head to the Garbage Collection gateway with your new weapons
//   siege     defend Central Processing from the breach waves marching out of the Garbage Collection gate
//   garbage-collection  make your way through Garbage Collection to the center core (until its arena is done)
//   garbage-collection-laser  center core reached (or the weapon platform reached directly): activate the
//                             Disintegrator console on the giant weapon platform (until its arena is done)
//   secured   everything primary is done
//
// Progression is stored in the normal saved custom flags (Flags): each gate/rooftop enemy carries its own
// `clearFlag`, so every kill stays dead forever and partial progress is reflected in the tracker. Putting the
// tracker logic here (and the flags in hub/zone.json) keeps the HUD and the world conditions in step.

import * as THREE from 'three/webgpu';
import { eulerQuat, type World } from '@game/engine';
import type { Flags } from './flags';
import type { Player } from './pmove';
import { HUB_GC_BREACHED_FLAG } from './hub-junk';
import { HUB_CLEAR_FLAG } from './stations/catalog';
import { ARENA_BOWL_BROKEN_FLAG } from './arena-junk';
import { DECK_COLLAPSED_FLAG } from './deck-collapse';
import { DISINTEGRATOR_FIRED_FLAG } from './model-props';

export const HUB_ARRIVED_FLAG = 'hub-arrived';
export const HUB_ARMED_FLAG = 'hub-armed';
export const HUB_CENTRAL_FLAG = 'hub-central-arrived';
export const HUB_BREACH_FLAG = 'hub-central-wave-cleared';
/** Set once after arriving in the upper hub when the delayed first-gate direction has fired (saved). */
export const HUB_GUIDE_FLAG = 'hub-gate-guided';
/** Seconds after arriving in the upper hub before the companion points at the first gate (Garbage Collection). */
export const HUB_GUIDE_DELAY = 10;
/** Saved once the center core is reached or the giant weapon platform area is entered (laser objective). */
export const GC_LASER_OBJECTIVE_FLAG = 'gc-laser-objective';

const GC_ARENA_ZONE = 'garbage-collector-arena';
/** The huge center-core hitboxes over the arena plateau (`landing-checkpoint` / `landing-talk`). */
const GC_CENTER_CORE_IDS = ['landing-checkpoint', 'landing-talk'] as const;
/** Fallback center of the arena's Disintegrator fire console (the giant weapon platform). */
const WEAPON_PLATFORM_FALLBACK: [number, number, number] = [-4756.018, 146, 129.813];
/** Horizontal radius and feet-height band around the giant weapon platform that count as reaching it. */
const WEAPON_PLATFORM_RADIUS = 36;
const WEAPON_PLATFORM_Y: readonly [number, number] = [100, 190];

const gcBoxA = new THREE.Vector3();
const gcBoxB = new THREE.Vector3();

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

export interface GateObjectiveDef {
  id: string;
  label: string;
  flags: readonly string[];
}

/** Required gate-area objectives (three flyers + one ground-floor walker each). */
export const HUB_GATES: readonly GateObjectiveDef[] = [
  {
    id: 'gc',
    label: 'Garbage Collection gate',
    flags: ['hub-gc-drone-a', 'hub-gc-drone-b', 'hub-gc-drone-c', 'hub-gc-walker'],
  },
  {
    id: 'fw',
    label: 'Firewall gate',
    flags: ['hub-fw-drone-a', 'hub-fw-drone-b', 'hub-fw-drone-c', 'hub-fw-walker'],
  },
  {
    id: 'ac',
    label: 'Access Control gate',
    flags: ['hub-ac-drone-a', 'hub-ac-drone-b', 'hub-ac-drone-c', 'hub-ac-walker'],
  },
];

/** Optional rooftop objective: three rooftop walkers. */
export const HUB_ROOFTOPS = {
  id: 'rooftops',
  label: 'Clear the rooftops',
  flags: ['hub-roof-front', 'hub-roof-medbay', 'hub-roof-armory'] as readonly string[],
};

export type ObjectiveStage =
  | 'briefing'
  | 'travel'
  | 'clear'
  | 'armory'
  | 'head'
  | 'siege'
  | 'garbage-collection'
  | 'garbage-collection-laser'
  | 'secured';

/**
 * Objective ids a waypoint's `objective` field can name: stage ids and active sub-objective ids.
 * Optional rooftops stay active during the clear stage only, until all three rooftop walkers are dead.
 * The optional repair station objective stays active during the armory stage only, while the player is injured.
 */
export const OBJECTIVE_LABELS: Readonly<Record<string, string>> = {
  briefing: 'Talk to your companion',
  travel: 'Make your way to Central Processing',
  clear: 'Clear out Central Processing',
  gc: 'Garbage Collection gate',
  fw: 'Firewall gate',
  ac: 'Access Control gate',
  rooftops: 'Clear the rooftops',
  armory: 'Visit the armory',
  repair: 'Repair station',
  head: 'Head to Garbage Collection',
  siege: 'Defend Central Processing',
  breach: 'Repel the garbage collection breach',
  'garbage-collection': 'Clear out Garbage Collection',
  'garbage-collection-laser': 'Activate the Disintegrator',
  secured: 'Central Processing secured',
};

export function objectiveLabel(id: string): string | undefined {
  return OBJECTIVE_LABELS[id];
}

export interface ObjectiveItem {
  id: string;
  label: string;
  done: number;
  total: number;
  complete: boolean;
  optional: boolean;
  /** Optional override for the right-hand progress text (e.g. "Wave 1 / 2"). */
  progress?: string;
}

export interface ObjectiveState {
  stage: ObjectiveStage;
  primary: string;
  hint: string;
  /** Render the hint after `sub` (and before `optional`) instead of between the primary title and the list. */
  hintBelowSub?: boolean;
  sub: ObjectiveItem[];
  optional: ObjectiveItem | null;
  /** Objective ids active right now (stage id, incomplete sub-objective ids, optional): waypoint hints match these. */
  active: string[];
}

export type ObjectiveEvent =
  | { type: 'stage'; stage: ObjectiveStage; previous: ObjectiveStage }
  | { type: 'gates-cleared' }
  | { type: 'gate-cleared'; count: number; total: number }
  | { type: 'optional-cleared' }
  /** The optional repair station objective was active during the armory stage and is now resolved (healed). */
  | { type: 'repair-complete' }
  /** The set of active objective ids changed (stage advance, optional objective added or resolved). */
  | { type: 'objectives-changed'; active: readonly string[] }
  /** The armed player stepped into the Garbage Collection gate box while the debris pile still stands. */
  | { type: 'gc-gate-entered' }
  /** 10 s after arriving in the upper hub: point out Garbage Collection as the first gate. */
  | { type: 'hub-gate-guided' };

export interface ObjectiveCallbacks {
  /** Ink VAR `met_companion` (set once the opening conversation with the companion has run). */
  metCompanion: () => boolean;
  /** The armory terminal has been activated (free weapons granted). */
  armoryArmed: () => boolean;
  /** Is the player below standard health? Drives the optional repair station objective. */
  injured?: () => boolean;
  /** Current breach wave state, for the siege sub-objective progress text. */
  breach?: () => { wave: number; waves: number; phase: string } | null;
  onEvent?: (e: ObjectiveEvent) => void;
}

/** Horizontal distance to the Garbage Collection gateway trigger point (gate box / debris pile prompt). */
const GC_BREACH_RADIUS = 12;
const FALLBACK_GC_GATE: [number, number, number] = [500, 2, 17];

const css = `
#objective-tracker { position: fixed; top: 18px; right: 22px; width: min(330px, 36vw); pointer-events: none;
  z-index: 6; font: 600 12px/1.35 ui-monospace, Menlo, monospace; color: #d9f6ff; }
#objective-tracker .obj-panel { padding: 10px 14px 12px 16px; text-align: left;
  background: linear-gradient(270deg, rgba(4, 10, 18, 0.86) 0%, rgba(4, 10, 18, 0.62) 68%, rgba(4, 10, 18, 0.28) 100%);
  border-right: 2px solid #62f7ff; box-shadow: 8px 0 22px -14px rgba(0, 240, 255, 0.55); }
#objective-tracker .obj-kicker { font-size: 10px; letter-spacing: 0.28em; color: #6fe8ff; opacity: 0.85; text-shadow: 0 0 8px rgba(90, 240, 255, 0.65); }
#objective-tracker .obj-primary { margin-top: 4px; font-size: 14px; letter-spacing: 0.08em; color: #f2fcff; text-shadow: 0 0 10px rgba(80, 235, 255, 0.55); }
#objective-tracker .obj-hint { margin-top: 3px; font-size: 11px; font-weight: 500; color: #8fb7c7; letter-spacing: 0.03em; }
#objective-tracker .obj-list .obj-hint { margin: 1px 0 3px 20px; }
#objective-tracker .obj-hint:empty { display: none; }
#objective-tracker .obj-list { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
#objective-tracker .obj-row { display: flex; align-items: baseline; gap: 7px; font-size: 11.5px; letter-spacing: 0.03em; color: #b8e2ee; }
#objective-tracker .obj-mark { flex: 0 0 auto; width: 13px; height: 13px; border: 1px solid rgba(100, 245, 255, 0.55); border-radius: 2px;
  display: inline-grid; place-items: center; font-size: 10px; line-height: 1; color: #62f7ff; transform: translateY(1px); }
#objective-tracker .obj-row.done { color: #65828e; text-decoration: line-through; text-decoration-color: rgba(101, 130, 142, 0.55); }
#objective-tracker .obj-row.done .obj-mark { border-color: rgba(98, 247, 255, 0.3); background: rgba(98, 247, 255, 0.12); text-decoration: none; }
#objective-tracker .obj-label { flex: 1 1 auto; }
#objective-tracker .obj-progress { flex: 0 0 auto; font-size: 10.5px; letter-spacing: 0.1em; color: #8fe8f5; }
#objective-tracker .obj-row.optional { color: #ffd39a; }
#objective-tracker .obj-row.optional .obj-mark { border-color: rgba(255, 180, 90, 0.6); color: #ffb45c; }
#objective-tracker .obj-row.optional .obj-progress { color: #ffc37a; }
#objective-tracker .obj-opt { margin-left: 4px; padding: 0 4px; font-size: 8.5px; letter-spacing: 0.18em; color: #ffcf8a;
  border: 1px solid rgba(255, 180, 90, 0.45); vertical-align: middle; }
#objective-tracker .obj-list.changed { animation: obj-in 0.28s ease-out; }
@keyframes obj-in { 0% { opacity: 0.35; transform: translateX(4px); } 100% { opacity: 1; transform: none; } }
body.in-menu #objective-tracker, body.talking #objective-tracker, body.station-open #objective-tracker,
body.editing #objective-tracker, body.hud-off #objective-tracker { display: none !important; }
`;

export class ObjectiveTracker {
  private root!: HTMLDivElement;
  private primaryEl!: HTMLDivElement;
  private hintEl!: HTMLDivElement;
  private listEl!: HTMLDivElement;
  private sig = '';
  private lastStage: ObjectiveStage | null = null;
  private lastOptionalDone: boolean | null = null;
  private lastGatesDone: number | null = null;
  private lastRepairPending: boolean | null = null;
  private lastActiveSig: string | null = null;
  private inGcGate = false;
  /** Delayed first-gate hint after arriving in the upper hub. */
  private guideTimer = 0;
  private guideStarted = false;
  private guidePending = false;

  constructor(
    private world: World,
    private player: Pick<Player, 'position' | 'prevPosition' | 'capsule' | 'groundShape'>,
    private flags: Flags,
    private cb: ObjectiveCallbacks,
  ) {
    this.buildDom();
    this.render(this.buildState());
  }

  reset() {
    this.sig = '';
    this.lastStage = null;
    this.lastOptionalDone = null;
    this.lastGatesDone = null;
    this.lastRepairPending = null;
    this.lastActiveSig = null;
    this.inGcGate = false;
    this.guideTimer = 0;
    this.guideStarted = false;
    this.guidePending = false;
    this.render(this.buildState());
  }

  /** Fixed tick: progress hub arrival/arming/central triggers, emit change events, update the tracker. */
  tick(dt = 1 / 120) {
    const met = !!this.cb.metCompanion();
    const inHub = this.world.current?.id === 'hub';
    const p = this.player.position;

    // Arriving on the hub's main platform (the portal in the middle arrives at y≈2, the lower ramp is y≈-100).
    if (met && !this.flags.has(HUB_ARRIVED_FLAG) && inHub && p.y > -2 && this.lastStage && this.lastStage !== 'briefing') {
      this.flags.set(HUB_ARRIVED_FLAG, true);
    }

    // After arriving in the upper hub, run a 10 s timer before the companion points out the first gate to clear:
    // Garbage Collection (the ramp lands the player facing it). One shot, saved once it has fired. If the player
    // has already cleared any gate area (they are free to pick one), the direction isn't needed.
    const anyGateDone = HUB_GATES.some((g) => g.flags.every((f) => this.flags.has(f)));
    this.guidePending = this.flags.has(HUB_ARRIVED_FLAG) && !this.flags.has(HUB_GUIDE_FLAG) && !this.flags.has(HUB_CLEAR_FLAG) && !anyGateDone;
    if (!this.guidePending) {
      this.guideStarted = false;
      this.guideTimer = 0;
    } else {
      const up = inHub && p.y > -2;
      if (!this.guideStarted) {
        if (up) {
          this.guideStarted = true;
          this.guideTimer = HUB_GUIDE_DELAY;
        }
      } else if (up) {
        this.guideTimer -= dt;
        if (this.guideTimer <= 0) {
          this.guideTimer = 0;
          this.guideStarted = false;
          this.guidePending = false;
          this.flags.set(HUB_GUIDE_FLAG, true);
          this.cb.onEvent?.({ type: 'hub-gate-guided' });
        }
      }
    }

    // One of the three required gate areas wiped out. Emit once per newly completed area (the first tick after a
    // reset/load only records the baseline, so loading a mid-progress save doesn't replay earlier callouts).
    const gatesDoneCount = HUB_GATES.filter((g) => g.flags.every((f) => this.flags.has(f))).length;
    if (this.lastGatesDone !== null && gatesDoneCount > this.lastGatesDone) {
      for (let n = this.lastGatesDone + 1; n <= gatesDoneCount; n++) {
        this.cb.onEvent?.({ type: 'gate-cleared', count: n, total: HUB_GATES.length });
      }
    }
    this.lastGatesDone = gatesDoneCount;

    // All three gate areas wiped out -> primary cleared: unlock terminals (HUB_CLEAR_FLAG) and grant the reward.
    const gatesDone = gatesDoneCount === HUB_GATES.length;
    if (this.flags.has(HUB_ARRIVED_FLAG) && gatesDone && !this.flags.has(HUB_CLEAR_FLAG)) {
      this.flags.set(HUB_CLEAR_FLAG, true);
      this.cb.onEvent?.({ type: 'gates-cleared' });
    }

    // Armory terminal activated -> weapons acquired.
    if (this.flags.has(HUB_CLEAR_FLAG) && !this.flags.has(HUB_ARMED_FLAG) && this.cb.armoryArmed()) {
      this.flags.set(HUB_ARMED_FLAG, true);
    }

    // Garbage Collection: passing the center-core plateau hitboxes (landing-checkpoint / landing-talk) advances
    // the objective to firing the Disintegrator. Surfing/flying straight to the giant weapon platform (any arena
    // deck pad, or the weapon deck area) advances the same saved flag. Once set, the plateau hitboxes are hidden
    // by their `when` conditions so the Disintegrator launch back through them can never re-fire them.
    const gcDone = this.flags.has('garbage-collector-arena:done');
    if (!gcDone && !this.flags.has(GC_LASER_OBJECTIVE_FLAG) && (this.gcLaserPast() || this.gcLaserObjectiveReached())) {
      this.flags.set(GC_LASER_OBJECTIVE_FLAG, true);
    }

    // Reaching the Garbage Collection gateway after arming marks `hub-central-arrived` and prompts the player to
    // blow the debris pile open with the rocket launcher. The pile itself only blows up when a rocket hits it.
    const armed = this.flags.has(HUB_ARMED_FLAG) || this.cb.armoryArmed();
    const breached = this.flags.has(HUB_GC_BREACHED_FLAG);
    const gate = this.garbageGatePos();
    const gx = p.x - gate[0];
    const gz = p.z - gate[2];
    const atGcGate = inHub && p.y > -2 && gx * gx + gz * gz <= GC_BREACH_RADIUS * GC_BREACH_RADIUS;
    if (armed && !breached && atGcGate) {
      if (!this.flags.has(HUB_CENTRAL_FLAG)) this.flags.set(HUB_CENTRAL_FLAG, true);
      if (!this.inGcGate) this.cb.onEvent?.({ type: 'gc-gate-entered' });
    }
    this.inGcGate = atGcGate;

    const state = this.buildState();
    const roofsDone = HUB_ROOFTOPS.flags.every((f) => this.flags.has(f));
    const optionalRelevant = state.stage === 'clear' || this.lastStage === 'clear';
    if (optionalRelevant && this.lastOptionalDone === false && roofsDone) this.cb.onEvent?.({ type: 'optional-cleared' });
    this.lastOptionalDone = state.stage === 'clear' ? roofsDone : null;

    // Optional repair objective resolved during the armory stage (the player healed at the station or a pickup).
    const repairPending = state.optional?.id === 'repair';
    if (this.lastRepairPending === true && !repairPending && state.stage === 'armory') {
      this.cb.onEvent?.({ type: 'repair-complete' });
    }
    this.lastRepairPending = state.stage === 'armory' ? repairPending : null;

    if (this.lastStage && state.stage !== this.lastStage) {
      this.cb.onEvent?.({ type: 'stage', stage: state.stage, previous: this.lastStage });
    }
    this.lastStage = state.stage;
    // Active objective ids drive the automatic waypoint refresh: emit once whenever that set changes
    // (stage advance, optional repair objective appearing or resolving), not on progress-counter ticks.
    const activeSig = state.active.join('|');
    if (this.lastActiveSig !== null && activeSig !== this.lastActiveSig) {
      this.cb.onEvent?.({ type: 'objectives-changed', active: [...state.active] });
    }
    this.lastActiveSig = activeSig;
    this.render(state);
  }

  /** Is this objective id active right now? (waypoint hints: `objective` field) */
  isObjectiveActive(id: string): boolean {
    return !id || this.buildState().active.includes(id);
  }

  /** Active objective ids right now. */
  activeObjectiveIds(): string[] {
    return this.buildState().active;
  }

  /** Current tracker content + underlying flags (for tests / MCP). */
  state(): ObjectiveState & { flags: Record<string, boolean>; hubGuide: { pending: boolean; started: boolean; remaining: number } } {
    const flags: Record<string, boolean> = {};
    for (const g of HUB_GATES) for (const f of g.flags) flags[f] = this.flags.has(f);
    for (const f of HUB_ROOFTOPS.flags) flags[f] = this.flags.has(f);
    for (const f of [HUB_ARRIVED_FLAG, HUB_CLEAR_FLAG, HUB_ARMED_FLAG, HUB_CENTRAL_FLAG, HUB_GC_BREACHED_FLAG, HUB_BREACH_FLAG, HUB_GUIDE_FLAG, GC_LASER_OBJECTIVE_FLAG]) flags[f] = this.flags.has(f);
    return {
      ...this.buildState(),
      flags,
      hubGuide: { pending: this.guidePending, started: this.guideStarted, remaining: +Math.max(0, this.guideTimer).toFixed(2) },
    };
  }

  private garbageGatePos(): [number, number, number] {
    const inst = this.world.get('hub/wp-gc');
    if (inst?.def.type === 'waypoint') return inst.def.position;
    return FALLBACK_GC_GATE;
  }

  /** The Disintegrator has already been fired / the arena fight has started (old saves skip the laser step). */
  private gcLaserPast(): boolean {
    return (
      this.flags.has(DISINTEGRATOR_FIRED_FLAG) ||
      this.flags.has(ARENA_BOWL_BROKEN_FLAG) ||
      this.flags.has(DECK_COLLAPSED_FLAG) ||
      this.flags.has('collector-fight')
    );
  }

  /** The center-core hitbox has been passed or the giant weapon platform has been reached. */
  private gcLaserObjectiveReached(): boolean {
    return this.insideCenterCoreHitbox() || this.onWeaponPlatform();
  }

  /** Same box test as the dialogue triggers / checkpoints (swept across the tick so fast flight can't tunnel). */
  private insideCenterCoreHitbox(): boolean {
    const p = this.player.position;
    const prev = this.player.prevPosition ?? p;
    const c = this.player.capsule;
    const lift = (c.c1.y + c.c2.y) / 2;
    const r = c.radius;
    for (const id of GC_CENTER_CORE_IDS) {
      const inst = this.world.get(`${GC_ARENA_ZONE}/${id}`);
      if (!inst) continue;
      const def = inst.def;
      if (def.type !== 'checkpoint' && def.type !== 'dialogueTrigger') continue;
      const qInv = eulerQuat(def.rotation).invert();
      gcBoxA.set(prev.x - def.position[0], prev.y + lift - def.position[1], prev.z - def.position[2]).applyQuaternion(qInv);
      gcBoxB.set(p.x - def.position[0], p.y + lift - def.position[1], p.z - def.position[2]).applyQuaternion(qInv);
      const [w, h, l] = def.size;
      if (segmentHitsBox(gcBoxA, gcBoxB, w / 2 + r, h / 2 + 0.9, l / 2 + r)) return true;
    }
    return false;
  }

  /**
   * Reached the giant weapon platform area: standing on any arena floating deck pad (deck-pad-*) — what a
   * surf/fly landing from the arena ramps produces — or inside the weapon-deck volume around its fire console.
   * The center plateau's walk-on floor belongs to the arena junk, not a deck pad, so ordinary landings on the
   * plateau only advance through the center-core hitboxes (and keep their checkpoint + bark side effects).
   */
  private onWeaponPlatform(): boolean {
    if (this.player.groundShape >= 0) {
      const key = this.world.entityOfShape(this.player.groundShape);
      if (key?.startsWith(`${GC_ARENA_ZONE}/`)) {
        const group = this.world.get(key)?.def.group;
        if (group?.startsWith('deck-pad-')) return true;
      }
    }
    if (!this.world.zones.has(GC_ARENA_ZONE)) return false;
    const p = this.player.position;
    const sw = this.world.get(`${GC_ARENA_ZONE}/disintegrator-fire-switch`);
    const c = sw?.def.position ?? WEAPON_PLATFORM_FALLBACK;
    const dx = p.x - c[0];
    const dz = p.z - c[2];
    const [minY, maxY] = WEAPON_PLATFORM_Y;
    return dx * dx + dz * dz <= WEAPON_PLATFORM_RADIUS * WEAPON_PLATFORM_RADIUS && p.y >= minY && p.y <= maxY;
  }

  private item(id: string, label: string, flags: readonly string[], optional = false, progress?: string): ObjectiveItem {
    const done = flags.reduce((n, f) => n + (this.flags.has(f) ? 1 : 0), 0);
    return { id, label, done, total: flags.length, complete: done === flags.length, optional, progress };
  }

  private buildState(): ObjectiveState {
    const met = !!this.cb.metCompanion();
    const arrived = this.flags.has(HUB_ARRIVED_FLAG);
    const gates = HUB_GATES.map((g) => this.item(g.id, g.label, g.flags));
    const gatesDone = gates.every((g) => g.complete);
    const armed = this.flags.has(HUB_ARMED_FLAG) || this.cb.armoryArmed();
    const central = this.flags.has(HUB_CENTRAL_FLAG);
    const breached = this.flags.has(HUB_GC_BREACHED_FLAG);
    const breachDone = this.flags.has(HUB_BREACH_FLAG);
    const roofs = this.item(HUB_ROOFTOPS.id, HUB_ROOFTOPS.label, HUB_ROOFTOPS.flags, true);
    const optional = roofs.complete ? null : roofs;
    const injured = !!this.cb.injured?.();
    const repair: ObjectiveItem | null = injured
      ? { id: 'repair', label: 'Repair station', done: 0, total: 1, complete: false, optional: true }
      : null;

    let stage: ObjectiveStage;
    let primary: string;
    let hint = '';
    let hintBelowSub = false;
    let sub: ObjectiveItem[] = [];
    if (!met) {
      stage = 'briefing';
      primary = 'Talk to your companion';
      hint = 'Listen to your guide.';
    } else if (!arrived) {
      stage = 'travel';
      primary = 'Make your way to Central Processing';
    } else if (!gatesDone) {
      stage = 'clear';
      primary = 'Clear out Central Processing';
      sub = gates;
    } else if (!armed) {
      stage = 'armory';
      primary = 'Arm yourself at the armory';
      sub = [{ id: 'armory', label: 'Visit the armory', done: 0, total: 1, complete: false, optional: false }];
      hint = repair ? "You're injured. Visit the repair station to heal up." : '';
      hintBelowSub = true;
    } else if (!breached) {
      stage = 'head';
      primary = central ? 'Open the Garbage Collection gate' : 'Head to Garbage Collection';
      hint = central
        ? 'Press 4 to switch to Packet Burst, then blow open the debris pile.'
        : 'Take your new weapons to the Garbage Collection gate.';
    } else if (!breachDone) {
      stage = 'siege';
      primary = 'Defend Central Processing';
      hint = 'Waves are pouring out of the Garbage Collection gate.';
      const b = this.cb.breach?.();
      const progress = b && (b.phase === 'wave' || b.phase === 'between') ? `Wave ${Math.max(1, b.wave)} / ${b.waves}` : 'Incoming';
      sub = [{ id: 'breach', label: 'Repel the garbage collection breach', done: 0, total: 1, complete: false, optional: false, progress }];
    } else if (!this.flags.has('garbage-collector-arena:done')) {
      if (this.gcLaserPast()) {
        stage = 'garbage-collection-laser';
        primary = 'Clear out Garbage Collection';
        hint = 'Take a blue pad into the basin and clear out the garbage.';
      } else if (this.flags.has(GC_LASER_OBJECTIVE_FLAG)) {
        stage = 'garbage-collection-laser';
        primary = 'Activate the Disintegrator';
        hint = 'Reach the giant weapon platform and interact with its console.';
      } else {
        stage = 'garbage-collection';
        primary = 'Clear out Garbage Collection';
        hint = 'Find a way to the center core.';
      }
    } else {
      stage = 'secured';
      primary = 'Central Processing secured';
      hint = 'All primary objectives complete.';
    }
    // Optional objectives belong to their stage only: rooftops to clear, repair station to armory while injured.
    const showOptional =
      stage === 'clear' ? optional : stage === 'armory' ? repair : null;
    // Active ids for waypoint hints: the current stage, incomplete sub-objectives and the stage's optional objective.
    let active: string[];
    if (stage === 'clear') active = ['clear', ...gates.filter((g) => !g.complete).map((g) => g.id)];
    else if (stage === 'armory') active = ['armory'];
    else if (stage === 'siege') active = ['siege', 'breach'];
    else if (stage === 'secured') active = [];
    else active = [stage];
    if (showOptional) active.push(showOptional.id);
    return { stage, primary, hint, hintBelowSub, sub, optional: showOptional, active };
  }

  private buildDom() {
    if (!document.getElementById('objective-tracker-style')) {
      const style = document.createElement('style');
      style.id = 'objective-tracker-style';
      style.textContent = css;
      document.head.append(style);
    }
    this.root = document.createElement('div');
    this.root.id = 'objective-tracker';
    this.root.innerHTML = `<div class="obj-panel"><div class="obj-kicker">OBJECTIVE</div><div class="obj-primary"></div><div class="obj-hint"></div><div class="obj-list"></div></div>`;
    document.body.append(this.root);
    this.primaryEl = this.root.querySelector('.obj-primary') as HTMLDivElement;
    this.hintEl = this.root.querySelector('.obj-hint') as HTMLDivElement;
    this.listEl = this.root.querySelector('.obj-list') as HTMLDivElement;
  }

  private render(state: ObjectiveState) {
    const sig = JSON.stringify(state);
    if (sig === this.sig) return;
    this.sig = sig;
    this.primaryEl.textContent = state.primary;
    this.hintEl.textContent = state.hint;
    const rows = [...state.sub, ...(state.optional ? [state.optional] : [])];
    const changed = this.listEl.childElementCount > 0;
    const hintInList = Boolean(state.hintBelowSub && state.hint);
    if (!hintInList) this.listEl.parentElement?.insertBefore(this.hintEl, this.listEl);
    this.listEl.replaceChildren();
    const appendRow = (item: ObjectiveItem) => {
      const row = document.createElement('div');
      row.className = `obj-row${item.complete ? ' done' : ''}${item.optional ? ' optional' : ''}`;
      const mark = document.createElement('span');
      mark.className = 'obj-mark';
      mark.textContent = item.complete ? '✓' : '';
      const label = document.createElement('span');
      label.className = 'obj-label';
      label.textContent = item.label;
      if (item.optional) {
        const tag = document.createElement('span');
        tag.className = 'obj-opt';
        tag.textContent = 'OPTIONAL';
        label.append(tag);
      }
      const progress = document.createElement('span');
      progress.className = 'obj-progress';
      progress.textContent = item.progress ?? `${item.done} / ${item.total}`;
      row.append(mark, label, progress);
      this.listEl.append(row);
    };
    for (const item of state.sub) appendRow(item);
    if (hintInList) this.listEl.append(this.hintEl);
    if (state.optional) appendRow(state.optional);
    if (changed && rows.length) {
      this.listEl.classList.remove('changed');
      void this.listEl.offsetWidth;
      this.listEl.classList.add('changed');
    }
  }
}
