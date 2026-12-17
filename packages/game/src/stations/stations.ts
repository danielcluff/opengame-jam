// Hub service terminals (armory weapons, ammo vendor, health station) and the hidden requisition currency.
//
// - A `terminal` entity is used with E (nearest one in reach that the player faces). The first interaction
//   activates the station (saved); the armory grants its free rocket launcher and railgun on activation.
// - Armory UI (service `armory`): lists only the stock weapons the player does not own (never the free rocket /
//   railgun), lets the player pick one to preview in 3D, and buys it with requisition (`ARMORY_COST`).
// - Ammo vendor (service `ammo`): no UI. Using it restocks every owned weapon's finite ammo to maximum for free
//   every time (the prompt shows the E key).
// - Health station (service `medbay`): no UI. Using it restores health to full for free every time.
// - Requisition (`currency`) is saved with the progress and only granted by tasks (main.ts awards
//   `HUB_CLEAR_CURRENCY` when the hub's hostile waves are cleared and both stations — armory weapons and health
//   station — are activated). It is not shown on the gameplay HUD, only on the armory terminal.

import * as THREE from 'three/webgpu';
import { colorNumber, eulerQuat, setGlow, type Entity, type World } from '@game/engine';
import { HEALTH_RULES } from '../combat/health';
import type { Combat } from '../combat/combat';
import type { HeldGun } from '../combat/held-gun';
import { WEAPONS, type WeaponId } from '../combat/weapons';
import type { Player } from '../pmove';
import { keycap, keycapCss } from '../tutorial/keycap';
import { ArmoryScene } from './armory-scene';
import {
  ARMORY_COST,
  ARMORY_FREE_WEAPONS,
  ARMORY_ROLE,
  ARMORY_STOCK,
  HUB_CLEAR_CURRENCY,
  HUB_CLEAR_FLAG,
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

export const STATION_LABEL: Record<StationService, string> = {
  armory: 'Armory',
  ammo: 'Ammo vendor',
  medbay: 'Health station',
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
  /** A terminal was activated (main checks whether the hub's stations + hostiles are now cleared). */
  onActivated?: () => void;

  private ui: StationUI;
  private armory?: ArmoryScene;
  private mode: 'closed' | 'armory' = 'closed';
  private prompt?: { el: HTMLDivElement; label: HTMLSpanElement; text: string; color: string };

  constructor(
    private world: World,
    private combat: Combat,
    private heldGun: HeldGun,
    private save: () => void,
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
    const stock = ARMORY_STOCK.find((id) => this.heldGun.preview(id));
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
      mode: this.mode,
      stock: this.stock(),
      hubStationsActive: this.hubStationsActive(),
    };
  }

  /** Fixed tick: terminal screen glow, wall weapon displays, and which terminal is in reach and faced. */
  tick(player: Player, _dt: number, yaw: number) {
    this.syncWeaponDisplays();
    const chest = tmp.set(player.position.x, player.position.y + 1.2, player.position.z);
    const look = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    let best: string | null = null;
    let bestD = terminalTuning.reach;
    for (const { key, def, object } of this.world.entities()) {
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

  /** Use the terminal in reach: activates it the first time; armory opens its UI, health station heals. */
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
    const first = this.activateIfNeeded(key, inst.def);
    if (inst.def.service === 'medbay') this.healToFull(first);
    else if (inst.def.service === 'ammo') this.restockAmmoAtVendor(first);
    else this.open('armory');
    return true;
  }

  /** Open the armory UI (public for dev tools / tests). The health station has no UI. */
  open(service: StationService) {
    if (service !== 'armory' || this.uiOpen) return;
    this.mode = 'armory';
    const stock = this.stock();
    this.armory?.show(stock[0] ?? null);
    this.ui.showArmory(stock, this.currency, ARMORY_COST);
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
    for (const { key, def } of this.world.entities()) {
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
    if (!hidden && this.focus) {
      const inst = this.world.get(this.focus);
      if (inst?.def.type === 'terminal') {
        const on = this.activated.has(this.focus);
        color = STATION_COLOR[inst.def.service];
        if (inst.def.service === 'medbay') text = on ? 'Health station · Heal to full' : 'Activate health station · Heal';
        else if (inst.def.service === 'ammo') text = on ? 'Ammo vendor · Restock all ammo' : 'Activate ammo vendor · Restock';
        else text = on ? 'Armory terminal' : 'Activate armory terminal';
      }
    }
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
      el.append(keycap('E'), label);
      document.body.append(el);
      this.prompt = { el, label, text: '', color: '' };
    }
    if (color !== this.prompt.color) {
      this.prompt.color = color;
      Object.assign(this.prompt.el.style, { borderLeftColor: color, boxShadow: `-6px 0 14px -8px ${color}`, textShadow: `0 0 8px ${color}` });
      this.prompt.el.firstElementChild?.setAttribute('style', `border-color:${color};box-shadow:0 0 8px ${color};text-shadow:0 0 6px ${color}`);
    }
    if (text !== this.prompt.text) {
      this.prompt.text = text;
      if (text) this.prompt.label.textContent = text;
      this.prompt.el.style.opacity = text ? '1' : '0';
    }
  }

  /** Attach the real gun models to armory wall mounts; hide models for weapons the player already owns. */
  private syncWeaponDisplays() {
    for (const { def, object } of this.world.entities()) {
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

  private activateIfNeeded(key: string, def: TerminalDef): boolean {
    if (this.activated.has(key)) return false;
    this.activated.add(key);
    this.activate(key, def);
    this.save();
    this.onActivated?.();
    return true;
  }

  private activate(key: string, def: TerminalDef) {
    if (def.service === 'armory') {
      const gained: string[] = [];
      for (const id of ARMORY_FREE_WEAPONS) if (this.combat.giveWeapon(id)) gained.push(WEAPONS[id].name);
      this.combat.hud.message(gained.length ? `ARMORY ONLINE · ${gained.join(' + ')}` : 'ARMORY ONLINE');
      this.combat.sfx.play('pickup');
    } else if (def.service === 'medbay') {
      // The health station's own line/sound comes from healToFull (it combines with this on first use).
      this.combat.hud.message('HEALTH STATION ONLINE');
    } else {
      // The ammo vendor's line/sound comes from restockAmmoAtVendor (combines with this on first use).
      this.combat.hud.message('AMMO VENDOR ONLINE');
    }
    const screen = this.world.get(key)?.object.getObjectByName('screen');
    if (screen) {
      screen.userData.terminalOn = true;
      setGlow(screen, colorNumber(def.color), 1.9);
    }
  }

  private acquire(id: WeaponId): boolean {
    if (this.mode !== 'armory') return false;
    if (!ARMORY_STOCK.includes(id) || this.combat.owned.has(id) || this.currency < ARMORY_COST) return false;
    this.currency -= ARMORY_COST;
    this.combat.giveWeapon(id);
    this.combat.select(id);
    this.combat.hud.message(`ACQUIRED · ${WEAPONS[id].name}`);
    this.combat.sfx.play('pickup');
    this.save();
    this.closeUI();
    return true;
  }

  /** Ammo vendor: restock every owned weapon to max for free, no UI. */
  private restockAmmoAtVendor(first: boolean) {
    const changed = this.combat.restockAmmo();
    if (changed) {
      this.combat.hud.message(first ? 'AMMO VENDOR ONLINE · AMMO RESTOCKED TO MAXIMUM' : 'AMMO RESTOCKED TO MAXIMUM');
      this.combat.sfx.play('pickup');
    } else {
      this.combat.hud.message(first ? 'AMMO VENDOR ONLINE' : 'AMMO ALREADY FULL');
      if (first) this.combat.sfx.play('pickup');
    }
  }

  /** Health station: heal to full for free, no UI. */
  private healToFull(first: boolean) {
    const hp = this.combat.health;
    if (hp.hp < HEALTH_RULES.standardMax) {
      hp.hp = HEALTH_RULES.standardMax;
      this.combat.hud.message(first ? 'HEALTH STATION ONLINE · HEALTH RESTORED' : 'HEALTH RESTORED');
      this.combat.sfx.play('pickup');
    } else {
      this.combat.hud.message(first ? 'HEALTH STATION ONLINE' : 'HEALTH ALREADY FULL');
      if (first) this.combat.sfx.play('pickup');
    }
  }

  private *terminalInstances() {
    for (const inst of this.world.entities()) if (inst.def.type === 'terminal') yield inst;
  }
}

export { ARMORY_COST, ARMORY_FREE_WEAPONS, ARMORY_ROLE, ARMORY_STOCK, HUB_CLEAR_CURRENCY, HUB_CLEAR_FLAG };
