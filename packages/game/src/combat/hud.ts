// Combat HUD (DOM overlay): health/armor, weapon bar, ammo, hit marker, damage numbers, pickup text.
// Lives in #combat-hud so the page can hide it (e.g. while the editor is open).

import * as THREE from 'three/webgpu';
import { WEAPON_ORDER, WEAPONS, type WeaponId } from './weapons';

const css = `
#combat-hud { position: fixed; inset: 0; pointer-events: none; font: 600 14px/1.2 ui-monospace, Menlo, monospace; color: #dff; z-index: 5; }
#combat-hud .vitals { position: absolute; left: 24px; bottom: 20px; display: flex; gap: 24px; text-shadow: 0 0 8px currentColor; }
#combat-hud .vital b { display: block; font-size: 42px; line-height: 1; }
#combat-hud .vital span { font-size: 11px; letter-spacing: 0.2em; opacity: 0.7; }
#combat-hud .hp { color: #4ff; } #combat-hud .hp.low { color: #f44; } #combat-hud .hp.over { color: #6af; }
#combat-hud .armor { color: #fd4; }
#combat-hud .weapon { position: absolute; right: 24px; bottom: 20px; text-align: right; color: #f6f; text-shadow: 0 0 8px currentColor; }
#combat-hud .weapon b { display: block; font-size: 42px; line-height: 1; }
#combat-hud .weapon span { font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; }
#combat-hud .bar { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; gap: 4px; opacity: 0; transition: opacity 0.3s; }
#combat-hud .bar.show { opacity: 1; transition: opacity 0.08s; }
#combat-hud .weapon.stowed { opacity: 0.45; }
#combat-hud .weapon .melee { display: block; margin-top: 4px; font-style: normal; font-size: 11px; color: #f88; letter-spacing: 0.1em; }
#combat-hud .slot { width: 64px; padding: 3px 4px; border: 1px solid #234; background: rgba(5, 8, 16, 0.6); font-size: 10px; opacity: 0.35; }
#combat-hud .slot.owned { opacity: 0.8; } #combat-hud .slot.cur { opacity: 1; border-color: #0ff; box-shadow: 0 0 8px #0ff; }
#combat-hud .slot .n { color: #0ff; } #combat-hud .slot .a { float: right; color: #9bb; }
#combat-hud .slot .name { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#combat-hud .hitmarker { position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; margin: -11px 0 0 -11px; opacity: 0; }
#combat-hud .hitmarker::before, #combat-hud .hitmarker::after { content: ''; position: absolute; left: 10px; top: 0; width: 2px; height: 22px; background: currentColor; }
#combat-hud .hitmarker::before { transform: rotate(45deg); } #combat-hud .hitmarker::after { transform: rotate(-45deg); }
#combat-hud .hitmarker.show { animation: hm 0.18s ease-out; }
@keyframes hm { 0% { opacity: 1; transform: scale(1.3); } 100% { opacity: 0; transform: scale(1); } }
#combat-hud .dmg { position: absolute; transform: translate(-50%, -50%); font-size: 16px; color: #ff5; text-shadow: 0 0 6px #f80; white-space: nowrap; }
#combat-hud .msg { position: absolute; left: 50%; bottom: 120px; transform: translateX(-50%); color: #8f8; text-shadow: 0 0 6px #0f0; transition: opacity 0.4s; }
#combat-hud .dirs { position: absolute; left: 50%; top: 50%; width: 0; height: 0; }
#combat-hud .dir { position: absolute; left: -36px; top: -5px; width: 72px; height: 10px; border-radius: 50% 50% 0 0 / 100% 100% 0 0; opacity: 0;
  background: radial-gradient(ellipse at 50% 100%, rgba(255, 40, 70, 0.95), rgba(255, 40, 70, 0) 70%); transform-origin: 36px 5px; }
#combat-hud .hurt { position: absolute; inset: 0; background: radial-gradient(transparent 55%, rgba(255, 0, 40, 0.35)); opacity: 0; transition: opacity 0.25s; }
`;

interface DamageNumber {
  el: HTMLDivElement;
  pos: THREE.Vector3;
  life: number;
}

export interface HudState {
  hp: number;
  armor: number;
  current: WeaponId;
  owned: Set<WeaponId>;
  ammo: Partial<Record<WeaponId, number>>;
  stowed: boolean;
  melee: string;
}

export class CombatHud {
  readonly root: HTMLDivElement;
  private hp: HTMLElement;
  private armor: HTMLElement;
  private weaponName: HTMLElement;
  private weaponAmmo: HTMLElement;
  private slots = new Map<WeaponId, HTMLDivElement>();
  private hitmarker: HTMLDivElement;
  private msg: HTMLDivElement;
  private hurt: HTMLDivElement;
  private numbers: DamageNumber[] = [];
  /** Active damage sources (world positions); frameIndicators folds them into four fixed direction arcs. */
  private hits: { from: THREE.Vector3; life: number; strength: number }[] = [];
  private dirEls: HTMLDivElement[] = [];
  private dirsRoot!: HTMLDivElement;
  private msgTimer = 0;
  private bar!: HTMLDivElement;
  private barTimer = 0;
  private weaponBox!: HTMLDivElement;

  constructor() {
    if (!document.getElementById('combat-hud-style')) {
      const style = document.createElement('style');
      style.id = 'combat-hud-style';
      style.textContent = css;
      document.head.append(style);
    }
    this.root = document.createElement('div');
    this.root.id = 'combat-hud';
    this.root.innerHTML = `
      <div class="hurt"></div>
      <div class="dirs"></div>
      <div class="vitals"><div class="vital hp"><b>100</b><span>HEALTH</span></div><div class="vital armor"><b>0</b><span>ARMOR</span></div></div>
      <div class="bar"></div>
      <div class="weapon"><b>∞</b><span></span><i class="melee"></i></div>
      <div class="hitmarker"></div>
      <div class="msg"></div>`;
    document.body.append(this.root);
    const q = (s: string) => this.root.querySelector(s) as HTMLDivElement;
    this.hp = q('.hp');
    this.armor = q('.armor');
    this.weaponAmmo = q('.weapon b');
    this.weaponName = q('.weapon span');
    this.hitmarker = q('.hitmarker');
    this.msg = q('.msg');
    this.hurt = q('.hurt');
    this.dirsRoot = q('.dirs');
    // Four fixed direction arcs: top (ahead), right, bottom (behind), left.
    for (let i = 0; i < 4; i++) {
      const el = document.createElement('div');
      el.className = 'dir';
      this.dirsRoot.append(el);
      this.dirEls.push(el);
    }
    const bar = q('.bar');
    this.bar = bar;
    this.weaponBox = q('.weapon');
    for (const id of WEAPON_ORDER) {
      const w = WEAPONS[id];
      const el = document.createElement('div');
      el.className = 'slot';
      el.innerHTML = `<span class="n">${w.slot}</span><span class="a"></span><span class="name">${w.name}</span>`;
      bar.append(el);
      this.slots.set(id, el);
    }
  }

  update(s: HudState) {
    (this.hp.firstChild as HTMLElement).textContent = String(Math.max(0, Math.ceil(s.hp)));
    this.hp.classList.toggle('low', s.hp <= 25);
    this.hp.classList.toggle('over', s.hp > 100);
    (this.armor.firstChild as HTMLElement).textContent = String(Math.ceil(s.armor));
    const w = WEAPONS[s.current];
    this.weaponName.textContent = s.stowed ? `${w.name} · stowed` : w.name;
    this.weaponAmmo.textContent = w.ammo ? String(s.ammo[s.current] ?? 0) : '∞';
    this.weaponBox.classList.toggle('stowed', s.stowed);
    (this.weaponBox.querySelector('.melee') as HTMLElement).textContent = `F · ${s.melee}`;
    for (const [id, el] of this.slots) {
      el.classList.toggle('owned', s.owned.has(id));
      el.classList.toggle('cur', id === s.current);
      (el.querySelector('.a') as HTMLElement).textContent = WEAPONS[id].ammo ? String(s.ammo[id] ?? 0) : '∞';
    }
  }

  /** Show the weapon bar briefly (on weapon switch). */
  showBar(seconds = 1.5) {
    this.bar.classList.add('show');
    this.barTimer = seconds;
  }

  hit(kill: boolean) {
    this.hitmarker.style.color = kill ? '#f33' : '#fff';
    this.hitmarker.classList.remove('show');
    void this.hitmarker.offsetWidth;
    this.hitmarker.classList.add('show');
  }

  /** Record where damage came from (world position); redraws as the camera turns. */
  damageFrom(from: THREE.Vector3, amount: number) {
    const near = this.hits.find((d) => d.from.distanceToSquared(from) < 4);
    const strength = Math.min(1, 0.35 + amount / 25);
    if (near) {
      near.life = 1.2;
      near.strength = Math.max(near.strength, strength);
      near.from.copy(from);
      return;
    }
    if (this.hits.length >= 8) this.hits.shift();
    this.hits.push({ from: from.clone(), life: 1.2, strength });
  }

  hurtFlash(amount: number) {
    this.hurt.style.opacity = String(Math.min(1, amount / 40));
    setTimeout(() => (this.hurt.style.opacity = '0'), 120);
  }

  message(text: string) {
    this.msg.textContent = text;
    this.msg.style.opacity = '1';
    this.msgTimer = 1.5;
  }

  damageNumber(pos: THREE.Vector3, amount: number) {
    // Merge rapid hits on the same spot (beam, machine gun) into one rising number
    const near = this.numbers.find((n) => n.life > 0.5 && n.pos.distanceToSquared(pos) < 1);
    if (near) {
      near.el.textContent = String(Math.round(Number(near.el.textContent) + amount));
      near.life = 0.8;
      return;
    }
    const el = document.createElement('div');
    el.className = 'dmg';
    el.textContent = String(Math.round(amount));
    this.root.append(el);
    this.numbers.push({ el, pos: pos.clone(), life: 0.8 });
  }

  /** Per rendered frame: move damage numbers, fade messages. */
  /**
   * Fold active damage sources into four fixed direction arcs around the reticle: top = ahead, right, bottom =
   * behind, left. Off-axis hits split their brightness between the two nearest arcs.
   */
  frameIndicators(dt: number, camera: THREE.Camera, playerPos: THREE.Vector3) {
    const fwd = camera.getWorldDirection(new THREE.Vector3()).setY(0);
    if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const radius = Math.min(innerWidth, innerHeight) * 0.14;
    const centers = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
    const step = Math.PI / 2;
    const channel = [0, 0, 0, 0];
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const d = this.hits[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.hits.splice(i, 1);
        continue;
      }
      const v = d.from.clone().sub(playerPos).setY(0);
      const angle = Math.atan2(v.dot(right), v.dot(fwd)); // 0 = ahead, positive = to the right
      const k = ((Math.round(angle / step) % 4) + 4) % 4;
      let delta = angle - centers[k]!;
      delta = Math.atan2(Math.sin(delta), Math.cos(delta)); // offset from nearest cardinal, within ±45°
      const lifeK = Math.min(1, d.life / 0.6) * d.strength;
      const wNear = Math.cos(delta);
      const wFar = Math.abs(Math.sin(delta));
      channel[k] = Math.max(channel[k]!, lifeK * wNear);
      if (wFar > 0.001) {
        const second = (k + (delta >= 0 ? 1 : 3)) % 4;
        channel[second] = Math.max(channel[second]!, lifeK * wFar);
      }
    }
    for (let i = 0; i < 4; i++) {
      const el = this.dirEls[i];
      if (!el) continue;
      el.style.opacity = String(Math.min(1, channel[i]!));
      el.style.transform = `rotate(${centers[i]!}rad) translateY(${-radius}px)`;
    }
  }

  frame(dt: number, camera: THREE.Camera) {
    const w = innerWidth,
      h = innerHeight;
    const v = new THREE.Vector3();
    for (let i = this.numbers.length - 1; i >= 0; i--) {
      const n = this.numbers[i];
      n.life -= dt;
      n.pos.y += dt * 1.2;
      v.copy(n.pos).project(camera);
      const visible = v.z < 1 && n.life > 0;
      n.el.style.display = visible ? '' : 'none';
      n.el.style.left = `${((v.x + 1) / 2) * w}px`;
      n.el.style.top = `${((1 - v.y) / 2) * h}px`;
      n.el.style.opacity = String(Math.min(1, n.life * 2));
      if (n.life <= 0) {
        n.el.remove();
        this.numbers.splice(i, 1);
      }
    }
    if (this.barTimer > 0) {
      this.barTimer -= dt;
      if (this.barTimer <= 0) this.bar.classList.remove('show');
    }
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) this.msg.style.opacity = '0';
    }
  }
}
