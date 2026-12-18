// Ramp boost handles: with a ramp boost selected, its start (sphere), end (cone, pointing the way it boosts) and
// middle (cube) sit on its ramp's surface. Drag the start or end along the ramp (they follow the surface under the
// pointer, or the nearest part of the ramp when the pointer is off it); drag the middle to slide the whole boost.
// Snaps to `snap` m (Ctrl = no snap). A boost has no move/rotate gizmo: it lives on its ramp.

import * as THREE from 'three/webgpu';
import { RampPath, boostSpan, rideSurface, type Entity, type RampBoostDef, type SurfRampDef } from '@game/engine';

export interface RampBoostCallbacks {
  /** The selected ramp boost (null = none). */
  target(): RampBoostDef | null;
  /** A ramp in the edited zone: its definition and built object (for its world transform and picking). */
  ramp(id: string): { def: SurfRampDef; object: THREE.Object3D } | null;
  /** Apply a patch live while dragging (not an undo step). */
  preview(id: string, patch: Record<string, unknown>): void;
  /** Drag ended: record one undo step from `before` to the current state. */
  commit(id: string, before: Entity): void;
}

type Which = 'from' | 'to' | 'middle';

const SCREEN_SIZE = 0.014;
const COLOR = 0xffffff;
const HOVER = 0xffff40;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The point in the middle of a ramp's ride surface (cross-section coordinates) and its outward normal. */
function surfaceMiddle(ramp: SurfRampDef, faces: RampBoostDef['faces']) {
  const pts = rideSurface(ramp, faces);
  let total = 0;
  for (let j = 1; j < pts.length; j++) total += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
  let left = total / 2;
  for (let j = 1; j < pts.length; j++) {
    const a = pts[j - 1],
      b = pts[j];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left <= len || j === pts.length - 1) {
      const t = len > 0 ? Math.min(1, left / len) : 0;
      const n: [number, number] = [-(b[1] - a[1]) / (len || 1), (b[0] - a[0]) / (len || 1)];
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, n };
    }
    left -= len;
  }
  return { x: 0, y: 0, n: [0, 1] as [number, number] };
}

/** World point on a ramp's surface middle at distance s along it (lifted off the surface by `lift`). */
export function rampSurfacePoint(ramp: SurfRampDef, object: THREE.Object3D, path: RampPath, s: number, faces: RampBoostDef['faces'] = 'both', lift = 0) {
  const f = path.frameAt(s);
  const m = surfaceMiddle(ramp, faces);
  return f.pos
    .clone()
    .addScaledVector(f.right, m.x * (f.scale ?? 1) + m.n[0] * lift)
    .addScaledVector(f.up, m.y * (f.scale ?? 1) + m.n[1] * lift)
    .applyMatrix4(object.matrixWorld);
}

/** The world position the editor keeps on a boost: its middle on the ramp surface. */
export function boostCenter(ramp: SurfRampDef, object: THREE.Object3D, boost: Pick<RampBoostDef, 'from' | 'to' | 'faces'>, path = new RampPath(ramp)) {
  const { s0, s1 } = boostSpan(boost, path);
  const p = rampSurfacePoint(ramp, object, path, (s0 + s1) / 2, boost.faces);
  return [r3(p.x), r3(p.y), r3(p.z)];
}

/** Distance along the ramp under a ray: where it hits the ramp's surface, else the part of the curve nearest the ray. */
export function rampDistanceUnderRay(ray: THREE.Ray, object: THREE.Object3D, path: RampPath) {
  const caster = new THREE.Raycaster(ray.origin, ray.direction);
  const hit = caster.intersectObject(object, true).find((h) => (h.object as THREE.Mesh).isMesh);
  object.updateMatrixWorld();
  const inv = object.matrixWorld.clone().invert();
  if (hit) return path.nearest(hit.point.clone().applyMatrix4(inv));
  return path.nearestToRay(ray.clone().applyMatrix4(inv));
}

export class RampBoostHandles {
  readonly root = new THREE.Group();
  enabled = true;
  /** Snap in meters (null = off). */
  snap: number | null = 0.25;
  dragging = false;
  private handles: Record<Which, THREE.Mesh>;
  private hovered: Which | null = null;
  private raycaster = new THREE.Raycaster();
  private path?: { key: string; path: RampPath };
  private drag?: { which: Which; id: string; before: RampBoostDef; startS: number; last: string };

  constructor(
    private camera: THREE.PerspectiveCamera,
    private dom: HTMLElement,
    private cb: RampBoostCallbacks,
  ) {
    this.root.name = 'editor-ramp-boost';
    this.root.visible = false;
    const mat = () => new THREE.MeshBasicMaterial({ color: COLOR, depthTest: false, depthWrite: false, transparent: true, opacity: 0.9, toneMapped: false });
    this.handles = {
      from: new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), mat()),
      // Cone along +Y, turned to point along the boost
      to: new THREE.Mesh(new THREE.ConeGeometry(0.6, 1.6, 16), mat()),
      middle: new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat()),
    };
    for (const [which, mesh] of Object.entries(this.handles)) {
      mesh.renderOrder = 1003;
      mesh.userData.which = which;
      this.root.add(mesh);
    }
    dom.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    addEventListener('pointermove', this.onPointerMove);
    addEventListener('pointerup', this.onPointerUp);
  }

  /** The ramp's path, cached while the ramp is unchanged. */
  private pathOf(ramp: SurfRampDef) {
    const key = JSON.stringify([ramp.points, ramp.resolution, ramp.closed, ramp.twist, ramp.twistOffset, ramp.orbit, ramp.profile, ramp.halfWidth, ramp.halfWidthEnd]);
    if (this.path?.key !== key) this.path = { key, path: new RampPath(ramp) };
    return this.path.path;
  }

  private current() {
    const def = this.enabled ? this.cb.target() : null;
    const ramp = def ? this.cb.ramp(def.ramp) : null;
    if (!def || !ramp) return null;
    return { def, ramp, path: this.pathOf(ramp.def) };
  }

  /** Per frame: place the handles on the selected boost. */
  update() {
    const c = this.current();
    if (!c) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    const { def, ramp, path } = c;
    ramp.object.updateMatrixWorld();
    const { s0, s1, dir } = boostSpan(def, path);
    const at = { from: def.to >= def.from ? s0 : s1, to: def.to >= def.from ? s1 : s0, middle: (s0 + s1) / 2 };
    const cam = this.camera;
    const tanH = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const rq = ramp.object.getWorldQuaternion(new THREE.Quaternion());
    for (const which of ['from', 'to', 'middle'] as Which[]) {
      const mesh = this.handles[which];
      mesh.position.copy(rampSurfacePoint(ramp.def, ramp.object, path, at[which], def.faces, 0.6));
      const f = path.frameAt(at[which]);
      const along = f.tangent.clone().multiplyScalar(dir).applyQuaternion(rq);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along);
      const k = Math.max(0.05, mesh.position.distanceTo(cam.position) * tanH * SCREEN_SIZE);
      mesh.scale.setScalar(which === 'middle' ? k * 1.2 : k * 1.4);
      const hot = which === this.hovered || which === this.drag?.which;
      (mesh.material as THREE.MeshBasicMaterial).color.setHex(hot ? HOVER : COLOR);
    }
    this.root.updateMatrixWorld(true);
  }

  private ray(e: PointerEvent) {
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray;
  }

  /** True when the pointer is over a handle. */
  isOver(e: PointerEvent): boolean {
    return this.enabled && this.pick(e) !== null;
  }

  private pick(e: PointerEvent): Which | null {
    if (!this.root.visible) return null;
    const ray = this.ray(e);
    const hits = (['from', 'to', 'middle'] as Which[])
      .map((w) => ({ w, m: this.handles[w] }))
      .map(({ w, m }) => ({ w, d: Math.sqrt(ray.distanceSqToPoint(m.position)), r: m.scale.x * 1.3, t: m.position.distanceTo(this.camera.position) }))
      .filter(({ d, r }) => d < r)
      .sort((a, b) => a.t - b.t);
    return hits[0]?.w ?? null;
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.enabled || e.button !== 0) return;
    const which = this.pick(e);
    const c = this.current();
    if (!which || !c) return;
    e.stopImmediatePropagation(); // not a selection click
    this.drag = { which, id: c.def.id, before: c.def, startS: rampDistanceUnderRay(this.ray(e), c.ramp.object, c.path), last: '' };
    this.dragging = true;
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    if (!this.drag) {
      const w = e.buttons === 0 ? this.pick(e) : null;
      this.hovered = w;
      if (w) this.dom.style.cursor = 'grab';
      else if (this.dom.style.cursor === 'grab') this.dom.style.cursor = '';
      return;
    }
    const c = this.current();
    if (!c) return;
    const d = this.drag;
    const snap = (s: number) => (this.snap && !e.ctrlKey ? Math.round(s / this.snap) * this.snap : s);
    const L = c.path.length;
    const clamp = (s: number) => Math.min(L, Math.max(0, s));
    const s = rampDistanceUnderRay(this.ray(e), c.ramp.object, c.path);
    let from = d.before.from,
      to = d.before.to;
    if (d.which === 'middle') {
      // Slide both ends, keeping the length (stops at the ramp's ends)
      const lo = Math.min(from, to),
        hi = Math.max(from, to);
      const shift = Math.min(L - hi, Math.max(-lo, snap(s - d.startS)));
      from += shift;
      to += shift;
    } else if (d.which === 'from') from = clamp(snap(s));
    else to = clamp(snap(s));
    const patch = { from: r3(from), to: r3(to), position: boostCenter(c.ramp.def, c.ramp.object, { from, to, faces: c.def.faces }, c.path) };
    const key = JSON.stringify(patch);
    if (key === d.last) return;
    d.last = key;
    try {
      this.cb.preview(d.id, patch);
    } catch {
      /* invalid: keep the last valid state */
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
