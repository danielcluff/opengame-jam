// Sliding doors and wall switches. Doors (`door` entities) open and close over `duration`; the engine slides the
// panels and their colliders (World.setDoor). Opening eases out (quick, then settles open); closing eases in (slow
// start, then slams shut): one curve, position = 1 - (1 - t)^p over the linear timer t, read in either direction, so
// a door that turns around mid-way doesn't jump. A fully open door closes itself after `stayOpen` seconds (0 = stays
// open; scripted sequences can also open a door with open()). Switches (`switch` entities) toggle their `target` door when the
// player presses E within reach, facing the switch's front. A closing door reopens if the player is in the doorway.
// The prompt ("E  Open door") shows while a switch is in reach.

import * as THREE from 'three/webgpu';
import { colorNumber, eulerQuat, keyOfTarget, setGlow, type Entity, type World } from '@game/engine';
import { activeKeybinds } from './keybinds';
import { keycapCss, keycapForBinding } from './tutorial/keycap';
import type { Player } from './pmove';
import type { MoverSystem } from './movers';

type DoorDef = Extract<Entity, { type: 'door' }>;

export const doorTuning = {
  /** Max distance from the player's chest to a switch (m). */
  reach: 3,
  /** How directly the player must look toward the switch (cosine of the max angle, horizontal). */
  facing: 0.3,
};

export const doorEasing = {
  /** Curve power: higher = harder slam on closing and a snappier start when opening. */
  power: 3,
};

interface DoorState {
  /** Linear 0 (closed) to 1 (open) over `duration`. */
  t: number;
  target: number;
  /** Seconds the door has been fully open. */
  openFor: number;
  opening: boolean;
  stopOpeningSound?: () => void;
}

const tmp = new THREE.Vector3();
const lightTmp = { open: new THREE.Color(), c: new THREE.Color() };

export class DoorSystem {
  private doors = new Map<string, DoorState>();
  flags?: { has(flag: string): boolean; set(flag: string): void };
  /** The switch the player can use right now (its key), or null. */
  focus: string | null = null;
  private prompt?: { el: HTMLDivElement; key: HTMLElement; label: HTMLSpanElement; text: string; binding: string };
  /** Switches can also target a `mover` (toggles it on/off). */
  movers?: MoverSystem;
  onOpening?: (at: THREE.Vector3) => (() => void) | undefined;
  onClosed?: (at: THREE.Vector3) => void;

  constructor(private world: World) {}

  /** Toggle the door of the switch in reach. Returns whether something was used. */
  interact(): boolean {
    if (!this.focus) return false;
    const sw = this.world.get(this.focus);
    if (!sw || sw.def.type !== 'switch') return false;
    if (sw.def.flag) {
      if (!this.flags || this.flags.has(sw.def.flag)) return false;
      this.flags.set(sw.def.flag);
      this.focus = null;
      return true;
    }
    const doorKey = keyOfTarget(this.focus, sw.def.target);
    const door = this.world.get(doorKey);
    if (door?.def.type === 'mover') return this.movers?.toggle(doorKey) ?? false;
    if (!door || door.def.type !== 'door') return false;
    const s = this.state(doorKey, door.def);
    s.target = s.target > 0.5 ? 0 : 1;
    return true;
  }

  /** Is this door open (or opening)? */
  isOpen(key: string) {
    if (this.world.get(key)?.def.type === 'mover') return this.movers?.isOn(key) ?? false; // a mover: switched on?
    return (this.doors.get(key)?.target ?? 0) > 0.5;
  }

  /** Slide a door open without toggling it (scripted events). It stays open if its `stayOpen` is 0. */
  open(key: string): boolean {
    const entry = this.world.get(key);
    if (entry?.def.type !== 'door') return false;
    this.state(key, entry.def).target = 1;
    return true;
  }

  /** Fixed tick: animate doors, find the switch in reach. `yaw` = where the player looks. */
  tick(player: Player, dt: number, yaw: number) {
    for (const { key, def, object } of this.world.entitiesOf('door')) {
      if (def.type !== 'door') continue;
      const s = this.state(key, def);
      // Flag-gated doors open by themselves once their flag is set and shut again when it clears (e.g. a new
      // game or reset): the flag owns the door, so a stale open state can never survive it.
      const flagOpen = !!(def.openFlag && this.flags?.has(def.openFlag));
      if (def.openFlag) s.target = flagOpen ? 1 : 0;
      // Like a lift door: closing onto the player opens it again
      if (s.target < s.t && inDoorway(player, def)) s.target = 1;
      const step = dt / def.duration;
      const wasOpen = s.t > 0;
      const opening = s.target > s.t;
      if (opening && !s.opening) s.stopOpeningSound = this.onOpening?.(new THREE.Vector3(...def.position));
      else if (!opening && s.opening) {
        s.stopOpeningSound?.();
        s.stopOpeningSound = undefined;
      }
      s.t = opening ? Math.min(s.target, s.t + step) : Math.max(s.target, s.t - step);
      s.opening = opening && s.t < 1;
      if (!s.opening) s.stopOpeningSound = undefined;
      // Timer: shut after stayOpen seconds fully open (it reopens if the player is in the way, and the timer restarts)
      if (s.t === 1 && s.target === 1) {
        s.openFor += dt;
        if (!flagOpen && def.stayOpen > 0 && s.openFor >= def.stayOpen) s.target = 0;
      } else s.openFor = 0;
      const p = ease(s.t);
      if (object.userData.doorT !== p) this.world.setDoor(key, p);
      if (wasOpen && s.t === 0) this.onClosed?.(new THREE.Vector3(...def.position));
      if (def.lights.length) this.tintLights(key, def, p);
    }

    // Switches: button color by door state; nearest one in reach that the player faces
    const chest = tmp.set(player.position.x, player.position.y + 1.2, player.position.z);
    const look = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    let best: string | null = null;
    let bestD = doorTuning.reach;
    for (const { key, def, object } of this.world.entitiesOf('switch')) {
      if (def.type !== 'switch') continue;
      const open = def.flag ? !!this.flags?.has(def.flag) : this.isOpen(keyOfTarget(key, def.target));
      if (object.userData.lit !== open) {
        object.userData.lit = open;
        const button = object.getObjectByName('button');
        if (button) setGlow(button, this.buttonColor(key, def, open), 3);
      }
      if (def.flag && (!this.flags || open)) continue;
      const p = new THREE.Vector3(...def.position);
      const d = p.distanceTo(chest);
      if (d > bestD) continue;
      const front = new THREE.Vector3(0, 0, -1).applyQuaternion(eulerQuat(def.rotation));
      const toPlayer = chest.clone().sub(p);
      if (toPlayer.dot(front) <= 0) continue; // behind the switch (other side of the wall)
      const toSwitch = p.clone().sub(chest).setY(0).normalize();
      if (toSwitch.dot(look) < doorTuning.facing && d > 0.8) continue;
      best = key;
      bestD = d;
    }
    this.focus = best;
  }

  /** Show/hide the "E  Open door" prompt (call per frame; `hidden` while paused, editing, talking). */
  updatePrompt(hidden: boolean) {
    let text = '';
    if (!hidden && this.focus) {
      const sw = this.world.get(this.focus);
      if (sw?.def.type === 'switch') {
        text = sw.def.flag ? sw.def.name ?? 'Activate switch' :
          this.world.get(keyOfTarget(this.focus, sw.def.target))?.def.type === 'mover' ? (this.isOpen(keyOfTarget(this.focus, sw.def.target)) ? 'Switch off' : 'Switch on') :
          this.isOpen(keyOfTarget(this.focus, sw.def.target)) ? 'Close door' : 'Open door';
      }
    }
    const bind = activeKeybinds().interact;
    if (!this.prompt) {
      if (!text) return;
      if (!document.getElementById('kc-css')) {
        const style = document.createElement('style');
        style.id = 'kc-css';
        style.textContent = keycapCss;
        document.head.append(style);
      }
      const el = document.createElement('div');
      el.id = 'interact-prompt';
      Object.assign(el.style, {
        position: 'fixed', left: '50%', top: '62%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: '10px',
        padding: '6px 14px 6px 8px', background: 'rgba(5, 8, 16, 0.6)', borderLeft: '2px solid #0ff', boxShadow: '-6px 0 14px -8px #0ff',
        font: '700 13px ui-monospace, Menlo, monospace', color: '#dff', letterSpacing: '0.06em', textTransform: 'uppercase',
        textShadow: '0 0 8px #0ff', pointerEvents: 'none', zIndex: '20', transition: 'opacity 0.15s',
      } satisfies Partial<CSSStyleDeclaration>);
      const label = document.createElement('span');
      const key = keycapForBinding(bind);
      el.append(key, label);
      document.body.append(el);
      this.prompt = { el, key, label, text: '', binding: bind };
    } else if (this.prompt.binding !== bind) {
      const key = keycapForBinding(bind); // custom interact binding: swap the keycap in place
      this.prompt.el.replaceChild(key, this.prompt.key);
      this.prompt.key = key;
      this.prompt.binding = bind;
    }
    if (text !== this.prompt.text) {
      this.prompt.text = text;
      if (text) this.prompt.label.textContent = text;
      this.prompt.el.style.opacity = text ? '1' : '0';
    }
  }

  /** The door's linked lights: their own color closed, blending to openLightColor as the panels open (p = 0..1). */
  /** Switch button color for a door state: set on the switch, else matching the door's own lights. */
  private buttonColor(switchKey: string, def: Extract<Entity, { type: 'switch' }>, open: boolean): number {
    const set = open ? def.openColor : def.closedColor;
    if (set !== undefined) return colorNumber(set);
    if (def.flag) return open ? 0x54ff8c : 0xffa548;
    const doorEntry = this.world.get(keyOfTarget(switchKey, def.target));
    const door = doorEntry?.def.type === 'door' ? doorEntry.def : null;
    if (open) return colorNumber(door?.openLightColor ?? 0xffffff);
    const first = door?.lights[0] ? this.world.get(keyOfTarget(switchKey, door.lights[0])) : null;
    if (first && (first.def.type === 'box' || first.def.type === 'cylinder')) return colorNumber(first.def.color);
    return colorNumber(door?.lightColor ?? 0xff0a06);
  }

  private tintLights(doorKey: string, def: DoorDef, p: number) {
    const open = lightTmp.open.set(colorNumber(def.openLightColor));
    for (const id of def.lights) {
      const light = this.world.get(keyOfTarget(doorKey, id));
      if (!light || (light.def.type !== 'box' && light.def.type !== 'cylinder') || light.def.glow <= 0) continue;
      if (light.object.userData.doorMix === p) continue; // also redone after a rebuild (new object)
      light.object.userData.doorMix = p;
      const c = lightTmp.c.set(colorNumber(light.def.color)).lerp(open, p);
      setGlow(light.object, c.getHex(), light.def.glow);
    }
  }

  /** Back to every door's authored state (respawn / reset). */
  reset() {
    for (const door of this.doors.values()) door.stopOpeningSound?.();
    this.doors.clear();
  }

  private state(key: string, def: DoorDef) {
    let s = this.doors.get(key);
    if (!s) {
      s = { t: def.open ? 1 : 0, target: def.open ? 1 : 0, openFor: 0, opening: false };
      this.doors.set(key, s);
    }
    return s;
  }
}

/**
 * Panel position for the linear timer t. Opening (t rising) = ease out: fast off the mark, slowing into the open
 * stop. Closing (t falling) = the same curve backwards = ease in: slow to start, fastest at the moment it shuts.
 */
function ease(t: number) {
  return 1 - Math.pow(1 - t, doorEasing.power);
}

/** Player capsule overlapping the closed door's slab (a little padded). */
function inDoorway(player: Player, def: DoorDef) {
  const [w, h, th] = def.size;
  const r = player.capsule.radius + 0.1;
  const local = new THREE.Vector3(player.position.x - def.position[0], player.position.y - def.position[1], player.position.z - def.position[2]).applyQuaternion(
    eulerQuat(def.rotation).invert(),
  );
  return Math.abs(local.x) <= w / 2 + r && local.y <= h && local.y + 1.8 >= 0 && Math.abs(local.z) <= th / 2 + r;
}
