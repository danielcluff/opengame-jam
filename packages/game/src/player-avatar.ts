import * as THREE from 'three/webgpu';
import { diffuseColor, dot, normalViewGeometry, normalWorldGeometry, positionGeometry, positionViewDirection, sin, step, uniform, vec3 } from 'three/tsl';
import { pbrCharacterMaterial, toonLight } from '@game/engine';
import { assets } from './assets';
import type { Player } from './pmove';
import { SurfPose } from './surf-pose';
import { SkirtSim } from './skirt';
import modelUrl from '../../../art/characters/character-assembly-39-game.glb?url';

const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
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

// Use the existing drape as a template, widening the lower hem and lifting
// only the uphill side. Leave the pinned waist and authored crouch intact.
function surfDrape(mesh: THREE.Mesh) {
  const geom = mesh.geometry;
  const p = geom.getAttribute('position');
  for (const side of [0, 1, -1, 2]) {
    for (const attr of ['position', 'normal'] as const) {
      const morphs = geom.morphAttributes[attr]!;
      const base = morphs[0];
      const change = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        if (side === 2) {
          const rise = (1 - smoothstep(p.getY(i), 0.8, 1.01)) * smoothstep(p.getZ(i), -0.09, 0.13);
          if (attr === 'position') change.setXYZ(i, 0, 0.145 * rise, 0.018 * rise);
        } else if (!side) {
          const hem = 1 - smoothstep(p.getY(i), 0.8, 1.04);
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
    const glow = vec3(0.48, 0.54, 0.59).add(vec3(1.95, 2, 2.05).mul(pulse).mul(intensity.surf));
    material.emissiveNode = (material.emissiveNode as THREE.Node<'vec3'>).add(glow.mul(strip).mul(diffuseColor.rgb));
  }
  return material;
}

const bootLight = () => ({ surf: uniform(0), clock: uniform(0) });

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
  private chest!: THREE.Object3D;
  private spine!: THREE.Object3D;
  private surf!: SurfPose;
  /** Cloth physics on the skirt bones (skirt.ts). */
  skirt!: SkirtSim;
  private readonly light = bootLight();
  private thumb!: number[];
  private drape!: number[];
  private keyedDrape = 0;
  private arms!: THREE.Object3D[];
  private elbows!: THREE.Object3D[];
  private readonly keyed: { bone: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3 }[] = [];
  private lean = 0;
  private jump = 0;
  private airReach = 0;
  private rise = 0;
  private plunge = 0;
  private airTime = 0;
  private descent = 0;
  private slide = 0;
  private landTime = 1;
  private impact = 0;
  private readonly turn = new THREE.Quaternion();
  private readonly counter = new THREE.Quaternion();
  private readonly tilt = new THREE.Quaternion();
  private readonly carryFrame = new THREE.Quaternion();
  private phase = 0;
  private breath = 0;
  private speed = 0;
  private crouch = 0;
  private carry = 0;
  private moveYaw = 0;
  private first = true;
  private backwards = false;

  constructor() {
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
    let dress: THREE.SkinnedMesh | undefined;
    scene.traverse(o => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (src.name.startsWith('Costume')) this.thumb = makeThumbLift(mesh);
      if (src.name.includes('flared skirt')) {
        this.drape = surfDrape(mesh);
        dress = mesh as THREE.SkinnedMesh;
      }
      if (!materials.has(src)) materials.set(src, playerMaterial(src, this.light));
      mesh.material = materials.get(src)!;
      // Small moving details and the morphing skirt have pose-dependent bounds.
      mesh.frustumCulled = false;
    });
    this.figure.add(scene);
    const joint = (name: string) => {
      const node = scene.getObjectByName(name);
      if (!node) throw new Error('Missing player joint ' + name);
      return node;
    };
    this.socket = joint('CarrySocket');
    this.hips = joint('Hips');
    this.spine = joint('Spine');
    this.chest = joint('Chest');
    this.arms = [joint('LeftShoulder'), joint('RightShoulder')];
    this.elbows = [joint('LeftLowerArm'), joint('RightLowerArm')];
    this.surf = new SurfPose(this.figure);
    if (!dress?.isSkinnedMesh) throw new Error('Missing skinned skirt');
    this.skirt = new SkirtSim(this.figure, dress, this.hips, this.surf.legs);
    for (const bone of [this.hips, this.spine, this.chest, ...this.arms, ...this.elbows,
      ...this.surf.legs.flatMap(l => [l.thigh, l.shin, l.foot])]) {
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
    // Point the feet into a strafe while keeping the upper body aligned with the carried prop.
    const twist = this.carry * this.moveYaw * standing * (1 - surfing) - 1.2 * surfing;
    this.turn.setFromAxisAngle(Y, twist);
    this.counter.copy(this.hips.quaternion);
    this.hips.quaternion.premultiply(this.turn);
    this.counter.premultiply(this.turn.copy(this.hips.quaternion).invert());
    this.spine.quaternion.premultiply(this.counter);
    // Keep both hands in the authored carry frame while the lower spine leans.
    // Express it in figure space so yaw and ramp direction don't affect the correction.
    this.carryFrame.copy(this.hips.quaternion).multiply(this.spine.quaternion).multiply(this.chest.quaternion);
    const sway = Math.sin(2 * Math.PI * this.breath);
    const landing = this.impact * Math.sin(Math.PI * Math.min(1, this.landTime / 0.28)) * standing;
    // Solve the airborne pose first, then blend the ramp constraints over it.
    // Both layers remain continuous as the feet leave and rejoin the surface.
    if (player) this.secondaryMotion(player, move, landing);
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
    this.tilt.setFromAxisAngle(X, -clamp(pitch, -0.7, 0.7));
    this.counter.copy(this.hips.quaternion).multiply(this.spine.quaternion).invert();
    this.chest.quaternion.slerp(this.counter.multiply(this.tilt).multiply(this.carryFrame), this.carry);
    this.root.worldToLocal(this.socket.getWorldPosition(this.hand));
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
    const shuffle = move * low * (1 - this.slide);
    if (jump < 0.001 && lift < 0.001 && landing < 0.001 && low < 0.001) return;
    const drop = 0.085 * landing + 0.17 * slide + 0.012 * shuffle * Math.sin(step * 2);
    const hip = this.figure.worldToLocal(this.hips.getWorldPosition(new THREE.Vector3()));
    hip.y -= drop;
    this.hips.position.copy(this.hips.parent!.worldToLocal(this.figure.localToWorld(hip)));
    this.drape[0] += ((0.17 + 0.20 * this.rise) * jump + 0.18 * landing) * (1 - this.drape[0]);
    this.drape[1] = 0.32 * slide + 0.22 * jump * this.rise;
    this.drape[4] = slide;
    const curl = jump * (0.13 * this.rise + 0.19 * this.plunge - 0.04);
    this.spine.quaternion.premultiply(this.turn.setFromAxisAngle(X,
      free * (curl - 0.1 * low - 0.31 * slide) + 0.09 * landing));
    for (const [i, leg] of this.surf.legs.entries()) {
      const side = leg.side;
      const arm = this.arms[i];
      // Reach forward on takeoff, open at the apex, then sweep up in a fast fall.
      const sweep = 0.22 + 0.73 * this.rise - 0.8 * this.plunge;
      const spread = 0.72 - 0.44 * this.rise + (0.77 + side * 0.12) * this.plunge;
      arm.quaternion.premultiply(this.turn.setFromAxisAngle(X, -lift * (sweep + side * 0.12)));
      arm.quaternion.premultiply(this.turn.setFromAxisAngle(Z, side * (lift * spread + 0.2 * slide * (1 - this.carry))));
      const bend = 0.26 + 0.25 * this.rise + (0.42 - side * 0.12) * this.plunge;
      this.elbows[i].quaternion.multiply(this.turn.setFromAxisAngle(Z, -side * lift * bend));
      if (low > 0.001) {
        const stride = side * 0.105 * Math.sin(step) * shuffle;
        const rise = Math.max(0, side * Math.cos(step)) * 0.046 * shuffle;
        const leading = side === 1;
        const goal = new THREE.Vector3(side * 0.094, 0.097 + rise,
          -0.13 + stride + (leading ? 0.718 : 0.684) * slide);
        leg.plant(this.figure, goal, new THREE.Vector3(0.11 * side, 0.95, 1),
          this.turn.setFromAxisAngle(X, -slide * (leading ? 0.88 : 0.67)), low);
      } else {
        // Let the leading knee come through high. As descent accelerates, reach
        // down with the lead leg while keeping the other knee slightly bent.
        const leading = side > 0;
        const height = leading ? 0.14 + 0.20 * this.rise - 0.105 * this.plunge
          : 0.075 + 0.15 * this.rise + 0.04 * this.plunge;
        const travel = leading ? 0.055 + 0.065 * this.rise : -0.105 - 0.08 * this.rise - 0.045 * this.plunge;
        const goal = new THREE.Vector3(side * (0.082 + 0.036 * jump), 0.097 + height * jump, -0.026 + travel * jump);
        const ankle = (leading ? 0.22 : 0.43) + 0.13 * this.plunge;
        leg.plant(this.figure, goal, new THREE.Vector3(side * 0.12, 0, 1),
          this.turn.setFromAxisAngle(X, ankle * jump), Math.max(jump, landing * (1 - 0.7 * move)));
      }
    }
  }

  update(dt: number, player: Player, yaw: number, pitch: number, equipped: boolean, stopped: boolean) {
    const half = (player.capsule.c2.y + player.capsule.radius) / 2;
    this.figure.position.y = -half;
    const speed = stopped ? 0 : player.horizontalSpeed;
    const smooth = (from: number, to: number, rate: number) => this.first ? to : damp(from, to, rate, dt);
    const onRamp = this.surf.update(player, dt, stopped);
    const surfing = this.surf.weight;
    this.light.surf.value = this.surf.glow;
    this.light.clock.value = (this.light.clock.value + dt) % (2 * Math.PI);
    // The controller gets to full speed almost instantly. Let the stride gather
    // over ~0.4 s and shorten over two more steps on release, without input lag.
    const target = Math.min(10, speed);
    const delta = target - this.speed;
    this.speed = this.first ? target : this.speed + clamp(delta, -17 * dt, 24 * dt);
    this.lean = smooth(this.lean, clamp(delta * 0.028, -0.10, 0.13), 10);
    this.crouch = smooth(this.crouch, player.crouched ? 1 - surfing : 0, 17);
    this.carry = smooth(this.carry, equipped ? 1 : 0, 16);
    const airborne = player.state === 'air' && !stopped && !onRamp;
    if (airborne) {
      const vy = player.velocity.y;
      // Crossfade through the apex. A drop from a ledge can start in descent.
      const response = this.airTime === 0 && this.jump < 0.03 ? 1 : 1 - Math.exp(-16 * dt);
      this.rise += (smoothstep(vy, -0.6, 4) - this.rise) * response;
      this.plunge += (smoothstep(-vy, 3, 11) - this.plunge) * response;
      this.airTime += dt;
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
    this.slide = smooth(this.slide, player.sliding ? 1 : 0, 14);
    const move = smoothstep(this.speed, 0.04, 2.9) * (1 - surfing) * (1 - 0.8 * this.jump);
    const run = smoothstep(this.speed, 3.35, 9.2);
    // Choose a direction relative to the camera, so portal yaw changes also turn the model immediately.
    const { x, z } = player.velocity;
    let angle = 0;
    if (speed > 0.12) {
      const relative = Math.atan2(-x, -z) - yaw;
      angle = Math.atan2(Math.sin(relative), Math.cos(relative));
      if (Math.abs(angle) > 1.77) this.backwards = true;
      else if (Math.abs(angle) < 1.38) this.backwards = false;
      if (this.backwards) angle -= Math.sign(angle) * Math.PI;
    }
    this.moveYaw = smooth(this.moveYaw, clamp(angle, -1.24, 1.24), 14);
    this.figure.rotation.y = yaw + Math.PI + this.moveYaw * (1 - this.carry) * (1 - surfing);
    this.breath = (this.breath + dt / 3) % 1;
    // Cap cadence at arcade speeds. Retain the takeoff pose instead of pedalling in midair.
    if (player.state === 'ground') {
      const stride = THREE.MathUtils.lerp(1.09, 1.982, run);
      const cycles = Math.min(this.speed / stride, 1.48 + 0.68 * run);
      this.phase = euclideanModulo(this.phase + dt * cycles * (this.backwards ? -1 : 1), 1);
    }
    this.pose(move, run, pitch, player);
    // Physics takes over the skirt bones from the clips (they still steer it through a weak spring).
    this.skirt.update(stopped ? 0 : dt, player.velocity, surfing, this.jump);
    this.first = false;
  }
}
