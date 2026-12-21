// See-through portals: before the main render, each visible portal (nearest first, up to maxViews) renders its
// target from a virtual camera (the main camera carried through the link) into a render target:
//   - a clip plane on the exit portal's plane cuts away whatever sits between the virtual camera and it (a hardware
//     clip distance where the GPU has them; not an oblique near plane: that moves far depth values away from 0, where
//     the reversed float depth buffer is precise, and lines behind ridges showed through)
//   - only the exit zone is drawn (other zones hidden), under the exit zone's sky and fog
// The portal's view box then samples that texture at screen coordinates, so it lines up pixel for pixel with the
// main view. The views are linear HDR, so bloom and tone mapping in the main pass treat them like the rest.
// A view only draws the screen rectangle its opening covers (a view offset on its camera + the same viewport in the
// target): the same pixels as the full view, but everything outside the opening is culled and never shaded.
// Two levels deep: a portal seen inside a portal view (hub → hallway → zone) gets a view of its own, rendered first
// from the view's camera carried through it too. Portals inside that one are a flat fill. Each view still samples
// at screen coordinates: every virtual camera is the main camera moved, with the same projection.

import * as THREE from 'three/webgpu';
import { mix, screenUV, texture, uniform } from 'three/tsl';
import type { PortalLink } from '../zone/portal';
import type { ZoneRuntime } from '../zone/runtime';
import { colorNumber } from '../zone/schema';
import { viewFar, withSky, type SkySettings } from './atmosphere';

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
/** Degrees over which a view fades out before its `viewAngle`. */
const ANGLE_BAND = 10;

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
  /** The same view for portals that fade to clear: see-through as it fades. */
  clear: THREE.MeshBasicNodeMaterial;
  camera: THREE.PerspectiveCamera;
}

const size = new THREE.Vector2();
const box = new THREE.Box3();
const frustum = new THREE.Frustum();
const projView = new THREE.Matrix4();
const center = new THREE.Vector3();
const normal = new THREE.Vector3();
const corner = new THREE.Vector3();
/** The scene's one clip plane (world space): keeps everything except while a portal view renders. */
const clipPlane = new THREE.Plane();
const KEEP_ALL = () => clipPlane.set(new THREE.Vector3(0, 1, 0), 1e9);

export const portalTuning = {
  /** Portal views rendered per frame (nearest visible first). Others show nothing. */
  maxViews: 2,
  /** Views of portals seen inside a portal view, per frame (nearest first, in the nearest views). Others: a flat fill. */
  maxNestedViews: 1,
  /** Resolution of the portal views relative to the screen. */
  resolution: 1,
  /** Draw only the part of a view its opening shows. */
  crop: true,
  /** Margin around the opening (share of the screen height): glass inside the view refracts past its edge. */
  cropMargin: 0.03,
};

export class PortalRenderer {
  private slots: Slot[] = [];
  /** The portal the camera arm reaches out of (`rig.through.exitKey`): a one-way portal shows only then. */
  through: string | null = null;
  /** Views of portals inside a portal view. */
  private nestedSlots: Slot[] = [];
  /** Portals too far to render, or past maxViews: a flat fill in the target's horizon color. */
  private distant: THREE.MeshBasicNodeMaterial;

  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
  ) {
    for (let i = 0; i < 2; i++) this.slots.push(this.makeSlot());
    this.nestedSlots.push(this.makeSlot());
    // The whole scene is a clipping group with one plane, always: every material compiles once with it (the warm-up
    // covers that), and a portal view only moves the plane. Outside portal views it keeps everything.
    KEEP_ALL();
    // (isGroup too: three only applies a clipping group to groups; without it the plane never cut anything)
    Object.assign(scene, { isGroup: true, isClippingGroup: true, enabled: true, clippingPlanes: [clipPlane], clipIntersection: false, clipShadows: false });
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
    const clear = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false });
    clear.colorNode = texture(rt.texture, screenUV);
    clear.opacityNode = (fadeAmount as N).oneMinus();
    clear.fog = false;
    clear.userData.shared = true;
    return { rt, material, clear, camera: new THREE.PerspectiveCamera() };
  }

  /** A mesh per view material, for shader warm-up. */
  warmupMeshes() {
    return [...[...this.slots, ...this.nestedSlots].flatMap((s) => [s.material, s.clear]), this.distant].map((m) => new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m));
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

    const visible = this.visibleFrom(camera, links, (l) => !!l.mesh.parent?.parent?.visible && (!l.def.oneWay || l.key === this.through), skyOf);
    const n = Math.min(visible.length, portalTuning.maxViews, this.slots.length);
    if (n === 0) return;
    for (const { link } of visible) link.mesh.visible = false; // not in each other's views

    this.renderer.getDrawingBufferSize(size).multiplyScalar(portalTuning.resolution).floor();
    const prevTarget = this.renderer.getRenderTarget();
    let nestedLeft = Math.min(portalTuning.maxNestedViews, this.nestedSlots.length);
    for (let i = 0; i < n; i++) {
      const { link, sky } = visible[i];
      const slot = this.slots[i];
      const vcam = this.virtualCamera(slot.camera, camera, link, sky);
      const shown = viewZones(link.exitZone);
      // Portals in this view (but its own exit): the nearest gets a view of its own, rendered first; the others a fill
      const inner = this.visibleFrom(vcam, links, (l) => shown.has(l.zone) && l.key !== link.exitKey && l.zone !== link.zone && !l.def.oneWay, skyOf);
      for (const { link: l } of inner) l.mesh.visible = false;
      for (let j = 0; j < inner.length && nestedLeft > 0; j++, nestedLeft--) {
        const nested = inner[j];
        const nslot = this.nestedSlots[this.nestedSlots.length - nestedLeft];
        const ncam = this.virtualCamera(nslot.camera, vcam, nested.link, nested.sky);
        this.renderView(nslot, nested.link, ncam, nested.sky, links, zoneList, viewZones, beforeView);
        nested.link.mesh.userData.portalRendered = true;
      }
      this.showViews(inner, true);
      this.renderView(slot, link, vcam, sky, links, zoneList, viewZones, beforeView);
      for (const { link: l } of inner) {
        l.mesh.visible = false;
        l.mesh.userData.portalRendered = false;
      }
      link.mesh.userData.portalRendered = true;
    }
    this.renderer.setRenderTarget(prevTarget);
    for (const z of zoneList) z.root.visible = mainVisible(z);
    this.showViews(visible, false);
  }

  /**
   * The portals `cam` sees (that pass `include`), nearest first, each set up to show a flat fill (or nothing, for
   * portals that fade to clear) until its view is rendered. Fully faded ones are left out.
   */
  private visibleFrom(cam: THREE.PerspectiveCamera, links: PortalLink[], include: (l: PortalLink) => boolean, skyOf: (zoneId: string) => SkySettings) {
    cam.updateMatrixWorld();
    projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView, cam.coordinateSystem);
    const visible: { link: PortalLink; d: number; sky: SkySettings }[] = [];
    for (const link of links) {
      if (!include(link)) continue;
      const [w, h] = link.def.size;
      box.setFromCenterAndSize(center.set(0, 0, 0), new THREE.Vector3(w, h, 0.4)).applyMatrix4(link.matrix);
      if (!frustum.intersectsBox(box)) continue;
      const d = box.distanceToPoint(cam.position);
      const sky = skyOf(link.exitZone);
      const ud = link.mesh.userData;
      const def = link.def;
      ((ud.portalColor as THREE.Color | undefined) ?? (ud.portalColor = new THREE.Color())).setHex(def.fade === 'color' ? colorNumber(def.fadeColor) : sky.horizon);
      // Faded by distance, and by how far off straight on it's seen (viewAngle)
      let fade = THREE.MathUtils.smoothstep(d, def.viewDistance * (1 - FADE_BAND), def.viewDistance);
      if (def.viewAngle < 90) {
        // Measured to the nearest point of the opening: anywhere in front of it is straight on (right at a portal the
        // angle to its center says nothing; the camera arm reaching through one sits just past its plane)
        const local = center.copy(cam.position).applyMatrix4(link.inverse);
        const dx = local.x - THREE.MathUtils.clamp(local.x, -w / 2, w / 2);
        const dy = local.y - THREE.MathUtils.clamp(local.y, -h / 2, h / 2);
        const len = Math.hypot(dx, dy, local.z);
        const off = len < 1e-6 ? 0 : THREE.MathUtils.radToDeg(Math.acos(Math.min(1, Math.abs(local.z) / len)));
        fade = Math.max(fade, THREE.MathUtils.smoothstep(off, def.viewAngle - ANGLE_BAND, def.viewAngle));
      }
      ud.portalFade = fade;
      // Fading to clear: nothing shows until its view is rendered (then it's drawn see-through as it fades)
      ud.portalClear = def.fade === 'clear';
      ud.portalRendered = false;
      link.mesh.material = this.distant;
      link.mesh.visible = !ud.portalClear;
      this.updateCap(link, cam);
      if (fade < 1) visible.push({ link, d, sky });
    }
    visible.sort((x, y) => x.d - y.d);
    return visible;
  }

  /** Show portals: rendered views as their view, the rest as a flat fill (or nothing for portals that fade to clear). */
  private showViews(list: { link: PortalLink }[], keepFlag: boolean) {
    for (const { link } of list) {
      const ud = link.mesh.userData;
      link.mesh.visible = !!ud.portalRendered || !ud.portalClear;
      if (!keepFlag) ud.portalRendered = false;
    }
  }

  /** Render one portal's view into `slot` and put it on the portal's panel. */
  private renderView(
    slot: Slot,
    link: PortalLink,
    vcam: THREE.PerspectiveCamera,
    sky: SkySettings,
    links: PortalLink[],
    zoneList: ZoneRuntime[],
    viewZones: (exitZone: string) => Set<string>,
    beforeView?: (vcam: THREE.PerspectiveCamera, link: PortalLink) => void,
  ) {
    if (slot.rt.width !== size.x || slot.rt.height !== size.y) slot.rt.setSize(Math.max(1, size.x), Math.max(1, size.y));
    const part = vcam.view?.enabled ? vcam.view : null;
    if (part) slot.rt.viewport.set(part.offsetX, part.offsetY, part.width, part.height);
    else slot.rt.viewport.set(0, 0, slot.rt.width, slot.rt.height);
    beforeView?.(vcam, link);
    const shown = viewZones(link.exitZone);
    // The portal's own zone stays hidden, unless the link leads back into it (a same-zone portal)
    for (const z of zoneList) z.root.visible = shown.has(z.id) && (z.id !== link.zone || link.exitZone === link.zone);
    this.exitPlane(link, vcam);
    // The exit's own panel lies on the exit plane; it would cover the whole view (a same-zone link can show it)
    const exitMesh = links.find((l) => l.key === link.exitKey)?.mesh;
    const exitShown = exitMesh?.visible ?? false;
    if (exitMesh) exitMesh.visible = false;
    withSky(sky, () => {
      newView(this.renderer);
      this.renderer.setRenderTarget(slot.rt);
      this.renderer.render(this.scene, vcam);
    });
    if (exitMesh) exitMesh.visible = exitShown;
    KEEP_ALL();
    // See-through only while it fades: drawn see-through, glass and lines behind it (drawn later) showed on it
    const ud = link.mesh.userData;
    const view = ud.portalClear && (ud.portalFade as number) > 0 ? slot.clear : slot.material;
    link.mesh.material = view;
    const cap = link.mesh.userData.cap as THREE.Mesh | undefined;
    if (cap) cap.material = view;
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
  private virtualCamera(out: THREE.PerspectiveCamera, cam: THREE.PerspectiveCamera, link: PortalLink, sky: SkySettings) {
    out.fov = cam.fov;
    out.aspect = cam.aspect;
    out.near = cam.near;
    out.far = viewFar(sky);
    out.zoom = cam.zoom;
    out.coordinateSystem = cam.coordinateSystem;
    // Same depth convention as the main camera (set before building the projection: the renderer would otherwise
    // flip it and rebuild the matrix)
    (out as unknown as { _reversedDepth: boolean })._reversedDepth = cam.reversedDepth;
    out.matrixWorld.multiplyMatrices(link.xf, cam.matrixWorld);
    out.matrixWorld.decompose(out.position, out.quaternion, out.scale);
    out.matrixWorldInverse.copy(out.matrixWorld).invert();
    out.matrixAutoUpdate = false;
    out.matrixWorldAutoUpdate = false;
    out.matrix.copy(out.matrixWorld);
    this.cropView(out, cam, link);

    return out;
  }

  /** Limit `out` (the view through `link`) to the pixels the opening covers as seen from `cam`. */
  private cropView(out: THREE.PerspectiveCamera, cam: THREE.PerspectiveCamera, link: PortalLink) {
    out.clearViewOffset(); // (updates the projection: the full view's)
    const outer = cam.view?.enabled ? cam.view : null; // a view inside a view shows at most its part
    let x0 = outer?.offsetX ?? 0,
      y0 = outer?.offsetY ?? 0,
      x1 = outer ? outer.offsetX + outer.width : size.x,
      y1 = outer ? outer.offsetY + outer.height : size.y;
    if (portalTuning.crop) {
      const [w, h] = link.def.size;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < 4; i++) {
        corner.set(i & 1 ? w / 2 : -w / 2, i & 2 ? h / 2 : -h / 2, 0).applyMatrix4(link.matrix).applyMatrix4(cam.matrixWorldInverse);
        // A corner beside or behind the camera has no place on the screen: keep the whole view (it's filling it anyway)
        if (corner.z > -Math.max(CAP_DEPTH * 2, cam.near * 2)) {
          minX = minY = -Infinity;
          maxX = maxY = Infinity;
          break;
        }
        corner.applyMatrix4(out.projectionMatrix);
        minX = Math.min(minX, corner.x);
        maxX = Math.max(maxX, corner.x);
        minY = Math.min(minY, corner.y);
        maxY = Math.max(maxY, corner.y);
      }
      const pad = Math.ceil(size.y * portalTuning.cropMargin);
      x0 = Math.max(x0, Math.floor((minX * 0.5 + 0.5) * size.x) - pad);
      x1 = Math.min(x1, Math.ceil((maxX * 0.5 + 0.5) * size.x) + pad);
      y0 = Math.max(y0, Math.floor((0.5 - maxY * 0.5) * size.y) - pad);
      y1 = Math.min(y1, Math.ceil((0.5 - minY * 0.5) * size.y) + pad);
    }
    if (x0 <= 0 && y0 <= 0 && x1 >= size.x && y1 >= size.y) return;
    x0 = Math.min(x0, size.x - 1);
    y0 = Math.min(y0, size.y - 1);
    out.setViewOffset(size.x, size.y, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    out.aspect = cam.aspect; // (setViewOffset takes it from the target, which is rounded to whole pixels)
    out.updateProjectionMatrix();
  }

  /** Clip the view at the exit portal's plane: keep the side away from the virtual camera. */
  private exitPlane(link: PortalLink, vcam: THREE.Camera) {
    const exitMatrix = link.xf.clone().multiply(link.matrix);
    normal.set(0, 0, 1).transformDirection(exitMatrix);
    center.setFromMatrixPosition(exitMatrix);
    if (normal.dot(center.clone().sub(vcam.position)) < 0) normal.negate();
    // Nudged a little toward the camera so the frame's inner faces aren't cut
    clipPlane.setFromNormalAndCoplanarPoint(normal, center);
    clipPlane.constant += 0.02;
  }
}
