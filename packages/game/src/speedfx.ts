// Sense-of-speed effects, ten of them, each switched on its own so they can be layered and compared.
// All scale with one eased amount, linear in horizontal speed: 0 at speedFxTuning.minSpeed (m/s), 1 at maxSpeed.
// On by default: vignette, blur (capped by blurMax), dolly (dollyMax) and motes (only from moteMinSpeed).
//
// Screen (post pass, engine render/speedFx.ts): lines, blur, chroma, vignette, glow, scan.
// World / camera (here):
//   motes   streaks of light hanging in the air around the camera, stretched along the player's velocity
//   ghosts  afterimages: fading cyan copies of the player left behind
//   shake   a fine high-frequency rumble of the camera (position + roll; the aim is untouched)
//   dolly   the camera arm pulls back with speed (the character shrinks a little: the world rushes past)
//
// Choose in the "speed fx" drawer of the dev overlay (/editor, while playing; Alt+1..0 toggle too), __sandbox.speedFx,
// or MCP tuning_set { speedFx: { lines: true, strength: 1 } }. The choice is kept in localStorage (ogj-speedfx-v3).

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
  minSpeed: 0,
  /** Speed (m/s) where they're at full strength. */
  maxSpeed: 100,
  /** Zoom blur weight at full amount. */
  blurMax: 0.2,
  /** Overall multiplier. */
  strength: 1,
  /** How fast the amount follows speed (per second): eases, so a bump doesn't flicker it. */
  ease: 4,
  /** Dolly: extra arm length (m) at full amount. */
  dollyMax: 0.7,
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
  moteMinSpeed: 75,
  moteRange: 22,
  moteStretch: 0.05,
  moteWidth: 0.035,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const STORAGE_KEY = 'ogj-speedfx-v3';
const MOTES = 18; // about 2-5 on screen at a time
/** Motes closer than this (m) to the camera aren't drawn. */
const NEAR_MOTE = 5;
const GHOSTS = 10;

const DEFAULT_ON: readonly SpeedFxKind[] = ['vignette', 'blur', 'dolly', 'motes'];
const defaultTable = () => Object.fromEntries(SPEED_FX.map((k) => [k, DEFAULT_ON.includes(k)])) as Record<SpeedFxKind, boolean>;

export class SpeedFx {
  readonly on: Record<SpeedFxKind, boolean> = defaultTable();
  /** Preview: force the amount (0..1) regardless of speed (null = from speed). */
  force: number | null = null;
  /** Current eased amount 0..1 (× strength). */
  amount = 0;
  readonly group = new THREE.Group();
  /** The dev overlay drawer is expanded. */
  private drawerOpen = false;
  private boxes: HTMLInputElement[] = [];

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
  /** Eased 0..1: on at moteMinSpeed and above. */
  private moteGate = 0;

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

  /** Load the saved choice (the defaults when there is none). */
  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { on?: Partial<Record<SpeedFxKind, boolean>>; strength?: number; open?: boolean } | null;
      for (const k of SPEED_FX) if (typeof saved?.on?.[k] === 'boolean') this.on[k] = saved.on[k]!;
      if (typeof saved?.strength === 'number') speedFxTuning.strength = saved.strength;
      this.drawerOpen = saved?.open === true;
    } catch {
      /* no saved choice */
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ on: this.on, strength: speedFxTuning.strength, open: this.drawerOpen }));
    } catch {
      /* private mode */
    }
  }

  set(kind: SpeedFxKind, on: boolean) {
    this.on[kind] = on;
    const box = this.boxes[SPEED_FX.indexOf(kind)];
    if (box) box.checked = on;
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
    const target = this.force ?? THREE.MathUtils.clamp((horizontalSpeed - t.minSpeed) / (t.maxSpeed - t.minSpeed), 0, 1);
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
    p.blur.value = this.on.blur ? t.blurMax : 0;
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

    const moteSpeed = this.force === null ? horizontalSpeed : this.force * t.maxSpeed;
    this.moteGate += ((moteSpeed >= t.moteMinSpeed ? 1 : 0) - this.moteGate) * Math.min(1, dt * t.ease);
    this.updateMotes(dt, camera, velocity, a * this.moteGate);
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

  /**
   * Collapsible drawer in the dev overlay (top right, like a lil-gui folder): click the title to open it, then toggle
   * effects. Shown only where the dev overlay is (body.dev-overlay, not while editing: index.html). Alt+1..0 toggle too.
   */
  drawer(): HTMLElement {
    const el = document.createElement('div');
    el.id = 'speedfx-drawer';
    el.classList.toggle('open', this.drawerOpen);
    const title = document.createElement('button');
    title.className = 'title';
    const on = () => SPEED_FX.filter((k) => this.on[k]).length;
    const label = () => (title.textContent = `speed fx  ${on()}/${SPEED_FX.length}`);
    title.onclick = () => {
      this.drawerOpen = !this.drawerOpen;
      el.classList.toggle('open', this.drawerOpen);
      this.save();
    };
    const body = document.createElement('div');
    body.className = 'body';
    el.append(title, body);
    this.boxes = SPEED_FX.map((k, i) => {
      const row = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = this.on[k];
      box.onchange = () => {
        this.set(k, box.checked);
        label();
      };
      const key = document.createElement('span');
      key.className = 'key';
      key.textContent = `⌥${(i + 1) % 10}`;
      row.append(box, ` ${SPEED_FX_LABELS[k]}`, key);
      body.append(row);
      return box;
    });
    const buttons = document.createElement('div');
    buttons.className = 'buttons';
    for (const [text, value] of [['all', true], ['none', false]] as const) {
      const b = document.createElement('button');
      b.textContent = text;
      b.onclick = () => {
        for (const k of SPEED_FX) this.set(k, value);
        label();
      };
      buttons.append(b);
    }
    body.append(buttons);
    const slider = (name: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void) => {
      const row = document.createElement('label');
      row.className = 'slider';
      const r = document.createElement('input');
      r.type = 'range';
      r.min = String(min);
      r.max = String(max);
      r.step = String(step);
      r.value = String(get());
      const out = document.createElement('span');
      out.textContent = get().toFixed(2);
      r.oninput = () => {
        set(Number(r.value));
        out.textContent = Number(r.value).toFixed(2);
      };
      row.append(name, r, out);
      body.append(row);
    };
    slider('strength', 0, 2, 0.05, () => speedFxTuning.strength, (v) => {
      speedFxTuning.strength = v;
      this.save();
    });
    // Preview: show the effects at this amount standing still (0 = from speed)
    slider('preview', 0, 1, 0.05, () => this.force ?? 0, (v) => (this.force = v > 0 ? v : null));
    label();
    addEventListener('keydown', (e) => {
      if (!e.altKey || !/^Digit\d$/.test(e.code)) return;
      const k = SPEED_FX[(Number(e.code.slice(5)) + 9) % 10];
      this.set(k, !this.on[k]);
      label();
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
