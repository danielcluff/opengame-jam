// Resize handles: a small cube on each face of the selected entity's box. Drag one to move that face; the
// opposite face stays put. Alt: both faces move (resize around the center). Ctrl: no snapping (default snaps
// sizes to 0.25 m).
//
// Supported: box, cylinder (height), door, crate (dynamicBox), accel zone,
// dialogue trigger, kill plane (width and length). Teleporters are not resizable (their scale is internal).
// Surf ramps use their own pen tool. When the whole zone is selected (outliner top row), the same handles
// resize its world-space `bounds` box (authored in zone.json; no rotation, no entity movement).

import * as THREE from 'three/webgpu';
import { eulerQuat, type Entity } from '@game/engine';

type Axis = 0 | 1 | 2;

/** Zone bounds box in world space (zone.json `bounds`). */
export type ZoneBounds = { min: [number, number, number]; max: [number, number, number] };

export interface ZoneResizeTarget {
  /** The box the handles sit on (authored bounds, or the automatic bounds from the geometry). */
  box: { min: [number, number, number]; max: [number, number, number] };
  /** Authored bounds before this drag (null = automatic bounds, omitted in zone.json). */
  authored: ZoneBounds | null;
}

/** An entity's resizable box in its local space (origin = `position`, rotated by `rotation`). */
interface SizeSpec {
  min: THREE.Vector3;
  max: THREE.Vector3;
  /** Axes with handles. */
  axes: Axis[];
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
    case 'flagTrigger': {
      const [w, h, l] = def.size;
      if (def.shape === 'cylinder') {
        // Diameter (X; both sides stay symmetric) and height. The box is the full circle's bounding box.
        const r = w / 2;
        return {
          min: v(-r, -h / 2, -r),
          max: v(r, h / 2, r),
          axes: [0, 1],
          minSize: 0.25,
          fields: (a, b) => {
            const d = r3(b.x - a.x);
            return { size: [d, r3(b.y - a.y), d] };
          },
          origin: center,
        };
      }
      return {
        min: v(-w / 2, -h / 2, -l / 2),
        max: v(w / 2, h / 2, l / 2),
        axes: [0, 1, 2],
        minSize: 0.25,
        fields: (a, b) => ({ size: [r3(b.x - a.x), r3(b.y - a.y), r3(b.z - a.z)] }),
        origin: center,
      };
    }
    case 'box':
    case 'dynamicBox':
    case 'accelZone':
    case 'patrolVolume':
    case 'fogVolume':
    case 'checkpoint':
    case 'dialogueTrigger': {
      const [w, h, l] = def.size;
      return {
        min: v(-w / 2, -h / 2, -l / 2),
        max: v(w / 2, h / 2, l / 2),
        axes: def.type === 'box' && def.fence ? [0] : [0, 1, 2], // a fence's profile is fixed: only its length
        minSize: 0.25,
        fields: (a, b) => ({ size: [r3(b.x - a.x), r3(b.y - a.y), r3(b.z - a.z)] }),
        origin: center,
      };
    }
    case 'cylinder': {
      // Height only (radius in the inspector): the box is the full circle's. A top-anchored cylinder's
      // position is its top face, so resizing keeps that top fixed and extends the bottom downward.
      const r = def.radius;
      const topAnchored = def.anchor === 'top';
      return {
        min: v(-r, topAnchored ? -def.height : -def.height / 2, -r),
        max: v(r, topAnchored ? 0 : def.height / 2, r),
        axes: [1],
        minSize: 0.05,
        fields: (a, b) => ({ height: r3(b.y - a.y) }),
        origin: (a, b) => (topAnchored ? v(0, b.y, 0) : center(a, b)),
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
    default:
      return null;
  }
}

export interface ResizeCallbacks {
  /** The selected entity to show handles on (null = none). */
  target(): Entity | null;
  /** Whole-zone resize target when no entity target is active (null = none). */
  zone?(): ZoneResizeTarget | null;
  /** Apply a patch live while dragging (not an undo step). */
  preview(id: string, patch: Record<string, unknown>): void;
  /** Drag ended: record one undo step from `before` to the current state. */
  commit(id: string, before: Entity): void;
  /** Zone bounds live update while dragging (not an undo step). */
  previewZone?(bounds: ZoneBounds): void;
  /** Zone bounds drag ended: record one undo step from `before` (null = automatic) to `after`. */
  commitZone?(before: ZoneBounds | null, after: ZoneBounds): void;
}

/** World-space bounds box (zone selection): 6 axis handles, no rotation, writes `{ bounds }` fields. */
function zoneSizeSpec(min: THREE.Vector3, max: THREE.Vector3): SizeSpec {
  return {
    min: min.clone(),
    max: max.clone(),
    axes: [0, 1, 2],
    minSize: 0.25,
    fields: (a, b) => ({ bounds: { min: [r3(a.x), r3(a.y), r3(a.z)], max: [r3(b.x), r3(b.y), r3(b.z)] } }),
    origin: center,
  };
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

type ResolvedTarget =
  | { kind: 'entity'; def: Entity; spec: SizeSpec; pos: THREE.Vector3; quat: THREE.Quaternion }
  | { kind: 'zone'; spec: SizeSpec; authored: ZoneBounds | null };

const ZERO = new THREE.Vector3();
const IDENTITY = new THREE.Quaternion();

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
    kind: 'entity' | 'zone';
    id: string;
    before?: Entity;
    zoneBefore?: ZoneBounds | null;
    zoneAfter?: ZoneBounds;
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

  private resolve(): ResolvedTarget | null {
    if (!this.enabled) return null;
    const def = this.cb.target();
    if (def) {
      const spec = sizeSpec(def);
      if (spec) return { kind: 'entity', def, spec, pos: new THREE.Vector3(...def.position), quat: eulerQuat(def.rotation) };
    }
    const z = this.cb.zone?.();
    if (!z) return null;
    const min = new THREE.Vector3(...z.box.min);
    const max = new THREE.Vector3(...z.box.max);
    if (!(max.x > min.x && max.y > min.y && max.z > min.z)) return null;
    const authored: ZoneBounds | null = z.authored
      ? { min: [...z.authored.min] as [number, number, number], max: [...z.authored.max] as [number, number, number] }
      : null;
    return { kind: 'zone', spec: zoneSizeSpec(min, max), authored };
  }

  /** Per frame: place the handles on the selected entity's faces (or the selected zone's bounds box). */
  update() {
    const t = this.resolve();
    if (!t) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    const spec = t.spec;
    const pos = t.kind === 'entity' ? t.pos : ZERO;
    const quat = t.kind === 'entity' ? t.quat : IDENTITY;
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
    const t = this.resolve();
    if (!handle || !t) return;
    e.stopImmediatePropagation(); // not a selection click
    const pos = t.kind === 'entity' ? t.pos.clone() : new THREE.Vector3();
    const quat = t.kind === 'entity' ? t.quat.clone() : new THREE.Quaternion();
    const axisWorld = new THREE.Vector3().setComponent(handle.axis, 1).applyQuaternion(quat);
    // Plane containing the axis through the handle, facing the camera as much as possible
    const at = handle.mesh.position.clone();
    const view = at.clone().sub(this.camera.position).normalize();
    const normal = view.addScaledVector(axisWorld, -view.dot(axisWorld));
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0).addScaledVector(axisWorld, -axisWorld.y);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), at);
    const startHit = new THREE.Vector3();
    if (!this.ray(e).intersectPlane(plane, startHit)) startHit.copy(at);
    this.drag = {
      handle,
      kind: t.kind,
      id: t.kind === 'entity' ? t.def.id : '',
      before: t.kind === 'entity' ? t.def : undefined,
      zoneBefore: t.kind === 'zone' ? t.authored : undefined,
      spec: t.spec,
      pos,
      quat,
      axisWorld,
      plane,
      startHit,
      last: '',
    };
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

    if (d.kind === 'zone') {
      const bounds = (spec.fields(min, max) as { bounds: ZoneBounds }).bounds;
      const key = JSON.stringify(bounds);
      if (key === d.last) return;
      d.last = key;
      d.zoneAfter = bounds;
      try {
        this.cb.previewZone?.(bounds);
      } catch {
        /* invalid: keep the last valid bounds */
      }
      return;
    }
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
    if (!d.last) return;
    if (d.kind === 'zone') {
      if (d.zoneAfter) this.cb.commitZone?.(d.zoneBefore ?? null, d.zoneAfter);
    } else if (d.before) this.cb.commit(d.id, d.before);
  };
}
