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

export class BackdropRenderer {
  private cam = new THREE.PerspectiveCamera();

  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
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
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();

    this.renderer.getDrawingBufferSize(size);
    if (backdropTarget.width !== size.x || backdropTarget.height !== size.y) backdropTarget.setSize(Math.max(1, size.x), Math.max(1, size.y));
    for (const z of zones) z.root.visible = z === mini;
    const miniSky: SkySettings = {
      ...sky,
      fogNear,
      fogFar,
      lowTop: oy + (sky.lowTop - ay) / s,
      lowBottom: oy + (sky.lowBottom - ay) / s,
    };
    const prev = this.renderer.getRenderTarget();
    withSky(miniSky, () => {
      newView(this.renderer);
      this.renderer.setRenderTarget(backdropTarget);
      this.renderer.render(this.scene, cam);
    });
    this.renderer.setRenderTarget(prev);
    for (const z of zones) z.root.visible = visible(z);
    setBackdropOn(true);
  }
}
