// Resize handles: a small cube on each face of the selected entity's box. Drag one to move that face; the
// opposite face stays put. Alt: both faces move (resize around the center). Ctrl: no snapping (default snaps
// sizes to 0.25 m). Teleporters are always cubes, so any handle resizes all three axes.
//
// Supported: box, cylinder (height), door, crate (dynamicBox), ramp (width, length, and height via the side angle), accel zone,
// dialogue trigger, kill plane (width and length), teleporter. Curve ramps use their own pen tool.

import * as THREE from 'three/webgpu';
import { eulerQuat, type Entity } from '@game/engine';

type Axis = 0 | 1 | 2;

/** An entity's resizable box in its local space (origin = `position`, rotated by `rotation`). */
interface SizeSpec {
  min: THREE.Vector3;
  max: THREE.Vector3;
  /** Axes with handles. */
  axes: Axis[];
  uniform?: boolean;
  minSize: number;
  /** Fields for a new local box (the position is set by the caller). */
  fields(min: THREE.Vector3, max: THREE.Vector3): Record<string, unknown>;
  /** Local position of the entity origin inside its box (so the new position can be found). */
  origin(min: THREE.Vector3, max: THREE.Vector3): THREE.Vector3;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const center = (min: THREE.Vector3, max: THREE.Vector3) => min.clone().add(max).multiplyScalar(0.5);
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function sizeSpec(def: Entity): SizeSpec | null {
  switch (def.type) {
    case 'box':
    case 'dynamicBox':
    case 'accelZone':
    case 'patrolVolume':
    case 'dialogueTrigger': {
      const [w, h, l] = def.size;
      return {
        min: v(-w / 2, -h / 2, -l / 2),
        max: v(w / 2, h / 2, l / 2),
        axes: [0, 1, 2],
        minSize: 0.25,
        fields: (a, b) => ({ size: [r3(b.x - a.x), r3(b.y - a.y), r3(b.z - a.z)] }),
        origin: center,
      };
    }
    case 'cylinder': {
      // Height only (radius in the inspector): the box is the full circle's
      const r = def.radius;
      return {
        min: v(-r, -def.height / 2, -r),
        max: v(r, def.height / 2, r),
        axes: [1],
        minSize: 0.05,
        fields: (a, b) => ({ height: r3(b.y - a.y) }),
        origin: center,
      };
    }
    case 'door': {
      // Width and height (standing on its position); thickness in the inspector
      const [w, h, th] = def.size;
      return {
        min: v(-w / 2, 0, -th / 2),
        max: v(w / 2, h, th / 2),
        axes: [0, 1],
        minSize: 0.5,
        fields: (a, b) => ({ size: [r3(b.x - a.x), r3(b.y - a.y), th] }),
        origin: (a, b) => center(a, b).setY(a.y),
      };
    }
    case 'killPlane': {
      const [w, l] = def.size;
      return {
        min: v(-w / 2, 0, -l / 2),
        max: v(w / 2, 0, l / 2),
        axes: [0, 2],
        minSize: 1,
        fields: (a, b) => ({ size: [r3(b.x - a.x), r3(b.z - a.z)] }),
        origin: (a, b) => center(a, b).setY(0),
      };
    }
    case 'teleporter': {
      const s = def.size;
      return {
        min: v(-s / 2, 0, -s / 2),
        max: v(s / 2, s, s / 2),
        axes: [0, 1, 2],
        uniform: true,
        minSize: 1.5,
        fields: (a, b) => ({ size: r3(b.x - a.x) }),
        origin: (a, b) => center(a, b).setY(a.y),
      };
    }
    case 'ramp': {
      const hw = def.halfWidth;
      const h = hw * Math.tan(THREE.MathUtils.degToRad(def.angle));
      return {
        min: v(-hw, 0, -def.length / 2),
        max: v(hw, h, def.length / 2),
        axes: [0, 1, 2],
        minSize: 0.25,
        // Width keeps the side angle (so surfability doesn't change); the height handle changes the angle
        fields: (a, b) => {
          const halfWidth = (b.x - a.x) / 2;
          const height = b.y - a.y;
          const angle = height !== h ? THREE.MathUtils.radToDeg(Math.atan2(height, halfWidth)) : def.angle;
          return { halfWidth: r3(halfWidth), length: r3(b.z - a.z), angle: Math.round(Math.min(89, Math.max(1, angle)) * 100) / 100 };
        },
        origin: (a, b) => center(a, b).setY(a.y),
      };
    }
    default:
      return null;
  }
}

export interface ResizeCallbacks {
  /** The selected entity to show handles on (null = none). */
  target(): Entity | null;
  /** Apply a patch live while dragging (not an undo step). */
  preview(id: string, patch: Record<string, unknown>): void;
  /** Drag ended: record one undo step from `before` to the current state. */
  commit(id: string, before: Entity): void;
}

const SCREEN_SIZE = 0.012; // handle size as a fraction of the view height
const COLOR = 0xffffff;
const HOVER = 0xffff40;
const MAX_DRAG = 2000;

interface Handle {
  axis: Axis;
  sign: 1 | -1;
  mesh: THREE.Mesh;
}

export class ResizeHandles {
  readonly root = new THREE.Group();
  enabled = true;
  /** Size snap in meters (null = off). */
  snap: number | null = 0.25;
  dragging = false;
  hovered: Handle | null = null;
  private handles: Handle[] = [];
  private raycaster = new THREE.Raycaster();
  private drag?: {
    handle: Handle;
    id: string;
    before: Entity;
    spec: SizeSpec;
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    axisWorld: THREE.Vector3;
    plane: THREE.Plane;
    startHit: THREE.Vector3;
    last: string;
  };

  constructor(
    private camera: THREE.PerspectiveCamera,
    private dom: HTMLElement,
    private cb: ResizeCallbacks,
  ) {
    this.root.name = 'editor-resize';
    this.root.visible = false;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (const axis of [0, 1, 2] as Axis[])
      for (const sign of [1, -1] as const) {
        const mat = new THREE.MeshBasicMaterial({ color: COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: 0.9, toneMapped: false });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.renderOrder = 1002;
        const h: Handle = { axis, sign, mesh };
        mesh.userData.handle = h;
        this.handles.push(h);
        this.root.add(mesh);
      }
    dom.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    addEventListener('pointermove', this.onPointerMove);
    addEventListener('pointerup', this.onPointerUp);
  }

  /** Per frame: place the handles on the selected entity's faces. */
  update() {
    const def = this.enabled ? this.cb.target() : null;
    const spec = def && sizeSpec(def);
    if (!def || !spec) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    const pos = new THREE.Vector3(...def.position);
    const quat = eulerQuat(def.rotation);
    const c = center(spec.min, spec.max);
    const cam = this.camera;
    const tanH = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    for (const h of this.handles) {
      const on = spec.axes.includes(h.axis);
      h.mesh.visible = on;
      if (!on) continue;
      const local = c.clone().setComponent(h.axis, (h.sign > 0 ? spec.max : spec.min).getComponent(h.axis));
      if (local.lengthSq() < 1e-6) {
        h.mesh.visible = false; // under the move gizmo's center (base faces of things that stand on their position)
        continue;
      }
      h.mesh.position.copy(local.applyQuaternion(quat).add(pos));
      h.mesh.quaternion.copy(quat);
      h.mesh.scale.setScalar(Math.max(0.05, h.mesh.position.distanceTo(cam.position) * tanH * SCREEN_SIZE));
      const hot = h === this.hovered || h === this.drag?.handle;
      (h.mesh.material as THREE.MeshBasicMaterial).color.setHex(hot ? HOVER : COLOR);
    }
    this.root.updateMatrixWorld(true);
  }

  private ray(e: PointerEvent) {
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray;
  }

  /** True when the pointer is over a resize handle (they win over the move/rotate gizmo). */
  isOver(e: PointerEvent): boolean {
    return this.enabled && this.pick(e) !== null;
  }

  private pick(e: PointerEvent): Handle | null {
    if (!this.root.visible) return null;
    this.ray(e);
    // Picking is a bit bigger than the handle
    const hits = this.handles
      .filter((h) => h.mesh.visible)
      .map((h) => ({ h, d: this.raycaster.ray.distanceSqToPoint(h.mesh.position), t: h.mesh.position.distanceTo(this.camera.position) }))
      .filter(({ h, d }) => Math.sqrt(d) < h.mesh.scale.x * 1.2)
      .sort((a, b) => a.t - b.t);
    return hits[0]?.h ?? null;
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.enabled || e.button !== 0) return;
    const handle = this.pick(e);
    const def = this.cb.target();
    const spec = def && sizeSpec(def);
    if (!handle || !def || !spec) return;
    e.stopImmediatePropagation(); // not a selection click
    const pos = new THREE.Vector3(...def.position);
    const quat = eulerQuat(def.rotation);
    const axisWorld = new THREE.Vector3().setComponent(handle.axis, 1).applyQuaternion(quat);
    // Plane containing the axis through the handle, facing the camera as much as possible
    const at = handle.mesh.position.clone();
    const view = at.clone().sub(this.camera.position).normalize();
    const normal = view.addScaledVector(axisWorld, -view.dot(axisWorld));
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0).addScaledVector(axisWorld, -axisWorld.y);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), at);
    const startHit = new THREE.Vector3();
    if (!this.ray(e).intersectPlane(plane, startHit)) startHit.copy(at);
    this.drag = { handle, id: def.id, before: def, spec, pos, quat, axisWorld, plane, startHit, last: '' };
    this.dragging = true;
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    if (!this.drag) {
      const h = e.buttons === 0 ? this.pick(e) : null;
      this.hovered = h;
      this.dom.style.cursor = h ? 'ew-resize' : '';
      return;
    }
    const d = this.drag;
    const p = new THREE.Vector3();
    if (!this.ray(e).intersectPlane(d.plane, p) || p.distanceTo(d.startHit) > MAX_DRAG) return;
    // Positive = the dragged face moves outward (the - faces grow toward -axis)
    const delta = p.sub(d.startHit).dot(d.axisWorld) * d.handle.sign;
    const { spec, handle } = d;
    const a = handle.axis;
    const min = spec.min.clone(),
      max = spec.max.clone();
    const size0 = max.getComponent(a) - min.getComponent(a);
    const both = e.altKey;
    let size = size0 + delta * (both ? 2 : 1);
    if (this.snap && !e.ctrlKey) size = Math.round(size / this.snap) * this.snap;
    size = Math.max(spec.minSize, size);
    const resizeAxis = (k: Axis, s: number, anchor: 'min' | 'max' | 'center') => {
      const lo = min.getComponent(k),
        hi = max.getComponent(k);
      if (anchor === 'min') max.setComponent(k, lo + s);
      else if (anchor === 'max') min.setComponent(k, hi - s);
      else {
        const c = (lo + hi) / 2;
        min.setComponent(k, c - s / 2);
        max.setComponent(k, c + s / 2);
      }
    };
    const dragged = both ? 'center' : handle.sign > 0 ? 'min' : 'max';
    resizeAxis(a, size, dragged);
    if (spec.uniform)
      for (const k of [0, 1, 2] as Axis[]) if (k !== a) resizeAxis(k, size, k === 1 ? 'min' : 'center'); // cubes stand on their base

    // New origin: the old box's frame, moved to where the new box's origin point lands
    const originLocal = spec.origin(min, max);
    const pos = originLocal.applyQuaternion(d.quat).add(d.pos);
    const patch = { ...spec.fields(min, max), position: [r3(pos.x), r3(pos.y), r3(pos.z)] };
    const key = JSON.stringify(patch);
    if (key === d.last) return;
    d.last = key;
    try {
      this.cb.preview(d.id, patch);
    } catch {
      /* invalid (e.g. below a schema minimum): keep the last valid size */
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.button !== 0 || !this.drag) return;
    const d = this.drag;
    this.drag = undefined;
    this.dragging = false;
    if (d.last) this.cb.commit(d.id, d.before);
  };
}
