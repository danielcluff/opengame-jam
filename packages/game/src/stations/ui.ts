// DOM overlay for the armory weapons terminal: weapon cards (only unowned stock) and the purchase action.
// The 3D weapon preview is drawn behind it on the right (stations/armory-scene.ts). While open the game is
// paused and the mouse is free. The ammo vendor and health station have no UI (E acts directly in the world).

import { WEAPONS, type WeaponId } from '../combat/weapons';
import { ARMORY_ROLE } from './catalog';

export interface StationUICallbacks {
  /** Try to buy a weapon. Returns false if it couldn't be acquired. */
  onAcquire(id: WeaponId): boolean;
  onClose(): void;
  /** Selected stock weapon changed (null = no preview). */
  onSelect(id: WeaponId | null): void;
}

const CSS = `
#station-ui { position: fixed; inset: 0; z-index: 35; display: none; pointer-events: none; color: #dff;
  font: 600 14px/1.35 ui-monospace, Menlo, monospace; }
#station-ui.open { display: block; pointer-events: auto; }
#station-ui .st-armory { position: absolute; inset: 0;
  background: linear-gradient(90deg, rgba(3, 6, 12, 0.96) 0%, rgba(3, 6, 12, 0.9) 34%, rgba(3, 6, 12, 0.35) 55%, rgba(3, 6, 12, 0) 78%); }
#station-ui .st-panel { position: absolute; left: 0; top: 0; bottom: 0; width: min(520px, 46vw); padding: 26px 30px 16px 40px;
  display: flex; flex-direction: column; box-sizing: border-box; overflow-y: auto; }
#station-ui .st-kicker { font-size: 11px; letter-spacing: 0.28em; color: #ffb45c; text-shadow: 0 0 8px rgba(255, 154, 42, 0.7); }
#station-ui .st-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-top: 6px;
  padding-bottom: 9px; border-bottom: 1px solid rgba(255, 154, 42, 0.4); }
#station-ui h2 { margin: 0; font-size: 26px; letter-spacing: 0.18em; text-transform: uppercase; color: #fff3e0; text-shadow: 0 0 14px rgba(255, 154, 42, 0.65); }
#station-ui .st-credit { font-size: 11px; letter-spacing: 0.18em; color: #9ab; white-space: nowrap; }
#station-ui .st-credit b { font-size: 22px; color: #ffd27a; text-shadow: 0 0 10px rgba(255, 180, 60, 0.8); margin-left: 6px; }
#station-ui .st-sub { margin: 7px 0 10px; color: #8aa; font-weight: 400; }
#station-ui .st-list { display: flex; flex-direction: column; gap: 8px; }
#station-ui .st-card { text-align: left; font: inherit; color: #cfe; cursor: pointer; padding: 11px 13px; width: 100%;
  background: rgba(8, 14, 24, 0.78); border: 1px solid #24384a; border-left: 3px solid #33536b; transition: border-color 0.12s, background 0.12s, box-shadow 0.12s; }
#station-ui .st-card:hover { border-color: #ffb45c; background: rgba(24, 16, 8, 0.82); }
#station-ui .st-card.sel { border-color: #ffb45c; border-left-color: #ffb45c; background: rgba(40, 22, 6, 0.86); box-shadow: 0 0 18px rgba(255, 154, 42, 0.18); }
#station-ui .st-card .n { color: #ffb45c; margin-right: 8px; }
#station-ui .st-card .role { font-size: 10px; letter-spacing: 0.22em; text-transform: uppercase; color: #ffb45c; }
#station-ui .st-card .name { display: block; margin-top: 1px; font-size: 16px; letter-spacing: 0.08em; color: #fff; }
#station-ui .st-card .blurb { display: block; margin-top: 2px; font-weight: 400; font-size: 11px; color: #9ab; }
#station-ui .st-empty { padding: 16px; border: 1px dashed #33536b; color: #789; font-weight: 400; }
#station-ui .st-actions { margin-top: auto; padding-top: 12px; display: flex; gap: 10px; flex-wrap: wrap; }
#station-ui button.st-primary, #station-ui button.st-ghost { font: inherit; cursor: pointer; letter-spacing: 0.14em; text-transform: uppercase; }
#station-ui button.st-primary { flex: 1; padding: 11px 14px; font-size: 12px; color: #1c1003; background: linear-gradient(#ffd27a, #ff9a2a); border: 1px solid #ffd27a; box-shadow: 0 0 18px rgba(255, 154, 42, 0.35); }
#station-ui button.st-primary:hover:not(:disabled) { filter: brightness(1.12); }
#station-ui button.st-primary:disabled { opacity: 0.35; cursor: not-allowed; box-shadow: none; filter: none; }
#station-ui button.st-ghost { padding: 11px 14px; font-size: 12px; color: #bcd; background: rgba(8, 14, 24, 0.8); border: 1px solid #33536b; }
#station-ui button.st-ghost:hover { border-color: #9ff; color: #fff; }
#station-ui .st-hint { margin-top: 10px; font-size: 11px; font-weight: 400; color: #567; letter-spacing: 0.08em; }
#station-ui .st-status { margin-top: 8px; min-height: 18px; font-size: 12px; color: #7fffc4; text-shadow: 0 0 8px rgba(80, 255, 180, 0.45); }
#station-ui .st-status.warn { color: #ffb45c; text-shadow: 0 0 8px rgba(255, 154, 42, 0.5); }
#station-ui .st-grant { position: absolute; inset: 0; z-index: 2; display: none; align-items: center; justify-content: center;
  background: rgba(3, 6, 12, 0.72); backdrop-filter: blur(3px); }
#station-ui .st-grant.show { display: flex; }
#station-ui .st-grant-card { width: min(520px, 86vw); padding: 26px 30px 24px; background: rgba(8, 14, 24, 0.97);
  border: 1px solid rgba(255, 154, 42, 0.65); box-shadow: 0 0 40px rgba(255, 154, 42, 0.22); box-sizing: border-box; }
#station-ui .st-grant-card h2 { margin: 6px 0 16px; }
#station-ui .st-grant-item { padding: 12px 14px; margin-top: 8px; background: rgba(15, 25, 38, 0.85); border-left: 3px solid #ffb45c; }
#station-ui .st-grant-item .role { display: block; font-size: 10px; letter-spacing: 0.2em; text-transform: uppercase; color: #ffb45c; }
#station-ui .st-grant-item .name { display: block; margin-top: 2px; font-size: 17px; letter-spacing: 0.08em; color: #fff; }
#station-ui .st-grant-item .blurb { display: block; margin-top: 2px; font-weight: 400; font-size: 11px; color: #9ab; }
#station-ui .st-grant-note { margin-top: 14px; font-size: 11px; color: #7fffc4; letter-spacing: 0.06em; }
#station-ui .st-grant-card .st-primary { width: 100%; margin-top: 18px; }
`;

export class StationUI {
  readonly root: HTMLDivElement;
  private list: HTMLDivElement;
  private credit: HTMLElement;
  private primary: HTMLButtonElement;
  private status: HTMLDivElement;
  private grant: HTMLDivElement;
  private grantList: HTMLDivElement;
  private grantOpen = false;
  private isOpen = false;
  private items: WeaponId[] = [];
  private selected: WeaponId | null = null;
  private currency = 0;
  private cost = 1;

  constructor(private cb: StationUICallbacks) {
    if (!document.getElementById('station-ui-style')) {
      const style = document.createElement('style');
      style.id = 'station-ui-style';
      style.textContent = CSS;
      document.head.append(style);
    }
    this.root = document.createElement('div');
    this.root.id = 'station-ui';

    const armory = document.createElement('div');
    armory.className = 'st-armory';
    const panel = document.createElement('div');
    panel.className = 'st-panel';
    panel.innerHTML = `
      <div class="st-kicker">ARMORY // REQUISITION TERMINAL</div>
      <div class="st-head"><h2>Armory</h2><div class="st-credit">REQUISITION<b></b></div></div>
      <div class="st-sub">Choose one weapon to fabricate.</div>
      <div class="st-list"></div>
      <div class="st-actions">
        <button class="st-primary" type="button"></button>
        <button class="st-ghost" type="button">Leave [Esc]</button>
      </div>
      <div class="st-hint">1–3 select · ↑/↓ browse · Enter acquire · Esc leave</div>
      <div class="st-status"></div>`;
    armory.append(panel);
    this.list = panel.querySelector('.st-list')!;
    this.credit = panel.querySelector('.st-credit b')!;
    this.primary = panel.querySelector('.st-primary')!;
    this.status = panel.querySelector('.st-status')!;
    this.primary.addEventListener('click', () => this.acquire());
    panel.querySelector('.st-ghost')!.addEventListener('click', () => this.cb.onClose());

    this.grant = document.createElement('div');
    this.grant.className = 'st-grant';
    const grantCard = document.createElement('div');
    grantCard.className = 'st-grant-card';
    grantCard.innerHTML = `
      <div class="st-kicker">ARMORY // WEAPONS ACQUIRED</div>
      <h2>Loadout Updated</h2>
      <div class="st-grant-list"></div>
      <div class="st-grant-note">AMMO STOCKED TO MAXIMUM</div>
      <button class="st-primary st-grant-ok" type="button">Continue [Enter]</button>`;
    this.grantList = grantCard.querySelector('.st-grant-list')!;
    grantCard.querySelector('.st-grant-ok')!.addEventListener('click', () => this.dismissGrant());
    this.grant.append(grantCard);

    this.root.append(armory, this.grant);
    document.body.append(this.root);
    addEventListener('keydown', this.onKey, true);
  }

  get open() {
    return this.isOpen;
  }

  showArmory(items: WeaponId[], currency: number, cost: number, granted: readonly WeaponId[] = []) {
    this.isOpen = true;
    this.items = [...items];
    this.currency = currency;
    this.cost = cost;
    this.credit.textContent = String(currency);
    this.status.textContent = '';
    this.status.classList.remove('warn');
    this.list.replaceChildren();
    this.items.forEach((id, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'st-card';
      b.dataset.id = id;
      const w = WEAPONS[id];
      b.innerHTML = `<span class="n">${i + 1}</span><span class="role">${ARMORY_ROLE[id] ?? 'Weapon'}</span><span class="name">${w.name}</span><span class="blurb">${w.blurb}</span>`;
      b.addEventListener('click', () => this.select(id));
      b.addEventListener('dblclick', () => this.acquire());
      this.list.append(b);
    });
    if (!this.items.length) {
      const empty = document.createElement('div');
      empty.className = 'st-empty';
      empty.textContent = 'No weapons available. All armory stock has been acquired.';
      this.list.append(empty);
    }
    this.root.classList.add('open');
    this.select(this.items[0] ?? null);
    this.setGrant(granted);
  }

  close() {
    this.isOpen = false;
    this.items = [];
    this.selected = null;
    this.setGrant([]);
    this.root.classList.remove('open');
  }

  /** Show the first-activation acquisition overlay, or hide it when there is nothing new. */
  private setGrant(granted: readonly WeaponId[]) {
    this.grantOpen = granted.length > 0;
    this.grant.classList.toggle('show', this.grantOpen);
    this.grantList.replaceChildren();
    if (!this.grantOpen) return;
    for (const id of granted) {
      const w = WEAPONS[id];
      const item = document.createElement('div');
      item.className = 'st-grant-item';
      item.innerHTML = `<span class="role">NEW WEAPON</span><span class="name">${w.name}</span><span class="blurb">${w.blurb}</span>`;
      this.grantList.append(item);
    }
  }

  private dismissGrant() {
    if (!this.grantOpen) return;
    this.setGrant([]);
  }

  private select(id: WeaponId | null) {
    this.selected = id;
    for (const el of this.list.querySelectorAll<HTMLElement>('.st-card')) el.classList.toggle('sel', el.dataset.id === id);
    if (id) {
      const can = this.currency >= this.cost;
      this.primary.disabled = !can;
      this.primary.textContent = can ? `Acquire · ${this.cost} requisition` : `Need ${this.cost} requisition`;
    } else {
      this.primary.disabled = true;
      this.primary.textContent = 'Acquire';
    }
    this.cb.onSelect(id);
  }

  private acquire() {
    if (!this.isOpen || !this.selected) return;
    if (this.currency < this.cost) {
      this.setStatus(`Requires ${this.cost} requisition.`, true);
      return;
    }
    if (!this.cb.onAcquire(this.selected)) this.setStatus('Acquisition failed.', true);
  }

  private setStatus(text: string, warn = false) {
    this.status.textContent = text;
    this.status.classList.toggle('warn', warn);
  }

  private onKey = (e: KeyboardEvent) => {
    if (!this.isOpen) return;
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (this.grantOpen) {
      if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        this.dismissGrant();
      }
      return;
    }
    if (e.code === 'Escape') {
      e.preventDefault();
      this.cb.onClose();
      return;
    }
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (digit) {
      const item = this.items[Number(digit[1]) - 1];
      if (item) {
        e.preventDefault();
        this.select(item);
      }
      return;
    }
    if (e.code === 'ArrowDown' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowLeft') {
      if (!this.items.length) return;
      e.preventDefault();
      const dir = e.code === 'ArrowDown' || e.code === 'ArrowRight' ? 1 : -1;
      const i = this.selected ? this.items.indexOf(this.selected) : -1;
      this.select(this.items[(i + dir + this.items.length) % this.items.length]);
      return;
    }
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      this.acquire();
    }
  };
}
