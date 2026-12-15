// Sense-of-speed effects, ten of them, each switched on its own so they can be layered and compared.
// All scale with one eased amount: 0 below speedFxTuning.minSpeed (horizontal m/s), 1 at maxSpeed.
//
// Screen (post pass, engine render/speedFx.ts): lines, blur, chroma, vignette, glow, scan.
// World / camera (here):
//   motes   streaks of light hanging in the air around the camera, stretched along the player's velocity
//   ghosts  afterimages: fading cyan copies of the player left behind
//   shake   a fine high-frequency rumble of the camera (position + roll; the aim is untouched)
//   dolly   the camera arm pulls back with speed (the character shrinks a little: the world rushes past)
//
// Choose: ?speedfx=all | none | lines,blur,... (also shows the toggle panel), __sandbox.speedFx, MCP
// tuning_set { speedFx: { lines: true, strength: 1 } }. The choice is kept in localStorage (ogj-speedfx-v1).

import * as THREE from 'three/webgpu';
import { abs, attribute, dot, float, normalView, positionViewDirection, uniform, vec3, vec4 } from 'three/tsl';
import { speedPost } from '@game/engine';
import type { ThirdPersonCamera } from './camera';

export const SPEED_FX = ['lines', 'blur', 'chroma', 'vignette', 'glow', 'scan', 'motes', 'ghosts', 'shake', 'dolly'] as const;
export type SpeedFxKind = (typeof SPEED_FX)[number];

export const SPEED_FX_LABELS: Record<SpeedFxKind, string> = {
  lines: 'Speed lines',
  blur: 'Zoom blur',
  chroma: 'Chromatic split',
  vignette: 'Vignette',
  glow: 'Neon edge glow',
  scan: 'Data glitch',
  motes: 'Air streaks',
  ghosts: 'Afterimages',
  shake: 'Camera rumble',
  dolly: 'Camera pull-back',
};

export const speedFxTuning = {
  /** Horizontal speed (m/s) where the effects start (run speed is 10). */
  minSpeed: 14,
  /** Speed (m/s) where they're at full strength. */
  maxSpeed: 38,
  /** Overall multiplier. */
  strength: 1,
  /** How fast the amount follows speed (per second): eases, so a bump doesn't flicker it. */
  ease: 4,
  /** Dolly: extra arm length (m) at full amount. */
  dollyMax: 1.4,
  /** Shake: position amplitude (m) and roll (degrees) at full amount. */
  shakePos: 0.035,
  shakeRoll: 0.5,
  /**
   * Ghosts: a copy every ghostSpacing m travelled, fading out over ghostTrail m behind the player (kept short: the
   * chase camera is behind, so a longer trail lands right in front of the lens) or ghostLife s.
   */
  ghostSpacing: 0.4,
  ghostTrail: 2.6,
  ghostLife: 0.3,
  /** Motes: box half-size around the camera (m), streak length per m/s (s), width (m). */
  moteRange: 22,
  moteStretch: 0.05,
  moteWidth: 0.035,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const STORAGE_KEY = 'ogj-speedfx-v1';
const MOTES = 220;
/** Motes closer than this (m) to the camera aren't drawn. */
const NEAR_MOTE = 5;
const GHOSTS = 10;

const offTable = () => Object.fromEntries(SPEED_FX.map((k) => [k, false])) as Record<SpeedFxKind, boolean>;

export class SpeedFx {
  readonly on: Record<SpeedFxKind, boolean> = offTable();
  /** Preview: force the amount (0..1) regardless of speed (null = from speed). */
  force: number | null = null;
  /** Current eased amount 0..1 (× strength). */
  amount = 0;
  readonly group = new THREE.Group();

  private time = 0;
  private focus = new THREE.Vector2(0.5, 0.5);
  private shakeT = 0;

  // motes
  private motes = new Float32Array(MOTES * 3);
  private moteSeeded = false;
  private moteGeo = new THREE.BufferGeometry();
  private motePos = new Float32Array(MOTES * 4 * 3);
  private moteMesh: THREE.Mesh;
  private moteAmount = uniform(0);

  // ghosts
  private ghostMesh: THREE.InstancedMesh;
  private ghostAge = new Float32Array(GHOSTS).fill(Infinity);
  private ghostMat = new Array(GHOSTS).fill(null).map(() => new THREE.Matrix4());
  private ghostNext = 0;
  private ghostLast = new THREE.Vector3(Infinity, 0, 0);

  constructor(ghostGeometry: THREE.BufferGeometry) {
    this.group.name = 'speedfx';

    // Motes: quads (4 verts each) rebuilt on the CPU every frame, head bright, tail dark (additive)
    this.moteGeo.setAttribute('position', new THREE.BufferAttribute(this.motePos, 3).setUsage(THREE.DynamicDrawUsage));
    const fade = new Float32Array(MOTES * 4);
    const index: number[] = [];
    for (let i = 0; i < MOTES; i++) {
      fade.set([1, 1, 0, 0], i * 4);
      const b = i * 4;
      index.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
    }
    this.moteGeo.setAttribute('fade', new THREE.BufferAttribute(fade, 1));
    this.moteGeo.setIndex(index);
    const moteMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const fadeNode: N = attribute('fade', 'float');
    moteMat.colorNode = vec4(vec3(0.55, 0.95, 1.4).mul(fadeNode).mul(this.moteAmount), 1);
    this.moteMesh = new THREE.Mesh(this.moteGeo, moteMat);
    this.moteMesh.frustumCulled = false;
    this.moteMesh.name = 'speedfx-motes';
    this.group.add(this.moteMesh);

    // Ghosts: one instanced mesh of the player's shape, additive, brightness per instance (instance color)
    const ghostMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    // Glowing silhouette: bright at the outline, faint across the face (× instance color = brightness)
    const facing: N = abs(dot(normalView, positionViewDirection));
    const rim: N = float(1).sub(facing);
    ghostMat.colorNode = vec4(vec3(rim.mul(rim).mul(1.6).add(0.06)), 1);
    this.ghostMesh = new THREE.InstancedMesh(ghostGeometry, ghostMat, GHOSTS);
    this.ghostMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < GHOSTS; i++) this.ghostMesh.setColorAt(i, new THREE.Color(0, 0, 0));
    this.ghostMesh.frustumCulled = false;
    this.ghostMesh.name = 'speedfx-ghosts';
    this.group.add(this.ghostMesh);
    // Visible until the first update: the shader warm-up (drawn with everything else) compiles them
  }

  /** Load the saved choice, then apply a ?speedfx= list over it ('all', 'none', or names). */
  load(param: string | null) {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { on?: Partial<Record<SpeedFxKind, boolean>>; strength?: number } | null;
      for (const k of SPEED_FX) if (typeof saved?.on?.[k] === 'boolean') this.on[k] = saved.on[k]!;
      if (typeof saved?.strength === 'number') speedFxTuning.strength = saved.strength;
    } catch {
      /* no saved choice */
    }
    if (param === null || param === '' || param === '1') return;
    const names = param === 'all' ? [...SPEED_FX] : param === 'none' ? [] : param.split(',').map((s) => s.trim());
    for (const k of SPEED_FX) this.on[k] = names.includes(k);
    this.save();
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ on: this.on, strength: speedFxTuning.strength }));
    } catch {
      /* private mode */
    }
  }

  set(kind: SpeedFxKind, on: boolean) {
    this.on[kind] = on;
    this.save();
  }

  /**
   * Per rendered frame, after the camera rig placed the camera (and before rendering). `dt` 0 = paused (nothing
   * moves, the amount holds). `body` is the player's mesh (ghosts copy its pose).
   */
  update(dt: number, camera: THREE.PerspectiveCamera, rig: ThirdPersonCamera, velocity: { x: number; y: number; z: number }, horizontalSpeed: number, body: THREE.Object3D) {
    const t = speedFxTuning;
    this.group.visible = true;
    this.time += dt;
    const target = this.force ?? THREE.MathUtils.smoothstep(horizontalSpeed, t.minSpeed, t.maxSpeed);
    this.amount += (target * t.strength - this.amount) * Math.min(1, dt * t.ease);
    if (this.force !== null) this.amount = this.force * t.strength;
    const a = this.amount;

    // Focus: the screen point the player is moving toward (center when moving backward / slowly)
    const vel = _v.set(velocity.x, velocity.y, velocity.z);
    const fwd = camera.getWorldDirection(_f);
    let fx = 0.5,
      fy = 0.5;
    if (vel.lengthSq() > 1 && vel.dot(fwd) > 0.2 * vel.length()) {
      _p.copy(camera.position).addScaledVector(vel.normalize(), 10).project(camera);
      fx = THREE.MathUtils.clamp(_p.x * 0.5 + 0.5, 0.2, 0.8);
      fy = THREE.MathUtils.clamp(0.5 - _p.y * 0.5, 0.25, 0.75);
    }
    const k = Math.min(1, dt * 5);
    this.focus.x += (fx - this.focus.x) * k;
    this.focus.y += (fy - this.focus.y) * k;

    const p = speedPost;
    p.amount.value = a;
    p.time.value = this.time;
    p.focus.value.copy(this.focus);
    p.lines.value = this.on.lines ? 1 : 0;
    p.blur.value = this.on.blur ? 1 : 0;
    p.chroma.value = this.on.chroma ? 1 : 0;
    p.vignette.value = this.on.vignette ? 1 : 0;
    p.glow.value = this.on.glow ? 1 : 0;
    p.scan.value = this.on.scan ? 1 : 0;

    // Dolly: read by the rig next frame (eases with the amount)
    rig.dolly = this.on.dolly ? a * t.dollyMax : 0;

    // Shake: smooth noise from a few sines (deterministic, no allocation)
    if (this.on.shake && a > 0.001) {
      this.shakeT += dt;
      const s = this.shakeT;
      const n = (f: number, o: number) => Math.sin(s * f + o) * 0.6 + Math.sin(s * f * 2.31 + o * 1.7) * 0.4; // ~10-25 Hz
      const amp = t.shakePos * a * a;
      _r.setFromMatrixColumn(camera.matrixWorld, 0);
      _u.setFromMatrixColumn(camera.matrixWorld, 1);
      camera.position.addScaledVector(_r, n(61, 0) * amp).addScaledVector(_u, n(71, 2.1) * amp);
      camera.rotateZ(THREE.MathUtils.degToRad(n(47, 4.2) * t.shakeRoll * a * a));
      camera.updateMatrixWorld();
    }

    this.updateMotes(dt, camera, velocity, a);
    this.updateGhosts(dt, camera, body, a, horizontalSpeed);
  }

  private updateMotes(dt: number, camera: THREE.Camera, velocity: { x: number; y: number; z: number }, a: number) {
    const on = this.on.motes && a > 0.001;
    this.moteMesh.visible = on;
    this.moteAmount.value = a;
    if (!on) return;
    const R = speedFxTuning.moteRange;
    const c = camera.position;
    const m = this.motes;
    if (!this.moteSeeded) {
      for (let i = 0; i < MOTES; i++) {
        m[i * 3] = c.x + (Math.random() * 2 - 1) * R;
        m[i * 3 + 1] = c.y + (Math.random() * 2 - 1) * R * 0.5;
        m[i * 3 + 2] = c.z + (Math.random() * 2 - 1) * R;
      }
      this.moteSeeded = true;
    }
    // Streak: from the mote back along the velocity (what a long exposure would see), facing the camera
    const len = speedFxTuning.moteStretch;
    const w = speedFxTuning.moteWidth;
    const pos = this.motePos;
    for (let i = 0; i < MOTES; i++) {
      // Wrap into the box around the camera (the opposite face: motes stream in from ahead)
      for (let ax = 0; ax < 3; ax++) {
        const half = ax === 1 ? R * 0.5 : R;
        const cc = ax === 0 ? c.x : ax === 1 ? c.y : c.z;
        const v = m[i * 3 + ax] - cc + half;
        m[i * 3 + ax] = cc - half + (((v % (2 * half)) + 2 * half) % (2 * half));
      }
      _h.set(m[i * 3], m[i * 3 + 1], m[i * 3 + 2]);
      const b = i * 12;
      // Too close to the camera: a streak would fill the screen
      if (_h.distanceToSquared(c) < NEAR_MOTE * NEAR_MOTE) {
        pos.fill(0, b, b + 12);
        continue;
      }
      _t.copy(_h).addScaledVector(_v.set(velocity.x, velocity.y, velocity.z), -len);
      _d.subVectors(_h, _t);
      _s.subVectors(_h, c).cross(_d);
      if (_s.lengthSq() < 1e-8) _s.set(0, 1, 0);
      _s.setLength(w * 0.5);
      pos[b] = _h.x + _s.x; pos[b + 1] = _h.y + _s.y; pos[b + 2] = _h.z + _s.z;
      pos[b + 3] = _h.x - _s.x; pos[b + 4] = _h.y - _s.y; pos[b + 5] = _h.z - _s.z;
      pos[b + 6] = _t.x + _s.x; pos[b + 7] = _t.y + _s.y; pos[b + 8] = _t.z + _s.z;
      pos[b + 9] = _t.x - _s.x; pos[b + 10] = _t.y - _s.y; pos[b + 11] = _t.z - _s.z;
    }
    (this.moteGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    void dt;
  }

  private updateGhosts(dt: number, camera: THREE.Camera, body: THREE.Object3D, a: number, speed: number) {
    const on = this.on.ghosts;
    const mesh = this.ghostMesh;
    if (!on) {
      mesh.visible = false;
      this.ghostAge.fill(Infinity);
      return;
    }
    mesh.visible = true;
    const t = speedFxTuning;
    body.updateMatrixWorld();
    const here = _h.setFromMatrixPosition(body.matrixWorld);
    if (dt > 0 && a > 0.05 && speed > t.minSpeed && here.distanceTo(this.ghostLast) >= t.ghostSpacing) {
      this.ghostLast.copy(here);
      this.ghostMat[this.ghostNext].copy(body.matrixWorld);
      this.ghostAge[this.ghostNext] = 0;
      this.ghostNext = (this.ghostNext + 1) % GHOSTS;
    }
    const playerDist = here.distanceTo(camera.position);
    for (let i = 0; i < GHOSTS; i++) {
      this.ghostAge[i] += dt;
      const behind = _t.setFromMatrixPosition(this.ghostMat[i]).distanceTo(here);
      const life = Math.min(1 - this.ghostAge[i] / t.ghostLife, 1 - behind / t.ghostTrail);
      // Copies nearer the lens than the player fade out (they'd fill the screen): the trail shows off to the sides
      const near = THREE.MathUtils.smoothstep(_t.distanceTo(camera.position), playerDist * 0.75, playerDist * 0.95);
      // Fade in over the first half meter too: a copy on top of the player only washes it out
      const out = THREE.MathUtils.smoothstep(behind, 0.2, 0.7);
      const f = life > 0 ? life * life * out * a * 0.32 * near : 0;
      mesh.setMatrixAt(i, f > 0 ? this.ghostMat[i] : ZERO);
      mesh.setColorAt(i, _c.setRGB(0.1 * f, 0.8 * f, 1.0 * f));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /** No effects (the editor view): screen overlays off, camera untouched. */
  idle() {
    speedPost.amount.value = 0;
    this.group.visible = false;
  }

  /** Small checkbox panel (top right) to switch the effects live. Returns its element. */
  panel(): HTMLElement {
    const el = document.createElement('div');
    el.id = 'speedfx-panel';
    el.style.cssText =
      'position:fixed;top:12px;right:12px;z-index:50;padding:10px 12px;background:rgba(5,10,20,.82);border:1px solid #0ff4;' +
      'font:12px/1.6 ui-monospace,monospace;color:#bff;border-radius:6px;user-select:none';
    const title = document.createElement('div');
    title.textContent = 'speed fx';
    title.style.cssText = 'color:#0ff;margin-bottom:4px';
    el.append(title);
    SPEED_FX.forEach((k, i) => {
      const row = document.createElement('label');
      row.style.cssText = 'display:block;cursor:pointer';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = this.on[k];
      box.onchange = () => this.set(k, box.checked);
      row.append(box, ` ${(i + 1) % 10} ${SPEED_FX_LABELS[k]}`);
      el.append(row);
    });
    const mk = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void) => {
      const row = document.createElement('label');
      row.style.cssText = 'display:block;margin-top:4px';
      const r = document.createElement('input');
      r.type = 'range';
      r.min = String(min);
      r.max = String(max);
      r.step = String(step);
      r.value = String(get());
      r.style.cssText = 'width:110px;vertical-align:middle';
      r.oninput = () => set(Number(r.value));
      row.append(`${label} `, r);
      el.append(row);
    };
    mk('strength', 0, 2, 0.05, () => speedFxTuning.strength, (v) => {
      speedFxTuning.strength = v;
      this.save();
    });
    mk('preview', 0, 1, 0.05, () => this.force ?? 0, (v) => (this.force = v > 0 ? v : null));
    const hint = document.createElement('div');
    hint.textContent = 'Alt+1..0 toggles';
    hint.style.cssText = 'color:#6aa;margin-top:4px';
    el.append(hint);
    // Alt+digit toggles (works while the mouse is captured); keeps the checkboxes in step
    addEventListener('keydown', (e) => {
      if (!e.altKey || !/^Digit\d$/.test(e.code)) return;
      const n = Number(e.code.slice(5));
      const k = SPEED_FX[(n + 9) % 10];
      this.set(k, !this.on[k]);
      (el.querySelectorAll('input[type=checkbox]')[(n + 9) % 10] as HTMLInputElement).checked = this.on[k];
      e.preventDefault();
    });
    document.body.append(el);
    return el;
  }

  state() {
    return { on: { ...this.on }, amount: +this.amount.toFixed(3), force: this.force, tuning: { ...speedFxTuning } };
  }
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _v = new THREE.Vector3();
const _f = new THREE.Vector3();
const _p = new THREE.Vector3();
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _h = new THREE.Vector3();
const _t = new THREE.Vector3();
const _d = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
