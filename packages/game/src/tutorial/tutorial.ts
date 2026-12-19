// Tutorial control prompts: a keycap + short label on screen ("[Space] Jump") that goes away once the player
// does it (or after a timeout), then the next one appears. Never blocks play.
//
// - At game start the `START` sequence plays, up to `tutorialTuning.maxVisible` prompts at a time.
// - Anything can teach a mechanic when it first comes up: `tutorial.show(id)` (code), `~ prompt("id")` (Ink,
//   so a `dialogueTrigger` with mode bark on a knot that calls it teaches it in a place), MCP `tutorial_show`.
//   `show()` also takes a whole `PromptDef` for one-off prompts.
// - Finished prompts (done or timed out) are saved with the progress (`ogj-save-v1`, `tutorial`), so they
//   don't come back. Prompts already finished are skipped unless forced.
// - Runs in the fixed tick, so it pauses with the game (conversations, editor, zone loads).

import type { Combat } from '../combat/combat';
import { activeKeybinds, bindingLabel, type KeybindAction } from '../keybinds';
import type { Input, Player } from '../pmove';
import { keycapCss, keycaps } from './keycap';

/** What a prompt's checks see each tick. */
export interface TutorialFrame {
  dt: number;
  input: Input;
  player: Player;
  combat: Combat;
  /** Radians the camera turned this tick. */
  turned: number;
  /** Discrete actions reported with `did()` since the last tick (e.g. "throw", "respawn"). */
  events: ReadonlySet<string>;
  /** Changed since the last tick. */
  weaponChanged: boolean;
  stowChanged: boolean;
  shot: boolean;
  pointerLocked: boolean;
}

export interface PromptDef {
  id: string;
  /**
   * Key spec for the keycaps: see keycap.ts ("WASD", "Space", "1-8 / Wheel", "LMB", "%action" for the
   * player's current binding). A function is re-read when prompts are built and on keybind changes.
   */
  keys: string | (() => string);
  label: string;
  /** Smaller second line; a function is re-read while the prompt shows. */
  hint?: string | ((f: TutorialFrame) => string | null);
  /** The player did it. `acc` is per-prompt scratch (accumulate distance, time held, ...). */
  done: (f: TutorialFrame, p: { acc: number }) => boolean;
  /** Can it show yet? (e.g. weapon switching once you own two weapons). Waiting prompts don't time out. */
  ready?: (f: TutorialFrame) => boolean;
  /** Seconds before it goes away by itself. */
  timeout?: number;
  /** Stand-out centered callout style for a prompt that must be noticed (e.g. `nav` after the first gate). */
  prominent?: boolean;
}

export const tutorialTuning = {
  /** Seconds after the game starts before the first prompt. */
  startDelay: 1.2,
  maxVisible: 2,
  /** A prompt stays at least this long, even if it's done at once (so it can be read). */
  minShow: 1.2,
  /** Default timeout (s). */
  timeout: 22,
  /** Gap before the next prompt fills a freed slot (s). */
  gap: 0.5,
};

// Prompts show the player's live bindings (`%action` tokens in keycap specs): customising a binding in
// Options → Keybinds updates them immediately (Tutorial.refreshKeys()).
const WEAPON_SLOT_ACTIONS = ['slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6'] as const;
const moveKeys = () => {
  const b = activeKeybinds();
  return b.forward === 'KeyW' && b.left === 'KeyA' && b.back === 'KeyS' && b.right === 'KeyD'
    ? 'WASD'
    : '%forward %left %back %right';
};
const weaponsKeys = () => {
  const b = activeKeybinds();
  const slotsDefault = WEAPON_SLOT_ACTIONS.every((id, i) => b[id] === `Digit${i + 1}`);
  const slots = slotsDefault ? '1-6' : WEAPON_SLOT_ACTIONS.map((id) => `%${id}`).join(' ');
  const cycle = b.weaponNext === 'WheelDown' && b.weaponPrev === 'WheelUp' ? 'Wheel' : '%weaponNext / %weaponPrev';
  return `${slots} / ${cycle}`;
};

/** Prompt definitions; controls use `%action` tokens so they follow Options → Keybinds. */
export const PROMPTS: Record<string, PromptDef> = {
  look: {
    id: 'look',
    keys: 'Mouse',
    label: 'Look around',
    hint: (f) => (f.pointerLocked ? null : 'click the game to capture the mouse'),
    done: (f, p) => (p.acc += f.turned) > 1.2,
  },
  move: {
    id: 'move',
    keys: moveKeys,
    label: 'Move',
    done: (f, p) => (f.input.forward || f.input.right ? (p.acc += f.player.horizontalSpeed * f.dt) : p.acc) > 4,
  },
  jump: {
    id: 'jump',
    keys: '%jump',
    label: 'Jump',
    hint: 'hold to bunny hop',
    done: (f) => f.input.jump && f.player.state === 'air',
  },
  slide: {
    id: 'slide',
    keys: '%crouch',
    label: 'Crouch',
    hint: 'while running: slide',
    done: (f) => f.player.sliding,
  },
  fire: {
    id: 'fire',
    keys: '%fire',
    label: 'Fire',
    hint: (f) => (f.combat.stowed ? 'the first click draws your weapon' : null),
    done: (f) => f.shot,
  },
  weapons: {
    id: 'weapons',
    keys: weaponsKeys,
    label: 'Switch weapons',
    ready: (f) => f.combat.owned.size > 1,
    done: (f) => f.weaponChanged,
  },
  stow: { id: 'stow', keys: '%holster', label: 'Holster / draw weapon', hint: 'move faster, see more', done: (f) => f.stowChanged },
  // Not in the start sequence: for triggers / Ink / tools
  /** First gate cleared (any gate area): a prominent prompt pings the active navigation waypoints. */
  nav: {
    id: 'nav',
    keys: '%waypoints',
    label: 'Show waypoints',
    hint: 'ping objectives and gates',
    prominent: true,
    timeout: 30,
    done: (f) => f.events.has('nav'),
  },
  /** Surf chambers (surf-1): hold forward on a ramp to stay on it and steer with the camera. */
  surf: {
    id: 'surf',
    keys: '%forward',
    label: 'Surf',
    hint: () => `hold ${bindingLabel(activeKeybinds().forward)} on a ramp — steer with the mouse`,
    done: (f, p) => (f.player.surfMode && f.input.forward > 0 ? (p.acc += f.dt) : p.acc) > 0.6,
  },
  /** Bhop chamber: hold jump as you land to keep hopping and keep your speed. */
  bhop: {
    id: 'bhop',
    keys: '%jump',
    label: 'Bunny hop',
    hint: () => `hold ${bindingLabel(activeKeybinds().jump)} as you land to keep your speed`,
    done: (f, p) => (f.input.jump && f.player.state === 'air' ? (p.acc += f.dt) : p.acc) > 0.5,
  },
  /** Wake chamber hallway: duck under the fallen column (dialogueTrigger on Ink knot tut_crouch). */
  crouch: {
    id: 'crouch',
    keys: '%crouch',
    label: 'Crouch',
    hint: 'duck under low gaps',
    done: (f, p) => (f.player.crouched ? (p.acc += f.dt) : p.acc) > 0.4,
  },
  walk: {
    id: 'walk',
    keys: '%walk',
    label: 'Walk',
    hint: 'slow and precise',
    done: (f, p) => (f.input.walk && (f.input.forward || f.input.right) ? (p.acc += f.dt) : p.acc) > 0.6,
  },
};

/** Shown at game start, in order. Jump and crouch are taught at the wake chamber hallway's obstacles (triggers). */
export const START = ['look', 'move'];
/** Shown once the player picks up their first weapon (the game starts unarmed), in order. Holstering (`stow`) is taught after the drone room, on arriving at the hub bottom platform from the armory portal (Ink `tut_stow`). */
export const WEAPON_START = ['fire', 'weapons'];

const css = `
#tutorial { position: fixed; left: 28px; top: 54%; display: flex; flex-direction: column; gap: 10px; pointer-events: none; z-index: 6;
  font: 600 14px/1.2 ui-monospace, Menlo, monospace; color: #dff; }
#tutorial .tp { display: flex; align-items: center; gap: 12px; padding: 8px 14px 8px 10px; background: rgba(5, 8, 16, 0.6);
  border-left: 2px solid #0ff; box-shadow: -6px 0 14px -8px #0ff; opacity: 0; transform: translateX(-16px);
  transition: opacity 0.25s, transform 0.25s, border-color 0.2s; }
#tutorial .tp.in { opacity: 1; transform: none; }
#tutorial .tp.done { border-color: #4f8; opacity: 0; transform: translateX(10px); transition: opacity 0.5s 0.25s, transform 0.5s 0.25s; }
#tutorial .tp.done .kc { border-color: #4f8; box-shadow: 0 0 10px #4f8; }
#tutorial .tp.out { opacity: 0; transition: opacity 0.6s; }
#tutorial .lbl b { display: block; text-shadow: 0 0 8px #0ff; letter-spacing: 0.06em; }
#tutorial .lbl span { display: block; margin-top: 3px; font-size: 11px; font-weight: 400; color: #8bb; }
#tutorial .lbl span:empty { display: none; }
#tutorial .tp.prominent { position: fixed; left: 50%; top: 23%; transform: translate(-50%, -14px) scale(0.96); gap: 16px;
  padding: 14px 24px 14px 16px; background: rgba(18, 10, 2, 0.9); border: 2px solid #ffd27a; border-left-width: 4px;
  box-shadow: 0 0 28px rgba(255, 170, 60, 0.55), inset 0 0 18px rgba(255, 170, 60, 0.12);
  animation: nav-callout 1.6s ease-in-out infinite; }
#tutorial .tp.prominent.in { transform: translate(-50%, 0) scale(1); }
#tutorial .tp.prominent.done, #tutorial .tp.prominent.out { opacity: 0; transform: translate(-50%, -10px) scale(1.04); }
#tutorial .tp.prominent .kc { min-width: 44px; height: 44px; padding: 0 12px; font-size: 20px; color: #fff3e0;
  border-color: #ffd27a; background: linear-gradient(#3a2308, #160b02);
  box-shadow: 0 0 16px rgba(255, 180, 80, 0.8), inset 0 0 8px rgba(255, 180, 80, 0.25); text-shadow: 0 0 8px #ffb45c;
  animation: nav-key 1.2s ease-in-out infinite; }
#tutorial .tp.prominent .lbl b { font-size: 19px; letter-spacing: 0.08em; color: #fff2d2;
  text-shadow: 0 0 12px rgba(255, 180, 80, 0.9); }
#tutorial .tp.prominent .lbl span { margin-top: 4px; font-size: 12px; color: #ffd9a0; }
@keyframes nav-callout { 0%, 100% { box-shadow: 0 0 24px rgba(255, 170, 60, 0.45), inset 0 0 16px rgba(255, 170, 60, 0.1); }
  50% { box-shadow: 0 0 42px rgba(255, 190, 90, 0.75), inset 0 0 22px rgba(255, 170, 60, 0.2); } }
@keyframes nav-key { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { #tutorial .tp.prominent, #tutorial .tp.prominent .kc { animation: none; } }
body.talking #tutorial, body.editing #tutorial { display: none; }
${keycapCss}
`;

interface Active {
  def: PromptDef;
  el: HTMLDivElement;
  keysEl: HTMLElement;
  hint: HTMLSpanElement;
  acc: number;
  age: number;
  /** Done (latched: it finishes once it has shown for minShow). */
  met: boolean;
  /** Seconds left of the exit animation once finished. */
  leaving: number;
}

export class Tutorial {
  /** Finished prompt ids (done or timed out). Saved. */
  readonly finished = new Set<string>();
  /** Off: nothing shows (e.g. ?tutorial=off). */
  enabled = true;
  /** A prompt finished (the game saves). */
  onFinish?: (id: string, how: 'done' | 'timeout') => void;
  readonly root: HTMLDivElement;
  private queue: PromptDef[] = [];
  /** Queued prompts that show at once, bumping the oldest one on screen (taught at a place: see show()). */
  private urgent = new Set<string>();
  private active: Active[] = [];
  private events = new Set<string>();
  private time = 0;
  private nextAt = 0;
  private last: { yaw: number; pitch: number; weapon: string; stowed: boolean; shots: number } | null = null;
  stats = { done: 0, timedOut: 0 };

  constructor() {
    if (!document.getElementById('tutorial-style')) {
      const style = document.createElement('style');
      style.id = 'tutorial-style';
      style.textContent = css;
      document.head.append(style);
    }
    this.root = document.createElement('div');
    this.root.id = 'tutorial';
    document.body.append(this.root);
  }

  /** Queue the start sequence (skips finished ones). */
  begin(ids = START) {
    this.nextAt = Math.max(this.nextAt, this.time + tutorialTuning.startDelay);
    for (const id of ids) this.enqueue(PROMPTS[id], false, false);
  }

  /**
   * Teach something now: a prompt id from `PROMPTS` or a whole definition. Goes to the front of the queue.
   * Finished prompts are skipped unless `force`. Returns false if unknown, finished, or already queued/showing.
   * `urgent` (prompts tied to a place, e.g. Ink triggers): shows on the next tick even if the screen is full; the
   * oldest prompt showing goes back to the queue (not finished) to make room.
   */
  show(prompt: string | PromptDef, force = false, urgent = false) {
    const def = typeof prompt === 'string' ? PROMPTS[prompt] : prompt;
    if (!def) {
      console.warn(`[tutorial] no prompt "${prompt}"`);
      return false;
    }
    if (force) this.finished.delete(def.id);
    const queued = this.enqueue(def, true, force);
    if (queued && urgent) this.urgent.add(def.id);
    return queued;
  }

  private enqueue(def: PromptDef | undefined, front: boolean, force: boolean) {
    if (!def || (!force && this.finished.has(def.id))) return false;
    if (this.active.some((a) => a.def.id === def.id && !a.leaving) || this.queue.some((q) => q.id === def.id)) return false;
    if (front) this.queue.unshift(def);
    else this.queue.push(def);
    return true;
  }

  /** Report a discrete action that prompts can wait for ("throw", "respawn", ...). */
  did(action: string) {
    this.events.add(action);
  }

  /** Fixed tick, after the player and combat have ticked. */
  tick(dt: number, input: Input, player: Player, combat: Combat, pointerLocked: boolean) {
    this.time += dt;
    const c = combat;
    const last = this.last ?? { yaw: input.yaw, pitch: input.pitch ?? 0, weapon: c.current, stowed: c.stowed, shots: c.stats.shots };
    let dyaw = Math.abs(input.yaw - last.yaw);
    if (dyaw > Math.PI) dyaw = Math.abs(dyaw - Math.PI * 2);
    const f: TutorialFrame = {
      dt,
      input,
      player,
      combat,
      turned: dyaw + Math.abs((input.pitch ?? 0) - last.pitch),
      events: this.events,
      weaponChanged: c.current !== last.weapon,
      stowChanged: c.stowed !== last.stowed,
      shot: c.stats.shots > last.shots,
      pointerLocked,
    };
    this.last = { yaw: input.yaw, pitch: input.pitch ?? 0, weapon: c.current, stowed: c.stowed, shots: c.stats.shots };

    for (let i = this.active.length - 1; i >= 0; i--) {
      const a = this.active[i];
      if (a.leaving > 0) {
        if ((a.leaving -= dt) <= 0) {
          a.el.remove();
          this.active.splice(i, 1);
        }
        continue;
      }
      a.age += dt;
      if (!a.met && a.def.done(f, a)) a.met = true;
      if (a.met && a.age >= tutorialTuning.minShow) this.finish(a, 'done');
      else if (a.age >= (a.def.timeout ?? tutorialTuning.timeout)) this.finish(a, 'timeout');
      else if (typeof a.def.hint === 'function') {
        const h = a.def.hint(f) ?? '';
        if (a.hint.textContent !== h) a.hint.textContent = h;
      }
    }

    // A prompt tied to a place shows now: make room by sending the oldest one on screen back to the queue
    const urgent = this.enabled ? this.queue.find((d) => this.urgent.has(d.id) && (!d.ready || d.ready(f))) : undefined;
    if (urgent) {
      const showing = this.active.filter((a) => !a.leaving);
      const bump = showing.length >= tutorialTuning.maxVisible ? showing.find((a) => !this.urgent.has(a.def.id)) ?? showing[0] : undefined;
      if (bump) {
        this.urgent.delete(bump.def.id); // waits its turn now (two urgent ones would bump each other forever)
        bump.leaving = 0.8;
        bump.el.classList.add('out');
        this.queue.splice(1, 0, bump.def); // right after the urgent one: back when there's room
      }
      this.queue.splice(this.queue.indexOf(urgent), 1);
      this.present(urgent, f);
      this.nextAt = this.time + tutorialTuning.gap;
    } else if (this.enabled && this.time >= this.nextAt && this.active.filter((a) => !a.leaving).length < tutorialTuning.maxVisible) {
      const i = this.queue.findIndex((d) => !d.ready || d.ready(f));
      if (i >= 0) {
        this.present(this.queue.splice(i, 1)[0], f);
        this.nextAt = this.time + tutorialTuning.gap;
      }
    }
    this.events.clear();
  }

  private keysSpec(def: PromptDef): string {
    return typeof def.keys === 'function' ? def.keys() : def.keys;
  }

  /** Resolve `%action` tokens to their current friendly key labels (for state/tools). */
  private displayKeys(def: PromptDef): string {
    const b = activeKeybinds();
    return this.keysSpec(def).replace(/%([A-Za-z0-9]+)/g, (m, id: string) => {
      const binding = b[id as KeybindAction];
      return binding ? bindingLabel(binding) : m;
    });
  }

  /** Keybindings changed: rebuild the keycaps (and hints on the next tick) of prompts on screen. */
  refreshKeys() {
    for (const a of this.active) {
      const next = keycaps(this.keysSpec(a.def));
      a.keysEl.replaceWith(next);
      a.keysEl = next;
    }
  }

  private present(def: PromptDef, f: TutorialFrame) {
    const el = document.createElement('div');
    el.className = `tp${def.prominent ? ' prominent' : ''}`;
    el.dataset.id = def.id;
    const lbl = document.createElement('div');
    lbl.className = 'lbl';
    const b = document.createElement('b');
    b.textContent = def.label;
    const hint = document.createElement('span');
    hint.textContent = (typeof def.hint === 'function' ? def.hint(f) : def.hint) ?? '';
    lbl.append(b, hint);
    const keysEl = keycaps(this.keysSpec(def));
    el.append(keysEl, lbl);
    this.root.append(el);
    void el.offsetWidth; // start the slide-in transition
    el.classList.add('in');
    this.active.push({ def, el, keysEl, hint, acc: 0, age: 0, met: false, leaving: 0 });
  }

  private finish(a: Active, how: 'done' | 'timeout') {
    this.urgent.delete(a.def.id);
    a.leaving = 0.8;
    a.el.classList.add(how === 'done' ? 'done' : 'out');
    this.finished.add(a.def.id);
    this.stats[how === 'done' ? 'done' : 'timedOut']++;
    this.nextAt = Math.max(this.nextAt, this.time + tutorialTuning.gap);
    this.onFinish?.(a.def.id, how);
  }

  /** Forget finished prompts and clear the screen (new game / tools). Call begin() to start over. */
  reset() {
    this.finished.clear();
    this.queue = [];
    this.urgent.clear();
    for (const a of this.active) a.el.remove();
    this.active = [];
    this.last = null;
  }

  /** Summary for tools. */
  state() {
    return {
      enabled: this.enabled,
      showing: this.active.filter((a) => !a.leaving).map((a) => ({ id: a.def.id, keys: this.displayKeys(a.def), label: a.def.label, age: +a.age.toFixed(2) })),
      queued: this.queue.map((d) => d.id),
      finished: [...this.finished],
      available: Object.keys(PROMPTS),
      stats: { ...this.stats },
    };
  }
}
