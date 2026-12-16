import * as THREE from 'three/webgpu';
import { diffuseColor, dot, normalViewGeometry, normalWorldGeometry, positionGeometry, positionViewDirection, sin, step, uniform, vec3 } from 'three/tsl';
import { pbrCharacterMaterial, toonLight } from '@game/engine';
import { createHairMaterial, hairLook } from './hair';
import { assets } from './assets';
import type { ParticleWorld } from 'elate-particles/three';
import type { Player } from './pmove';
import { SurfPose } from './surf-pose';
import { TwoBoneIK } from './two-bone-ik';
import { SkirtSim } from './skirt';
import modelUrl from '../../../art/characters/character-assembly-39-game.glb?url';

const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
const SLIDE_HIP_TILT = 0.56;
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

function playerMaterial(src: THREE.MeshStandardMaterial, intensity: ReturnType<typeof bootLight>) {
  const material = pbrCharacterMaterial(src);
  // Keep the painted features legible in shadow and separate the black dress and boots from dark floors.
  const edge = dot(normalViewGeometry, positionViewDirection).abs().oneMinus().pow(3);
  const shade = dot(normalWorldGeometry, toonLight).saturate().oneMinus();
  const fill = diffuseColor.rgb.mul(shade.mul(0.18).add(0.035));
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
  return material;
}

/** Experimental holographic hair material (hair.ts). */
function hairPlayerMaterial(src: THREE.MeshStandardMaterial) {
  return createHairMaterial(src);
}

const bootLight = () => ({ surf: uniform(0), impact: uniform(0), clock: uniform(0) });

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
  // Hair material swap: the model's original auburn materials and the experimental holographic pair.
  private readonly hairSwap: { mesh: THREE.Mesh; base: THREE.Material; holo: THREE.Material }[] = [];
  private hairOn: boolean | null = null;
  private launched = false;
  private tuck = 0;
  private lateral = 0;
  private longitudinal = 0;
  private neckHeight = 0;
  private airAnchor: number | null = null;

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
    scene.traverse(o => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (src.name.startsWith('Costume')) this.thumb = makeThumbLift(mesh);
      if (src.name.startsWith('Base layer')) this.inset = hipInset(mesh);
      if (src.name.includes('flared skirt')) {
        this.drape = surfDrape(mesh);
        dress = mesh as THREE.SkinnedMesh;
      }
      if (src.name.startsWith('Auburn')) {
        if (!hairMats.has(src)) {
          hairMats.set(src, {
            base: playerMaterial(src, this.light),
            holo: hairPlayerMaterial(src),
          });
        }
        const pair = hairMats.get(src)!;
        mesh.material = hairLook.enabled ? pair.holo : pair.base;
        this.hairSwap.push({ mesh, base: pair.base, holo: pair.holo });
        mesh.frustumCulled = false;
        return;
      }
      if (!materials.has(src)) materials.set(src, playerMaterial(src, this.light));
      mesh.material = materials.get(src)!;
      // Small moving details and the morphing skirt have pose-dependent bounds.
      mesh.frustumCulled = false;
    });
    this.hairOn = hairLook.enabled;
    this.figure.add(scene);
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
    for (const bone of [this.hips, this.spine, this.chest, this.upperChest, ...this.arms, ...this.upperArms, ...this.elbows,
      this.supportArm.end, this.neck, ...this.skirt.bones, ...this.surf.legs.flatMap(l => [l.thigh, l.shin, l.foot])]) {
      this.keyed.push({ bone, q: bone.quaternion.clone(), p: bone.position.clone() });
    }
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
    for (const held of [false, true]) {
      const w = held ? this.carry : 1 - this.carry;
      this.sample(held ? 'Carry' : 'Idle', this.breath, w * standing * (1 - move));
      this.sample(held ? 'CarryWalk' : 'Walk', this.phase, w * standing * move * (1 - run));
      this.sample(held ? 'CarryRun' : 'Run', this.phase, w * standing * move * run);
      this.sample(held ? 'CarryCrouch' : 'Crouch', this.breath, w * this.crouch);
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

  private syncHair() {
    if (this.hairOn === hairLook.enabled) return;
    this.hairOn = hairLook.enabled;
    for (const h of this.hairSwap) h.mesh.material = this.hairOn ? h.holo : h.base;
  }

  update(dt: number, player: Player, yaw: number, pitch: number, supportLift: number | null, stopped: boolean) {
    this.syncHair();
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
    // Ease the palm onto each model's underside. Keep its last height while stowing.
    if (supportLift !== null) this.supportLift = smooth(this.supportLift, supportLift, 24);
    this.carry = smooth(this.carry, supportLift !== null ? 1 : 0, 16);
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
    if (player.state === 'ground' && !sliding) {
      const stride = THREE.MathUtils.lerp(1.09, 1.982, run);
      const cycles = Math.min(this.speed / stride, 1.48 + 0.68 * run);
      this.phase = euclideanModulo(this.phase + dt * cycles * (backwards ? -1 : 1), 1);
    }
    // The covered layer responds immediately. The visible fabric follows
    // more slowly, with a small minimum opening during the first frames.
    const ease = Math.sin(Math.abs(this.strideYaw) * 1.26);
    this.inset[0] = Math.max(this.slide * this.carry, Math.sqrt(ease), smooth(this.inset[0], ease, 10));
    this.hipEase = Math.max(ease * 0.55, smooth(this.hipEase, ease, 10));
    this.pose(move, run, pitch, player);
    if (this.carry > 0.001) this.reachForward(pitch);
    this.alignTuck(player, airborne);
    this.surf.trails();
    this.root.worldToLocal(this.socket.getWorldPosition(this.hand));
    // The slide morph already lifts the hem over the knees. Keep it below the support
    // hand by easing that lift and cancelling the pelvis tilt on the cloth alone.
    const carrySlide = this.drape[4] * this.carry;
    this.drape[4] -= 0.5 * carrySlide;
    this.skirt.update(stopped ? 0 : dt, player.velocity, surfing, this.jump, this.crouch, this.strideYaw, SLIDE_HIP_TILT * carrySlide);
    this.first = false;
  }
}
