// The real-world clinic is deliberately separate from the playable digital world.
// All positions are in metres. +Y is up from the bed, -Z is towards the head.
import * as THREE from 'three/webgpu';
import { addCharacterOutlines } from '@game/engine';
import {
  dot,
  fract,
  mix,
  pass,
  rtt,
  screenCoordinate,
  positionLocal,
  renderOutput,
  screenUV,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import lilyUrl from '../../../../art/optimized/characters/clinic-lily.glb?url';
import { assets } from '../assets';
import { CUFF_MM, makeClinic } from './clinic';
import { clinicProbe } from './finishes';
import { disposeLilyTextures, lilyMaterial } from './lily';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
// Move the locks resting on the shoulders with the shirt at their shared seam.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const shoulderLift = (p: any): any =>
  smoothstep(0.08, 0.23, p.y)
    .mul(smoothstep(0, 0.2, p.x.abs()).oneMinus())
    .mul(smoothstep(-0.59, -0.46, p.z))
    .mul(smoothstep(-0.4, -0.11, p.z).oneMinus());
// Ink lines for the menu scene (engine character outlines): near-black, thin.
/** Full-screen passes need no depth buffer (and with one they share a render context with the game's targets). */
const NO_DEPTH = { type: THREE.HalfFloatType, depthBuffer: false };
const OUTLINE_COLOR = 0x030305;
const CHARACTER_OUTLINE_WIDTH = 0.85;
const HARDWARE_OUTLINE_WIDTH = 0.65;
// Each pair of positions is one slow dolly. Cut between shots, never fly
// across the bed. A separate focus mark lets the lens favour a small detail.
const shots = [
  {
    seconds: 10,
    from: v(-0.72, 1.75, 0.9),
    to: v(-0.45, 1.65, 0.86),
    target: v(0, 0.135, -0.39),
    focus: v(0, 0.258, -0.742),
    fov: 29,
    depth: 0.37,
    fill: 1,
  },
  {
    seconds: 8,
    from: v(0.457, 0.868, -0.305),
    to: v(0.224, 0.832, -0.257),
    target: v(0, 0.203, -0.746),
    focus: v(0.037, 0.32, -0.795),
    fov: 27,
    depth: 0.16,
    fill: 0.29,
  },
  {
    seconds: 8,
    from: v(-0.853, 0.414, 0.645),
    to: v(-0.971, 0.432, 0.405),
    target: v(-0.201, 0.122, -0.232),
    focus: v(-CUFF_MM / 1000, 0.075, -0.09),
    fov: 28,
    depth: 0.22,
    fill: 0.64,
  },
  {
    seconds: 10,
    from: v(0.93, 2.41, 0.56),
    to: v(0.67, 2.29, 0.62),
    target: v(0, 0.1, -0.21),
    focus: v(0, 0.282, -0.768),
    fov: 41,
    depth: 0.31,
    fill: 1,
  },
  {
    seconds: 9,
    from: v(-0.84, 0.53, -0.69),
    to: v(-0.75, 0.52, -0.455),
    target: v(-0.05, 0.21, -0.744),
    focus: v(-0.186, 0.216, -0.793),
    fov: 27,
    depth: 0.16,
    fill: 0.13,
  },
];
const duration = shots.reduce((sum, shot) => sum + shot.seconds, 0);
// Travel the middle half of each path, preserving the framing at mid-shot.
const travel = 0.5;
const lightPulses = Math.round(duration / 3.5);

export class MenuScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(25, 1, 0.015, 8);
  private time = 0;
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private focus = uniform(1);
  private depth = uniform(1);
  private breath = uniform(0);
  private key = new THREE.SpotLight(0xdbe9ff, 2.15, 3.8, 0.57, 0.89);
  private light = new THREE.PointLight(0x46ceff, 0.0009, 0.19);
  private clinic = makeClinic();
  private model = assets.acquire(lilyUrl);
  private edge = new THREE.SpotLight(0xbad9ff, 1.04, 2.8, 0.62, 0.9);
  private fill = new THREE.PointLight(0xc7dafa, 0.147, 2.45);
  private rim = new THREE.SpotLight(0xe6f2ff, 1.25, 2.6, 0.67, 0.88);
  private characterMaterials: THREE.MeshPhysicalNodeMaterial[] = [];
  private post?: ReturnType<MenuScene['makePost']>;

  constructor() {
    this.scene.name = 'main-menu';
    this.scene.background = new THREE.Color(0x020407);
    this.scene.fog = new THREE.FogExp2(0x020509, 0.16);
    this.scene.environment = clinicProbe();
    this.scene.environmentIntensity = 0.35;
    this.scene.add(this.clinic.hardware);
    // Ink-line outline on the clinic hardware too (cables, table, frame and walls).
    addCharacterOutlines(this.clinic.hardware, { color: OUTLINE_COLOR, widthScale: HARDWARE_OUTLINE_WIDTH });
    this.key.position.set(1.03, 0.71, -0.912);
    this.key.target.position.set(0, 0.11, -0.475);
    this.key.castShadow = true;
    const shadow = this.key.shadow;
    shadow.mapSize.set(2048, 2048);
    shadow.camera.near = 0.15;
    shadow.camera.far = 3.8;
    shadow.normalBias = 0.0012;
    shadow.radius = 3;
    shadow.autoUpdate = false;
    shadow.needsUpdate = true;
    const { edge, rim, fill } = this;
    edge.position.set(-0.86, 0.5, -1.04);
    edge.target.position.set(-0.1, 0.19, -0.62);
    this.light.position.set(0, 0.356, -0.785);
    rim.position.set(-0.12, 0.51, -1.34);
    rim.target.position.set(0.04, 0.16, -0.714);
    fill.position.set(-0.675, 0.49, -0.105);
    const floor = new THREE.PointLight(0x9eb8d6, 0.82, 2.7);
    floor.position.set(-0.97, -0.31, -1.09);
    const service = new THREE.PointLight(0xb8d5ff, 0.48, 2.1);
    service.position.set(0.87, -0.44, -0.48);
    this.scene.add(service, rim, rim.target, fill, floor, this.key, this.key.target, edge, edge.target, this.light);
  }

  async load() {
    const { scene } = await this.model.gltf;
    // The export separates cloth, skin, hair and portrait by mesh topology.
    // Keep the painted features and baked shading on their own surfaces.
    const character = scene.getObjectByName('Lily')!.clone();
    character.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      const source = part.material as THREE.MeshStandardMaterial;
      const material = lilyMaterial(source.name);
      if (source.name === 'Cotton' || source.name === 'Hair') {
        material.positionNode = positionLocal.add(vec3(0, shoulderLift(positionLocal).mul(this.breath), 0));
      }
      this.characterMaterials.push(material);
      part.material = material;
    });
    // Ink line on the whole character (skin, face, hair and shirt), following the breath shift.
    addCharacterOutlines(character, {
      color: OUTLINE_COLOR,
      widthScale: CHARACTER_OUTLINE_WIDTH,
      displace: () => (p) => p.add(vec3(0, shoulderLift(p).mul(this.breath), 0)),
    });
    this.scene.add(character);
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh && !o.userData.characterOutline) o.castShadow = o.receiveShadow = true;
    });
  }

  private makePost(renderer: THREE.WebGPURenderer) {
    const view = pass(this.scene, this.camera);
    const color = view.getTextureNode('output');
    // Depth is the distance in metres from the focus mark to maximum blur.
    // Prefilter the highlights at half resolution so a wide aperture yields
    // smooth disks instead of a scattering of copies of each bright wire.
    const spread = uniform(1);
    const soft = gaussianBlur(color, spread, 2, { resolutionScale: 0.5 });
    const filtered = soft.getTextureNode();
    const distance = view.getViewZNode().negate().sub(this.focus).abs().div(this.depth);
    const radius = smoothstep(0.035, 1, distance).mul(0.017);
    const aspect = uniform(1);
    let disk = filtered.rgb;
    for (let i = 1; i <= 16; i++) {
      const a = i * 2.399963,
        r = Math.sqrt(i / 16);
      const offset = vec2(Math.cos(a) * r, Math.sin(a) * r)
        .mul(vec2(aspect, 1))
        .mul(radius);
      disk = disk.add(filtered.sample(screenUV.add(offset)).rgb);
    }
    // Leave a little diffusion even at the focal plane. The menu type is
    // composited after the lens pass so it stays completely sharp.
    const blur = mix(0.16, 1, smoothstep(0.045, 0.4, distance));
    const light = rtt(vec4(mix(color.rgb, disk.div(17), blur), 1), null, null, NO_DEPTH);
    const glow = bloom(light, 0.29, 0.36, 0.56);
    const vignette = smoothstep(0.26, 0.81, screenUV.sub(vec2(0.61, 0.48)).length())
      .mul(0.85)
      .oneMinus();
    const exposed = light.rgb.mul(0.62).add(glow.rgb.mul(0.74)).mul(vignette);
    // Fine monochrome dither keeps the near-black gradients from banding; added in linear light
    // before tone mapping/encoding so all post effects stay linear (FXAA runs on display colors).
    const grain = fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)).fract().mul(52.982)).sub(0.5);
    const dither = grain.mul(exposed.mul(0.018).add(0.0012));
    const dithered = exposed.add(dither);
    const display = renderOutput(vec4(dithered, 1));
    const pipeline = new THREE.RenderPipeline(renderer);
    pipeline.outputColorTransform = false;
    const film = rtt(vec4(display.rgb, 1), null, null, NO_DEPTH);
    pipeline.outputNode = fxaa(film);
    return { view, glow, pipeline, aspect, film, soft, spread, light };
  }

  /** Jump the looping shot list to a given time (QA; the clock keeps running from there). */
  seek(seconds: number) {
    this.time = ((seconds % duration) + duration) % duration;
  }

  update(dt: number, aspect: number) {
    if (aspect <= 0) return;
    this.time = this.reduced.matches ? 0 : (this.time + dt) % duration;
    let t = this.time;
    let shot = shots[0];
    for (shot of shots) {
      if (t < shot.seconds) break;
      t -= shot.seconds;
    }
    // Flag the front lights for the inserts, leaving the back rim exposed.
    this.fill.intensity = 0.147 * shot.fill;
    this.edge.intensity = 1.04 * shot.fill;
    this.key.intensity = 2.15 * shot.fill;
    this.rim.intensity = 0.68 + 0.57 * shot.fill;
    this.scene.environmentIntensity = 0.13 + 0.22 * shot.fill;
    const u = t / shot.seconds;
    const camera = this.camera;
    const progress = 0.8 * u + 0.2 * THREE.MathUtils.smoothstep(u, 0, 1);
    camera.position.lerpVectors(shot.from, shot.to, 0.5 + travel * (progress - 0.5));
    camera.lookAt(shot.target);
    camera.updateMatrixWorld();
    this.focus.value = -shot.focus.clone().applyMatrix4(camera.matrixWorldInverse).z;
    this.depth.value = shot.depth;
    // Off-axis framing keeps the subject clear of the menu without panning
    // the lens away from her. Reserve the bottom on portrait displays.
    const tall = aspect <= 1;
    camera.fov = shot.fov * Math.max(1, Math.min(1.65, 1.27 / aspect));
    camera.setViewOffset(aspect, 1, tall ? 0 : -0.145 * aspect, tall ? 0.17 : 0, aspect, 1);
    this.breath.value = 0.0035 * (0.5 - 0.5 * Math.cos((this.time * 2 * Math.PI) / 5));
    this.clinic.cyan.color.setRGB(0.38, 3.8, 6.2).multiplyScalar(0.94 + 0.06 * Math.cos((this.time * 2 * Math.PI * lightPulses) / duration));
  }

  render(renderer: THREE.WebGPURenderer) {
    if (!this.characterMaterials.length) {
      renderer.clear();
      return;
    }
    const { pipeline, aspect, spread } = (this.post ??= this.makePost(renderer));
    aspect.value = 1 / this.camera.aspect;
    spread.value = renderer.domElement.height / 1080;
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = true;
    try {
      pipeline.render();
    } finally {
      renderer.shadowMap.enabled = shadows;
    }
  }

  dispose() {
    this.model.release();
    this.characterMaterials.forEach((material) => material.dispose());
    disposeLilyTextures();
    this.key.shadow.dispose();
    this.scene.environment?.dispose();
    const textures = new Set<THREE.Texture>();
    for (const m of this.clinic.hardware.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]) {
      m.geometry.dispose();
      if (m.material.map) textures.add(m.material.map);
      if (m.material.roughnessMap) textures.add(m.material.roughnessMap);
      m.material.dispose();
    }
    textures.forEach((t) => t.dispose());
    this.scene.clear();
    this.post?.film.renderTarget?.dispose();
    this.post?.light.renderTarget?.dispose();
    this.post?.view.dispose();
    this.post?.soft.dispose();
    this.post?.glow.dispose();
    this.post?.pipeline.dispose();
  }
}
