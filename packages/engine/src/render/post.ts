// Post-processing: scene pass + bloom (the neon glow), antialiasing, then tone mapping and color space.
// One RenderPipeline for both the game camera and the editor camera (render(camera) swaps the pass camera).
// Bloom is three's BloomNode (mip-chain blur), cheap enough to leave on; `enabled = false` renders directly.
// Antialiasing is a pass over the finished frame (not MSAA), so portal views and backdrops composited into it are
// smoothed the same way: SMAA (default; on linear color, before tone mapping) or FXAA (cheaper, softer on thin
// lines; after conversion to sRGB, as it expects).

import * as THREE from 'three/webgpu';
import { pass, renderOutput } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { speedOverlay } from './speedFx';

export type Antialias = 'smaa' | 'fxaa' | 'off';

/** Live-tunable look (MCP tuning_set { post: {...} }). */
export const postTuning = {
  /** Glow amount. */
  bloomStrength: 0.7,
  /** Blur spread (0..1). */
  bloomRadius: 0.25,
  /**
   * Luminance below which nothing glows. Too low and dense grid lines (floors seen at a grazing angle) bloom
   * into a haze; too high and saturated neon (magenta, blue: low luminance) stops glowing.
   */
  bloomThreshold: 0.35,
};

export class PostFx {
  private pipeline: THREE.RenderPipeline;
  private scenePass: ReturnType<typeof pass>;
  private bloomNode: ReturnType<typeof bloom>;
  private _enabled = true;
  /** PostFx.render() calls so far: the scene pass and bloom run once each. */
  private renders = 0;

  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
    camera: THREE.Camera,
    antialias: Antialias = 'smaa',
  ) {
    this.scenePass = pass(scene, camera);
    const color = this.scenePass.getTextureNode('output');
    this.bloomNode = bloom(color, postTuning.bloomStrength, postTuning.bloomRadius, postTuning.bloomThreshold);
    // Passes default to rendering once per animation frame. Screenshots (MCP) and the bench render between frames,
    // so these run on every renderer.render() call instead ('render'), but only on the first one of each
    // PostFx.render(): the pipeline's own steps (bloom, the final combine, SMAA) are renderer.render() calls too,
    // and each re-rendered the whole scene (4 scene passes a frame).
    for (const node of [this.scenePass, this.bloomNode] as unknown as { updateBeforeType: string; updateBefore(f: unknown): unknown }[]) {
      node.updateBeforeType = 'render';
      const update = node.updateBefore.bind(node);
      let done = -1;
      node.updateBefore = (frame) => {
        if (done === this.renders) return;
        done = this.renders;
        return update(frame);
      };
    }
    this.pipeline = new THREE.RenderPipeline(renderer);
    const lit = speedOverlay(color, this.bloomNode); // color + bloom, with the speed overlays (render/speedFx.ts)
    if (antialias === 'smaa') this.pipeline.outputNode = smaa(lit);
    else if (antialias === 'fxaa') {
      this.pipeline.outputColorTransform = false; // FXAA wants display colors: tone map + sRGB first
      this.pipeline.outputNode = fxaa(renderOutput(lit));
    } else this.pipeline.outputNode = lit;
  }

  get enabled() {
    return this._enabled;
  }

  /** Where the scene is drawn (null = the canvas, with post off): background shader compiles target this. */
  get sceneTarget(): THREE.RenderTarget | null {
    return this._enabled ? (this.scenePass as unknown as { renderTarget: THREE.RenderTarget }).renderTarget : null;
  }
  set enabled(on: boolean) {
    this._enabled = on;
  }

  render(camera: THREE.Camera) {
    if (!this._enabled) {
      this.renderer.render(this.scene, camera);
      return;
    }
    this.renders++;
    this.scenePass.camera = camera;
    this.bloomNode.strength.value = postTuning.bloomStrength;
    this.bloomNode.radius.value = postTuning.bloomRadius;
    this.bloomNode.threshold.value = postTuning.bloomThreshold;
    this.pipeline.render();
  }
}
