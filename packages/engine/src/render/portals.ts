// See-through portals: before the main render, each visible portal (nearest first, up to maxViews) renders its
// target from a virtual camera (the main camera carried through the link) into a render target:
//   - an oblique near plane on the exit portal's plane cuts away whatever sits between the virtual camera and it
//   - only the exit zone is drawn (other zones hidden), under the exit zone's sky and fog
// The portal's view box then samples that texture at screen coordinates, so it lines up pixel for pixel with the
// main view. The views are linear HDR, so bloom and tone mapping in the main pass treat them like the rest.
// One level deep: portals inside a portal view are not drawn.

import * as THREE from 'three/webgpu';
import { mix, screenUV, texture, uniform } from 'three/tsl';
import type { PortalLink } from '../zone/portal';
import type { ZoneRuntime } from '../zone/runtime';
import { withSky, type SkySettings } from './atmosphere';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;
const BLACK = new THREE.Color(0, 0, 0);
/** Per portal mesh: the color its view fades to (the target's horizon) and how far it has faded (0..1). */
const fadeColor: N = (uniform(new THREE.Color()) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.portalColor as THREE.Color | undefined) ?? BLACK);
const fadeAmount: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.portalFade as number | undefined) ?? 0);
/** Depth of the box behind a portal panel while the camera is right at it (> the near plane's corner distance). */
const CAP_DEPTH = 0.15;
/** Share of `viewDistance` over which a view fades out. */
const FADE_BAND = 0.2;

/**
 * Start a new view within the frame. three refreshes per-frame node data (light colors, instance matrices) once per
 * animation frame, not per render: without this, the first view of a frame (a portal view, lit like its zone) would
 * leave its ambient light and moved instances in every later view, the main one included. Call before each render of
 * the scene once lights or instances changed for it.
 */
export function newView(renderer: THREE.WebGPURenderer) {
  const nodes = (renderer as unknown as { _nodes?: { nodeFrame: { frameId: number } } })._nodes;
  if (nodes) nodes.nodeFrame.frameId++;
}

interface Slot {
  rt: THREE.RenderTarget;
  material: THREE.MeshBasicNodeMaterial;
  camera: THREE.PerspectiveCamera;
}

const size = new THREE.Vector2();
const box = new THREE.Box3();
const frustum = new THREE.Frustum();
const projView = new THREE.Matrix4();
const center = new THREE.Vector3();
const plane = new THREE.Plane();
const normal = new THREE.Vector3();
const q = new THREE.Vector4();
const c = new THREE.Vector4();

export const portalTuning = {
  /** Portal views rendered per frame (nearest visible first). Others show nothing. */
  maxViews: 2,
  /** Resolution of the portal views relative to the screen. */
  resolution: 1,
  /** Closer than this (m) to the exit plane a view isn't cut at the plane (see virtualCamera). */
  obliqueMin: 0.6,
};

export class PortalRenderer {
  private slots: Slot[] = [];
  /** Portals too far to render, or past maxViews: a flat fill in the target's horizon color. */
  private distant: THREE.MeshBasicNodeMaterial;

  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
  ) {
    for (let i = 0; i < 2; i++) this.slots.push(this.makeSlot());
    this.distant = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
    this.distant.colorNode = fadeColor;
    this.distant.fog = false;
    this.distant.userData.shared = true;
  }

  private makeSlot(): Slot {
    // Not antialiased itself: the post-processing AA pass smooths the whole composited frame, portal views included
    const rt = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType });
    // 32-bit float depth: with the camera's 5 cm near plane, 24-bit depth can't separate faces and lines on far
    // mountains (lines behind ridges showed through)
    rt.depthTexture = new THREE.DepthTexture(1, 1);
    rt.depthTexture.type = THREE.FloatType;
    const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
    material.colorNode = mix(texture(rt.texture, screenUV), fadeColor, fadeAmount);
    material.fog = false;
    material.userData.shared = true;
    return { rt, material, camera: new THREE.PerspectiveCamera() };
  }

  /** A mesh per view material, for shader warm-up. */
  warmupMeshes() {
    return [...this.slots.map((s) => s.material), this.distant].map((m) => new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m));
  }

  /**
   * Render the views of the portals `camera` can see and show them. `zones`: every loaded zone (all get hidden but
   * the exit zone while a view renders, then restored to `mainVisible`). `skyOf` gives a zone's sky.
   */
  update(
    camera: THREE.PerspectiveCamera,
    links: PortalLink[],
    zones: Iterable<ZoneRuntime>,
    mainVisible: (zone: ZoneRuntime) => boolean,
    skyOf: (zoneId: string) => SkySettings,
    /** Zones drawn in a view of this exit zone (it and the zones physically joined to it). */
    viewZones: (exitZone: string) => Set<string>,
    /** Called with each view's camera before it renders (the exit zone's backdrop). */
    beforeView?: (vcam: THREE.PerspectiveCamera, link: PortalLink) => void,
  ) {
    for (const link of links) link.mesh.visible = false;
    const zoneList = [...zones];
    for (const z of zoneList) z.root.visible = mainVisible(z);
    if (links.length === 0) return;

    camera.updateMatrixWorld();
    projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView, camera.coordinateSystem);
    const visible: { link: PortalLink; d: number; sky: SkySettings }[] = [];
    for (const link of links) {
      if (!link.mesh.parent?.parent?.visible) continue; // its zone isn't drawn in this view
      const [w, h] = link.def.size;
      box.setFromCenterAndSize(center.set(0, 0, 0), new THREE.Vector3(w, h, 0.4)).applyMatrix4(link.matrix);
      if (!frustum.intersectsBox(box)) continue;
      const d = box.distanceToPoint(camera.position);
      const sky = skyOf(link.exitZone);
      const ud = link.mesh.userData;
      ((ud.portalColor as THREE.Color | undefined) ?? (ud.portalColor = new THREE.Color())).setHex(sky.horizon);
      ud.portalFade = THREE.MathUtils.smoothstep(d, link.def.viewDistance * (1 - FADE_BAND), link.def.viewDistance);
      link.mesh.material = this.distant;
      link.mesh.visible = true;
      this.updateCap(link, camera);
      if (d < link.def.viewDistance) visible.push({ link, d, sky });
    }
    visible.sort((x, y) => x.d - y.d);
    const n = Math.min(visible.length, portalTuning.maxViews, this.slots.length);
    if (n === 0) return;
    for (const { link } of visible) link.mesh.visible = false; // not in each other's views

    this.renderer.getDrawingBufferSize(size).multiplyScalar(portalTuning.resolution).floor();
    const prevTarget = this.renderer.getRenderTarget();
    for (let i = 0; i < n; i++) {
      const { link } = visible[i];
      const slot = this.slots[i];
      if (slot.rt.width !== size.x || slot.rt.height !== size.y) slot.rt.setSize(Math.max(1, size.x), Math.max(1, size.y));
      const { sky } = visible[i];
      const vcam = this.virtualCamera(slot.camera, camera, link, sky.fogFar);
      beforeView?.(vcam, link);
      const shown = viewZones(link.exitZone);
      for (const z of zoneList) z.root.visible = z.id !== link.zone && shown.has(z.id);
      withSky(sky, () => {
        newView(this.renderer);
        this.renderer.setRenderTarget(slot.rt);
        this.renderer.render(this.scene, vcam);
      });
      link.mesh.material = slot.material;
      const cap = link.mesh.userData.cap as THREE.Mesh | undefined;
      if (cap) cap.material = slot.material;
    }
    this.renderer.setRenderTarget(prevTarget);
    for (const z of zoneList) z.root.visible = mainVisible(z);
    for (const { link } of visible) link.mesh.visible = true;
  }

  /**
   * Right at the plane (closer than the near plane's reach), the flat panel would be cut by the camera's near plane
   * and flash what's behind it. Then the panel gets a box behind it (away from the camera), showing the same view.
   */
  private updateCap(link: PortalLink, camera: THREE.Camera) {
    const local = center.copy(camera.position).applyMatrix4(link.inverse);
    const [w, h] = link.def.size;
    const near = Math.abs(local.z) < CAP_DEPTH && Math.abs(local.x) < w / 2 + CAP_DEPTH && Math.abs(local.y) < h / 2 + CAP_DEPTH;
    let cap = link.mesh.userData.cap as THREE.Mesh | undefined;
    if (!near) {
      if (cap) cap.visible = false;
      return;
    }
    if (!cap || cap.userData.w !== w || cap.userData.h !== h) {
      cap?.geometry.dispose();
      cap?.removeFromParent();
      // Open toward the camera (no face in the plane itself: the panel is there)
      cap = new THREE.Mesh(new THREE.BoxGeometry(w, h, CAP_DEPTH), this.distant);
      cap.frustumCulled = false;
      cap.userData = { w, h };
      link.mesh.add(cap);
      link.mesh.userData.cap = cap;
    }
    cap.position.z = local.z < 0 ? CAP_DEPTH / 2 : -CAP_DEPTH / 2;
    cap.material = link.mesh.material;
    cap.visible = true;
  }

  /** The main camera carried through the link, with its near plane on the exit portal's plane. */
  private virtualCamera(out: THREE.PerspectiveCamera, cam: THREE.PerspectiveCamera, link: PortalLink, fogFar: number) {
    out.fov = cam.fov;
    out.aspect = cam.aspect;
    out.near = cam.near;
    out.far = Math.max(500, fogFar * 1.1);
    out.zoom = cam.zoom;
    out.coordinateSystem = cam.coordinateSystem;
    // Same depth convention as the main camera (set before building the projection: the renderer would otherwise
    // flip it and rebuild the matrix, losing the oblique near plane)
    (out as unknown as { _reversedDepth: boolean })._reversedDepth = cam.reversedDepth;
    out.matrixWorld.multiplyMatrices(link.xf, cam.matrixWorld);
    out.matrixWorld.decompose(out.position, out.quaternion, out.scale);
    out.matrixWorldInverse.copy(out.matrixWorld).invert();
    out.matrixAutoUpdate = false;
    out.matrixWorldAutoUpdate = false;
    out.matrix.copy(out.matrixWorld);
    out.updateProjectionMatrix();

    // Exit plane, its normal pointing away from the virtual camera (what's beyond it stays)
    const exitMatrix = link.xf.clone().multiply(link.matrix);
    normal.set(0, 0, 1).transformDirection(exitMatrix);
    center.setFromMatrixPosition(exitMatrix);
    const dist = normal.dot(center.clone().sub(out.position));
    // Right at the portal the oblique frustum degenerates (depth precision collapses: things show through each
    // other, or everything is cut). That close, nothing fits between the camera and the plane anyway: skip the cut.
    if (Math.abs(dist) < portalTuning.obliqueMin) return out;
    if (dist < 0) normal.negate();
    plane.setFromNormalAndCoplanarPoint(normal, center).applyMatrix4(out.matrixWorldInverse);
    // Kept side: n·x + d > 0, nudged a little toward the camera so the frame's inner faces aren't cut
    obliqueNear(
      out.projectionMatrix,
      new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant + 0.02),
      out.far,
      out.reversedDepth ? 'reversed' : out.coordinateSystem === THREE.WebGPUCoordinateSystem ? 'zeroToOne' : 'minusOneToOne',
    );
    out.projectionMatrixInverse.copy(out.projectionMatrix).invert();
    return out;
  }
}

/**
 * Replace the projection's near plane with a view-space clip plane (Lengyel's oblique frustum). `plane4`: plane with
 * the kept side positive and the camera on the negative side. Depth conventions: 0..1 (WebGPU), -1..1 (WebGL), or
 * reversed (near = 1, far = 0: the depth row is the w row minus the 0..1 one).
 */
function obliqueNear(m: THREE.Matrix4, plane4: THREE.Vector4, far: number, depth: 'zeroToOne' | 'minusOneToOne' | 'reversed') {
  const e = m.elements;
  // The far corner of the frustum (view space, w scaled so it's on the far plane in any convention)
  q.set((Math.sign(plane4.x) + e[8]) / e[0], (Math.sign(plane4.y) + e[9]) / e[5], -1, 1 / far);
  const dot = plane4.dot(q);
  if (depth === 'reversed') {
    c.copy(plane4).multiplyScalar(1 / dot);
    e[2] = -c.x;
    e[6] = -c.y;
    e[10] = -1 - c.z;
    e[14] = -c.w;
  } else if (depth === 'zeroToOne') {
    c.copy(plane4).multiplyScalar(1 / dot);
    e[2] = c.x;
    e[6] = c.y;
    e[10] = c.z;
    e[14] = c.w;
  } else {
    c.copy(plane4).multiplyScalar(2 / dot);
    e[2] = c.x;
    e[6] = c.y;
    e[10] = c.z + 1;
    e[14] = c.w;
  }
}
