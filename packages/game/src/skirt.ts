import * as THREE from 'three/webgpu';
import { createHem } from './skirt-hem';

// Skirt cloth: ten animated panels, each with a flexible lower hem joint.
// Each panel's tip is a Verlet particle in the figure's frame: gravity, a share of the body's own
// acceleration and turns (inertia), a weak spring toward the animated pose (so the clips still
// steer it, but physics leads), wind from the player's speed (strongest while surfing), a ring
// constraint between neighbours, and collisions with the thighs and pelvis. The result is
// written back as bone rotations after the clips and pose corrections.
// Live: tuning_set { skirt: {...} }, __sandbox.skirtTuning.

export const skirtTuning = {
  /** 0 = clips only, 1 = full physics. */
  enabled: 1,
  /** rad/s: pull toward the animated pose. Low, so physics takes priority. */
  stiffness: 12,
  /** 1/s velocity loss. */
  damping: 17,
  /** × world gravity, on top of the hang the clips already have (0: at rest it keeps the authored drape;
   * falling still lifts it through inertia). */
  gravity: 0,
  /** Share of the body's acceleration the cloth feels (jumps, landings, speed changes). */
  inertia: 0.14,
  /** Share of body turns that lag. */
  turnInertia: 0.13,
  /** Degrees a bone may swing away from its animated direction. */
  maxAngle: 23,
  /** Hem spacing between neighbours may stretch/squash to these multiples of the animated spacing. */
  ringStretch: 1.15,
  ringSquash: 0.85,
  /** m: thigh collision radius. */
  legRadius: 0.085,
  /** m: pelvis collision radius (pivots sit ~0.13 m out). */
  hipRadius: 0.1,
  /** Overall wind amount. */
  wind: 1,
  /** Horizontal m/s where the wind starts / is full. */
  windMin: 5,
  windMax: 28,
  /** Share of the wind off a surf ramp (running, jumping). */
  windGround: 0.35,
  /** m/s of air felt at full wind. */
  windSpeed: 6,
  /** 1/s: how strongly the cloth is dragged to the air's speed. */
  windDrag: 3,
  /** Share of the wind turned into lift under the hem. */
  windLift: 0.45,
  /** m/s² of gusting flutter at full wind. */
  flutter: 18,
  /** rad/s of the flutter. */
  flutterRate: 17,
};

const STEP = 1 / 120;
const MAX_STEPS = 6;
const { clamp, smoothstep } = THREE.MathUtils;

interface Strand {
  bone: THREE.Bone;
  hem: THREE.Bone;
  /** Bone-local direction and length from the joint to the hem. */
  axis: THREE.Vector3;
  length: number;
  pivot: THREE.Vector3;
  target: THREE.Vector3;
  pos: THREE.Vector3;
  prev: THREE.Vector3;
  lastTarget: THREE.Vector3;
}

/** Extend only the dress skin. The body shares the imported skeleton and must
 * retain its original indices, inverse binds and animation tracks. */
function bindHem(mesh: THREE.SkinnedMesh, strands: Strand[], hips: THREE.Object3D, waist: THREE.Bone) {
  const bones = mesh.skeleton.bones.slice();
  const inverses = mesh.skeleton.boneInverses.slice();
  const hemIndex = new Map<number, number>();
  // Give the cloth its own pelvis transform. Keep the fitted top on the
  // original spine and leave the leg skeleton and its animation untouched.
  waist.name = 'DressWaist';
  hips.parent!.add(waist);
  const hipIndex = bones.findIndex(b => b === hips);
  if (hipIndex < 0) throw new Error('Missing hips in dress skin');
  waist.position.copy(hips.position);
  waist.quaternion.copy(hips.quaternion);
  waist.scale.copy(hips.scale);
  bones[hipIndex] = waist;
  for (const { bone, hem, length, axis } of strands) {
    waist.add(bone);
    const parent = bones.indexOf(bone);
    hem.name = bone.name + 'Hem';
    hem.position.copy(axis).multiplyScalar(length * 0.49);
    bone.add(hem);
    hemIndex.set(parent, bones.length);
    bones.push(hem);
    inverses.push(new THREE.Matrix4().makeTranslation(hem.position).invert().multiply(inverses[parent]));
  }
  const g = mesh.geometry;
  const p = g.getAttribute('position');
  const joints = g.getAttribute('skinIndex').clone(), weights = g.getAttribute('skinWeight').clone();
  for (let i = 0; i < p.count; i++) {
    // Below 89 cm the skirt is bound to two adjacent panels. Use the two
    // remaining influences for their hem joints, preserving the UV seam.
    const blend = 1 - smoothstep(p.getY(i), 0.815, 0.89);
    if (!blend || weights.getZ(i) || weights.getW(i)) continue;
    for (let k = 0; k < 2; k++) {
      const child = hemIndex.get(joints.getComponent(i, k));
      if (child === undefined) continue;
      const weight = weights.getComponent(i, k);
      joints.setComponent(i, k + 2, child);
      weights.setComponent(i, k + 2, weight * blend);
      weights.setComponent(i, k, weight * (1 - blend));
    }
  }
  g.setAttribute('skinIndex', joints);
  g.setAttribute('skinWeight', weights);
  mesh.bind(new THREE.Skeleton(bones, inverses), mesh.bindMatrix);
}

export interface SkirtLeg { thigh: THREE.Object3D; shin: THREE.Object3D }

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), q3 = new THREE.Quaternion();
const m1 = new THREE.Matrix4();

/** Find each skirt bone's hem from the vertices it carries (bind pose, bone-local). */
function measure(mesh: THREE.SkinnedMesh, bone: THREE.Bone) {
  const index = mesh.skeleton.bones.indexOf(bone);
  if (index < 0) throw new Error('Skirt bone not in the dress skin: ' + bone.name);
  const g = mesh.geometry;
  const p = g.getAttribute('position'), j = g.getAttribute('skinIndex'), w = g.getAttribute('skinWeight');
  const toBone = m1.multiplyMatrices(mesh.skeleton.boneInverses[index], mesh.bindMatrix);
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < p.count; i++) {
    let weight = 0;
    for (let k = 0; k < 4; k++) if (j.getComponent(i, k) === index) weight += w.getComponent(i, k);
    if (weight > 0.5) points.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(toBone));
  }
  if (!points.length) throw new Error('Skirt bone carries no vertices: ' + bone.name);
  const far = Math.max(...points.map(v => v.length()));
  const axis = new THREE.Vector3();
  for (const v of points) if (v.length() > far * 0.75) axis.add(v);
  axis.normalize();
  const length = Math.max(...points.map(v => v.dot(axis)));
  return { axis, length };
}

/** Push p out of the capsule a–b. Returns the push applied. */
function pushOut(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, r: number, out: THREE.Vector3) {
  const ab = v3.subVectors(b, a);
  const t = clamp(out.subVectors(p, a).dot(ab) / Math.max(1e-6, ab.lengthSq()), 0, 1);
  out.copy(a).addScaledVector(ab, t);
  out.subVectors(p, out);
  const d = out.length();
  if (d >= r || d < 1e-6) return out.set(0, 0, 0);
  return out.multiplyScalar((r - d) / d);
}

export class SkirtSim {
  private readonly waist = new THREE.Bone();
  private lag = 0;
  private readonly softHem: ReturnType<typeof createHem>;
  private readonly strands: Strand[];
  get bones() { return this.strands.flatMap(s => [s.bone, s.hem]); }
  /** GPU hem spring displacement (TSL), for hulls that must follow the skirt's material vertex correction. */
  get hemDisplace() { return this.softHem?.displace; }
  private readonly figureQ = new THREE.Quaternion();
  private readonly figureInv = new THREE.Matrix4();
  private readonly gravity = new THREE.Vector3();
  private readonly inertial = new THREE.Vector3();
  private readonly air = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly lastVel = new THREE.Vector3();
  private readonly lastRoot = new THREE.Vector3();
  private readonly accel = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly capsules: [THREE.Vector3, THREE.Vector3, number][] = [];
  private lastYaw = 0;
  private time = 0;
  private carry = 0;
  private fresh = true;
  /** Wind amount 0..1 last frame (for inspection). */
  windAmount = 0;

  constructor(private readonly figure: THREE.Object3D, mesh: THREE.SkinnedMesh, private readonly hips: THREE.Object3D,
    private readonly legs: SkirtLeg[], renderer?: THREE.WebGPURenderer) {
    const bones = mesh.skeleton.bones.filter(b => /^Skirt\d+$/.test(b.name)).sort((a, b) => a.name.localeCompare(b.name));
    if (bones.length < 3) throw new Error('Missing skirt bones');
    this.strands = bones.map(bone => ({
      bone, hem: new THREE.Bone(), ...measure(mesh, bone), lastTarget: new THREE.Vector3(),
      pivot: new THREE.Vector3(), target: new THREE.Vector3(), pos: new THREE.Vector3(), prev: new THREE.Vector3(),
    }));
    bindHem(mesh, this.strands, hips, this.waist);
    this.softHem = createHem(renderer, mesh);
    for (let i = 0; i < legs.length + 1; i++) this.capsules.push([new THREE.Vector3(), new THREE.Vector3(), 0]);
  }

  /** Snap to the animated pose next frame (spawn, respawn, travel). */
  reset() { this.fresh = true; }

  state() {
    return {
      wind: this.windAmount,
      gpuHem: !!this.softHem,
      strands: this.strands.map(s => ({
        bone: s.bone.name, length: +s.length.toFixed(3),
        swing: +(THREE.MathUtils.radToDeg(v1.subVectors(s.pos, s.pivot).angleTo(v2.subVectors(s.target, s.pivot)))).toFixed(1),
      })),
    };
  }

  private local(o: THREE.Object3D, at: THREE.Vector3, out: THREE.Vector3) {
    return out.copy(at).applyMatrix4(o.matrixWorld).applyMatrix4(this.figureInv);
  }

  private legClearance = 0;
  private crouch = 0;

  /** Call after the clips and pose corrections, every frame. velocity: the player's world velocity. */
  update(dt: number, vel: { x: number; y: number; z: number }, surfing: number, airborne = 0, crouch = 0, strideYaw = 0, waistPitch = 0) {
    this.lag = THREE.MathUtils.damp(this.lag, strideYaw * 0.12, 10, dt);
    this.waist.position.copy(this.hips.position);
    this.waist.scale.copy(this.hips.scale);
    this.waist.quaternion.setFromAxisAngle(v1.set(0, 1, 0), this.lag - strideYaw);
    if (waistPitch) this.waist.quaternion.multiply(q1.setFromAxisAngle(v1.set(1, 0, 0), waistPitch));
    this.waist.quaternion.multiply(this.hips.quaternion);
    const velocity = this.vel.set(vel.x, vel.y, vel.z);
    this.legClearance = smoothstep(surfing + airborne + crouch, 0, 0.8);
    this.crouch = crouch;
    const t = skirtTuning;
    if (t.enabled <= 0) {
      this.softHem?.(0, this.inertial, this.air, 0);
      this.reset();
      return;
    }
    this.figure.updateWorldMatrix(true, true);
    this.figureInv.copy(this.figure.matrixWorld).invert();
    this.figure.getWorldQuaternion(this.figureQ);
    const zero = v1.set(0, 0, 0);
    this.center.set(0, 0, 0);
    for (const s of this.strands) {
      this.local(s.bone, zero, s.pivot);
      this.local(s.bone, v2.copy(s.axis).multiplyScalar(s.length), s.target);
      // Transport the spring with its attachment. A fast turn or a crouch
      // shouldn't pull the tips through the body to reach the new pose.
      if (!this.fresh) {
        const follow = v3.subVectors(s.target, s.lastTarget).multiplyScalar(0.88 + 0.12 * crouch);
        s.pos.add(follow);
        s.prev.add(follow);
      }
      s.lastTarget.copy(s.target);
      this.center.add(s.pivot);
    }
    this.center.divideScalar(this.strands.length);
    this.local(this.hips, zero, this.capsules[0][0]);
    // The pelvis: from the hip joint down toward the hem's middle.
    const hem = v2.set(0, 0, 0);
    for (const s of this.strands) hem.add(s.target);
    hem.divideScalar(this.strands.length);
    this.capsules[0][1].lerpVectors(this.capsules[0][0], hem, 0.7);
    this.capsules[0][2] = t.hipRadius;
    this.legs.forEach((leg, i) => {
      this.local(leg.thigh, zero, this.capsules[i + 1][0]);
      this.local(leg.shin, zero, this.capsules[i + 1][1]);
      this.capsules[i + 1][2] = t.legRadius;
    });

    const root = this.figure.getWorldPosition(v3);
    const yaw = Math.atan2(2 * (this.figureQ.w * this.figureQ.y + this.figureQ.x * this.figureQ.z),
      1 - 2 * (this.figureQ.y ** 2 + this.figureQ.z ** 2));
    if (this.fresh) {
      for (const s of this.strands) { s.pos.copy(s.target); s.prev.copy(s.target); }
      this.lastVel.copy(velocity);
      this.lastRoot.copy(root);
      this.lastYaw = yaw;
      this.accel.set(0, 0, 0);
      this.fresh = false;
    }
    if (dt <= 0) { this.apply(); return; }

    // A jump in position the velocity doesn't explain is a teleport or portal: no inertia from it.
    const expected = v2.copy(this.lastVel).multiplyScalar(dt);
    const jumped = v1.subVectors(root, this.lastRoot).sub(expected).length() > 1.5;
    this.lastRoot.copy(root);
    let turn = Math.atan2(Math.sin(yaw - this.lastYaw), Math.cos(yaw - this.lastYaw));
    this.lastYaw = yaw;
    if (jumped || Math.abs(turn) > 0.8) {
      turn = 0;
      this.lastVel.copy(velocity);
      this.accel.set(0, 0, 0);
      for (const s of this.strands) { s.pos.copy(s.target); s.prev.copy(s.target); }
    }
    const a = v1.subVectors(velocity, this.lastVel).divideScalar(dt);
    this.lastVel.copy(velocity);
    if (a.length() > 80) a.setLength(80);
    this.accel.lerp(a, 1 - Math.exp(-25 * dt));

    // Forces in the figure's frame (rotation only).
    const toLocal = q1.copy(this.figureQ).invert();
    this.gravity.set(0, -9.81 * t.gravity, 0).applyQuaternion(toLocal);
    this.inertial.copy(this.accel).multiplyScalar(-t.inertia).applyQuaternion(toLocal);
    const speed = Math.hypot(velocity.x, velocity.z);
    this.windAmount = t.wind * smoothstep(speed, t.windMin, t.windMax) * THREE.MathUtils.lerp(t.windGround, 1, surfing);
    this.air.copy(velocity).negate().applyQuaternion(toLocal);
    if (this.air.lengthSq() > 1e-6) this.air.setLength(t.windSpeed * this.windAmount);
    this.air.y += t.windLift * t.windSpeed * this.windAmount;
    this.softHem?.(dt, this.inertial, this.air, clamp(t.enabled, 0, 1) * (1 - crouch));

    // Lag part of the body's turn: the cloth stays a little where it was in the world.
    if (turn !== 0 && t.turnInertia > 0) {
      q2.setFromAxisAngle(v2.set(0, 1, 0), -turn * t.turnInertia);
      for (const s of this.strands) {
        s.pos.sub(this.center).applyQuaternion(q2).add(this.center);
        s.prev.sub(this.center).applyQuaternion(q2).add(this.center);
      }
    }

    this.carry = Math.min(this.carry + dt, STEP * MAX_STEPS);
    while (this.carry >= STEP) {
      this.carry -= STEP;
      this.time += STEP;
      this.step(STEP);
    }
    this.apply();
  }

  private step(h: number) {
    const t = skirtTuning;
    const k = t.stiffness * t.stiffness;
    const n = this.strands.length;
    const flutter = t.flutter * this.windAmount;
    for (let i = 0; i < n; i++) {
      const s = this.strands[i];
      const vel = v1.subVectors(s.pos, s.prev).divideScalar(h);
      const acc = v2.copy(this.gravity).add(this.inertial)
        .addScaledVector(v3.subVectors(s.target, s.pos), k)
        .addScaledVector(vel, -t.damping);
      if (this.windAmount > 0) {
        acc.addScaledVector(v3.subVectors(this.air, vel), t.windDrag);
        // Gusts: outward and upward, out of phase around the ring.
        const g = Math.sin(this.time * t.flutterRate + i * 2.4) + 0.6 * Math.sin(this.time * t.flutterRate * 2.3 + i * 1.3);
        v3.subVectors(s.pos, this.center).setY(0).normalize();
        acc.addScaledVector(v3, flutter * g).add(v3.set(0, flutter * 0.5 * g, 0));
      }
      s.prev.copy(s.pos);
      s.pos.addScaledVector(vel, h).addScaledVector(acc, h * h);
    }
    for (let iter = 0; iter < 3; iter++) {
      // Keep the hem a ring.
      for (let i = 0; i < n; i++) {
        const a = this.strands[i], b = this.strands[(i + 1) % n];
        const rest = a.target.distanceTo(b.target);
        const d = v1.subVectors(b.pos, a.pos);
        const len = d.length();
        if (len < 1e-6) continue;
        const want = clamp(len, rest * t.ringSquash, rest * t.ringStretch);
        if (want === len) continue;
        d.multiplyScalar((len - want) / len / 2);
        a.pos.add(d);
        b.pos.sub(d);
      }
      for (const s of this.strands) this.constrain(s);
    }
  }

  private constrain(s: Strand) {
    const t = skirtTuning;
    // Out of the thighs and pelvis, testing the hem and the middle of the panel.
    const push = v2;
    for (const [a, b, r] of this.capsules) {
      pushOut(s.pos, a, b, r, push);
      s.pos.add(push);
      const mid = v1.addVectors(s.pivot, s.pos).multiplyScalar(0.5);
      pushOut(mid, a, b, r, push);
      s.pos.addScaledVector(push, 2);
    }
    // Swing limit around the animated direction, then the panel's length.
    const want = v1.subVectors(s.target, s.pivot).normalize();
    const dir = v2.subVectors(s.pos, s.pivot);
    if (dir.lengthSq() < 1e-8) dir.copy(want);
    dir.normalize();
    // In a tuck or sideways stance a thigh can cross a panel in a single tick.
    // Keep panels near that thigh close to the sculpted drape, leaving the back free.
    // The crouch morph already wraps around the raised knees. Its front
    // panels extend far beyond the bind-pose pendulums, magnifying rotations.
    let limit = t.maxAngle * (1 - 0.9 * this.crouch);
    if (this.legClearance > 0) {
      for (let i = 1; i < this.capsules.length; i++) {
        const [hip, knee] = this.capsules[i];
        const near = 1 - smoothstep(s.target.distanceTo(knee), 0.26, 0.52);
        const raised = 1 - smoothstep(hip.y - knee.y, 0.23, 0.41);
        const guard = this.legClearance * near;
        limit = Math.min(limit, THREE.MathUtils.lerp(t.maxAngle, 18 - 11 * raised, guard));
      }
    }
    const max = THREE.MathUtils.degToRad(limit);
    const angle = Math.acos(clamp(dir.dot(want), -1, 1));
    if (angle > max) {
      const axis = v3.crossVectors(want, dir);
      if (axis.lengthSq() < 1e-8) axis.set(1, 0, 0);
      dir.copy(want).applyQuaternion(q3.setFromAxisAngle(axis.normalize(), max));
    }
    s.pos.copy(s.pivot).addScaledVector(dir, s.length);
  }

  /** Turn each bone from its animated direction to the simulated one (figure frame → world → parent). */
  private apply() {
    const w = clamp(skirtTuning.enabled, 0, 1);
    for (const s of this.strands) {
      const from = v1.subVectors(s.target, s.pivot).normalize();
      const to = v2.subVectors(s.pos, s.pivot).normalize();
      q1.setFromUnitVectors(from, to);
      if (w < 1) q1.slerp(q3.identity(), 1 - w);
      // World delta D = F q F⁻¹. New local = P⁻¹ D P L (P = parent world, L = animated local).
      const parent = s.bone.parent!.getWorldQuaternion(q2);
      const delta = q3.copy(this.figureQ).multiply(q1).multiply(q1.copy(this.figureQ).invert());
      delta.multiply(parent).premultiply(parent.invert());
      // Share the swing along the panel. The upper portion stays close to
      // the waist and the lower portion bends further with the moving hem.
      const upper = q1.identity().slerp(delta, 0.38);
      s.hem.quaternion.copy(s.bone.quaternion).invert().multiply(delta).multiply(s.bone.quaternion);
      s.bone.quaternion.premultiply(upper);
    }
  }
}
