// Pen-style editing for curve ramps (Figma-like).
//
//   - Selecting a curve ramp shows its anchors (white squares), handles (magenta dots) and spine.
//   - Click an anchor or handle to select it; the gizmo then moves just that control.
//     Handles mirror their partner unless Alt is held (Alt breaks the tangent).
//   - Draw mode (N): click to append an anchor, click-and-drag to pull out its handles.
//     New anchors sit on the horizontal plane through the last anchor; lift them with the gizmo.
//   - Delete removes the selected anchor (a curve keeps at least 2).
// Every edit is applied live (geometry + collider rebuild) and recorded as one undo step.

import * as THREE from 'three/webgpu';
import {
  eulerQuat,
  sampleCurve,
  smoothHandles,
  splitSegment,
  type CurvePointDef,
  type Entity,
  type ZoneRuntime,
} from '@game/engine';
import type { History } from './history';
import { button } from './inspector';

type CurveDef = Extract<Entity, { type: 'curveRamp' }>;
type Part = 'p' | 'in' | 'out';
type Vec3 = [number, number, number];

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const arr = (v: THREE.Vector3): Vec3 => [r3(v.x), r3(v.y), r3(v.z)];
const ZERO: Vec3 = [0, 0, 0];

function onTop(color: number) {
  return new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
}

export interface CurveToolHost {
  zone(): ZoneRuntime;
  history: History;
  camera: THREE.PerspectiveCamera;
  dom: HTMLElement;
  keys: Set<string>;
  toast(msg: string, error?: boolean): void;
  /** The selected control changed: re-attach the gizmo. */
  controlChanged(): void;
}

export class CurveTool {
  readonly overlay = new THREE.Group();
  /** Gizmo target while a control is selected. */
  readonly proxy = new THREE.Object3D();
  entityId: string | null = null;
  control: { index: number; part: Part } | null = null;
  drawing = false;

  private markers: THREE.Mesh[] = [];
  private dragBefore: CurveDef | null = null;
  private pen: { index: number; plane: THREE.Plane; before: CurveDef } | null = null;
  private raycaster = new THREE.Raycaster();

  constructor(private host: CurveToolHost) {
    this.overlay.name = 'curve-overlay';
    this.overlay.renderOrder = 998;
    this.proxy.name = 'curve-control';
  }

  // ---------------------------------------------------------------------------------------------
  // State

  private get def(): CurveDef | null {
    const d = this.entityId ? this.host.zone().entities.get(this.entityId)?.def : undefined;
    return d?.type === 'curveRamp' ? d : null;
  }

  private matrix(def: CurveDef) {
    return new THREE.Matrix4().compose(new THREE.Vector3(...def.position), eulerQuat(def.rotation), new THREE.Vector3(1, 1, 1));
  }

  /** Call when the editor selection changes or the selected entity was edited. */
  sync(selected: string | null) {
    const def = selected ? this.host.zone().entities.get(selected)?.def : undefined;
    const isCurve = def?.type === 'curveRamp';
    if (!isCurve || selected !== this.entityId) {
      this.control = null;
      if (!isCurve) this.drawing = false;
    }
    this.entityId = isCurve ? selected : null;
    if (this.control && this.def && this.control.index >= this.def.points.length) this.control = null;
    this.rebuild();
  }

  get hasControl() {
    return this.control !== null && this.def !== null;
  }

  // ---------------------------------------------------------------------------------------------
  // Overlay

  private rebuild() {
    for (const c of [...this.overlay.children]) {
      c.removeFromParent();
      c.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    this.markers = [];
    const def = this.def;
    this.overlay.visible = !!def;
    if (!def) return;
    this.overlay.matrixAutoUpdate = false;
    this.overlay.matrix.copy(this.matrix(def));
    this.overlay.matrixWorldNeedsUpdate = true;

    // spine
    const spine = sampleCurve(def.points, Math.max(def.resolution, 2), def.closed).map((s) => s.pos);
    if (def.closed && spine.length) spine.push(spine[0].clone()); // draw the loop's seam
    const spineLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(spine),
      new THREE.LineBasicMaterial({ color: 0x00ffff, depthTest: false, transparent: true, opacity: 0.7, toneMapped: false }),
    );
    spineLine.renderOrder = 998;
    this.overlay.add(spineLine);

    const anchorGeo = new THREE.BoxGeometry(1, 1, 1);
    const handleGeo = new THREE.SphereGeometry(0.5, 12, 8);
    def.points.forEach((pt, index) => {
      const p = new THREE.Vector3(...pt.p);
      for (const part of ['in', 'out'] as const) {
        const off = pt[part];
        if (off[0] === 0 && off[1] === 0 && off[2] === 0) continue; // zero handle: nothing to grab
        const h = p.clone().add(new THREE.Vector3(...off));
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([p, h]),
          new THREE.LineBasicMaterial({ color: 0xff66ff, depthTest: false, toneMapped: false }),
        );
        line.renderOrder = 999;
        this.overlay.add(line);
        this.addMarker(handleGeo, h, index, part, 0xff66ff);
      }
      this.addMarker(anchorGeo, p, index, 'p', 0xffffff);
    });
  }

  private addMarker(geo: THREE.BufferGeometry, pos: THREE.Vector3, index: number, part: Part, color: number) {
    const sel = this.control?.index === index && this.control.part === part;
    const m = new THREE.Mesh(geo, onTop(sel ? 0xffff40 : color));
    m.position.copy(pos);
    m.renderOrder = 1000;
    m.userData.control = { index, part };
    this.overlay.add(m);
    this.markers.push(m);
  }

  /** Per frame: constant on-screen marker size, keep the proxy on the selected control. */
  update() {
    if (!this.overlay.visible) return;
    this.overlay.updateMatrixWorld(true);
    const cam = this.host.camera;
    const k = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * 0.012;
    const w = new THREE.Vector3();
    for (const m of this.markers) {
      m.getWorldPosition(w);
      m.scale.setScalar(Math.max(0.05, w.distanceTo(cam.position) * k));
    }
  }

  /** World position of the selected control (for the gizmo proxy). */
  placeProxy() {
    const def = this.def;
    if (!def || !this.control) return;
    const pt = def.points[this.control.index];
    const local = new THREE.Vector3(...pt.p);
    if (this.control.part !== 'p') local.add(new THREE.Vector3(...pt[this.control.part]));
    this.proxy.position.copy(local.applyMatrix4(this.matrix(def)));
    this.proxy.quaternion.identity();
    this.proxy.updateMatrixWorld();
  }

  // ---------------------------------------------------------------------------------------------
  // Picking + gizmo drags

  /** Try to select a control under the cursor. Returns true if one was hit. */
  pick(raycaster: THREE.Raycaster): boolean {
    if (!this.overlay.visible) return false;
    this.overlay.updateMatrixWorld(true);
    const hit = raycaster.intersectObjects(this.markers, false)[0];
    if (!hit) return false;
    this.selectControl(hit.object.userData.control);
    return true;
  }

  selectControl(c: { index: number; part: Part } | null) {
    this.control = c;
    this.rebuild();
    this.placeProxy();
    this.host.controlChanged();
  }

  /** Gizmo moved the proxy: write the control back into the curve (live, no undo step yet). */
  dragControl() {
    const def = this.def;
    if (!def || !this.control) return;
    if (!this.dragBefore) this.dragBefore = structuredClone(def);
    const local = this.proxy.position.clone().applyMatrix4(this.matrix(def).invert());
    const points = def.points.map((p) => structuredClone(p));
    const pt = points[this.control.index];
    const alt = this.host.keys.has('AltLeft') || this.host.keys.has('AltRight');
    if (this.control.part === 'p') {
      pt.p = arr(local);
    } else {
      const off = arr(local.sub(new THREE.Vector3(...pt.p)));
      const other = this.control.part === 'in' ? 'out' : 'in';
      pt[this.control.part] = off;
      if (!alt) pt[other] = [-off[0], -off[1], -off[2]];
    }
    this.host.zone().update(def.id, { points });
  }

  commitDrag() {
    const def = this.def;
    if (def && this.dragBefore) this.host.history.record(def.id, this.dragBefore, def);
    this.dragBefore = null;
  }

  // ---------------------------------------------------------------------------------------------
  // Draw (pen) mode

  setDrawing(on: boolean) {
    this.drawing = on && !!this.def;
    this.host.toast(this.drawing ? 'Draw: click to add points, drag to pull handles · Esc/Enter to finish' : 'Draw off');
  }

  private rayPoint(e: PointerEvent, plane: THREE.Plane) {
    const rect = this.host.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.host.camera);
    return this.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  }

  /** Pen click: append an anchor on the plane through the last anchor. Returns true if handled. */
  penDown(e: PointerEvent): boolean {
    const def = this.def;
    if (!this.drawing || !def || e.button !== 0) return false;
    const m = this.matrix(def);
    const lastWorld = new THREE.Vector3(...def.points[def.points.length - 1].p).applyMatrix4(m);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -lastWorld.y);
    const hit = this.rayPoint(e, plane);
    if (!hit) return true;
    const local = hit.applyMatrix4(m.clone().invert());
    const points: CurvePointDef[] = [...def.points.map((p) => structuredClone(p)), { p: arr(local), in: [...ZERO], out: [...ZERO], roll: 0 }];
    const before = structuredClone(def);
    try {
      this.host.zone().update(def.id, { points });
    } catch (err) {
      this.host.toast(String(err), true);
      return true;
    }
    this.pen = { index: points.length - 1, plane, before };
    this.control = { index: points.length - 1, part: 'p' };
    this.rebuild();
    return true;
  }

  /** Pen drag: pull out symmetric handles for the anchor just placed. */
  penMove(e: PointerEvent): boolean {
    const def = this.def;
    if (!this.pen || !def) return false;
    const hit = this.rayPoint(e, this.pen.plane);
    if (!hit) return true;
    const local = hit.applyMatrix4(this.matrix(def).invert());
    const points = def.points.map((p) => structuredClone(p));
    const pt = points[this.pen.index];
    const out = arr(local.sub(new THREE.Vector3(...pt.p)));
    pt.out = out;
    pt.in = [-out[0], -out[1], -out[2]];
    this.host.zone().update(def.id, { points });
    return true;
  }

  penUp(): boolean {
    const def = this.def;
    if (!this.pen) return false;
    if (def) this.host.history.record(def.id, this.pen.before, def);
    this.pen = null;
    this.placeProxy();
    this.host.controlChanged();
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Point operations

  private setPoints(points: CurvePointDef[], select?: { index: number; part: Part } | null) {
    const def = this.def;
    if (!def) return;
    try {
      this.host.history.update(def.id, { points });
      if (select !== undefined) this.selectControl(select);
    } catch (err) {
      this.host.toast(String(err), true);
    }
  }

  deleteControl(): boolean {
    const def = this.def;
    if (!def || !this.control) return false;
    const { index, part } = this.control;
    const points = def.points.map((p) => structuredClone(p));
    if (part !== 'p') {
      points[index][part] = [...ZERO]; // deleting a handle straightens that side
      this.setPoints(points, { index, part: 'p' });
      return true;
    }
    if (points.length <= 2) {
      this.host.toast('A curve needs at least 2 points', true);
      return true;
    }
    points.splice(index, 1);
    this.setPoints(points, null);
    return true;
  }

  /** Keyboard shortcuts while a curve ramp is selected. Returns true if handled. */
  onKey(e: KeyboardEvent): boolean {
    if (!this.def) return false;
    if (e.code === 'KeyN') {
      this.setDrawing(!this.drawing);
      return true;
    }
    if (this.drawing && (e.code === 'Escape' || e.code === 'Enter')) {
      this.setDrawing(false);
      return true;
    }
    if (this.control && (e.code === 'Delete' || e.code === 'Backspace')) return this.deleteControl();
    if (this.control && e.code === 'Escape') {
      this.selectControl(null);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------------------------
  // Inspector section

  renderSection(el: HTMLElement) {
    const def = this.def;
    if (!def) return;
    const box = document.createElement('div');
    box.className = 'ed-curve';
    const title = document.createElement('div');
    title.className = 'ed-insp-type';
    title.textContent = `curve · ${def.points.length} points`;
    box.append(title);

    const row = document.createElement('div');
    row.className = 'ed-field';
    const draw = button(this.drawing ? 'Drawing…' : 'Draw (N)', 'Click in the viewport to add points, drag to pull handles');
    draw.classList.toggle('on', this.drawing);
    draw.onclick = () => {
      this.setDrawing(!this.drawing);
      this.renderAgain(el);
    };
    const smoothAll = button('Smooth all', 'Automatic handles through every anchor');
    smoothAll.onclick = () => {
      let pts = def.points.map((p) => structuredClone(p));
      pts = pts.map((_, i) => smoothHandles(pts, i, def.closed));
      this.setPoints(pts);
    };
    const loop = button(def.closed ? 'Open loop' : 'Close loop', 'Join the last point back to the first with a smooth seam (needs 3+ points)');
    loop.classList.toggle('on', def.closed);
    loop.disabled = !def.closed && def.points.length < 3;
    loop.onclick = () => {
      const closed = !def.closed;
      const points = def.points.map((p) => structuredClone(p));
      if (closed) {
        // Smooth the two anchors at the seam so the join is clean
        const n = points.length;
        const first = smoothHandles(points, 0, true);
        const last = smoothHandles(points, n - 1, true);
        points[0] = first;
        points[n - 1] = last;
      }
      try {
        this.host.history.update(def.id, { closed, points });
      } catch (err) {
        this.host.toast(String(err), true);
      }
    };
    row.append(draw, smoothAll, loop);
    box.append(row);

    if (this.control) {
      const i = this.control.index;
      const pt = def.points[i];
      const head = document.createElement('div');
      head.className = 'ed-section';
      head.textContent = `point ${i + 1} of ${def.points.length}${this.control.part !== 'p' ? ` · ${this.control.part} handle` : ''}`;
      box.append(head);
      for (const key of ['p', 'in', 'out'] as const) {
        const r = document.createElement('div');
        r.className = 'ed-row';
        const label = document.createElement('div');
        label.className = 'ed-label';
        label.textContent = key === 'p' ? 'position' : `${key} handle`;
        const field = document.createElement('div');
        field.className = 'ed-field';
        const inputs = pt[key].map((v) => {
          const input = document.createElement('input');
          input.type = 'number';
          input.step = '0.1';
          input.value = String(v);
          return input;
        });
        inputs.forEach(
          (input) =>
            (input.onchange = () => {
              const points = def.points.map((p) => structuredClone(p));
              points[i][key] = inputs.map((n) => Number(n.value)) as Vec3;
              this.setPoints(points);
            }),
        );
        field.append(...inputs);
        r.append(label, field);
        box.append(r);
      }
      const rr = document.createElement('div');
      rr.className = 'ed-row';
      const rl = document.createElement('div');
      rl.className = 'ed-label';
      rl.textContent = 'bank (°)';
      const roll = document.createElement('input');
      roll.type = 'number';
      roll.step = '5';
      roll.value = String(pt.roll);
      roll.onchange = () => {
        const points = def.points.map((p) => structuredClone(p));
        points[i].roll = Number(roll.value);
        this.setPoints(points);
      };
      const rf = document.createElement('div');
      rf.className = 'ed-field';
      rf.append(roll);
      rr.append(rl, rf);
      box.append(rr);

      const ops = document.createElement('div');
      ops.className = 'ed-field';
      const smooth = button('Smooth', 'Automatic handles for this anchor');
      smooth.onclick = () => {
        const points = def.points.map((p) => structuredClone(p));
        points[i] = smoothHandles(points, i, def.closed);
        this.setPoints(points);
      };
      const straight = button('Corner', 'Remove both handles (sharp corner)');
      straight.onclick = () => {
        const points = def.points.map((p) => structuredClone(p));
        points[i].in = [...ZERO];
        points[i].out = [...ZERO];
        this.setPoints(points, { index: i, part: 'p' });
      };
      const split = button('Split →', 'Insert a point halfway to the next anchor (keeps the shape)');
      split.disabled = !def.closed && i >= def.points.length - 1;
      split.onclick = () => this.setPoints(splitSegment(def.points, i), { index: i + 1, part: 'p' });
      const del = button('Delete', 'Delete this point (Del)');
      del.onclick = () => this.deleteControl();
      ops.append(smooth, straight, split, del);
      box.append(ops);
    } else {
      const hint = document.createElement('div');
      hint.className = 'ed-muted';
      hint.textContent = 'Click an anchor (square) or handle (dot) in the viewport to edit it. Alt-drag a handle to break its tangent.';
      box.append(hint);
    }
    el.append(box);
  }

  private renderAgain(el: HTMLElement) {
    el.querySelector('.ed-curve')?.remove();
    this.renderSection(el);
  }
}
