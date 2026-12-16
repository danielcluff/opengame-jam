// Quarter-resolution bloom: three's BloomNode starts its blur chain at half the drawing-buffer resolution; this is
// the same 5-mip glow with the chain starting one level lower (1/4 resolution) and the blur kernels scaled down to
// match, so the screen-space glow radii and mip mix stay the same while each pass touches 1/4 of the pixels and half
// the taps. The bright pass box-filters a 4x4 block (four bilinear taps) into its 1/4-resolution target so thin
// neon lines don't alias or flicker. Same uniforms as BloomNode: strength, radius, threshold (live-tunable).

import { HalfFloatType, NodeMaterial, NodeUpdateType, QuadMesh, RenderTarget, RendererUtils, TempNode, Vector2 } from 'three/webgpu';
import { Fn, Loop, float, int, luminance, mix, passTexture, smoothstep, texture, uniform, uniformArray, uv, vec2, vec4 } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const _quadMesh = new QuadMesh();
const _size = new Vector2();
const _BlurDirectionX = new Vector2(1, 0);
const _BlurDirectionY = new Vector2(0, 1);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _rendererState: any;

/** Default start resolution of the blur chain relative to the drawing buffer (three's BloomNode starts at 0.5). */
export const BLOOM_RESOLUTION_SCALE = 0.25;

/** Three's BloomNode kernel radii at its 0.5 start resolution; scaled with the chosen start resolution. */
const BASE_KERNEL_RADII = [6, 10, 14, 18, 22];
const MIP_FACTORS = [1.0, 0.8, 0.6, 0.4, 0.2];

class QuarterResBloomNode extends TempNode {
  static get type() {
    return 'QuarterResBloomNode';
  }

  inputNode: N;
  strength: N;
  radius: N;
  threshold: N;
  smoothWidth: N;
  updateBeforeType = NodeUpdateType.RENDER;

  private _resolutionScale: number;
  private _kernelRadii: number[];
  private _renderTargetsHorizontal: N[] = [];
  private _renderTargetsVertical: N[] = [];
  private _renderTargetBright!: N;
  private _highPassFilterMaterial: N = null;
  private _separableBlurMaterials: N[] = [];
  private _compositeMaterial: N = null;
  private _textureOutput: N;

  constructor(inputNode: N, strength = 1, radius = 0, threshold = 0, resolutionScale = BLOOM_RESOLUTION_SCALE) {
    super('vec4');
    this.inputNode = inputNode;
    this.strength = uniform(strength);
    this.radius = uniform(radius);
    this.threshold = uniform(threshold);
    this.smoothWidth = uniform(0.01);
    this._resolutionScale = resolutionScale;
    const scaleFactor = resolutionScale / 0.5;
    this._kernelRadii = BASE_KERNEL_RADII.map((r) => Math.max(2, Math.round(r * scaleFactor)));

    const makeTarget = (name: string) => {
      const rt = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType });
      rt.texture.name = name;
      rt.texture.generateMipmaps = false;
      return rt;
    };
    this._renderTargetBright = makeTarget('Bloom.bright');
    for (let i = 0; i < this._kernelRadii.length; i++) {
      this._renderTargetsHorizontal.push(makeTarget('Bloom.h' + i));
      this._renderTargetsVertical.push(makeTarget('Bloom.v' + i));
    }
    this._textureOutput = passTexture(this as never, this._renderTargetsHorizontal[0].texture);
  }

  dispose() {
    this._renderTargetBright?.dispose();
    for (const rt of [...this._renderTargetsHorizontal, ...this._renderTargetsVertical]) rt?.dispose();
    this._highPassFilterMaterial?.dispose();
    this._compositeMaterial?.dispose();
    for (const m of this._separableBlurMaterials) m?.dispose();
    this._separableBlurMaterials.length = 0;
  }

  getTextureNode() {
    return this._textureOutput;
  }

  /** Size the mip chain from the drawing buffer dimensions (not the target's full resolution). */
  setSize(width: number, height: number) {
    let resx = Math.max(1, Math.round(width * this._resolutionScale));
    let resy = Math.max(1, Math.round(height * this._resolutionScale));
    this._renderTargetBright.setSize(resx, resy);
    this._highPassFilterMaterial.invSize.value.set(1 / resx, 1 / resy);
    for (let i = 0; i < this._kernelRadii.length; i++) {
      this._renderTargetsHorizontal[i].setSize(resx, resy);
      this._renderTargetsVertical[i].setSize(resx, resy);
      this._separableBlurMaterials[i].invSize.value.set(1 / resx, 1 / resy);
      resx = Math.max(1, Math.round(resx / 2));
      resy = Math.max(1, Math.round(resy / 2));
    }
  }

  updateBefore(frame: N): boolean | undefined {
    const { renderer } = frame;
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState);

    const size = renderer.getDrawingBufferSize(_size);
    this.setSize(size.width, size.height);

    renderer.setRenderTarget(this._renderTargetBright);
    _quadMesh.material = this._highPassFilterMaterial;
    _quadMesh.name = 'Bloom [ High Pass ]';
    _quadMesh.render(renderer);

    let inputRenderTarget = this._renderTargetBright;
    for (let i = 0; i < this._kernelRadii.length; i++) {
      const material = this._separableBlurMaterials[i];
      _quadMesh.material = material;
      material.colorTexture.value = inputRenderTarget.texture;
      material.direction.value = _BlurDirectionX;
      renderer.setRenderTarget(this._renderTargetsHorizontal[i]);
      _quadMesh.name = `Bloom [ Blur Horizontal - ${i} ]`;
      _quadMesh.render(renderer);

      material.colorTexture.value = this._renderTargetsHorizontal[i].texture;
      material.direction.value = _BlurDirectionY;
      renderer.setRenderTarget(this._renderTargetsVertical[i]);
      _quadMesh.name = `Bloom [ Blur Vertical - ${i} ]`;
      _quadMesh.render(renderer);
      inputRenderTarget = this._renderTargetsVertical[i];
    }

    renderer.setRenderTarget(this._renderTargetsHorizontal[0]);
    _quadMesh.material = this._compositeMaterial;
    _quadMesh.name = 'Bloom [ Composite ]';
    _quadMesh.render(renderer);

    RendererUtils.restoreRendererState(renderer, _rendererState);
    return undefined;
  }

  setup(builder: N) {
    // Bright pass: box-filter a 4x4 source block into the 1/4-resolution target (four bilinear taps), then threshold.
    const luminosityHighPass = Fn(() => {
      const uvNode = uv();
      const invSize = this._highPassFilterMaterial.invSize;
      const d = invSize.mul(0.25);
      const texel = this.inputNode
        .sample(uvNode.add(vec2(d.x, d.y)))
        .add(this.inputNode.sample(uvNode.add(vec2(d.x.negate(), d.y))))
        .add(this.inputNode.sample(uvNode.add(vec2(d.x, d.y.negate()))))
        .add(this.inputNode.sample(uvNode.add(vec2(d.x.negate(), d.y.negate()))))
        .mul(0.25);
      const v = luminance(texel.rgb);
      const alpha = smoothstep(this.threshold, this.threshold.add(this.smoothWidth), v);
      return mix(vec4(0), texel, alpha);
    });

    this._highPassFilterMaterial = new NodeMaterial();
    this._highPassFilterMaterial.invSize = uniform(new Vector2(1, 1));
    this._highPassFilterMaterial.fragmentNode = luminosityHighPass().context(builder.getSharedContext());
    this._highPassFilterMaterial.name = 'Bloom_highPass';
    this._highPassFilterMaterial.needsUpdate = true;

    // Separable Gaussian blur per mip (same formula as three's BloomNode, with the scaled kernel radii).
    for (let m = 0; m < this._kernelRadii.length; m++) {
      const kernelRadius = this._kernelRadii[m];
      const coefficients: number[] = [];
      const sigma = kernelRadius / 3;
      for (let i = 0; i < kernelRadius; i++) coefficients.push((0.39894 * Math.exp((-0.5 * i * i) / (sigma * sigma))) / sigma);

      const colorTexture: N = texture(null as N);
      const gaussianCoefficients: N = uniformArray(coefficients);
      const invSize: N = uniform(new Vector2(1, 1));
      const direction: N = uniform(new Vector2(0.5, 0.5));
      const uvNode: N = uv();
      const sampleTexel = (at: N): N => colorTexture.sample(at);

      const loop: N = Loop;
      const separableBlurPass = Fn(() => {
        const diffuseSum: N = sampleTexel(uvNode).rgb.mul(gaussianCoefficients.element(0)).toVar();
        loop({ start: int(1), end: int(kernelRadius), type: 'int', condition: '<' }, ({ i }: { i: N }) => {
          const x: N = float(i);
          const w: N = gaussianCoefficients.element(i);
          const uvOffset: N = direction.mul(invSize).mul(x);
          const sample1: N = sampleTexel(uvNode.add(uvOffset)).rgb;
          const sample2: N = sampleTexel(uvNode.sub(uvOffset)).rgb;
          diffuseSum.addAssign(sample1.add(sample2).mul(w));
        });
        return vec4(diffuseSum, 1);
      });

      const material: N = new NodeMaterial();
      material.fragmentNode = separableBlurPass().context(builder.getSharedContext());
      material.name = 'Bloom_separable';
      material.needsUpdate = true;
      material.colorTexture = colorTexture;
      material.direction = direction;
      material.invSize = invSize;
      this._separableBlurMaterials.push(material);
    }

    // Composite all mips with the same weights and radius blend as three's BloomNode.
    const compositePass = Fn(() => {
      const sum: N = vec4(0).toVar();
      for (let i = 0; i < MIP_FACTORS.length; i++) {
        const factor: N = float(MIP_FACTORS[i]);
        const mirror: N = float(1.2 - MIP_FACTORS[i]);
        const weight: N = mix(factor, mirror, this.radius);
        sum.addAssign(weight.mul(texture(this._renderTargetsVertical[i].texture)));
      }
      return sum.mul(this.strength);
    });

    this._compositeMaterial = new NodeMaterial();
    this._compositeMaterial.fragmentNode = compositePass().context(builder.getSharedContext());
    this._compositeMaterial.name = 'Bloom_comp';
    this._compositeMaterial.needsUpdate = true;

    return this._textureOutput;
  }
}

/** Bloom with a reduced-resolution mip chain (same uniforms and API as three's BloomNode). */
export const bloom = (node: N, strength = 1, radius = 0, threshold = 0, resolutionScale = BLOOM_RESOLUTION_SCALE) =>
  new QuarterResBloomNode(node, strength, radius, threshold, resolutionScale);
