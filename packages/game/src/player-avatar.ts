import * as THREE from 'three/webgpu';
import { diffuseColor, dot, normalViewGeometry, normalWorldGeometry, positionGeometry, positionViewDirection, sin, smoothstep as tslSmoothstep, step, texture, uniform, uv, vec3 } from 'three/tsl';
import { PLAYER_OUTLINE_COLOR, addCharacterOutlines, pbrCharacterMaterial, toonLight } from '@game/engine';
import { assets } from './assets';
import type { ParticleWorld } from 'elate-particles/three';
import type { Player } from './pmove';
import { SurfPose } from './surf-pose';
import { TwoBoneIK } from './two-bone-ik';
import { SkirtSim } from './skirt';
import { createHairMaterial, hairLook } from './hair';
import { deathSample, type DeathUniforms } from './death/dissolve';
import { DEFAULT_TELEPORT_STYLE, getTeleportStyle, TELEPORT_STYLES, teleportSkinSample, type TeleportSkinUniforms, type TeleportStyleId } from './teleport-skin';
import { applyDeathPose, deathSnap, getDeathPose, type DeathPoseId, type DeathRig } from './death/poses';
import { applyWakePose, wakeSwivel, type WakeRig } from './cutscene/poses';
import { IdlePose, type IdleState } from './idle-pose';
import type { WakeAvatarPose } from './cutscene/wake';
import { getDeathStyle, type DeathStyle } from './death/styles';
import type { DeathFrame, DeathSample } from './death/death-fx';
import modelUrl from '../../../art/optimized/characters/character-assembly-39-game.glb?url';

const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
const SLIDE_HIP_TILT = 0.56;
// Longer, calmer gait: metres covered per full two-step cycle and the cadence
// ceiling (cycles/s) from walk to sprint. Tuned down from 1.48..2.16 cycles/s
// so the legs read slower and steps land ~0.42 s apart walking, ~0.29 s sprinting.
const GAIT = { strideWalk: 1.7, strideRun: 3.0, cadenceWalk: 1.2, cadenceRun: 1.72 };
const { damp, smoothstep, clamp, euclideanModulo } = THREE.MathUtils;

/** Fold just the left thumb away from the palm for the two-handed pose.
 * The export groups the fingers, so use a local corrective morph in the bind pose.
 * Dimensions are in metres, measured along and across the resting hand. */
function makeThumbLift(mesh: THREE.Mesh) {
  const geometry = mesh.geometry;
  const p = geometry.getAttribute('position');
  const change = new THREE.BufferAttribute(new Float32Array(3 * p.count), 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) - 0.4206, y = p.getY(i) - 1.0025, z = p.getZ(i) + 0.0009;
    const along = x * 0.66 - y * 0.75, across = -x * 0.75 - y * 0.66;
    if (along < 0.016 || along > 0.125 || x < -0.065 || y > 0.05 || z < 0.026) continue;
    const mask = smoothstep(z, 0.026, 0.049) * smoothstep(across, 0.013, 0.034)
      * smoothstep(along, 0.016, 0.058) * (1 - smoothstep(along, 0.107, 0.125));
    const angle = 0.956 * mask;
    const c = Math.cos(angle) - 1, s = Math.sin(angle);
    const dl = (along - 0.032) * c - (across - 0.014) * s;
    const dr = (along - 0.032) * s + (across - 0.014) * c;
    // Tip the lifted thumb forward about its base. Keep the web of the hand fixed.
    const curl = 0.41 * mask * smoothstep(along, 0.038, 0.079);
    const height = across + dr - 0.039;
    const depth = z - 0.048;
    const lift = dr + height * (Math.cos(curl) - 1) - depth * Math.sin(curl);
    const forward = height * Math.sin(curl) + depth * (Math.cos(curl) - 1);
    const reach = dl + 0.46 * forward;
    change.setXYZ(i, reach * 0.66 - lift * 0.75, -reach * 0.75 - lift * 0.66, 0.95 * forward);
  }
  change.name = 'Carry thumb';
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [change];
  mesh.updateMorphTargets();
  return mesh.morphTargetInfluences!;
}

// Take up some of the clearance inside the costume during a turn. Keep
// the leg openings and waistband pinned to their original positions.
function hipInset(mesh: THREE.Mesh) {
  const g = mesh.geometry;
  const p = g.getAttribute('position');
  const delta = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const covered = smoothstep(y, 0.846, 0.915) * (1 - smoothstep(y, 1, 1.09));
    delta.setXYZ(i, -0.14 * p.getX(i) * covered, 0, -0.14 * p.getZ(i) * covered);
  }
  g.morphTargetsRelative = true;
  g.morphAttributes.position = [delta];
  mesh.updateMorphTargets();
  return mesh.morphTargetInfluences!;
}

// Additional relative shapes for the ramp, slide, thigh drape and hip clearance.
function surfDrape(mesh: THREE.Mesh) {
  const geom = mesh.geometry;
  const p = geom.getAttribute('position');
  for (const side of [0, 1, -1, 2, 3, 4, 5, -5]) {
    for (const attr of ['position', 'normal'] as const) {
      const morphs = geom.morphAttributes[attr]!;
      const base = morphs[0];
      const change = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        if (Math.abs(side) === 5) {
          const thigh = smoothstep(Math.sign(side) * x, -0.045, 0.077) * smoothstep(p.getZ(i), 0, 0.11);
          const lift = thigh * (1 - smoothstep(p.getY(i), 0.81, 1.02));
          if (attr === 'position') change.setXYZ(i, 0, lift * 0.064, 0);
        } else if (side === 4) {
          const z = p.getZ(i);
          const ease = 1 - smoothstep(p.getY(i), 0.95, 1.09);
          // The outer hip sweeps sideways as well as back during a turn.
          const hip = ease * smoothstep(p.getY(i), 0.84, 0.94);
          const frontHem = smoothstep(z, 0.09, 0.15) * (1 - smoothstep(p.getY(i), 0.81, 0.89));
          if (attr === 'position') change.setXYZ(i, 0.004 * hip * clamp(x / 0.14, -1, 1),
            0, 0.029 * ease * clamp(z / 0.105, -1, 1) + 0.014 * frontHem);
        } else if (side === 3) {
          // Lift the front hem onto the thighs and let the back hang freely.
          const y = p.getY(i), z = p.getZ(i);
          const drop = clamp((1.13 - y) / 0.325, 0, 1);
          const front = smoothstep(z, -0.083, 0.118);
          const center = 1 - smoothstep(Math.abs(x), 0, 0.075);
          const bend = 0.022 * smoothstep(drop, 0.36, 0.68);
          if (attr === 'position') change.setXYZ(i,
            x * drop * (0.12 + 0.20 * front) - base.getX(i),
            front * ((0.235 - 0.029 * center * drop) * drop - bend) - base.getY(i),
            front * 0.107 * drop * drop - base.getZ(i));
        } else if (side === 2) {
          const rise = (1 - smoothstep(p.getY(i), 0.88, 1.09)) * smoothstep(p.getZ(i), -0.015, 0.115);
          if (attr === 'position') change.setXYZ(i, 0, (0.034 + 0.095 * smoothstep(-x, -0.04, 0.095)) * rise, -0.025 * rise);
        } else if (!side) {
          const hem = 1 - smoothstep(p.getY(i), 0.87, 1.04);
          const extent = attr === 'position' ? 0.067 * hem : 0;
          change.setXYZ(i, extent * clamp(x / 0.12, -1, 1), 0, extent * p.getZ(i) * 1.4);
        } else {
          const mask = smoothstep(side * x, -0.095, 0.10);
          change.setXYZ(i, base.getX(i) * mask, base.getY(i) * mask, base.getZ(i) * mask);
        }
      }
      morphs.push(change);
    }
  }
  // Replace the imported knee-wrap normals along with the crouch shape.
  const folded = new THREE.BufferGeometry();
  const coords = p.clone();
  const normal = geom.getAttribute('normal');
  const [base, , , , , correction] = geom.morphAttributes.position!;
  const [baseN, , , , , correctionN] = geom.morphAttributes.normal!;
  const point = new THREE.Vector3(), delta = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    point.fromBufferAttribute(p, i).add(delta.fromBufferAttribute(base, i)).add(delta.fromBufferAttribute(correction, i));
    coords.setXYZ(i, point.x, point.y, point.z);
  }
  folded.setIndex(geom.index);
  folded.setAttribute('position', coords);
  folded.computeVertexNormals();
  const normals = folded.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    point.fromBufferAttribute(normals, i).sub(delta.fromBufferAttribute(normal, i)).sub(delta.fromBufferAttribute(baseN, i));
    correctionN.setXYZ(i, point.x, point.y, point.z);
  }
  folded.dispose();
  mesh.updateMorphTargets();
  return mesh.morphTargetInfluences!;
}

/** Paint one blob mask into the face lightmap (soft-edged painted highlight shapes). */
function faceBlob(u: number, v: number, cu: number, cv: number, ru: number, rv: number, soft: number) {
  const d = Math.hypot((u - cu) / ru, (v - cv) / rv);
  return Math.max(0, Math.min(1, (1 - d) / soft));
}

let faceLightMap: THREE.Texture | null = null;

/**
 * Procedural face lighting texture, sampled in face bind-space UV (see CelCharacterMaterial.faceLightMap):
 * R/G = smooth stylized face normal x/y (clean bands, not the Meshy mesh normals), B = painted highlight mask
 * (nose bridge/tip, forehead, cheekbones), A = painted dark accent mask (nose-tip/nostril definition).
 */
function getFaceLightMap() {
  if (faceLightMap) return faceLightMap;
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const v = (j + 0.5) / size;
    const sy = v * 2 - 1;
    for (let i = 0; i < size; i++) {
      const u = (i + 0.5) / size;
      const sx = u * 2 - 1;
      // Mostly-upward stylized face normal (like the shoulders' top-facing skin): with the overhead key light the
      // whole visible face stays in the fully lit band in almost any facing, dropping to partial only on the far
      // edge when strongly backlit. A gentle left/right curve keeps a little contour.
      let nx = sx * 0.4;
      let ny = 0.82 + sy * 0.08;
      const r2 = nx * nx + ny * ny;
      const maxR = 0.96;
      if (r2 > maxR * maxR) {
        const k = maxR / Math.sqrt(r2);
        nx *= k;
        ny *= k;
      }
      // Painted highlights: nose bridge, a small nose-tip glint, forehead and faint cheekbones.
      const nose = faceBlob(u, v, 0.5, 0.48, 0.045, 0.13, 0.3) * 0.9;
      const noseTip = faceBlob(u, v, 0.5, 0.292, 0.022, 0.024, 0.35) * 0.55;
      const forehead = faceBlob(u, v, 0.5, 0.82, 0.2, 0.075, 0.3) * 0.55;
      const cheeks = (faceBlob(u, v, 0.31, 0.33, 0.08, 0.032, 0.35) + faceBlob(u, v, 0.69, 0.33, 0.08, 0.032, 0.35)) * 0.13;
      const hl = Math.min(1, nose + noseTip + forehead + cheeks);
      // Dark accent just beside/under the nose tip (away from the light) gives the nose definition straight on.
      const noseShade = faceBlob(u, v, 0.468, 0.272, 0.028, 0.02, 0.38) * 0.9;
      const accent = Math.min(1, noseShade);
      const o = (j * size + i) * 4;
      data[o] = Math.round((nx * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round(hl * 255);
      data[o + 3] = Math.round(accent * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.name = 'face-light';
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  faceLightMap = tex;
  return tex;
}

interface FaceBounds { x0: number; x1: number; y0: number; y1: number }

/** Bind-space face bounds (from the Face primitive) shared by the face and eyelid meshes for `faceUV`. */
function measureFaceBounds(scene: THREE.Object3D): FaceBounds | null {
  let b: FaceBounds | null = null;
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    if (!src?.name?.startsWith('Face')) return;
    const p = mesh.geometry.getAttribute('position');
    if (!p) return;
    b ??= { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (let i = 0; i < p.count; i++) {
      b.x0 = Math.min(b.x0, p.getX(i));
      b.x1 = Math.max(b.x1, p.getX(i));
      b.y0 = Math.min(b.y0, p.getY(i));
      b.y1 = Math.max(b.y1, p.getY(i));
    }
  });
  return b;
}

function setFaceUV(mesh: THREE.Mesh, b: FaceBounds) {
  const p = mesh.geometry.getAttribute('position');
  if (!p) return;
  const uvData = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uvData[i * 2] = THREE.MathUtils.clamp((p.getX(i) - b.x0) / (b.x1 - b.x0), 0, 1);
    uvData[i * 2 + 1] = THREE.MathUtils.clamp((p.getY(i) - b.y0) / (b.y1 - b.y0), 0, 1);
  }
  mesh.geometry.setAttribute('faceUV', new THREE.BufferAttribute(uvData, 2));
}

function playerMaterial(src: THREE.MeshStandardMaterial, intensity: ReturnType<typeof bootLight>, death: DeathUniforms, teleport: TeleportSkinUniforms) {
  const material = pbrCharacterMaterial(src);
  // Eyes: a subtle blue glow from the blue/cyan irises only (the shared atlas also carries whites and lashes).
  if (src.name.startsWith('Eyes') && src.map) {
    const eye = texture(src.map, uv()).rgb;
    const iris = tslSmoothstep(0.05, 0.22, eye.b.sub(eye.r));
    material.emissiveNode = eye.mul(iris).mul(vec3(0.42, 0.76, 1.0)).mul(uniform(0.65));
  }
  // Keep the painted features legible in shadow and separate the black dress and boots from dark floors.
  // Faces are lit by their lightmap (faceShade), so don't add raw-normal-dependent fill there.
  const edge = dot(normalViewGeometry, positionViewDirection).abs().oneMinus().pow(3);
  const shade = dot(normalWorldGeometry, toonLight).saturate().oneMinus();
  const faceLit = src.name.startsWith('Face') || src.name.startsWith('Lids');
  const fill = diffuseColor.rgb.mul(faceLit ? 0.035 : shade.mul(0.18).add(0.035));
  const emission = material.emissiveNode as THREE.Node<'vec3'>;
  material.emissiveNode = emission.add(fill).add(vec3(0.09, 0.105, 0.19).mul(edge));
  if (src.name.includes('shoe piping')) {
    // The white piping shares a texture with the collar. Mask it in bind space.
    const strip = step(positionGeometry.y, 0.2);
    const pulse = sin(positionGeometry.z.mul(42).sub(intensity.clock.mul(13))).mul(0.25).add(1);
    const glow = vec3(0.48, 0.54, 0.59)
      .add(vec3(1.95, 2, 2.05).mul(pulse).mul(intensity.surf))
      .add(vec3(2.4, 2.5, 2.6).mul(intensity.impact));
    material.emissiveNode = (material.emissiveNode as THREE.Node<'vec3'>).add(glow.mul(strip).mul(diffuseColor.rgb));
  }
  // Derez: the mask drops pixels (through the existing dithered opacity test) and a hot edge glows into emissive.
  const { visible, edge: rim, glow } = deathSample(death);
  // Teleport: an orange voxel shell covers the skin and briefly assembles the body out of pixel blocks.
  const tp = teleportSkinSample(teleport);
  material.emissiveNode = (material.emissiveNode as THREE.Node<'vec3'>).add(glow.mul(rim).mul(rim.mul(0.8).add(0.6))).add(tp.glow);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.opacityNode = (material.opacityNode as any).mul(visible).mul(tp.visible);
  return material;
}

/** Experimental holographic hair material (hair.ts), with the same derez hook as every player material. */
function hairPlayerMaterial(src: THREE.MeshStandardMaterial, death: DeathUniforms, teleport: TeleportSkinUniforms) {
  const material = createHairMaterial(src);
  const { visible, edge: rim, glow } = deathSample(death);
  const tp = teleportSkinSample(teleport);
  material.emissiveNode = (material.emissiveNode as THREE.Node<'vec3'>).add(glow.mul(rim).mul(rim.mul(0.8).add(0.6))).add(tp.glow);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.opacityNode = (material.opacityNode as any).mul(visible).mul(tp.visible);
  return material;
}

const bootLight = () => ({ surf: uniform(0), impact: uniform(0), clock: uniform(0) });

/** One vertex sampled at load for the death debris (posed later with CPU skinning). */
interface DeathSampleDef {
  mesh: THREE.Mesh;
  index: number;
  bind: THREE.Vector3;
  color: [number, number, number];
}

/** A tiny canvas copy of a material's albedo texture, sampled by UV into linear RGB. */
function textureSampler(map: THREE.Texture | null, fallback: THREE.Color) {
  let data: Uint8ClampedArray | null = null;
  let w = 0, h = 0;
  const img = map?.image as (CanvasImageSource & { width?: number; height?: number }) | undefined;
  if (img && img.width && img.height) {
    try {
      const c = document.createElement('canvas');
      c.width = Math.min(256, img.width);
      c.height = Math.min(256, img.height);
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      data = ctx.getImageData(0, 0, c.width, c.height).data;
      w = c.width;
      h = c.height;
    } catch {
      /* tainted or not drawable: fall back to the material colour */
    }
  }
  const tmp = new THREE.Color();
  const fb: [number, number, number] = [fallback.r, fallback.g, fallback.b];
  return (u: number, v: number): [number, number, number] => {
    if (!data) return fb;
    const x = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
    // glTF textures are not flipped: image row 0 is v = 0.
    const y = Math.min(h - 1, Math.max(0, Math.floor(v * h)));
    const i = (y * w + x) * 4;
    tmp.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, THREE.SRGBColorSpace);
    return [tmp.r, tmp.g, tmp.b];
  };
}

const ZERO_VELOCITY = { x: 0, y: 0, z: 0 };
const DEATH_SAMPLES = 320;

/** A single player, rendered in the mover's frame. +Z is the character's local forward. */
export class PlayerAvatar {
  readonly root = new THREE.Group();
  readonly figure = new THREE.Group();
  readonly trail = new THREE.BufferGeometry();
  readonly hand = new THREE.Vector3();

  private mixer!: THREE.AnimationMixer;
  private clips = new Map<string, THREE.AnimationAction>();
  private socket!: THREE.Object3D;
  private hips!: THREE.Object3D;
  private upperChest!: THREE.Object3D;
  private chest!: THREE.Object3D;
  private spine!: THREE.Object3D;
  private surf!: SurfPose;
  /** Is this collision shape a glass surf ramp? (The surf glow draws over it as well as in its reflection.) */
  glassUnder: (shape: number) => boolean = () => false;
  /** Cloth physics on the skirt bones (skirt.ts). */
  skirt!: SkirtSim;
  private readonly light = bootLight();
  private thumb!: number[];
  private drape!: number[];
  private keyedDrape = 0;
  private arms!: THREE.Object3D[];
  private upperArms!: THREE.Object3D[];
  private neck!: THREE.Object3D;
  private head!: THREE.Object3D;
  private elbows!: THREE.Object3D[];
  private supportArm!: TwoBoneIK;
  private supportLift = 0;
  private readonly keyed: { bone: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }[] = [];
  private lean = 0;
  private jump = 0;
  private airReach = 0;
  private rise = 0;
  private plunge = 0;
  private airTime = 0;
  private descent = 0;
  private landEventSeen = -1;
  private slidePhase = 0;
  private slideRecovery = 0;
  private slideHeading = 0;
  private slideTurn = 0;
  private slide = 0;
  private landTime = 1;
  private impact = 0;
  private readonly turn = new THREE.Quaternion();
  private readonly counter = new THREE.Quaternion();
  private readonly tilt = new THREE.Quaternion();
  private readonly parentInverse = new THREE.Quaternion();
  private readonly bendYaw = new THREE.Quaternion();
  private readonly carryFrame = new THREE.Quaternion();
  private phase = 0;
  private breath = 0;
  private speed = 0;
  private crouch = 0;
  private carry = 0;
  private moveYaw = 0;
  /** Eased 0..1: in surf mode, where the unarmed body doesn't turn toward the strafe direction, even in the air. */
  private surfFacing = 0;
  private hipEase = 0;
  private inset!: number[];
  private first = true;
  private launched = false;
  private tuck = 0;
  private lateral = 0;
  private longitudinal = 0;
  private neckHeight = 0;
  private airAnchor: number | null = null;

  // Death sequence (see death/): uniforms shared by every player material, sampled surface points, frozen pose.
  private readonly deathU: DeathUniforms = {
    t: uniform(0),
    mode: uniform(0),
    glowA: uniform(new THREE.Color(0, 0, 0)),
    glowB: uniform(new THREE.Color(0, 0, 0)),
    power: uniform(1),
    edge: uniform(0.06),
    bias: uniform(0.14),
  };
  // Teleport shell (see teleport-skin.ts): uniforms shared by every player material, driven per frame in update().
  private readonly teleportU: TeleportSkinUniforms = {
    t: uniform(1),
    mode: uniform(0),
    color: uniform(new THREE.Color(0xff6e12)),
  };
  private teleportAge = 0;
  private teleportDuration = 0;
  private deathRig!: DeathRig;
  private wakeRig!: WakeRig;
  /** Special idle routine (stretch + playful rocking arm swings) after 20 s without input (idle-pose.ts). */
  private idlePose!: IdlePose;
  private wakeTime = 0;
  private readonly wakeLie = new THREE.Quaternion();
  private readonly wakeSeat = new THREE.Quaternion();
  private readonly wakeStand = new THREE.Quaternion();
  private readonly wakeVec = new THREE.Vector3();
  private readonly wakeVec2 = new THREE.Vector3();
  private deathSampleDefs: DeathSampleDef[] = [];
  private deathMeshes: THREE.Mesh[] = [];
  private outlineMeshes: THREE.Mesh[] = [];
  private deathSnap: { q: THREE.Quaternion; p: THREE.Vector3 }[] | null = null;
  private deathPose: DeathPoseId | null = null;
  private deathStyle: DeathStyle | null = null;
  /** While true, pose() loads the neutral Idle clip and skips all live-pose corrections (death target pose). */
  private deathBase = false;

  // Hair material swap: the model's original auburn materials and the experimental holographic pair.
  private readonly hairSwap: { mesh: THREE.Mesh; base: THREE.Material; holo: THREE.Material }[] = [];
  private hairOn: boolean | null = null;

  constructor(private readonly renderer?: THREE.WebGPURenderer, private readonly particles?: ParticleWorld | null) {
    this.root.name = 'Player';
    this.figure.name = 'Player visual';
    this.root.add(this.figure);
  }

  async load() {
    const { scene, scenes, animations } = await assets.keep(modelUrl);
    const trail = scenes.find(s => s.name === 'Trail')?.getObjectByName('Afterimage') as THREE.Mesh | undefined;
    if (!trail?.geometry) throw new Error('Missing player afterimage');
    this.trail.copy(trail.geometry);
    const materials = new Map<THREE.Material, THREE.Material>();
    const hairMats = new Map<THREE.Material, { base: THREE.Material; holo: THREE.Material }>();
    let dress: THREE.SkinnedMesh | undefined;
    const faceBounds = measureFaceBounds(scene);
    scene.traverse(o => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      // Eye and eyelid details are tiny overlapping shells; outlining them reads as a stray line on the eyelid.
      if (src.name.startsWith('Eyes') || src.name.startsWith('Lids')) mesh.userData.noCharacterOutline = true;
      // Mark the flared skirt so its outline hull is built after the cloth rig and mirrors the GPU hem spring.
      if (src.name.includes('flared skirt')) mesh.userData.characterOutlineCloth = true;
      const faceLit = src.name.startsWith('Face') || src.name.startsWith('Lids');
      if (src.name.startsWith('Costume')) this.thumb = makeThumbLift(mesh);
      if (src.name.startsWith('Base layer')) this.inset = hipInset(mesh);
      if (src.name.includes('flared skirt')) {
        this.drape = surfDrape(mesh);
        dress = mesh as THREE.SkinnedMesh;
      }
      if (src.name.startsWith('Auburn')) {
        if (!hairMats.has(src)) {
          hairMats.set(src, {
            base: playerMaterial(src, this.light, this.deathU, this.teleportU),
            holo: hairPlayerMaterial(src, this.deathU, this.teleportU),
          });
        }
        const pair = hairMats.get(src)!;
        mesh.material = hairLook.enabled ? pair.holo : pair.base;
        this.hairSwap.push({ mesh, base: pair.base, holo: pair.holo });
        mesh.frustumCulled = false;
        return;
      }
      if (!materials.has(src)) {
        const mat = playerMaterial(src, this.light, this.deathU, this.teleportU);
        if (faceLit && faceBounds) mat.faceLightMap = getFaceLightMap();
        materials.set(src, mat);
      }
      mesh.material = materials.get(src)!;
      if (faceLit && faceBounds) setFaceUV(mesh, faceBounds);
      // Small moving details and the morphing skirt have pose-dependent bounds.
      mesh.frustumCulled = false;
    });
    this.hairOn = hairLook.enabled;
    this.figure.add(scene);
    // Bind-pose figure-space coordinates for the dissolve shader, and debris sample points with texture colours.
    // Must run before the first pose/animation touches the bones.
    this.figure.updateMatrixWorld(true);
    this.prepareDeathSamples(scene);
    const joint = (name: string) => {
      const node = scene.getObjectByName(name);
      if (!node) throw new Error('Missing player joint ' + name);
      return node;
    };
    this.socket = joint('CarrySocket');
    this.hips = joint('Hips');
    this.spine = joint('Spine');
    this.upperChest = joint('UpperChest');
    this.chest = joint('Chest');
    this.neck = joint('Neck');
    this.head = joint('Head');
    this.arms = [joint('LeftShoulder'), joint('RightShoulder')];
    this.upperArms = [joint('LeftUpperArm'), joint('RightUpperArm')];
    this.elbows = [joint('LeftLowerArm'), joint('RightLowerArm')];
    this.supportArm = new TwoBoneIK(this.upperArms[0], this.elbows[0], joint('LeftHand'));
    this.surf = new SurfPose(this.figure, this.particles);
    if (!dress?.isSkinnedMesh) throw new Error('Missing skinned skirt');
    this.skirt = new SkirtSim(this.figure, dress, this.hips, this.surf.legs, this.renderer);
    // Build outlines after SkirtSim: its bindHem replaces the dress skin (extra hem joints) and createHem adds the
    // GPU hem spring, so the skirt's hull must capture the final skeleton/skinning and mirror that displacement.
    this.outlineMeshes = addCharacterOutlines(scene, {
      color: PLAYER_OUTLINE_COLOR,
      displace: (mesh) => (mesh.userData.characterOutlineCloth === true ? this.skirt.hemDisplace : undefined),
    });
    for (const bone of [this.hips, this.spine, this.chest, this.upperChest, ...this.arms, ...this.upperArms, ...this.elbows,
      this.supportArm.end, this.neck, this.head, ...this.skirt.bones, ...this.surf.legs.flatMap(l => [l.thigh, l.shin, l.foot])]) {
      this.keyed.push({ bone, q: bone.quaternion.clone(), p: bone.position.clone() });
    }
    this.deathRig = {
      figure: this.figure, hips: this.hips, spine: this.spine, chest: this.chest, upperChest: this.upperChest,
      neck: this.neck, head: this.head, shoulders: this.arms, upperArms: this.upperArms, elbows: this.elbows,
      thighs: this.surf.legs.map(l => l.thigh), shins: this.surf.legs.map(l => l.shin),
    };
    this.wakeRig = {
      ...this.deathRig,
      feet: this.surf.legs.map(l => l.foot),
    };
    this.idlePose = new IdlePose(this.wakeRig);
    // Lying on her back, head toward +Z, face up: local +Y -> +Z, +Z -> +Y, +X -> -X.
    this.wakeLie.setFromAxisAngle(Y, Math.PI).multiply(new THREE.Quaternion().setFromAxisAngle(X, -Math.PI / 2));
    this.mixer = new THREE.AnimationMixer(scene);
    for (const clip of animations) {
      // The GLB keys just one target. Keep the additional surf channels independent.
      const drape = clip.tracks.find(t => t.name === 'Dress.morphTargetInfluences');
      if (drape) drape.name += '[0]';
      const action = this.mixer.clipAction(clip).play();
      action.paused = true; // One normalized gait clock for both pairs of clips.
      this.clips.set(clip.name, action);
    }
    this.pose(0, 0, 0);
  }

  private sample(name: string, cycle: number, weight: number) {
    const action = this.clips.get(name)!;
    action.time = cycle * action.getClip().duration;
    action.setEffectiveWeight(weight);
  }

  private pose(move: number, run: number, pitch: number, player?: Player) {
    const surfing = this.surf.weight;
    const standing = 1 - this.crouch;
    if (this.deathBase) {
      // Target pose for the death overlay: neutral Idle only, no live-pose twists or IK.
      for (const action of this.clips.values()) action.setEffectiveWeight(0);
      this.sample('Idle', this.breath, 1);
    } else {
      for (const held of [false, true]) {
        const w = held ? this.carry : 1 - this.carry;
        this.sample(held ? 'Carry' : 'Idle', this.breath, w * standing * (1 - move));
        this.sample(held ? 'CarryWalk' : 'Walk', this.phase, w * standing * move * (1 - run));
        this.sample(held ? 'CarryRun' : 'Run', this.phase, w * standing * move * run);
        this.sample(held ? 'CarryCrouch' : 'Crouch', this.breath, w * this.crouch);
      }
    }
    // Restore the keyed transforms before adding view-dependent offsets, including on paused frames.
    for (const { bone, q, p } of this.keyed) {
      bone.quaternion.copy(q);
      bone.position.copy(p);
    }
    this.drape[0] = this.keyedDrape;
    this.drape.fill(0, 1);
    this.mixer.update(0);
    this.keyedDrape = this.drape[0];
    for (const { bone, q, p } of this.keyed) {
      q.copy(bone.quaternion);
      p.copy(bone.position);
    }
    if (this.deathBase) {
      this.drape.fill(0, 0);
      this.keyedDrape = 0;
      this.thumb[0] = 0;
      return;
    }
    // Special idle (stretch / playful swings) layered on the neutral Idle clip while standing still.
    this.idlePose.apply();
    this.thumb[0] = this.carry;
    const strideYaw = this.strideYaw;
    const twist = strideYaw - 1.2 * surfing;
    this.turn.setFromAxisAngle(Y, twist);
    this.counter.copy(this.hips.quaternion);
    this.hips.quaternion.premultiply(this.turn);
    this.counter.premultiply(this.turn.copy(this.hips.quaternion).invert());
    this.spine.quaternion.premultiply(this.counter);
    const rising = 4 * this.crouch * standing;
    this.drape[1] = (0.23 * run * standing + this.hipEase * 0.09 + 0.24 * rising * Math.abs(strideYaw)) * move;
    this.drape[6] = this.hipEase;
    // Start making room before the knees reach the crouch pose.
    this.drape[5] = this.drape[0];
    this.drape[0] += 0.42 * this.crouch * (1 - this.crouch);
    // Keep both hands in the authored carry frame while the lower spine leans.
    // Express it in figure space so yaw and ramp direction don't affect the correction.
    this.carryFrame.copy(this.hips.quaternion).multiply(this.spine.quaternion).multiply(this.chest.quaternion);
    const sway = Math.sin(2 * Math.PI * this.breath);
    const landing = this.impact * Math.sin(Math.PI * Math.min(1, this.landTime / 0.28)) * standing;
    // Solve the airborne pose first, then blend the ramp constraints over it.
    // Both layers remain continuous as the feet leave and rejoin the surface.
    if (player) this.secondaryMotion(player, move, landing);
    if (this.drape[5] > 0) {
      const pelvis = this.hips.getWorldPosition(this.hand).y;
      for (const [i, leg] of this.surf.legs.entries()) {
        const height = leg.shin.getWorldPosition(this.hand).y - pelvis;
        // Both knees peak as the heels draw back, especially the extended leg.
        const fold = (leg.side > 0 ? 0.82 : 0.29) * 4 * this.slide * (1 - this.slide);
        this.drape[7 + i] = this.drape[5] * (fold + 2.5 * (1 - this.crouch) + smoothstep(height, -0.055, 0.09)
          - 0.55 * smoothstep(-height, 0.035, 0.13));
      }
    }
    if (player && surfing > 0) {
      const incline = this.surf.apply(this.hips, player, sway, 0.075 * landing);
      this.drape[0] = THREE.MathUtils.lerp(this.drape[0], 0.23 + 0.13 * Math.abs(incline) + 0.13 * landing, surfing);
      this.drape[1] = THREE.MathUtils.lerp(this.drape[1], 1, surfing);
      this.drape[4] *= 1 - surfing;
      this.drape[2] = Math.max(0, incline) * 0.68 * surfing;
      this.drape[3] = Math.max(0, -incline) * 0.68 * surfing;
      const balance = surfing * (1 - this.carry) * (1 - smoothstep(this.airReach, 0, 1));
      this.spine.quaternion.premultiply(this.turn.setFromAxisAngle(Y, -0.34 * balance));
      for (const [i, arm] of this.arms.entries()) {
        const spread = (i ? -0.46 : 0.55) + 0.08 * sway;
        arm.quaternion.premultiply(this.turn.setFromAxisAngle(Z, balance * spread));
      }
      // Lead (left) arm: flex the shoulder and bend the elbow forward so the hand reaches ahead,
      // lying flat with the ground.
      const swing = this.turn.setFromAxisAngle(X, -0.35 * balance);
      this.counter.copy(this.arms[0].quaternion).invert().multiply(swing).multiply(this.arms[0].quaternion);
      this.upperArms[0].quaternion.premultiply(this.counter);
      this.elbows[0].quaternion.multiply(this.turn.setFromAxisAngle(Z, -0.83 * balance));
      // Back (right) arm: lift the hand slightly by bending the elbow up/back/out, and raise the
      // elbow with a touch more shoulder spread. Small ~2° adjustments; the wrist stays as it is.
      this.arms[1].quaternion.premultiply(this.turn.setFromAxisAngle(Z, -0.035 * balance));
      this.elbows[1].quaternion.multiply(this.turn.setFromAxisAngle(X, 0.035 * balance));
    }
    this.spine.quaternion.premultiply(this.turn.setFromAxisAngle(X, this.lean * standing * (1 - surfing) + 0.1 * surfing));
    // Share the turn between spine and chest. Keep the entire carry frame
    // (including the right-hand socket) aimed independently of the boots.
    if (this.slideTurn && this.carry) {
      this.turn.setFromAxisAngle(Y, -0.28 * Math.sin(this.slideTurn) * this.carry);
      this.counter.copy(this.hips.quaternion).invert().multiply(this.turn).multiply(this.hips.quaternion);
      this.spine.quaternion.premultiply(this.counter);
    }
    this.tilt.setFromAxisAngle(Y, -this.slideTurn)
      .multiply(this.turn.setFromAxisAngle(X, -clamp(pitch, -0.7, 0.7)));
    this.counter.copy(this.hips.quaternion).multiply(this.spine.quaternion).invert();
    this.chest.quaternion.slerp(this.counter.multiply(this.tilt).multiply(this.carryFrame), this.carry);

    // Spread the remaining twist up to the shoulders without moving the grip.
    if (this.slideTurn && this.carry) {
      this.turn.setFromAxisAngle(Y, 0.42 * this.slideTurn * this.carry);
      this.counter.copy(this.hips.quaternion).multiply(this.spine.quaternion).multiply(this.chest.quaternion);
      this.turn.premultiply(this.carryFrame.copy(this.counter).invert()).multiply(this.counter);
      this.chest.quaternion.multiply(this.turn);
      this.upperChest.quaternion.premultiply(this.turn.invert());
    }

    const recline = this.slide * smoothstep(this.crouch, 0.58, 0.96);
    if (recline > 0) this.reclineSlide(recline);

    // CarryCrouch tips the face down with the torso. Level the gaze in
    // figure space while keeping the keyed grip through both transitions.
    const look = this.crouch * this.carry + recline * (1 - this.carry);
    if (look > 0.001) {
      // Look along the slide when unarmed, or at the crosshair when carrying.
      this.tilt.setFromAxisAngle(Y, -this.slideTurn * this.carry)
        .multiply(this.turn.setFromAxisAngle(X, -clamp(pitch, -0.7, 0.7) * this.carry));
      this.neck.parent!.getWorldQuaternion(this.counter).invert();
      this.figure.getWorldQuaternion(this.turn);
      this.counter.multiply(this.turn).multiply(this.tilt).multiply(this.turn.copy(this.head.quaternion).invert());
      this.neck.quaternion.slerp(this.counter, look);
    }
  }

  // Figure-space targets keep the hip-to-shoulder line near 45 degrees.
  // Twist around the inclined spine so side aim cannot pull the chest upright.
  private reclineSlide(weight: number) {
    const turn = this.slideTurn * this.carry;
    const parent = this.counter.copy(this.hips.quaternion);
    const previous = this.carryFrame.copy(parent).multiply(this.spine.quaternion)
      .multiply(this.chest.quaternion).multiply(this.upperChest.quaternion);
    const bend = (joint: THREE.Object3D, pitch: number, yaw: number) => {
      const target = this.turn.setFromAxisAngle(X, pitch).multiply(this.bendYaw.setFromAxisAngle(Y, yaw));
      joint.quaternion.slerp(target.premultiply(this.parentInverse.copy(parent).invert()), weight);
      parent.multiply(joint.quaternion);
    };
    bend(this.spine, -0.84, -0.15 * turn);
    bend(this.chest, -0.89 - 0.08 * (1 - this.carry), -0.50 * turn);
    bend(this.upperChest, -0.79 - 0.1 * (1 - this.carry), -0.82 * turn);
    // Preserve the arm orientations from the carry or balancing pose.
    const correction = parent.invert().multiply(previous);
    for (const shoulder of this.arms) shoulder.quaternion.premultiply(correction);
  }

  private get strideYaw() {
    return this.carry * (1 - this.crouch) * (1 - this.slideRecovery) * this.moveYaw * (1 - this.surf.weight);
  }

  /** Called alongside the camera snap. */
  shiftFeet(delta: number) {
    if (this.first) return;
    this.neckHeight -= delta;
    this.airAnchor = this.neckHeight;
  }

  private alignTuck(player: Player, airborne: boolean) {
    const height = this.figure.worldToLocal(this.neck.getWorldPosition(this.hand)).y;
    if (!airborne) this.airAnchor = null;
    let offset = 0;
    if (this.airAnchor !== null) {
      // The authored crouch shortens the rig by less than the capsule's 90 cm.
      // Let the legs fold under the previous neck height, then meet the ground
      // progressively over the last part of the descent.
      const depth = Math.max(1, -player.velocity.y * 0.15);
      const clearance = player.landingClearance(depth);
      const blend = smoothstep(clearance, 0, depth);
      offset = clamp(this.airAnchor - height, -clearance, 0.9) * blend;
      if (!player.crouched) {
        // A jump started while crouched has a different reference height.
        // Fade any residual offset as the legs extend.
        offset = Math.max(0, offset) * smoothstep(this.crouch, 0, 0.4);
        if (offset === 0 || this.crouch < 0.01) this.airAnchor = null;
      }
    }
    this.figure.position.y += offset;
    this.neckHeight = height + offset;
  }

  private secondaryMotion(player: Player, move: number, landing: number) {
    const jump = this.jump * (1 - this.crouch);
    const free = 1 - this.surf.weight;
    // The arms finish settling after the feet touch down. Multiplying the two
    // pose fades here would drop the hands almost immediately on ramp contact.
    const lift = smoothstep(this.airReach, 0, 1) * (1 - this.crouch) * (1 - this.carry);
    const low = smoothstep(this.crouch, 0.58, 0.96);
    const slide = this.slide * low;
    const step = this.phase * Math.PI * 2;
    const stance = low * (1 - this.slide);
    const shuffle = move * stance;
    this.neck.quaternion.premultiply(this.turn.setFromAxisAngle(X, -0.36 * stance * (1 - this.carry)));
    if (jump < 0.001 && lift < 0.001 && landing < 0.001 && this.crouch < 0.001) return;
    // Extend the heels before settling the pelvis to avoid pushing the knees through the hem.
    const drop = 0.085 * landing + 0.244 * slide ** 3 + 0.012 * shuffle * Math.sin(step * 2);
    const hip = this.figure.worldToLocal(this.hips.getWorldPosition(new THREE.Vector3()));
    hip.y += 0.045 * stance - drop;
    hip.z += 0.075 * low;
    hip.x -= 0.034 * shuffle * Math.cos(step);
    this.hips.position.copy(this.hips.parent!.worldToLocal(this.figure.localToWorld(hip)));
    this.drape[0] += ((0.17 + 0.33 * this.tuck) * jump + 0.18 * landing) * (1 - this.drape[0]);
    this.drape[1] += 0.32 * slide + 0.28 * jump * this.tuck;
    this.drape[4] = slide;
    this.hips.quaternion.premultiply(this.turn.setFromAxisAngle(X, -SLIDE_HIP_TILT * slide));
    const curl = jump * (0.13 * this.rise + 0.19 * this.plunge - 0.04);
    this.spine.quaternion.premultiply(this.turn.setFromAxisAngle(X,
      free * (curl - 0.1 * low - 0.86 * slide) + 0.09 * landing));
    for (const [i, leg] of this.surf.legs.entries()) {
      const side = leg.side;
      const arm = this.arms[i];
      // Reach forward on takeoff, open at the apex, then sweep up in a fast fall.
      const sweep = 0.22 + 0.73 * this.rise - 0.8 * this.plunge;
      const spread = 0.72 - 0.44 * this.rise + (0.58 + side * 0.1) * this.plunge;
      // Rotate about the shoulder socket in chest space, leaving the clavicle anchored.
      // Sweep the free arm back for balance, keeping the carry pose intact.
      const brace = slide * (1 - this.carry) * (side > 0 ? 1 : 0.28);
      const swing = this.turn.setFromAxisAngle(Z, side * (lift * spread + 0.22 * brace))
        .multiply(this.tilt.setFromAxisAngle(X, 1.95 * brace - lift * (sweep + side * 0.12) - 0.19 * stance * (1 - this.carry)));
      this.counter.copy(arm.quaternion).invert().multiply(swing).multiply(arm.quaternion);
      this.upperArms[i].quaternion.premultiply(this.counter);
      const bend = 0.26 + 0.25 * this.rise + (0.42 - side * 0.12) * this.plunge;
      const relax = (0.24 + side * (0.18 + 0.14 * move * Math.sin(step))) * stance * (1 - this.carry);
      this.elbows[i].quaternion.multiply(this.turn.setFromAxisAngle(Z, side * (relax - lift * bend)));
      if (low > 0.001) {
        const stride = side * Math.sin(step) * shuffle;
        const rise = Math.max(0, side * Math.cos(step)) * 0.046 * shuffle;
        const leading = side === 1;
        // Lead heel skims the floor. Keep the trailing knee bent and open.
        const goal = new THREE.Vector3(
          side * (0.094 + 0.04 * stance + (leading ? 0.012 : 0.033) * slide) + 0.074 * stride * this.lateral,
          0.097 + rise + (leading ? 0 : 0.01) * slide,
          -0.13 + (0.046 + side * 0.042) * stance + 0.093 * stride * this.longitudinal
            + (leading ? 0.810 : 0.694) * slide);
        const knee = (0.11 - 0.045 * stance + (leading ? 0 : 0.025) * slide) * side - 0.14 * stride * this.lateral;
        leg.plant(this.figure, goal, new THREE.Vector3(knee, 0.95, 1),
          this.turn.setFromAxisAngle(X, -slide * (leading ? 0.88 : 0.34)), low);
      } else {
        // Let the leading knee come through high. As descent accelerates, reach
        // down with the lead leg while keeping the other knee slightly bent.
        const leading = side > 0;
        const height = leading ? 0.14 + 0.28 * this.tuck - 0.105 * this.plunge
          : 0.075 + 0.27 * this.tuck + 0.04 * this.plunge;
        const travel = leading ? 0.055 + 0.105 * this.tuck : -0.105 + 0.07 * this.tuck - 0.045 * this.plunge;
        const goal = new THREE.Vector3(side * (0.082 + 0.036 * jump), 0.097 + height * jump, -0.026 + travel * jump);
        const ankle = (leading ? 0.22 : 0.43) + 0.13 * this.plunge;
        leg.plant(this.figure, goal, new THREE.Vector3(side * 0.12, 0, 1),
          this.turn.setFromAxisAngle(X, ankle * jump), Math.max(jump, landing * (1 - 0.7 * move)));
      }
      // Crouch blends and landing compression can sweep the ankles below
      // the ground. Keep each step's horizontal placement.
      const settling = this.crouch > 0.001 || jump > 0.001 || landing > 0;
      if (player.state === 'ground' && settling && low < 1) {
        const foot = this.figure.worldToLocal(leg.foot.getWorldPosition(new THREE.Vector3()));
        if (foot.y < 0.097) {
          leg.plant(this.figure, foot.setY(0.097), new THREE.Vector3(side * 0.11, 0, 1),
            this.turn.setFromAxisAngle(Y, this.carry * this.moveYaw * (1 - this.crouch)), 1);
        }
      }
    }
  }

  // All held models share a support point half a hand-width ahead of the keyed pose.
  private reachForward(pitch: number) {
    const offset = new THREE.Vector3(-0.004, this.supportLift, 0.0385).multiplyScalar(this.carry)
      .applyAxisAngle(X, -clamp(pitch, -0.7, 0.7)).applyAxisAngle(Y, -this.slideTurn);
    const hand = this.supportArm.end;
    const goal = this.figure.worldToLocal(hand.getWorldPosition(new THREE.Vector3())).add(offset);
    const rotation = hand.getWorldQuaternion(this.counter);
    const hint = this.figure.worldToLocal(this.elbows[0].getWorldPosition(new THREE.Vector3()))
      .sub(this.figure.worldToLocal(this.upperArms[0].getWorldPosition(new THREE.Vector3())));
    // Lead with the left shoulder to keep a bend in the elbow. Retain the keyed wrist angle.
    this.arms[0].rotateZ(-0.11 * this.carry);
    this.supportArm.place(this.figure, goal, hint, rotation, 1);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Death sequence support (death/player-death.ts drives these)

  /** Bake the shader's bind-space coordinate attribute and pick debris sample points across every character mesh. */
  private prepareDeathSamples(scene: THREE.Object3D) {
    const figInv = new THREE.Matrix4().copy(this.figure.matrixWorld).invert();
    const v = new THREE.Vector3();
    const meshes: THREE.Mesh[] = [];
    const counts: number[] = [];
    let total = 0;
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const p = mesh.geometry.getAttribute('position');
      if (!p?.count) return;
      meshes.push(mesh);
      counts.push(p.count);
      total += p.count;
    });
    for (let mi = 0; mi < meshes.length; mi++) {
      const mesh = meshes[mi];
      const g = mesh.geometry;
      const p = g.getAttribute('position');
      const n = p.count;
      const coords = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        v.fromBufferAttribute(p, k).applyMatrix4(mesh.matrixWorld).applyMatrix4(figInv);
        coords[k * 3] = v.x;
        coords[k * 3 + 1] = v.y;
        coords[k * 3 + 2] = v.z;
      }
      g.setAttribute('deathPos', new THREE.BufferAttribute(coords, 3));
      this.deathMeshes.push(mesh);
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const sample = textureSampler(mat.map ?? null, mat.color ?? new THREE.Color(1, 1, 1));
      const uv = g.getAttribute('uv');
      const share = Math.max(1, Math.min(n, Math.round((DEATH_SAMPLES * n) / Math.max(1, total))));
      for (let k = 0; k < share; k++) {
        const idx = Math.min(n - 1, Math.floor(((k + 0.5) * n) / share));
        const color = uv ? sample(uv.getX(idx), uv.getY(idx)) : ([mat.color?.r ?? 1, mat.color?.g ?? 1, mat.color?.b ?? 1] as [number, number, number]);
        this.deathSampleDefs.push({ mesh, index: idx, bind: new THREE.Vector3(coords[idx * 3], coords[idx * 3 + 1], coords[idx * 3 + 2]), color });
      }
    }
  }

  /** Freeze the current pose and prepare the dissolve uniforms for this death. */
  beginDeath(pose: DeathPoseId, style: DeathStyle) {
    // Leaving surf mode on death drops the boot glow: hide the ankle plates and zero the character's boot light.
    this.idlePose.cancel();
    this.surf.clear();
    this.light.surf.value = 0;
    this.light.impact.value = 0;
    this.deathPose = pose;
    this.deathStyle = style;
    this.deathSnap = this.keyed.map(({ bone }) => ({ q: bone.quaternion.clone(), p: bone.position.clone() }));
    this.deathU.t.value = 0;
    this.deathU.mode.value = style.mask;
    this.deathU.glowA.value.setHex(style.glowA);
    this.deathU.glowB.value.setHex(style.glowB);
    this.deathU.power.value = style.power;
    this.deathU.edge.value = style.edge;
    this.deathU.bias.value = style.bias;
    this.deathBase = true;
    this.figure.visible = true;
    this.figure.position.x = 0;
    for (const outline of this.outlineMeshes) outline.userData.fade = 0;
  }

  /** Put everything back for respawn/abort (the next normal update re-poses the bones). */
  endDeath() {
    this.deathPose = null;
    this.deathStyle = null;
    this.deathSnap = null;
    this.deathBase = false;
    this.deathU.t.value = 0;
    this.figure.visible = true;
    this.figure.position.x = 0;
    for (const outline of this.outlineMeshes) outline.userData.fade = 0;
  }

  /** Per frame while dying: blend from the frozen live pose to the pain pose, then run the mesh derez. */
  updateDeath(t: number, dt: number, player: Player) {
    const poseId = this.deathPose;
    const style = this.deathStyle;
    if (!poseId || !style) return;
    const def = getDeathPose(poseId)!;
    const half = (player.capsule.c2.y + player.capsule.radius) / 2;
    const dissolveT = Math.min(1, Math.max(0, (t - def.duration) / style.dissolve));
    this.breath = (this.breath + dt / 3) % 1;
    // Target pose = neutral Idle + the authored death modifiers, then blended in from the frozen live pose.
    this.deathBase = true;
    this.pose(0, 0, 0);
    const settle = smoothstep(t, def.duration * 0.35, def.duration * 1.5);
    const lift = applyDeathPose(this.deathRig, { pose: poseId, time: t, settle });
    const w = Math.min(1.05, Math.max(0, deathSnap(t / (def.duration * 0.52))));
    const snap = this.deathSnap;
    if (snap) {
      for (let i = 0; i < this.keyed.length; i++) {
        const bone = this.keyed[i].bone;
        const from = snap[i];
        this.counter.copy(from.q).slerp(bone.quaternion, w);
        bone.quaternion.copy(this.counter);
        this.hand.lerpVectors(from.p, bone.position, w);
        bone.position.copy(this.hand);
      }
    }
    this.figure.position.y = -half + lift;
    this.figure.position.x = style.id === 'glitch-tear' && dissolveT > 0 ? Math.sin(t * 143) * 0.03 * (1 - dissolveT) : 0;
    this.deathU.t.value = dissolveT;
    for (const outline of this.outlineMeshes) outline.userData.fade = dissolveT;
    this.figure.visible = dissolveT < 1;
    if (dissolveT < 1) this.skirt.update(dt, ZERO_VELOCITY, 0, 0, 0, 0, 0);
  }

  /** Posed surface points + effect frame for the world-space debris, sampled at the start of the dissolve. */
  deathSamples(grounded: boolean) {
    this.root.updateMatrixWorld(true);
    const samples: DeathSample[] = [];
    const v = new THREE.Vector3();
    for (const def of this.deathSampleDefs) {
      const mesh = def.mesh;
      const p = mesh.geometry.getAttribute('position');
      v.fromBufferAttribute(p, def.index);
      const skinned = mesh as THREE.SkinnedMesh;
      if (skinned.isSkinnedMesh) skinned.applyBoneTransform(def.index, v);
      v.applyMatrix4(mesh.matrixWorld);
      samples.push({ pos: v.clone(), bind: def.bind, color: def.color });
    }
    const center = this.root.getWorldPosition(new THREE.Vector3());
    const feet = this.figure.getWorldPosition(new THREE.Vector3());
    const origin = this.figure.localToWorld(v.set(0, 1.1, 0));
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.figure.getWorldQuaternion(new THREE.Quaternion())).normalize();
    const frame: DeathFrame = { center, origin, feet, floorY: grounded ? feet.y : null, forward, yaw: Math.atan2(forward.x, forward.z) };
    return { samples, frame };
  }

  private syncHair() {
    if (this.hairOn === hairLook.enabled) return;
    this.hairOn = hairLook.enabled;
    for (const h of this.hairSwap) h.mesh.material = this.hairOn ? h.holo : h.base;
  }

  /** Zero the live locomotion smoothing so normal animation restarts at rest after a cutscene. */
  resetPoseState() {
    this.idlePose?.reset();
    this.speed = 0;
    this.lean = 0;
    this.crouch = 0;
    this.carry = 0;
    this.moveYaw = 0;
    this.surfFacing = 0;
    this.hipEase = 0;
    this.slide = 0;
    this.slidePhase = 0;
    this.slideRecovery = 0;
    this.slideTurn = 0;
    this.slideHeading = 0;
    this.jump = 0;
    this.airReach = 0;
    this.rise = 0;
    this.plunge = 0;
    this.airTime = 0;
    this.descent = 0;
    this.tuck = 0;
    this.landTime = 1;
    this.impact = 0;
    this.lateral = 0;
    this.longitudinal = 0;
    this.phase = 0;
    this.airAnchor = null;
    this.supportLift = 0;
    this.launched = false;
    this.breath = 0;
    this.surf.clear();
    this.light.surf.value = 0;
    this.light.impact.value = 0;
    // Clear any gimbal-lock Euler residual (x/z = ±PI) left by the cutscene's quaternion slerps: normal update
    // only writes rotation.y, so a stale x/z would flip the facing after hand-off (she would face the camera).
    this.figure.rotation.set(0, 0, 0);
    this.first = true;
    for (const outline of this.outlineMeshes) outline.visible = true;
  }

  /**
   * Opening-cutscene animation (packages/game/src/cutscene/wake.ts): lying on her back on the bed, sitting up on
   * its edge and standing up at the root. Replaces update() while the cutscene is running.
   */
  updateCutscene(dt: number, p: WakeAvatarPose) {
    this.idlePose.cancel();
    this.syncHair();
    for (const outline of this.outlineMeshes) outline.visible = true;
    // Neutral Idle base, then the procedural wake pose on top.
    for (const { bone, q, p: pos } of this.keyed) {
      bone.quaternion.copy(q);
      bone.position.copy(pos);
    }
    for (const action of this.clips.values()) action.setEffectiveWeight(0);
    this.sample('Idle', this.breath, 1);
    this.drape.fill(0);
    this.thumb[0] = 0;
    this.mixer.update(0);
    for (const { bone, q, p: pos } of this.keyed) {
      q.copy(bone.quaternion);
      pos.copy(bone.position);
    }
    this.breath = (this.breath + dt / 3) % 1;
    this.wakeTime += dt;
    applyWakePose(this.wakeRig, { sit: p.sit, look: p.look, standing: p.stand, time: p.time });
    this.drape.fill(0);
    this.thumb[0] = 0;

    // Figure frame: lying on her back (head toward +Z, +X her left), swivelled about world up as she swings round
    // to sit on the west edge (facing the companion). The torso lift itself comes from the Hips bone in applyWakePose.
    const swivel = wakeSwivel(p.sit);
    this.wakeSeat.setFromAxisAngle(Y, p.seatedYaw * swivel).multiply(this.wakeLie);
    // Standing upright facing the standing yaw (south, toward the door).
    this.wakeStand.setFromAxisAngle(Y, p.standYaw + Math.PI);
    this.root.updateMatrixWorld(true);
    this.figure.position.set(0, 0, 0);
    this.figure.quaternion.copy(this.wakeSeat);
    this.figure.updateMatrixWorld(true);
    this.hips.getWorldPosition(this.wakeVec);
    // Local offset of the hips from root (root has identity rotation/scale), then the figure origin that puts
    // the hips at the world target.
    this.wakeVec.sub(this.root.position);
    this.wakeVec2.copy(p.hip).sub(this.root.position).sub(this.wakeVec);
    const k = THREE.MathUtils.clamp(p.stand, 0, 1);
    const sx = this.wakeVec2.x,
      sy = this.wakeVec2.y,
      sz = this.wakeVec2.z;
    // Standing anchor in root-local space (mover half height = 0.9, figure faces yaw + PI).
    this.figure.position.set(sx * (1 - k), sy * (1 - k) - 0.9 * k, sz * (1 - k));
    if (k > 0) {
      // Smoothly turn from the seated figure frame to the standing frame while rising.
      const turn = k * k * (3 - 2 * k);
      this.figure.quaternion.slerpQuaternions(this.wakeSeat, this.wakeStand, turn);
    }
    this.figure.updateMatrixWorld(true);
    this.skirt.update(dt, ZERO_VELOCITY, 0, 0, 0, 0, 0);
    this.root.updateMatrixWorld(true);
    this.root.worldToLocal(this.socket.getWorldPosition(this.hand));
  }

  /** True while a teleport arrival shell is playing. */
  get teleporting() {
    return this.teleportAge < this.teleportDuration;
  }

  /** Start the teleport arrival shell on the player's materials (style id from TELEPORT_STYLES). */
  teleportEffect(color = 0xff6e12, style: TeleportStyleId = DEFAULT_TELEPORT_STYLE) {
    const def = getTeleportStyle(style) ?? TELEPORT_STYLES[0];
    this.teleportAge = 0;
    this.teleportDuration = def.duration;
    this.teleportU.t.value = 0;
    this.teleportU.mode.value = Math.max(0, TELEPORT_STYLES.findIndex((s) => s.id === def.id));
    this.teleportU.color.value.setHex(color);
  }

  /** Special idle owns the pose right now: the held weapon model is hidden while this is true. */
  get idleActive() {
    return this.idlePose?.active ?? false;
  }

  idleState(): IdleState {
    return this.idlePose.state();
  }

  /** Any real input: resets the idle countdown and eases out of the special idle if it is playing. */
  noteActivity() {
    this.idlePose?.noteActivity();
  }

  /** Drop the special idle at once (respawn, zone travel): no blend-out ghost. */
  resetIdle() {
    this.idlePose?.reset();
  }

  /** Start the special idle routine immediately (dev). */
  startIdle() {
    this.idlePose.start();
  }

  /** Freeze the special idle at `t` seconds for preview/screenshots (null clears it). Dev only. */
  previewIdle(t: number | null) {
    this.idlePose.freeze(t);
  }

  update(dt: number, player: Player, yaw: number, pitch: number, supportLift: number | null, stopped: boolean, idleAllowed = true) {
    this.syncHair();
    if (this.teleportAge < this.teleportDuration) {
      this.teleportAge = Math.min(this.teleportDuration, this.teleportAge + (stopped ? 0 : dt));
      this.teleportU.t.value = Math.min(1, this.teleportAge / this.teleportDuration);
    }
    // The ink outlines would hang around the partially materialized body; hide them during the shell.
    const teleporting = this.teleporting;
    for (const outline of this.outlineMeshes) outline.visible = !teleporting;
    const half = (player.capsule.c2.y + player.capsule.radius) / 2;
    this.figure.position.y = -half;
    const speed = stopped ? 0 : player.horizontalSpeed;
    const smooth = (from: number, to: number, rate: number) => this.first ? to : damp(from, to, rate, dt);
    const onRamp = this.surf.update(player, dt, stopped, this.glassUnder);
    if (this.landEventSeen >= 0 && player.landEvents !== this.landEventSeen) {
      this.surf.impact(player.landSpeed, player.landDescent);
    }
    this.landEventSeen = player.landEvents;
    const surfing = this.surf.weight;
    this.light.surf.value = this.surf.glow;
    this.light.impact.value = this.surf.pulse;
    this.light.clock.value = (this.light.clock.value + dt) % (2 * Math.PI);
    // The controller gets to full speed almost instantly. Let the stride gather
    // over ~0.4 s and shorten over two more steps on release, without input lag.
    const target = Math.min(10, speed);
    const delta = target - this.speed;
    this.speed = this.first ? target : this.speed + clamp(delta, -17 * dt, 24 * dt);
    this.lean = smooth(this.lean, clamp(delta * 0.028, -0.10, 0.13), 10);
    // Fold the legs back under the hips before leaving the low pose.
    // The controller decides when the slide ends, including on downhill runs.
    const sliding = player.sliding && player.state === 'ground';
    this.slidePhase = this.first ? Number(sliding)
      : clamp(this.slidePhase + dt * (sliding ? 6 : -5), 0, 1);
    this.slide = smoothstep(this.slidePhase, 0, 1) * (1 - surfing);
    // Let the feet return under the body before resuming the full strafe twist.
    this.slideRecovery = Math.max(this.slidePhase, smooth(this.slideRecovery, 0, 7));
    const stayLow = player.crouched || (player.state === 'ground' && this.slidePhase > 0.35);
    this.crouch = smooth(this.crouch, stayLow ? 1 - surfing : 0, 17);
    // Special idle countdown: only while standing still on the ground in normal gameplay. Anything else cancels
    // the wait; if the routine is already playing it eases out (a key press releases it at once via noteActivity).
    const idleEligible = idleAllowed && !stopped && player.state === 'ground' && player.horizontalSpeed < 0.05 &&
      !player.crouched && !player.sliding && !player.waterDepth && this.surf.weight === 0;
    this.idlePose.tick(dt, idleEligible);
    // Ease the palm onto each model's underside. Keep its last height while stowing. The special idle drops the
    // two-handed carry (and the held weapon is hidden) so both arms are free for the stretch and swings.
    if (supportLift !== null) this.supportLift = smooth(this.supportLift, supportLift, 24);
    this.carry = smooth(this.carry, supportLift !== null && !this.idlePose.active ? 1 : 0, 16);
    const airborne = (player.state === 'air' || player.state === 'surf') && !stopped && !onRamp;
    if (airborne) {
      const vy = player.velocity.y;
      // Hold the jump through a normal ~0.67 s arc, extending the legs before landing.
      if (this.airTime === 0) this.launched = vy > 1;
      // A jump immediately after landing must not inherit the previous fall stage.
      const response = this.airTime === 0 ? 1 : 1 - Math.exp(-16 * dt);
      this.airTime += dt;
      const hold = this.launched ? 1 - smoothstep(this.airTime, 0.69, 1.1) : 0;
      this.rise += (Math.max(hold, smoothstep(vy, 0, 4)) - this.rise) * response;
      this.tuck = this.rise * (1 - smoothstep(-vy, 1, 8));
      // A 30 m hub drop lasts ~1.55 s. Require sustained air AND a rapid descent.
      const fast = smoothstep(this.airTime, 1.6, 2.05) * smoothstep(-vy, 34, 43);
      this.plunge += (fast - this.plunge) * response;
      this.descent = Math.max(0, -vy);
    } else {
      if (this.airTime > 0.1 && !stopped && (onRamp || player.state === 'ground')) {
        this.impact = smoothstep(this.descent, 0.8, 10);
        this.landTime = 0;
      }
      this.airTime = 0;
    }
    this.landTime += dt;
    this.airReach = clamp(this.airReach + dt * (airborne ? 6.5 : -4.5), 0, 1);
    this.jump = smooth(this.jump, airborne ? 1 : 0, airborne ? 12 : 18);
    const move = smoothstep(this.speed, 0.04, 2.9) * (1 - surfing) * (1 - 0.8 * this.jump);
    const run = smoothstep(this.speed, 3.35, 9.2);
    // Choose a direction relative to the camera, so portal yaw changes also turn the model immediately.
    const { x, z } = player.velocity;
    // Track momentum before the walk cycle folds backwards motion into
    // a reversed gait. Unwrap across ±pi so steering never spins the rig.
    if (sliding && speed > 0.12) {
      const heading = Math.atan2(-x, -z) - yaw;
      const deltaYaw = heading - this.slideHeading;
      this.slideHeading += Math.atan2(Math.sin(deltaYaw), Math.cos(deltaYaw));
    } else if (!this.slidePhase) {
      this.slideHeading = 0;
    }
    this.slideTurn = this.slide * this.slideHeading;
    let angle = 0;
    if (speed > 0.12) {
      const relative = Math.atan2(-x, -z) - yaw;
      angle = Math.atan2(Math.sin(relative), Math.cos(relative));
      if (player.sideInput && !player.forwardInput) angle = -Math.sign(player.sideInput) * Math.PI / 2;
    }
    const backwards = speed > 0.12 && Math.abs(angle) > Math.PI / 2 + 0.02;
    this.lateral = smooth(this.lateral, Math.sin(angle) * (backwards ? -1 : 1), 16);
    this.longitudinal = smooth(this.longitudinal, Math.abs(Math.cos(angle)), 16);
    if (backwards) angle -= Math.sign(angle) * Math.PI;
    this.moveYaw = smooth(this.moveYaw, clamp(angle, -1.24, 1.24), 14);
    this.surfFacing = smooth(this.surfFacing, player.surfMode ? 1 : 0, 14);
    const walkTurn = this.moveYaw * (1 - this.carry) * (1 - surfing) * (1 - this.surfFacing) * (1 - this.crouch);
    this.figure.rotation.y = yaw + Math.PI + walkTurn * (1 - this.slide) + this.slideTurn;
    this.breath = (this.breath + dt / 3) % 1;
    // Cap cadence at arcade speeds. Retain the takeoff pose instead of pedalling in midair.
    let footPlant = false;
    if (player.state === 'ground' && !sliding) {
      const stride = THREE.MathUtils.lerp(GAIT.strideWalk, GAIT.strideRun, run);
      const cycles = Math.min(this.speed / stride, THREE.MathUtils.lerp(GAIT.cadenceWalk, GAIT.cadenceRun, run));
      const nextPhase = this.phase + dt * cycles * (backwards ? -1 : 1);
      // Walk and Run both land on the ground at clip phase 0 and 0.5 (measured from the
      // boot soles): Walk touches at ~0.498, Run at ~0.485 as the heel strikes.
      // Crossing at 0.485 lets the sample's ~10 ms attack peak on the contact frame.
      // Reverse playback contacts at the same phases, so the offset does not flip.
      const offset = 0.015;
      footPlant = !stopped && speed > 0.6 &&
        Math.floor((this.phase + offset) * 2) !== Math.floor((nextPhase + offset) * 2);
      this.phase = euclideanModulo(nextPhase, 1);
    }
    // The covered layer responds immediately. The visible fabric follows
    // more slowly, with a small minimum opening during the first frames.
    const ease = Math.sin(Math.abs(this.strideYaw) * 1.26);
    this.inset[0] = Math.max(this.slide * this.carry, Math.sqrt(ease), smooth(this.inset[0], ease, 10));
    this.hipEase = Math.max(ease * 0.55, smooth(this.hipEase, ease, 10));
    this.pose(move, run, pitch, player);
    if (this.carry > 0.001) this.reachForward(pitch);
    this.alignTuck(player, airborne);
    this.surf.trails(player);
    this.root.worldToLocal(this.socket.getWorldPosition(this.hand));
    // The slide morph already lifts the hem over the knees. Keep it below the support
    // hand by easing that lift and cancelling the pelvis tilt on the cloth alone.
    const carrySlide = this.drape[4] * this.carry;
    this.drape[4] -= 0.5 * carrySlide;
    this.skirt.update(stopped ? 0 : dt, player.velocity, surfing, this.jump, this.crouch, this.strideYaw, SLIDE_HIP_TILT * carrySlide);
    this.first = false;
    return footPlant;
  }
}
