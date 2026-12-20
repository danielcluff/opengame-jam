// Post-processing: scene pass + bloom (the neon glow), antialiasing, then tone mapping and color space.
// One RenderPipeline for both the game camera and the editor camera (render(camera) swaps the pass camera).
// Bloom is a quarter-resolution mip-chain blur (`./bloom.ts`: same 5-mip glow as three's BloomNode, half its
// resolution); `enabled = false` renders directly.
// Antialiasing is a pass over the finished frame (not MSAA), so portal views and backdrops composited into it are
// smoothed the same way: FXAA (default; one pass after conversion to sRGB, softens thin lines) or SMAA (sharper on
// linear color before tone mapping, but three full-resolution passes with search loops: several times the GPU cost).

import * as THREE from 'three/webgpu';
import { float, pass, renderOutput, screenUV, texture, uniform, vec4 } from 'three/tsl';
import { bloom } from './bloom';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { speedOverlay } from './speedFx';

export type Antialias = 'smaa' | 'fxaa' | 'off';

/**
 * FXAA/SMAA wrap their input in an RTTNode whose full-screen target has a depth buffer by default. three keys render
 * contexts by attachment layout only, so that target shared one context with the portal/backdrop targets (same
 * half-float color + depth) while its 24-bit depth differs from their float depth: background compiles for those
 * contexts then built ~140 pipelines for a depth format no scene draw uses. A fullscreen pass needs no depth.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function noRttDepth(node: any) {
  const rt = node?.textureNode?.isRTTNode ? node.textureNode.renderTarget : null;
  if (rt) rt.depthBuffer = false;
}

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
  private bloomNode!: ReturnType<typeof bloom>;
  private color: unknown;
  private lits = new Map<boolean, unknown>();
  private outputs = new Map<string, unknown>();
  private _enabled = true;
  private _antialias: Antialias;
  private _bloom = true;
  private _bloomResolution: number;
  /**
   * Overlay scene drawn in its own pass after the world and composited over the finished frame (before AA, after
   * bloom/speed overlays): world-space waypoint markers, hints and similar UI that should live in 3D but never be
   * hidden by the scene's depth buffer or post effects. Add unlit `depthTest: false` transparent objects here.
   */
  readonly overlayScene = new THREE.Scene();
  private overlayTarget!: THREE.RenderTarget;
  /** 1 while the overlay pass is rendered this frame, 0 when the composite skips its (stale) texture. */
  private overlayStrength = uniform(0);
  private _overlayVisible = false;
  private overlaySize = new THREE.Vector2();
  /** PostFx.render() calls so far: the scene pass and bloom run once each. */
  private renders = 0;

  constructor(
    private renderer: THREE.WebGPURenderer,
    private scene: THREE.Scene,
    camera: THREE.Camera,
    antialias: Antialias = 'fxaa',
    bloomOn = true,
    bloomResolution = 0.25,
  ) {
    this._antialias = antialias;
    this._bloom = bloomOn;
    this._bloomResolution = bloomResolution;
    this.scenePass = pass(scene, camera);
    this.color = this.scenePass.getTextureNode('output');
    this.wrapOnce(this.scenePass); // once per PostFx.render(), not per internal pipeline render pass
    this.bloomNode = this.makeBloomNode();
    this.overlayScene.name = 'post-overlay';
    this.overlayTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false });
    this.overlayTarget.texture.name = 'overlay';
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.applyOutput();
  }

  /** Whether the overlay scene is drawn and composited this frame (set by the overlay's owner before render()). */
  get overlayVisible() {
    return this._overlayVisible;
  }
  set overlayVisible(on: boolean) {
    this._overlayVisible = on;
  }

  /**
   * Passes default to rendering once per animation frame. Screenshots (MCP) and the bench render between frames,
   * so these run on every renderer.render() call instead ('render'), but only on the first one of each
   * PostFx.render(): the pipeline's own steps (bloom, the final combine, SMAA) are renderer.render() calls too,
   * and each re-rendered the whole scene (4 scene passes a frame).
   */
  private wrapOnce(node: unknown) {
    const n = node as { updateBeforeType: string; updateBefore(f: unknown): unknown };
    n.updateBeforeType = 'render';
    const update = n.updateBefore.bind(n);
    let done = -1;
    n.updateBefore = (frame) => {
      if (done === this.renders) return;
      done = this.renders;
      return update(frame);
    };
  }

  private makeBloomNode() {
    const node = bloom(this.color as never, postTuning.bloomStrength, postTuning.bloomRadius, postTuning.bloomThreshold, this._bloomResolution);
    this.wrapOnce(node);
    return node;
  }

  /** Bloom blur-chain resolution relative to the drawing buffer (0.5 = half, 0.25 = quarter, 0.125 = eighth). */
  get bloomResolution() {
    return this._bloomResolution;
  }
  set bloomResolution(scale: number) {
    const s = Math.max(0.0625, Math.min(0.5, scale));
    if (s === this._bloomResolution) return;
    this._bloomResolution = s;
    const old = this.bloomNode;
    this.bloomNode = this.makeBloomNode();
    old.dispose();
    this.lits.clear();
    this.outputs.clear();
    this.applyOutput();
  }

  private applyOutput() {
    const litKey = this._bloom;
    let lit = this.lits.get(litKey);
    if (!lit) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const scenePass = this.scenePass as any;
      const bloomTex = this._bloom ? (this.bloomNode as any).getTextureNode() : null;
      // color + bloom, with the speed overlays and conversation depth of field (focus/depth from the scene pass)
      const base: any = speedOverlay(this.color as any, this._bloom ? this.bloomNode : vec4(0), scenePass.getViewZNode(), bloomTex);
      // Post overlay (waypoint markers): premultiplied RGBA over the final linear frame, before tone mapping / AA.
      const ov: any = texture(this.overlayTarget.texture, screenUV);
      const s: any = this.overlayStrength;
      const a: any = ov.a.mul(s).clamp(0, 1);
      lit = vec4(base.rgb.mul(float(1).sub(a)).add(ov.rgb.mul(s)), base.a);
      this.lits.set(litKey, lit);
    }
    const key = `${this._antialias}:${litKey ? 1 : 0}`;
    let out = this.outputs.get(key);
    if (!out) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const l = lit as any;
      if (this._antialias === 'smaa') out = smaa(l);
      else if (this._antialias === 'fxaa') out = fxaa(renderOutput(l));
      else out = l;
      noRttDepth(out);
      this.outputs.set(key, out);
    }
    this.pipeline.outputColorTransform = this._antialias !== 'fxaa'; // FXAA wants display colors: tone map + sRGB first
    this.pipeline.outputNode = out as THREE.RenderPipeline['outputNode'];
    this.pipeline.needsUpdate = true;
  }

  get antialias() {
    return this._antialias;
  }
  set antialias(a: Antialias) {
    if (a === this._antialias) return;
    this._antialias = a;
    this.applyOutput();
  }
  get bloom() {
    return this._bloom;
  }
  set bloom(on: boolean) {
    if (on === this._bloom) return;
    this._bloom = on;
    this.applyOutput();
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

  /** Draw the overlay scene into its own transparent target (linear HDR, premultiplied alpha) for this frame. */
  private renderOverlayTarget(camera: THREE.Camera) {
    const size = this.renderer.getDrawingBufferSize(this.overlaySize);
    const w = Math.max(1, Math.floor(size.x));
    const h = Math.max(1, Math.floor(size.y));
    if (this.overlayTarget.width !== w || this.overlayTarget.height !== h) this.overlayTarget.setSize(w, h);
    const prevTarget = this.renderer.getRenderTarget();
    const oldColor = this.renderer.getClearColor(new THREE.Color() as unknown as Parameters<THREE.WebGPURenderer['getClearColor']>[0]) as unknown as THREE.Color;
    const oldAlpha = this.renderer.getClearAlpha();
    this.renderer.setRenderTarget(this.overlayTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.render(this.overlayScene, camera);
    this.renderer.setClearColor(oldColor, oldAlpha);
    this.renderer.setRenderTarget(prevTarget);
  }

  render(camera: THREE.Camera) {
    if (!this._enabled) {
      this.renderer.render(this.scene, camera);
      if (this._overlayVisible) {
        // Post off: draw the overlay straight over the canvas (its materials are depthTest: false and transparent).
        const autoClear = this.renderer.autoClear;
        this.renderer.autoClear = false;
        this.renderer.render(this.overlayScene, camera);
        this.renderer.autoClear = autoClear;
      }
      return;
    }
    if (this._overlayVisible) this.renderOverlayTarget(camera);
    this.overlayStrength.value = this._overlayVisible ? 1 : 0;
    this.renders++;
    this.scenePass.camera = camera;
    if (this._bloom) {
      this.bloomNode.strength.value = postTuning.bloomStrength;
      this.bloomNode.radius.value = postTuning.bloomRadius;
      this.bloomNode.threshold.value = postTuning.bloomThreshold;
    }
    this.pipeline.render();
  }
}
