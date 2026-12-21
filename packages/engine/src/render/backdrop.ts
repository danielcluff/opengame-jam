// 3D skybox (zone.json `backdrop`): a miniature scene in its own zone, drawn behind everything as if `scale` times
// bigger. Each frame, before a view that has one, the camera is mapped into the miniature
// (origin + (camera - anchor) / scale, same orientation) and the backdrop zone alone is rendered into
// backdropTarget under the view's sky, with fog distances converted to miniature meters. The sky background then
// shows that image (atmosphere.ts). Things in the miniature move 1/scale as much as the camera: far-away parallax.

import * as THREE from 'three/webgpu';
import type { ZoneBackdrop } from '../zone/schema';
import type { ZoneRuntime } from '../zone/runtime';
import { backdropTarget, setBackdropOn, withSky, type SkySettings } from './atmosphere';
import { newView } from './portals';

const size = new THREE.Vector2();
const tmp = new THREE.Vector3();

/** Backdrop render cost controls (live-tunable through `__sandbox.backdropTuning`). */
export const backdropTuning = {
  /**
   * Backdrop target resolution relative to the drawing buffer. Keep it 1: the streams in the garbage collection skybox
   * run right up to the arena, next to one in the level itself, and below full resolution their ridges look jagged.
   */
  resolutionScale: 1,
  /** Raymarch steps for fog volumes inside the backdrop zone (the full-screen cloud layers are expensive). */
  fogSteps: 10,
};

export class BackdropRenderer {
  private cam = new THREE.PerspectiveCamera();

  /**
   * `foreground`: effects that live around the player, never in a miniature (particles, decals). They aren't
   * frustum culled, and drawing them here made each take its own copy of the backdrop's depth buffer.
   */
  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
    private foreground: () => THREE.Object3D[] = () => [],
  ) {}

  /**
   * Draw `backdrop` as seen from `camera` into the backdrop target and switch it on (off when there's none or its
   * zone isn't built yet). Zone visibility is restored with `visible` afterwards.
   */
  render(camera: THREE.PerspectiveCamera, backdrop: ZoneBackdrop | undefined, sky: SkySettings, zones: ZoneRuntime[], visible: (z: ZoneRuntime) => boolean) {
    setBackdropOn(false);
    const mini = backdrop && zones.find((z) => z.id === backdrop.zone);
    if (!backdrop || !mini?.ready) return;
    const s = backdrop.scale;
    const [ox, oy, oz] = backdrop.origin;
    const [ax, ay, az] = backdrop.anchor;

    camera.updateMatrixWorld();
    const cam = this.cam;
    cam.fov = camera.fov;
    cam.aspect = camera.aspect;
    cam.zoom = camera.zoom;
    cam.coordinateSystem = camera.coordinateSystem;
    (cam as unknown as { _reversedDepth: boolean })._reversedDepth = camera.reversedDepth;
    camera.getWorldPosition(tmp);
    cam.position.set(ox + (tmp.x - ax) / s, oy + (tmp.y - ay) / s, oz + (tmp.z - az) / s);
    camera.getWorldQuaternion(cam.quaternion);
    const scaledFar = (sky.fogFar * backdrop.fogScale) / s;
    // The backdrop's own fog distances when set (full-size m), else the sky's × fogScale
    const fogFar = (backdrop.fogFar ?? sky.fogFar * backdrop.fogScale) / s;
    const fogNear = Math.min(fogFar, (backdrop.fogNear ?? sky.fogNear * backdrop.fogScale) / s);
    cam.near = 0.01;
    // Beyond fogFar for huge backdrop fog layers (e.g. infinite floor/ceiling volumes): their back faces must stay
    // in the frustum so the march runs; reversed float depth keeps precision.
    cam.far = Math.max(50, Math.max(fogFar, scaledFar) * 2);
    this.renderer.getDrawingBufferSize(size);
    const scale = Math.max(0.1, backdropTuning.resolutionScale);
    const tw = Math.max(1, Math.round(size.x * scale));
    const th = Math.max(1, Math.round(size.y * scale));
    if (backdropTarget.width !== tw || backdropTarget.height !== th) backdropTarget.setSize(tw, th);
    // A portal view shows only a part of the screen: draw that part of its backdrop (plus a texel for the upscale)
    const part = camera.view?.enabled ? camera.view : null;
    if (part) {
      const kx = tw / part.fullWidth, ky = th / part.fullHeight;
      const x = Math.max(0, Math.floor(part.offsetX * kx) - 1), y = Math.max(0, Math.floor(part.offsetY * ky) - 1);
      const w = Math.min(tw, Math.ceil((part.offsetX + part.width) * kx) + 1) - x;
      const h = Math.min(th, Math.ceil((part.offsetY + part.height) * ky) + 1) - y;
      const aspect = cam.aspect; // (setViewOffset takes it from the target, which is rounded to whole pixels)
      cam.setViewOffset(tw, th, x, y, w, h);
      cam.aspect = aspect;
      backdropTarget.viewport.set(x, y, w, h);
    } else {
      cam.view = null;
      backdropTarget.viewport.set(0, 0, tw, th);
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    // Backdrop fog volumes march fewer steps: they fill the sky behind the scene and are heavily hazed anyway.
    for (const inst of mini.entities.ofType('fogVolume')) {
      inst.object.traverse((o) => {
        const fv = o.userData.fogVolume as { steps?: number } | undefined;
        if (fv) fv.steps = backdropTuning.fogSteps;
      });
    }
    for (const z of zones) z.root.visible = z === mini;
    const miniSky: SkySettings = {
      ...sky,
      fogNear,
      fogFar,
      lowTop: oy + (sky.lowTop - ay) / s,
      lowBottom: oy + (sky.lowBottom - ay) / s,
    };
    const hidden = this.foreground().filter((o) => o.visible);
    for (const o of hidden) o.visible = false;
    const prev = this.renderer.getRenderTarget();
    withSky(miniSky, () => {
      newView(this.renderer);
      this.renderer.setRenderTarget(backdropTarget);
      this.renderer.render(this.scene, cam);
    });
    this.renderer.setRenderTarget(prev);
    for (const o of hidden) o.visible = true;
    for (const z of zones) z.root.visible = visible(z);
    setBackdropOn(true);
  }
}
