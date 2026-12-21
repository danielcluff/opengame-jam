// Hub service terminals (armory weapons, ammo vendor, repair station) and the hidden requisition currency.
//
// - A `terminal` entity is used with E (nearest one in reach that the player faces). The first interaction
//   activates the station (saved); the armory grants its free rocket launcher and railgun on activation (full ammo)
//   and shows an acquisition overlay before the purchase UI.
// - Armory UI (service `armory`): first-open acquisition overlay for the granted weapons, then a list of only the
//   stock weapons the player does not own (never the free rocket / railgun), lets the player pick one to preview
//   in 3D, and buys it with requisition (`ARMORY_COST`); bought weapons arrive fully stocked at max ammo.
// - Ammo vendor (service `ammo`): no UI. Using it restocks every owned weapon's finite ammo to maximum for free
//   every time (the prompt shows the E key).
// - Repair station (service `medbay`): no UI. Using it restores health to full and tops armor up to 50 for free
//   every time (never adds more than 50 armor).
// - Requisition (`currency`) is saved with the progress and granted by clearing the three hub gate areas (the
//   objective tracker grants HUB_CLEAR_CURRENCY) and by wave encounters (WaveSystem: a cleared `enemyWave` calls
//   `grantCurrency(reward)`). It is not shown on the gameplay HUD, only on the armory terminal. Terminals are
//   always present; a terminal's `unlockFlag` (e.g. `hub-cleared`) locks it
//   (no interaction, red prompt) until that flag is set. Once set it stays unlocked, so later hub fights can be
//   broken up by retreating to restock / heal.

import * as THREE from 'three/webgpu';
import { colorNumber, eulerQuat, setGlow, type Entity, type World } from '@game/engine';
import { HEALTH_RULES } from '../combat/health';
import type { Combat } from '../combat/combat';
import type { HeldGun } from '../combat/held-gun';
import { WEAPONS, type WeaponId } from '../combat/weapons';
import type { Player } from '../pmove';
import { activeKeybinds } from '../keybinds';
import { keycapCss, keycapForBinding } from '../tutorial/keycap';
import { ArmoryScene } from './armory-scene';
import {
  ARMORY_COST,
  ARMORY_FREE_WEAPONS,
  ARMORY_ROLE,
  ARMORY_STOCK,
  HUB_CLEAR_CURRENCY,
  HUB_CLEAR_FLAG,
  HUB_PREWAVE_FLAG,
} from './catalog';
import { StationUI } from './ui';

export type TerminalDef = Extract<Entity, { type: 'terminal' }>;
export type StationService = TerminalDef['service'];

export const terminalTuning = {
  /** Max distance from the player's chest to a terminal (m). */
  reach: 3.2,
  /** How directly the player must look toward the terminal (cosine of the max angle, horizontal). */
  facing: 0.25,
};

/** Repair station: tops armor up to this value (never adds more than 50 armor in one use). */
export const REPAIR_ARMOR = 50;

export const STATION_LABEL: Record<StationService, string> = {
  armory: 'Armory',
  ammo: 'Ammo vendor',
  medbay: 'Repair station',
};

const STATION_COLOR: Record<StationService, string> = {
  armory: '#ffb45c',
  ammo: '#ffb45c',
  medbay: '#30ff90',
};

export interface StationSave {
  currency?: number;
  stations?: string[];
}

const tmp = new THREE.Vector3();

export class StationSystem {
  /** Hidden requisition currency. */
  currency = 0;
  /** Keys of terminals activated this save (`hub/armory-terminal`, ...). */
  readonly activated = new Set<string>();
  /** Terminal the player can use right now (its key), or null. */
  focus: string | null = null;
  /** Called when a terminal UI opens / closes (main pauses, releases/captures the mouse). */
  onUIOpen?: () => void;
  onUIClose?: () => void;
  private ui: StationUI;
  private armory?: ArmoryScene;
  private mode: 'closed' | 'armory' = 'closed';
  private prompt?: { el: HTMLDivElement; key: HTMLElement; label: HTMLSpanElement; text: string; color: string; locked: boolean; binding: string };

  constructor(
    private world: World,
    private combat: Combat,
    private heldGun: HeldGun,
    private save: () => void,
    /** Reads a custom flag (e.g. `hub-cleared`) for terminal `unlockFlag` locks. */
    private hasFlag: (flag: string) => boolean = () => true,
  ) {
    this.ui = new StationUI({
      onAcquire: (id) => this.acquire(id),
      onClose: () => this.closeUI(),
      onSelect: (id) => this.armory?.show(id),
    });
  }

  get uiOpen() {
    return this.mode !== 'closed';
  }

  get armoryOpen() {
    return this.mode === 'armory';
  }

  /** Create the 3D preview scene once weapon models are loaded (call after HeldGun.load()). */
  prepareArmory() {
    if (!this.armory) this.armory = new ArmoryScene(this.heldGun);
  }

  /** Compile the preview pipelines behind the loading screen. */
  warmArmory(renderer: THREE.WebGPURenderer) {
    if (!this.armory) return;
    const stock = ARMORY_STOCK.find((id) => this.heldGun.loaded(id)); // never fetches: guns stream on demand
    this.armory.show(stock ?? null);
    this.armory.update(0, 16 / 9);
    this.armory.render(renderer);
    this.armory.show(null);
  }

  /** Per-frame render of the armory preview (while the armory UI is open). */
  renderArmory(dt: number, renderer: THREE.WebGPURenderer, aspect: number) {
    this.armory?.update(dt, aspect);
    this.armory?.render(renderer);
  }

  /** Restore saved currency and activated stations. */
  load(saved: StationSave | null) {
    this.currency = Math.max(0, Math.floor(saved?.currency ?? 0));
    this.activated.clear();
    for (const key of saved?.stations ?? []) this.activated.add(key);
    for (const inst of this.terminalInstances()) {
      const screen = inst.object.getObjectByName('screen');
      if (screen) screen.userData.terminalOn = undefined; // re-tint on the next tick
    }
  }

  reset() {
    this.closeUI();
    this.load(null);
  }

  /** Reload stations after a save slot switch / new game. */
  state() {
    return {
      currency: this.currency,
      activated: [...this.activated],
      focus: this.focus,
      locked: [...this.terminalInstances()].filter(({ def }) => def.type === 'terminal' && this.isLocked(def)).map(({ key }) => key),
      mode: this.mode,
      stock: this.stock(),
      hubStationsActive: this.hubStationsActive(),
    };
  }

  /** Locked until its `unlockFlag` is set (always drawn; interaction refused). */
  isLocked(def: TerminalDef): boolean {
    return !!def.unlockFlag && !this.hasFlag(def.unlockFlag);
  }

  private lockHint(def: TerminalDef): string {
    return def.unlockFlag === HUB_CLEAR_FLAG ? 'CLEAR CENTRAL PROCESSING' : `REQUIRES ${(def.unlockFlag ?? '').toUpperCase()}`;
  }

  /** Fixed tick: terminal screen glow, wall weapon displays, and which terminal is in reach and faced. */
  tick(player: Player, _dt: number, yaw: number) {
    this.syncWeaponDisplays();
    const chest = tmp.set(player.position.x, player.position.y + 1.2, player.position.z);
    const look = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    let best: string | null = null;
    let bestD = terminalTuning.reach;
    for (const { key, def, object } of this.world.entitiesOf('terminal')) {
      if (def.type !== 'terminal') continue;
      const on = this.activated.has(key);
      const screen = object.getObjectByName('screen');
      if (screen && screen.userData.terminalOn !== on) {
        screen.userData.terminalOn = on;
        setGlow(screen, colorNumber(def.color), on ? 1.9 : 1.05);
      }
      const p = new THREE.Vector3(...def.position);
      const d = p.distanceTo(chest);
      if (d > bestD) continue;
      const front = new THREE.Vector3(0, 0, -1).applyQuaternion(eulerQuat(def.rotation));
      const toPlayer = chest.clone().sub(p);
      if (toPlayer.dot(front) <= 0) continue; // behind the terminal
      const toTerminal = p.clone().sub(chest).setY(0).normalize();
      if (toTerminal.dot(look) < terminalTuning.facing && d > 0.85) continue;
      best = key;
      bestD = d;
    }
    this.focus = best;
  }

  /** Use the terminal in reach: activates it the first time; armory opens its UI, repair station heals and adds armor. */
  interact(): boolean {
    if (this.uiOpen) return true;
    if (!this.focus) return false;
    return this.use(this.focus);
  }

  /** Use a terminal by key (interaction and dev tools). */
  use(key: string): boolean {
    if (this.uiOpen) return true;
    const inst = this.world.get(key);
    if (!inst || inst.def.type !== 'terminal') return false;
    if (this.isLocked(inst.def)) {
      this.combat.hud.message(`TERMINAL LOCKED · ${this.lockHint(inst.def)}`);
      this.combat.sfx.playEmpty();
      return true;
    }
    this.combat.sfx.playTerminal();
    const gained = this.activateIfNeeded(key, inst.def);
    const first = gained !== null;
    if (inst.def.service === 'medbay') this.healToFull(first);
    else if (inst.def.service === 'ammo') this.restockAmmoAtVendor(first);
    else this.open('armory', gained ?? []);
    return true;
  }

  /** Open the armory UI (public for dev tools / tests). The repair station has no UI. */
  open(service: StationService, granted: readonly WeaponId[] = []) {
    if (service !== 'armory' || this.uiOpen) return;
    this.mode = 'armory';
    const stock = this.stock();
    this.armory?.show(stock[0] ?? null);
    this.ui.showArmory(stock, this.currency, ARMORY_COST, granted);
    this.updatePrompt(true);
    this.onUIOpen?.();
  }

  closeUI() {
    if (!this.uiOpen) return;
    this.mode = 'closed';
    this.ui.close();
    this.armory?.show(null);
    this.onUIClose?.();
  }

  /** Stock weapons the player doesn't own (never includes the free rocket launcher / railgun). */
  stock(): WeaponId[] {
    return ARMORY_STOCK.filter((id) => id in WEAPONS && !this.combat.owned.has(id));
  }

  /** Hidden currency reward from tasks. */
  grantCurrency(n = HUB_CLEAR_CURRENCY) {
    this.currency = Math.max(0, this.currency + Math.floor(n));
    this.save();
  }

  /** Both hub stations have been activated (they only exist in the loaded hub). */
  hubStationsActive(): boolean {
    let armory = false;
    let medbay = false;
    for (const { key, def } of this.world.entitiesOf('terminal')) {
      if (def.type !== 'terminal' || !this.activated.has(key)) continue;
      if (def.service === 'armory') armory = true;
      else if (def.service === 'medbay') medbay = true;
    }
    return armory && medbay;
  }

  /** Show/hide the "E  Use terminal" prompt (call per frame; hidden while paused, editing, talking). */
  updatePrompt(hidden: boolean) {
    let text = '';
    let color = STATION_COLOR.armory;
    let locked = false;
    if (!hidden && this.focus) {
      const inst = this.world.get(this.focus);
      if (inst?.def.type === 'terminal') {
        locked = this.isLocked(inst.def);
        if (locked) {
          color = '#ff4455';
          text = `Locked · ${this.lockHint(inst.def)}`;
        } else {
          const on = this.activated.has(this.focus);
          color = STATION_COLOR[inst.def.service];
          if (inst.def.service === 'medbay') text = on ? 'Repair station · Heal to full + armor' : 'Activate repair station · Heal + armor';
          else if (inst.def.service === 'ammo') text = on ? 'Ammo vendor · Restock all ammo' : 'Activate ammo vendor · Restock';
          else text = on ? 'Armory terminal' : 'Activate armory terminal';
        }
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
      el.id = 'station-prompt';
      Object.assign(el.style, {
        position: 'fixed', left: '50%', top: '62%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: '10px',
        padding: '6px 14px 6px 8px', background: 'rgba(5, 8, 16, 0.6)', borderLeft: '2px solid #ffb45c',
        boxShadow: '-6px 0 14px -8px #ffb45c', font: '700 13px ui-monospace, Menlo, monospace', color: '#ffe6c8',
        letterSpacing: '0.06em', textTransform: 'uppercase', textShadow: '0 0 8px #ffb45c', pointerEvents: 'none',
        zIndex: '20', transition: 'opacity 0.15s',
      } satisfies Partial<CSSStyleDeclaration>);
      const label = document.createElement('span');
      const key = keycapForBinding(bind);
      el.append(key, label);
      document.body.append(el);
      this.prompt = { el, key, label, text: '', color: '', locked: false, binding: bind };
    } else if (this.prompt.binding !== bind) {
      const key = keycapForBinding(bind); // custom interact binding: swap the keycap in place
      this.prompt.el.replaceChild(key, this.prompt.key);
      this.prompt.key = key;
      this.prompt.binding = bind;
      this.prompt.color = ''; // re-apply the station's color to the new keycap
      key.style.display = locked ? 'none' : '';
    }
    if (color !== this.prompt.color) {
      this.prompt.color = color;
      Object.assign(this.prompt.el.style, { borderLeftColor: color, boxShadow: `-6px 0 14px -8px ${color}`, textShadow: `0 0 8px ${color}` });
      this.prompt.key.setAttribute('style', `border-color:${color};box-shadow:0 0 8px ${color};text-shadow:0 0 6px ${color}`);
    }
    if (locked !== this.prompt.locked) {
      this.prompt.locked = locked;
      this.prompt.key.style.display = locked ? 'none' : ''; // no E keycap while locked (E is refused)
      this.prompt.el.style.paddingLeft = locked ? '14px' : '8px';
    }
    if (text !== this.prompt.text) {
      this.prompt.text = text;
      if (text) this.prompt.label.textContent = text;
      this.prompt.el.style.opacity = text ? '1' : '0';
    }
  }

  /** Attach the real gun models to armory wall mounts; hide models for weapons the player already owns. */
  private syncWeaponDisplays() {
    for (const { def, object } of this.world.entitiesOf('weaponDisplay')) {
      if (def.type !== 'weaponDisplay') continue;
      let wrapper = object.userData.displayWeapon as THREE.Group | undefined;
      if (!wrapper) {
        const preview = this.heldGun.preview(def.weapon);
        if (!preview) continue;
        wrapper = new THREE.Group();
        const model = preview.object;
        wrapper.add(model);
        wrapper.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        model.position.sub(center);
        wrapper.scale.setScalar(def.length / Math.max(size.x, size.y, size.z, 0.001));
        wrapper.rotation.y = Math.PI / 2; // barrel along +X (screen-left from the bay), side facing the room
        wrapper.position.set(0, 0, -0.12);
        object.add(wrapper);
        object.userData.displayWeapon = wrapper;
      }
      wrapper.visible = !this.combat.owned.has(def.weapon);
    }
  }

  private activateIfNeeded(key: string, def: TerminalDef): WeaponId[] | null {
    if (this.activated.has(key)) return null;
    this.activated.add(key);
    const gained = this.activate(key, def);
    this.save();
    return gained;
  }

  private activate(key: string, def: TerminalDef): WeaponId[] {
    const gained: WeaponId[] = [];
    if (def.service === 'armory') {
      for (const id of ARMORY_FREE_WEAPONS) {
        if (this.combat.giveWeapon(id)) gained.push(id);
        const max = WEAPONS[id].ammo?.max;
        if (max) this.combat.addAmmo(id, max); // first grant comes fully stocked
      }
      const names = gained.map((id) => WEAPONS[id].name);
      this.combat.hud.message(names.length ? `ARMORY ONLINE · ${names.join(' + ')}` : 'ARMORY ONLINE');
    } else if (def.service === 'medbay') {
      this.combat.hud.message('REPAIR STATION ONLINE');
    } else {
      this.combat.hud.message('AMMO VENDOR ONLINE');
    }
    const screen = this.world.get(key)?.object.getObjectByName('screen');
    if (screen) {
      screen.userData.terminalOn = true;
      setGlow(screen, colorNumber(def.color), 1.9);
    }
    return gained;
  }

  private acquire(id: WeaponId): boolean {
    if (this.mode !== 'armory') return false;
    if (!ARMORY_STOCK.includes(id) || this.combat.owned.has(id) || this.currency < ARMORY_COST) return false;
    this.currency -= ARMORY_COST;
    this.combat.giveWeapon(id);
    const max = WEAPONS[id].ammo?.max;
    if (max) this.combat.addAmmo(id, max); // bought weapons arrive fully stocked
    this.combat.select(id);
    this.combat.hud.message(`ACQUIRED · ${WEAPONS[id].name}`);
    this.combat.sfx.playWeaponPickup();
    this.save();
    this.closeUI();
    return true;
  }

  /** Ammo vendor: restock every owned weapon to max for free, no UI. */
  private restockAmmoAtVendor(first: boolean) {
    const changed = this.combat.restockAmmo();
    if (changed) {
      this.combat.hud.message(first ? 'AMMO VENDOR ONLINE · AMMO RESTOCKED TO MAXIMUM' : 'AMMO RESTOCKED TO MAXIMUM');
    } else {
      this.combat.hud.message(first ? 'AMMO VENDOR ONLINE' : 'AMMO ALREADY FULL');
    }
  }

  /** Repair station: heal to full and top armor up to 50 for free, no UI. */
  private healToFull(first: boolean) {
    const hp = this.combat.health;
    const healed = hp.hp < HEALTH_RULES.standardMax;
    if (healed) hp.hp = HEALTH_RULES.standardMax;
    const armored = hp.armor < REPAIR_ARMOR;
    if (armored) hp.armor = REPAIR_ARMOR;
    const changes = healed && armored ? 'HEALTH AND ARMOR RESTORED' : healed ? 'HEALTH RESTORED' : armored ? 'ARMOR RESTORED' : '';
    if (changes) this.combat.hud.message(first ? `REPAIR STATION ONLINE · ${changes}` : changes);
    else this.combat.hud.message(first ? 'REPAIR STATION ONLINE' : 'HEALTH AND ARMOR ALREADY FULL');
  }

  private *terminalInstances() {
    for (const inst of this.world.entitiesOf('terminal')) if (inst.def.type === 'terminal') yield inst;
  }
}

export { ARMORY_COST, ARMORY_FREE_WEAPONS, ARMORY_ROLE, ARMORY_STOCK, HUB_CLEAR_CURRENCY, HUB_CLEAR_FLAG, HUB_PREWAVE_FLAG };
