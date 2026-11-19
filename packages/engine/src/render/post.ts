// Post-processing: scene pass + bloom (the neon glow), then the renderer's tone mapping and color space.
// One RenderPipeline for both the game camera and the editor camera (render(camera) swaps the pass camera).
// Bloom is three's BloomNode (mip-chain blur), cheap enough to leave on; `enabled = false` renders directly.

import * as THREE from 'three/webgpu';
import { pass } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';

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

  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    this.scenePass = pass(scene, camera);
    const color = this.scenePass.getTextureNode('output');
    this.bloomNode = bloom(color, postTuning.bloomStrength, postTuning.bloomRadius, postTuning.bloomThreshold);
    // Passes default to rendering once per animation frame. Screenshots (MCP) render between frames, so
    // re-render on every render() call instead; the game loop renders once per frame anyway.
    (this.scenePass as { updateBeforeType: string }).updateBeforeType = 'render';
    (this.bloomNode as unknown as { updateBeforeType: string }).updateBeforeType = 'render';
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.pipeline.outputNode = color.add(this.bloomNode);
  }

  get enabled() {
    return this._enabled;
  }
  set enabled(on: boolean) {
    this._enabled = on;
  }

  render(camera: THREE.Camera) {
    if (!this._enabled) {
      this.renderer.render(this.scene, camera);
      return;
    }
    this.scenePass.camera = camera;
    this.bloomNode.strength.value = postTuning.bloomStrength;
    this.bloomNode.radius.value = postTuning.bloomRadius;
    this.bloomNode.threshold.value = postTuning.bloomThreshold;
    this.pipeline.render();
  }
}
