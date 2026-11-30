// Combined move/rotate gizmo.
//
//   - Arrows on the positive axes: drag to move along that axis.
//   - Squares between positive axes: drag to move in that plane. Center: free move in the view plane.
//   - Quarter arcs in the negative quadrants (where TransformControls had its negative arrow heads):
//     drag to rotate around the axis the arc circles. X arc = red, Y = green, Z = blue.
//
// Handles render on top of the scene and keep a constant size on screen.

import * as THREE from 'three/webgpu';

export type GizmoHandle = 'X' | 'Y' | 'Z' | 'XY' | 'YZ' | 'XZ' | 'XYZ' | 'RX' | 'RY' | 'RZ';

export interface GizmoOptions {
  /** Called continuously while dragging (object already moved). */
  onChange?: () => void;
  /** Called once when a drag ends with a change. */
  onCommit?: () => void;
}

const AXES = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };
const COLORS = { X: 0xff3352, Y: 0x8adb00, Z: 0x2c8fff };
const HOVER = 0xffff40;
const SCREEN_SIZE = 0.16; // fraction of the view height the arrows span
const MAX_DRAG = 2000; // meters: ignore drag points beyond this (grazing angles near the horizon)

type Axis = 'X' | 'Y' | 'Z';

function onTop(color: number, opacity = 1) {
  const m = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity, toneMapped: false });
  m.userData.baseColor = color;
  m.userData.baseOpacity = opacity;
  return m;
}
const pickerMat = new THREE.MeshBasicMaterial({ visible: false });

/** Quarter tube arc in the plane of u and v, from u to v, radius r. */
function arcGeometry(u: THREE.Vector3, v: THREE.Vector3, r: number, tube: number) {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * (Math.PI / 2);
    pts.push(u.clone().multiplyScalar(Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, tube, 8, false);
}

/**
 * Snap a rotation so the Euler angle this drag is changing (YXZ, the entity convention) lands on a
 * multiple of `step`. Snapping the result instead of the drag delta drops stray fractions:
 * 94.23° dragged down becomes 90°, not 79.23°.
 */
function snapRotation(q: THREE.Quaternion, start: THREE.Quaternion, step: number) {
  const e0 = new THREE.Euler().setFromQuaternion(start, 'YXZ');
  const e1 = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const diffs = [Math.abs(wrap(e1.x - e0.x)), Math.abs(wrap(e1.y - e0.y)), Math.abs(wrap(e1.z - e0.z))];
  const k = diffs.indexOf(Math.max(...diffs));
  const key = (['x', 'y', 'z'] as const)[k];
  e1[key] = Math.round(e1[key] / step) * step;
  return new THREE.Quaternion().setFromEuler(e1);
}

export class Gizmo {
  readonly root = new THREE.Group();
  object: THREE.Object3D | null = null;
  space: 'world' | 'local' = 'world';
  /** Translation snap in meters (null = off). */
  translationSnap: number | null = 0.25;
  /** Rotation snap in radians (null = off). Snaps the resulting angle, not the drag delta. */
  rotationSnap: number | null = THREE.MathUtils.degToRad(5);
  showRotate = true;
  enabled = true;
  hovered: GizmoHandle | null = null;
  dragging = false;
  /** The current (or last) drag started with Alt/Option held: the editor drops a copy instead of moving. */
  cloneDrag = false;
  /** Return true to let something else (the resize handles) take this pointer event first. */
  yieldTo: ((e: PointerEvent) => boolean) | null = null;

  private handles = new Map<GizmoHandle, { visual: THREE.Object3D; picker: THREE.Object3D }>();
  private raycaster = new THREE.Raycaster();
  private drag?: {
    handle: GizmoHandle;
    startPos: THREE.Vector3;
    startQuat: THREE.Quaternion;
    startHit: THREE.Vector3; // drag-plane point (move handles) / screen angle in x (rotate handles)
    axis: THREE.Vector3;
    /** Fixed for the whole drag: measuring against the gizmo (which follows the object) feeds back and jitters. */
    plane: THREE.Plane;
    center: THREE.Vector3;
    changed: boolean;
  };

  constructor(
    private camera: THREE.Camera,
    private dom: HTMLElement,
    private opts: GizmoOptions = {},
  ) {
    this.root.name = 'editor-gizmo';
    this.root.visible = false;
    this.root.renderOrder = 1000;
    this.build();
    dom.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    addEventListener('pointermove', this.onPointerMove);
    addEventListener('pointerup', this.onPointerUp);
  }

  attach(o: THREE.Object3D) {
    this.object = o;
    this.root.visible = this.enabled;
  }

  detach() {
    this.object = null;
    this.root.visible = false;
    this.hovered = null;
    this.highlight();
  }

  /** Per frame: follow the object, keep constant screen size, hide edge-on handles. */
  update() {
    const o = this.object;
    if (!o || !this.enabled) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    o.getWorldPosition(this.root.position);
    if (this.space === 'local') o.getWorldQuaternion(this.root.quaternion);
    else this.root.quaternion.identity();

    const cam = this.camera as THREE.PerspectiveCamera;
    const dist = this.root.position.distanceTo(cam.position);
    const h = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * dist;
    this.root.scale.setScalar(h * SCREEN_SIZE);
    this.root.updateMatrixWorld(true);

    // Hide axis arrows that point at the camera (dragging them is degenerate)
    const view = new THREE.Vector3().subVectors(cam.position, this.root.position).normalize();
    for (const a of ['X', 'Y', 'Z'] as Axis[]) {
      const w = AXES[a].clone().applyQuaternion(this.root.quaternion);
      const edgeOn = Math.abs(w.dot(view)) > 0.97;
      this.handles.get(a)!.visual.visible = !edgeOn;
      this.handles.get(a)!.picker.visible = !edgeOn;
    }
    for (const r of ['RX', 'RY', 'RZ'] as GizmoHandle[]) {
      this.handles.get(r)!.visual.visible = this.showRotate;
      this.handles.get(r)!.picker.visible = this.showRotate;
    }
  }

  // ---------------------------------------------------------------------------------------------

  private build() {
    const add = (name: GizmoHandle, visual: THREE.Object3D, picker: THREE.Object3D) => {
      // Rotation arcs draw underneath the move handles so arrows stay readable where they overlap
      visual.traverse((c) => (c.renderOrder = name.startsWith('R') ? 999 : 1001));
      picker.userData.handle = name;
      picker.traverse((c) => (c.userData.handle = name));
      this.root.add(visual, picker);
      this.handles.set(name, { visual, picker });
    };

    // Axis arrows (positive side only)
    for (const a of ['X', 'Y', 'Z'] as Axis[]) {
      const dir = AXES[a];
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const g = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.85, 8).translate(0, 0.425, 0), onTop(COLORS[a]));
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.2, 16).translate(0, 0.95, 0), onTop(COLORS[a]));
      g.add(shaft, head);
      g.quaternion.copy(q);
      const pick = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.0, 6).translate(0, 0.55, 0), pickerMat);
      pick.quaternion.copy(q);
      add(a, g, pick);
    }

    // Plane squares between positive axes
    const planes: [GizmoHandle, Axis, Axis, number][] = [
      ['XY', 'X', 'Y', COLORS.Z],
      ['YZ', 'Y', 'Z', COLORS.X],
      ['XZ', 'X', 'Z', COLORS.Y],
    ];
    for (const [name, a, b, color] of planes) {
      const center = AXES[a].clone().add(AXES[b]).multiplyScalar(0.28);
      const normal = new THREE.Vector3().crossVectors(AXES[a], AXES[b]);
      const geo = new THREE.PlaneGeometry(0.18, 0.18);
      const vis = new THREE.Mesh(geo, onTop(color, 0.45));
      vis.material.side = THREE.DoubleSide;
      vis.position.copy(center);
      vis.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      const pick = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), pickerMat);
      pick.position.copy(center);
      pick.quaternion.copy(vis.quaternion);
      (pick.material as THREE.Material).side = THREE.DoubleSide;
      add(name, vis, pick);
    }

    // Center: free move
    add('XYZ', new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), onTop(0xffffff, 0.6)), new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), pickerMat));

    // Rotation arcs in the negative quadrants, around each axis
    const n = (v: THREE.Vector3) => v.clone().negate();
    const arcs: [GizmoHandle, Axis, THREE.Vector3, THREE.Vector3][] = [
      ['RX', 'X', n(AXES.Y), n(AXES.Z)],
      ['RY', 'Y', n(AXES.Z), n(AXES.X)],
      ['RZ', 'Z', n(AXES.X), n(AXES.Y)],
    ];
    for (const [name, a, u, v] of arcs) {
      const vis = new THREE.Group();
      vis.add(new THREE.Mesh(arcGeometry(u, v, 0.7, 0.018), onTop(COLORS[a], 0.85)));
      // little end caps so the arcs read as "turn" handles
      for (const end of [u, v]) {
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 8), onTop(COLORS[a], 0.85));
        cap.position.copy(end).multiplyScalar(0.7);
        vis.add(cap);
      }
      add(name, vis, new THREE.Mesh(arcGeometry(u, v, 0.7, 0.08), pickerMat));
    }
  }

  private pick(e: PointerEvent): GizmoHandle | null {
    if (!this.object || !this.root.visible) return null;
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const pickers = [...this.handles.values()].map((h) => h.picker).filter((p) => p.visible);
    const hits = this.raycaster.intersectObjects(pickers, false);
    return (hits[0]?.object.userData.handle as GizmoHandle) ?? null;
  }

  private highlight() {
    for (const [name, h] of this.handles) {
      const on = name === this.hovered || (this.drag?.handle === name);
      h.visual.traverse((c) => {
        const m = (c as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (!m?.userData.baseColor) return;
        m.color.setHex(on ? HOVER : m.userData.baseColor);
        m.opacity = on ? 1 : m.userData.baseOpacity;
      });
    }
  }

  private rayFrom(e: PointerEvent) {
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray;
  }

  /**
   * Plane that contains the axis line through `center` and faces the camera as much as possible.
   * Axis drags intersect the mouse ray with it and project onto the axis. Unlike closest-point-to-
   * line, this never flips direction past the axis's vanishing point: the ray just stops hitting
   * the plane, and the object stays where it was.
   */
  private axisPlane(axis: THREE.Vector3, center: THREE.Vector3) {
    const view = center.clone().sub(this.camera.position).normalize();
    const normal = view.addScaledVector(axis, -view.dot(axis));
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0).addScaledVector(axis, -axis.y); // looking straight down the axis
    return new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), center);
  }

  private screenAngle(e: PointerEvent) {
    const rect = this.dom.getBoundingClientRect();
    const c = this.root.position.clone().project(this.camera);
    const cx = rect.left + ((c.x + 1) / 2) * rect.width;
    const cy = rect.top + ((1 - c.y) / 2) * rect.height;
    return Math.atan2(-(e.clientY - cy), e.clientX - cx); // y up, CCW positive
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.enabled || e.button !== 0 || !this.object) return;
    if (this.yieldTo?.(e)) return;
    const handle = this.pick(e);
    if (!handle) return;
    e.stopImmediatePropagation(); // don't let the editor treat this as a selection click
    const o = this.object;
    const startPos = o.position.clone();
    const startQuat = o.quaternion.clone();
    const ray = this.rayFrom(e);
    const center = this.root.position.clone();
    const rq = this.root.quaternion;

    let axis = new THREE.Vector3();
    let plane = new THREE.Plane();
    const startHit = new THREE.Vector3();
    if (handle === 'X' || handle === 'Y' || handle === 'Z') {
      axis = AXES[handle].clone().applyQuaternion(rq);
      plane = this.axisPlane(axis, center);
      if (!ray.intersectPlane(plane, startHit)) startHit.copy(center);
    } else if (handle === 'XY' || handle === 'YZ' || handle === 'XZ') {
      const [a, b] = [handle[0] as Axis, handle[1] as Axis];
      const normal = new THREE.Vector3().crossVectors(AXES[a], AXES[b]).applyQuaternion(rq);
      plane.setFromNormalAndCoplanarPoint(normal, center);
      ray.intersectPlane(plane, startHit);
    } else if (handle === 'XYZ') {
      const normal = this.camera.getWorldDirection(new THREE.Vector3());
      plane.setFromNormalAndCoplanarPoint(normal, center);
      ray.intersectPlane(plane, startHit);
    } else {
      axis = AXES[handle[1] as Axis].clone().applyQuaternion(rq);
      startHit.x = this.screenAngle(e);
    }
    this.drag = { handle, startPos, startQuat, startHit, axis, plane, center, changed: false };
    this.dragging = true;
    this.cloneDrag = e.altKey;
    this.highlight();
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    if (!this.drag) {
      const h = e.buttons === 0 && !this.yieldTo?.(e) ? this.pick(e) : null;
      if (h !== this.hovered) {
        this.hovered = h;
        this.highlight();
      }
      return;
    }
    const d = this.drag;
    const o = this.object!;
    const parentInv = o.parent ? new THREE.Matrix4().copy(o.parent.matrixWorld).invert() : new THREE.Matrix4();
    const ray = this.rayFrom(e);
    const h = d.handle;
    // Ctrl held: no snapping, move/rotate freely
    const free = e.ctrlKey;

    if (h === 'RX' || h === 'RY' || h === 'RZ') {
      let angle = this.screenAngle(e) - d.startHit.x;
      angle = Math.atan2(Math.sin(angle), Math.cos(angle));
      // CCW on screen is positive around an axis pointing at the camera
      const toCam = this.camera.position.clone().sub(this.root.position);
      if (d.axis.dot(toCam) < 0) angle = -angle;
      const q = new THREE.Quaternion().setFromAxisAngle(d.axis, angle).multiply(d.startQuat);
      o.quaternion.copy(this.rotationSnap && !free ? snapRotation(q, d.startQuat, this.rotationSnap) : q);
    } else {
      const startWorld = d.startPos.clone().applyMatrix4(o.parent?.matrixWorld ?? new THREE.Matrix4());
      const target = startWorld.clone();
      const p = new THREE.Vector3();
      // Past the horizon the ray misses the plane (or hits it absurdly far away): keep the last position
      if (!ray.intersectPlane(d.plane, p) || p.distanceTo(d.center) > MAX_DRAG) return;
      const delta = p.sub(d.startHit);
      if (h === 'X' || h === 'Y' || h === 'Z') target.addScaledVector(d.axis, delta.dot(d.axis));
      else target.add(delta);
      if (this.translationSnap && !free) {
        const s = this.translationSnap;
        if (this.space === 'world') {
          // Snap moved world components to the grid (free move snaps all three)
          const moved = h === 'XYZ' ? 'XYZ' : h;
          if (moved.includes('X')) target.x = Math.round(target.x / s) * s;
          if (moved.includes('Y')) target.y = Math.round(target.y / s) * s;
          if (moved.includes('Z')) target.z = Math.round(target.z / s) * s;
        } else {
          const delta = target.clone().sub(startWorld);
          const len = delta.length();
          if (len > 0) target.copy(startWorld).addScaledVector(delta, (Math.round(len / s) * s) / len);
        }
      }
      o.position.copy(target.applyMatrix4(parentInv));
    }
    d.changed = !o.position.equals(d.startPos) || !o.quaternion.equals(d.startQuat);
    o.updateMatrixWorld();
    this.opts.onChange?.();
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.button !== 0 || !this.drag) return;
    const changed = this.drag.changed;
    this.drag = undefined;
    this.dragging = false;
    this.highlight();
    if (changed) this.opts.onCommit?.();
  };
}
