// In-game level editor (dev builds only). Toggle with the backquote key.
// Edits go through History (undo/redo) into ZoneRuntime, so the game, the editor and the MCP server
// all see the same live zone. Save writes content/zones/<id>/zone.json via the Vite dev plugin.

import * as THREE from 'three/webgpu';
import type { Physics } from '@game/box3d-wasm';
import { parseEntity, type Entity, type EntityType, type ZoneChange, type ZoneRuntime } from '@game/engine';
import { CurveTool } from './curve-tool';
import { Gizmo } from './gizmo';
import { History } from './history';
import { button, renderInspector } from './inspector';
import { css } from './styles';

export interface EditorHost {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  physics: Physics;
  zone(): ZoneRuntime;
  /** The gameplay camera; the editor starts from its view the first time it opens. */
  gameCamera: THREE.PerspectiveCamera;
  /** Leave the editor and play from this spot. */
  play(position: { x: number; y: number; z: number }, yaw: number): void;
  onOpenChange?(open: boolean): void;
}

type Vec3 = [number, number, number];

const SESSION_KEY = 'game-editor';
const PALETTE: { type: EntityType; label: string }[] = [
  { type: 'box', label: 'Box' },
  { type: 'ramp', label: 'Surf ramp' },
  { type: 'curveRamp', label: 'Curve ramp' },
  { type: 'jumpPad', label: 'Jump pad' },
  { type: 'accelZone', label: 'Accel zone' },
  { type: 'dynamicBox', label: 'Crate' },
  { type: 'spawn', label: 'Spawn' },
];
const HELP =
  'RMB drag look · RMB+WASD fly, Space up, Shift down (wheel = speed) · LMB select · drag arrows/squares to move, arcs to rotate · F focus · ' +
  'N draw curve points · Del delete · ⌘D duplicate · ⌘Z / ⇧⌘Z undo/redo · ⌘S save · P play here · ` close';

const VIEW_DISTANCE_SCALE = 2;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export class Editor {
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.05, 2000);
  active = false;
  selected: string | null = null;
  dirty = false;

  private yaw = 0;
  private pitch = -0.3;
  private hasView = false;
  private speed = 15;
  private looking = false;
  private keys = new Set<string>();
  private down: { x: number; y: number } | null = null;
  private picking: { id: string; key: string } | null = null;
  private snap = true;
  private space: 'world' | 'local' = 'world';
  private gizmo: Gizmo;
  private curve: CurveTool;
  private selBox = new THREE.BoxHelper(new THREE.Object3D(), 0x00ffff);
  private raycaster = new THREE.Raycaster();
  private history: History;
  private unsubscribe?: () => void;
  private refreshQueued = false;
  private persistT = 0;
  /** Game fog range, restored when the editor closes (the editor sees VIEW_DISTANCE_SCALE times further). */
  private gameFog: { near: number; far: number } | null = null;
  private ui!: {
    root: HTMLDivElement;
    list: HTMLDivElement;
    filter: HTMLInputElement;
    inspector: HTMLDivElement;
    toast: HTMLDivElement;
    buttons: Record<string, HTMLButtonElement>;
    save: HTMLButtonElement;
  };
  /** True if the editor was open before a page reload; the host should call open(). */
  readonly restoreOpen: boolean;

  constructor(private host: EditorHost) {
    const canvas = host.renderer.domElement;
    this.history = new History(() => host.zone());
    this.history.onChange = () => this.updateToolbar();

    this.gizmo = new Gizmo(this.camera, canvas, {
      onChange: () => (this.gizmo.object === this.curve.proxy ? this.curve.dragControl() : this.selBox.update()),
      onCommit: () => (this.gizmo.object === this.curve.proxy ? this.curve.commitDrag() : this.commitGizmo()),
    });
    this.gizmo.enabled = false;
    host.scene.add(this.gizmo.root);
    this.curve = new CurveTool({
      zone: () => host.zone(),
      history: this.history,
      camera: this.camera,
      dom: canvas,
      keys: this.keys,
      toast: (m, e) => this.toast(m, e),
      controlChanged: () => {
        this.reattach();
        this.queueRefresh();
      },
    });
    host.scene.add(this.curve.overlay, this.curve.proxy);
    this.selBox.visible = false;
    host.scene.add(this.selBox);
    this.applySnap();
    this.raycaster.params.Line = { threshold: 0.2 };

    this.buildUI();
    this.restoreOpen = this.restoreSession();
    this.attachZone(host.zone());

    canvas.addEventListener('pointerdown', this.onPointerDown);
    addEventListener('pointermove', this.onPointerMove);
    addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    addEventListener('keydown', this.onKeyDown);
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  // ---------------------------------------------------------------------------------------------
  // Lifecycle

  /** Call after the host replaces its ZoneRuntime (e.g. zone.load). */
  attachZone(zone: ZoneRuntime) {
    this.unsubscribe?.();
    this.unsubscribe = zone.onChange((c) => this.onZoneChange(c));
    this.history.clear();
    this.dirty = false;
    if (this.selected && !zone.entities.has(this.selected)) this.selected = null;
    this.reattach();
    this.queueRefresh();
  }

  toggle() {
    if (this.active) this.close();
    else this.open();
  }

  open() {
    if (this.active) return;
    this.active = true;
    if (!this.hasView) this.copyGameView();
    this.host.zone().resetDynamics();
    const fog = this.host.scene.fog;
    if (fog instanceof THREE.Fog) {
      this.gameFog = { near: fog.near, far: fog.far };
      fog.near *= VIEW_DISTANCE_SCALE;
      fog.far *= VIEW_DISTANCE_SCALE;
    }
    this.ui.root.style.display = '';
    this.gizmo.enabled = true;
    this.reattach();
    this.queueRefresh();
    if (document.pointerLockElement) document.exitPointerLock();
    this.host.onOpenChange?.(true);
    this.persist();
  }

  close() {
    if (!this.active) return;
    this.active = false;
    this.looking = false;
    this.picking = null;
    this.ui.root.style.display = 'none';
    const fog = this.host.scene.fog;
    if (fog instanceof THREE.Fog && this.gameFog) {
      fog.near = this.gameFog.near;
      fog.far = this.gameFog.far;
      this.gameFog = null;
    }
    this.curve.drawing = false;
    this.curve.sync(null);
    this.gizmo.enabled = false;
    this.gizmo.detach();
    this.selBox.visible = false;
    this.host.onOpenChange?.(false);
    this.persist();
  }

  /** Per rendered frame while active. */
  update(dt: number) {
    const size = this.host.renderer.getSize(new THREE.Vector2());
    if (size.y > 0 && this.camera.aspect !== size.x / size.y) {
      this.camera.aspect = size.x / size.y;
      this.camera.updateProjectionMatrix();
    }
    if (this.looking) {
      const k = this.keys;
      const f = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
      const r = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
      // Space = up, Shift = down (world vertical). Fly speed is set with the mouse wheel.
      const u = (k.has('Space') ? 1 : 0) - (k.has('ShiftLeft') || k.has('ShiftRight') ? 1 : 0);
      const mult = 1;
      if (f || r || u) {
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        this.camera.position
          .addScaledVector(fwd, f * this.speed * mult * dt)
          .addScaledVector(right, r * this.speed * mult * dt)
          .addScaledVector(new THREE.Vector3(0, 1, 0), u * this.speed * mult * dt);
      }
    }
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
    if (this.curve.hasControl && !this.gizmo.dragging) this.curve.placeProxy();
    this.curve.update();
    this.gizmo.update();
    if (this.selBox.visible) this.selBox.update();
    this.persistT += dt;
    if (this.persistT > 1) {
      this.persistT = 0;
      this.persist();
    }
  }

  /** Point the editor camera (MCP / tools). */
  setView(position?: Vec3, lookAt?: Vec3) {
    if (position) this.camera.position.set(...position);
    if (lookAt) {
      const d = new THREE.Vector3(...lookAt).sub(this.camera.position).normalize();
      this.yaw = Math.atan2(-d.x, -d.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    }
    this.hasView = true;
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  state() {
    const p = this.camera.position;
    return {
      open: this.active,
      selected: this.selected,
      dirty: this.dirty,
      camera: { position: [r2(p.x), r2(p.y), r2(p.z)], yaw: r3(this.yaw), pitch: r3(this.pitch) },
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Editing

  select(id: string | null) {
    if (id && !this.host.zone().entities.has(id)) throw new Error(`No entity "${id}"`);
    if (id !== null && id === this.selected && this.curve.hasControl) {
      // Clicking the curve ramp itself while editing a point goes back to editing the whole ramp
      this.curve.selectControl(null);
      return;
    }
    this.selected = id;
    this.picking = null;
    this.reattach();
    this.queueRefresh();
  }

  spawn(type: EntityType) {
    const zone = this.host.zone();
    const cam = this.camera;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const hit = this.host.physics.raycast(cam.position, { x: dir.x * 80, y: dir.y * 80, z: dir.z * 80 });
    const p = hit
      ? new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z)
      : cam.position.clone().addScaledVector(dir, 12);
    const yawDeg = r2(THREE.MathUtils.radToDeg(this.yaw));
    const at = (lift = 0): Vec3 => [r2(p.x), r2(p.y + lift), r2(p.z)];
    const id = zone.uniqueId(type === 'dynamicBox' ? 'crate' : type.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));
    let def: Record<string, unknown>;
    switch (type) {
      case 'box':
        def = { size: [4, 1, 4], position: at(0.5) };
        break;
      case 'ramp':
        def = { length: 30, halfWidth: 5, angle: 60, position: at(), rotation: [0, yawDeg, 0] };
        break;
      case 'curveRamp':
        // A drop, a turn and a rise: a starting shape to edit
        def = {
          position: at(),
          rotation: [0, yawDeg, 0],
          points: [
            { p: [0, 14, 0], out: [0, -2, -12] },
            { p: [6, 4, -40], in: [-4, 0, 12], out: [4, 0, -12] },
            { p: [30, 12, -70], in: [-12, -2, 4] },
          ],
        };
        break;
      case 'jumpPad': {
        const ahead = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).multiplyScalar(15).add(p);
        def = { position: at(), target: [r2(ahead.x), r2(ahead.y), r2(ahead.z)], apex: 4 };
        break;
      }
      case 'accelZone':
        def = { position: at(2), rotation: [0, yawDeg, 0], size: [4, 4, 8], speed: 25 };
        break;
      case 'dynamicBox':
        def = { position: at(0.5) };
        break;
      case 'spawn':
        def = { position: at(0.05), rotation: [0, yawDeg, 0] };
        break;
    }
    const entity = parseEntity({ id, type, ...def });
    this.history.apply([{ kind: 'set', id, before: null, after: entity }]);
    this.select(id);
    this.toast(`Added ${id}`);
  }

  duplicate() {
    const zone = this.host.zone();
    const src = this.selected && zone.entities.get(this.selected)?.def;
    if (!src) return;
    const id = zone.uniqueId(src.id);
    const offset = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, this.yaw, 0)).multiplyScalar(2);
    const position: Vec3 = [r2(src.position[0] + offset.x), src.position[1], r2(src.position[2] + offset.z)];
    const copy = parseEntity({ ...structuredClone(src), id, position });
    this.history.apply([{ kind: 'set', id, before: null, after: copy }]);
    this.select(id);
  }

  deleteSelected() {
    const def = this.selected && this.host.zone().entities.get(this.selected)?.def;
    if (!def) return;
    this.history.apply([{ kind: 'set', id: def.id, before: def, after: null }]);
    this.select(null);
  }

  undo() {
    if (this.history.undo()) this.toast('Undo');
  }

  redo() {
    if (this.history.redo()) this.toast('Redo');
  }

  async save() {
    const zone = this.host.zone().toJSON();
    try {
      const res = await fetch(`__editor/zone/${zone.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(zone),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      this.dirty = false;
      this.updateToolbar();
      this.toast(`Saved ${body.path}`);
    } catch (e) {
      this.toast(`Save failed: ${e instanceof Error ? e.message : e}`, true);
    }
  }

  playHere() {
    const cam = this.camera.position;
    const hit = this.host.physics.raycast(cam, { x: 0, y: -500, z: 0 });
    const pos = hit ? { x: hit.point.x, y: hit.point.y + 0.05, z: hit.point.z } : { x: cam.x, y: cam.y, z: cam.z };
    this.close();
    this.host.play(pos, this.yaw);
  }

  focusSelected() {
    const inst = this.selected && this.host.zone().entities.get(this.selected);
    if (!inst) return;
    const sphere = new THREE.Box3().setFromObject(inst.object).getBoundingSphere(new THREE.Sphere());
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    this.camera.position.copy(sphere.center).addScaledVector(dir, -Math.max(sphere.radius * 2.2, 4));
  }

  private commitGizmo() {
    const obj = this.gizmo.object;
    const id = obj?.userData.entityId as string | undefined;
    if (!obj || !id) return;
    const e = new THREE.Euler().setFromQuaternion(obj.quaternion, 'YXZ');
    const patch = {
      position: [r3(obj.position.x), r3(obj.position.y), r3(obj.position.z)],
      rotation: [e.x, e.y, e.z].map((a) => r2(THREE.MathUtils.radToDeg(a))),
    };
    const def = this.host.zone().entities.get(id)?.def;
    if (def && JSON.stringify([def.position, def.rotation]) === JSON.stringify([patch.position, patch.rotation])) return;
    try {
      this.history.update(id, patch);
    } catch (err) {
      this.toast(String(err), true);
    }
  }

  private finishPick(point: THREE.Vector3) {
    const p = this.picking!;
    this.picking = null;
    document.body.classList.remove('ed-picking');
    try {
      this.history.update(p.id, { [p.key]: [r2(point.x), r2(point.y), r2(point.z)] });
      this.toast(`${p.key} set`);
    } catch (e) {
      this.toast(String(e), true);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Zone sync

  private onZoneChange(c: ZoneChange) {
    this.dirty = true;
    if (c.kind === 'rename' && c.from === this.selected) this.selected = c.id;
    if (c.kind === 'remove' && c.id === this.selected) this.selected = null;
    if (c.id === this.selected || c.kind === 'remove') this.reattach();
    this.queueRefresh();
  }

  /** Re-bind gizmo and selection box to the current object for the selected id (objects are rebuilt on edit). */
  private reattach() {
    this.curve.sync(this.active ? this.selected : null);
    const inst = this.selected ? this.host.zone().entities.get(this.selected) : undefined;
    if (!inst || !this.active) {
      this.gizmo.detach();
      this.selBox.visible = false;
      return;
    }
    if (this.curve.hasControl) {
      // Editing one curve control: the gizmo moves it (no rotation)
      this.curve.placeProxy();
      if (this.gizmo.object !== this.curve.proxy) this.gizmo.attach(this.curve.proxy);
      this.gizmo.showRotate = false;
      this.selBox.setFromObject(inst.object);
      this.selBox.visible = true;
      return;
    }
    this.gizmo.showRotate = true;
    if (this.gizmo.object !== inst.object) this.gizmo.attach(inst.object);
    this.selBox.setFromObject(inst.object);
    this.selBox.visible = true;
  }

  private queueRefresh() {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    // Microtask, not rAF: batches a burst of edits, and still runs while the tab is in the background.
    queueMicrotask(() => {
      this.refreshQueued = false;
      this.refreshList();
      this.refreshInspector();
      this.updateToolbar();
      this.persist();
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Input

  private onPointerDown = (e: PointerEvent) => {
    if (!this.active) return;
    if (e.button === 2) {
      this.looking = true;
      this.host.renderer.domElement.setPointerCapture(e.pointerId);
    } else if (e.button === 0) {
      if (this.curve.penDown(e)) return; // draw mode: place a curve point
      this.down = { x: e.clientX, y: e.clientY };
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.active) return;
    if (this.curve.penMove(e)) return;
    if (!this.looking) return;
    this.yaw -= e.movementX * 0.003;
    this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.003, -1.55, 1.55);
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.active) return;
    if (e.button === 2) {
      this.looking = false;
      return;
    }
    if (e.button === 0 && this.curve.penUp()) return;
    if (e.button !== 0 || !this.down) return;
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y);
    this.down = null;
    if (moved > 4 || this.gizmo.dragging || this.gizmo.hovered !== null) return;
    if (e.target !== this.host.renderer.domElement) return;
    this.clickViewport(e);
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.active) return;
    e.preventDefault();
    if (this.looking) {
      this.speed = THREE.MathUtils.clamp(this.speed * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 1, 200);
      this.toast(`Fly speed ${this.speed.toFixed(1)} m/s`);
    } else {
      const dir = this.camera.getWorldDirection(new THREE.Vector3());
      this.camera.position.addScaledVector(dir, -Math.sign(e.deltaY) * Math.max(1, this.speed * 0.15));
    }
  };

  private clickViewport(e: PointerEvent) {
    const rect = this.host.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    if (this.picking) {
      const o = this.raycaster.ray.origin,
        d = this.raycaster.ray.direction;
      const hit = this.host.physics.raycast(o, { x: d.x * 500, y: d.y * 500, z: d.z * 500 });
      if (hit) this.finishPick(new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z));
      return;
    }
    if (this.curve.pick(this.raycaster)) return; // curve anchor/handle of the selected curve ramp
    const hits = this.raycaster.intersectObjects(this.host.zone().root.children, true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && o.userData.entityId === undefined) o = o.parent;
      if (o) return this.select(o.userData.entityId);
    }
    this.select(null);
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Backquote') {
      e.preventDefault();
      this.toggle();
      return;
    }
    if (!this.active) return;
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.code === 'KeyS') {
      e.preventDefault();
      void this.save();
      return;
    }
    if (typing) return;
    this.keys.add(e.code);
    if (this.looking) {
      // WASD + Space/Shift fly while RMB is held
      if (e.code === 'Space') e.preventDefault();
      return;
    }
    if (!mod && this.curve.onKey(e)) {
      e.preventDefault();
      this.queueRefresh();
      return;
    }
    if (mod && e.code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
    } else if (mod && e.code === 'KeyY') {
      e.preventDefault();
      this.redo();
    } else if (mod && e.code === 'KeyD') {
      e.preventDefault();
      this.duplicate();
    } else if (e.code === 'KeyF') this.focusSelected();
    else if (e.code === 'KeyP') this.playHere();
    else if (e.code === 'Delete' || e.code === 'Backspace') this.deleteSelected();
    else if (e.code === 'Escape') {
      if (this.picking) {
        this.picking = null;
        document.body.classList.remove('ed-picking');
      } else this.select(null);
    }
  };

  private applySnap() {
    this.gizmo.translationSnap = this.snap ? 0.25 : null;
    this.gizmo.rotationSnap = this.snap ? THREE.MathUtils.degToRad(15) : null;
  }

  private copyGameView() {
    const g = this.host.gameCamera;
    this.camera.position.copy(g.position);
    const e = new THREE.Euler().setFromQuaternion(g.quaternion, 'YXZ');
    this.yaw = e.y;
    this.pitch = e.x;
    this.hasView = true;
  }

  // ---------------------------------------------------------------------------------------------
  // UI

  private buildUI() {
    if (!document.getElementById('ed-style')) {
      const style = document.createElement('style');
      style.id = 'ed-style';
      style.textContent = css;
      document.head.append(style);
    }
    const root = document.createElement('div');
    root.className = 'ed-root';
    root.style.display = 'none';

    const panel = (cls: string) => {
      const p = document.createElement('div');
      p.className = `ed-panel ${cls}`;
      // keep editor keys/mouse from reaching the viewport handlers
      p.addEventListener('pointerdown', (e) => e.stopPropagation());
      p.addEventListener('wheel', (e) => e.stopPropagation());
      root.append(p);
      return p;
    };

    // toolbar
    const bar = panel('ed-toolbar');
    const buttons: Record<string, HTMLButtonElement> = {};
    const add = (key: string, label: string, title: string, fn: () => void) => {
      const b = button(label, title);
      b.onclick = fn;
      buttons[key] = b;
      bar.append(b);
      return b;
    };
    const sep = () => bar.append(Object.assign(document.createElement('div'), { className: 'ed-sep' }));
    add('space', 'World', 'Gizmo space: world / local', () => {
      this.space = this.space === 'world' ? 'local' : 'world';
      this.gizmo.space = this.space;
      this.updateToolbar();
    });
    add('snap', 'Snap', 'Snap: 0.25 m / 15°', () => {
      this.snap = !this.snap;
      this.applySnap();
      this.updateToolbar();
    });
    sep();
    add('undo', 'Undo', 'Undo (⌘Z)', () => this.undo());
    add('redo', 'Redo', 'Redo (⇧⌘Z)', () => this.redo());
    sep();
    const save = add('save', 'Save', 'Save zone file (⌘S)', () => void this.save());
    add('play', 'Play here', 'Play from the camera position (P)', () => this.playHere());
    add('close', 'Close', 'Close editor (`)', () => this.close());

    // left: palette + outliner
    const left = panel('ed-left');
    left.append(Object.assign(document.createElement('div'), { className: 'ed-section', textContent: 'Add' }));
    const palette = document.createElement('div');
    palette.className = 'ed-palette';
    for (const p of PALETTE) {
      const b = button(p.label, `Add ${p.type} where the camera is looking`);
      b.onclick = () => this.spawn(p.type);
      palette.append(b);
    }
    left.append(palette);
    left.append(Object.assign(document.createElement('div'), { className: 'ed-section', textContent: 'Outliner' }));
    const filter = document.createElement('input');
    filter.className = 'ed-filter';
    filter.placeholder = 'filter…';
    filter.oninput = () => this.refreshList();
    left.append(filter);
    const list = document.createElement('div');
    list.className = 'ed-list';
    left.append(list);

    // right: inspector
    const inspector = panel('ed-right');

    // status + toast
    const status = panel('ed-status');
    status.textContent = HELP;
    status.title = HELP;
    const toast = document.createElement('div');
    toast.className = 'ed-panel ed-toast';
    toast.style.opacity = '0';
    root.append(toast);

    document.body.append(root);
    this.ui = { root, list, filter, inspector, toast, buttons, save };
  }

  private refreshList() {
    if (!this.active) return;
    const q = this.ui.filter.value.toLowerCase();
    const frag = document.createDocumentFragment();
    for (const { def } of this.host.zone().entities.values()) {
      const label = def.name ? `${def.id} · ${def.name}` : def.id;
      if (q && !label.toLowerCase().includes(q) && !def.type.toLowerCase().includes(q)) continue;
      const row = document.createElement('div');
      row.className = 'ed-item' + (def.id === this.selected ? ' sel' : '');
      row.innerHTML = `<span class="t"></span><span class="n"></span>`;
      (row.firstChild as HTMLElement).textContent = def.type;
      (row.lastChild as HTMLElement).textContent = label;
      row.onclick = () => this.select(def.id);
      row.ondblclick = () => (this.select(def.id), this.focusSelected());
      frag.append(row);
    }
    this.ui.list.replaceChildren(frag);
    this.ui.list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  private refreshInspector() {
    if (!this.active) return;
    const def: Entity | null = (this.selected && this.host.zone().entities.get(this.selected)?.def) || null;
    const el = this.ui.inspector;
    renderInspector(el, def, {
      patch: (id, patch) => this.history.update(id, patch),
      rename: (from, to) => {
        if (!to) throw new Error('id cannot be empty');
        if (this.host.zone().entities.has(to)) throw new Error(`"${to}" already exists`);
        this.history.apply([{ kind: 'rename', from, to }]);
      },
      pick: (id, key) => {
        this.picking = { id, key };
        document.body.classList.add('ed-picking');
        this.toast(`Click in the viewport to set ${key} (Esc cancels)`);
      },
    });
    if (def?.type === 'curveRamp') this.curve.renderSection(el);
  }

  private updateToolbar() {
    const b = this.ui.buttons;
    b.space.textContent = this.space === 'world' ? 'World' : 'Local';
    b.snap.classList.toggle('on', this.snap);
    b.undo.disabled = !this.history.canUndo;
    b.redo.disabled = !this.history.canRedo;
    this.ui.save.textContent = this.dirty ? 'Save •' : 'Save';
    this.ui.save.classList.toggle('ed-dirty', this.dirty);
  }

  private toastTimer = 0;
  private toast(msg: string, error = false) {
    const t = this.ui.toast;
    t.textContent = msg;
    t.style.color = error ? '#f66' : '';
    t.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (t.style.opacity = '0'), error ? 4000 : 1500);
  }

  // ---------------------------------------------------------------------------------------------
  // Session (survive page reloads)

  private persist() {
    try {
      const p = this.camera.position;
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ open: this.active, pos: [p.x, p.y, p.z], yaw: this.yaw, pitch: this.pitch, selected: this.selected, hasView: this.hasView }),
      );
    } catch {
      /* storage unavailable */
    }
  }

  private restoreSession(): boolean {
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null');
      if (!s) return false;
      if (s.hasView) {
        this.camera.position.set(s.pos[0], s.pos[1], s.pos[2]);
        this.yaw = s.yaw;
        this.pitch = s.pitch;
        this.hasView = true;
      }
      this.selected = s.selected ?? null;
      return Boolean(s.open);
    } catch {
      return false;
    }
  }
}
