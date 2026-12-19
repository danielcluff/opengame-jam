// Procedural skeleton animation for the Emberclaw Leviathan.
//
// The glTF model's Idle/Attack clips only bob the claws, which reads badly on a 70 m crab. Instead we drive the
// rig's bones directly in model space (X = crab's left, Y = up, Z = forward; raw model units before the 42× scale)
// from a small pose description computed each frame by EmberclawBoss:
//   - subtle, slow breathing and claw sway in idle,
//   - a crab scuttle gait on all eight legs (upper lift + fore/aft sweep, lower knee counter-bend, body bob/roll)
//     driven by actual movement/turn speed,
//   - per-claw raise / swing-inward / roll / jaw-open channels for the pincer grab, eye-covering claw and
//     claw-smash animations,
//   - body tip-back / lean for the arena smash.
//
// Every bone's rest local transform is cached once at load and each frame its rotation is rebuilt as
//   localDelta * restQuat,  localDelta = parentRestQ⁻¹ · R_model · parentRestQ
// so `R_model` (axis-angle quaternions in model space) stays intuitive regardless of the glTF node frames.

import * as THREE from 'three/webgpu';

export interface EmberClawPose {
  /** + lifts the whole pincer up; − presses it down toward the floor. */
  raise: number;
  /** + swings the pincer across the front toward the centerline; − opens it outward. */
  inward: number;
  /** Twist around the forward axis (mirrored left/right). */
  roll: number;
  /** Jaw opening: 0 = rest, 1 = wide open, negative = squeezed shut. */
  open: number;
  /** Extra palm pitch (+ lifts the pincer tip) and yaw (+ inward). */
  palmPitch: number;
  palmYaw: number;
}

export interface EmberPose {
  time: number;
  /** 0..1 scuttle gait weight. */
  gait: number;
  gaitPhase: number;
  /** 0..1 idle breathing / sway overlay weight. */
  breathing: number;
  /** 0..1 smash brace: front legs lift, rear legs plant. */
  brace: number;
  /** Root (whole crab) model-space channels. rootPitch + tips back / looks up; rootLift + is up; rootPush + is forward. */
  rootPitch: number;
  rootRoll: number;
  rootYaw: number;
  rootLift: number;
  rootPush: number;
  /** Body_1 extra channels (pitch + tips back). */
  bodyPitch: number;
  bodyYaw: number;
  bodyRoll: number;
  claws: { L: EmberClawPose; R: EmberClawPose };
}

export const emptyClawPose = (): EmberClawPose => ({ raise: 0, inward: 0, roll: 0, open: 0, palmPitch: 0, palmYaw: 0 });

export function makePose(): EmberPose {
  return {
    time: 0, gait: 0, gaitPhase: 0, breathing: 1, brace: 0,
    rootPitch: 0, rootRoll: 0, rootYaw: 0, rootLift: 0, rootPush: 0,
    bodyPitch: 0, bodyYaw: 0, bodyRoll: 0,
    claws: { L: emptyClawPose(), R: emptyClawPose() },
  };
}

/** Copy a pose's action channels (everything except the rig's own gait/idle overlays stay as given). */
export function resetPose(pose: EmberPose) {
  pose.gait = 0;
  pose.gaitPhase = 0;
  pose.breathing = 1;
  pose.brace = 0;
  pose.rootPitch = pose.rootRoll = pose.rootYaw = pose.rootLift = pose.rootPush = 0;
  pose.bodyPitch = pose.bodyYaw = pose.bodyRoll = 0;
  for (const c of [pose.claws.L, pose.claws.R]) {
    c.raise = c.inward = c.roll = c.open = c.palmPitch = c.palmYaw = 0;
  }
}

interface BoneRest {
  bone: THREE.Bone;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  /** Parent's rest orientation in model space. */
  parentQ: THREE.Quaternion;
}

interface LegRig {
  side: 'L' | 'R';
  index: number;
  front: boolean;
  upper: BoneRest;
  lower: BoneRest;
  liftAxis: THREE.Vector3;
}

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const JAW_OPEN_ANGLE = 0.42;
const UPPER_LEG_LIFT = 0.28;
const UPPER_LEG_SWING = 0.16;

export class EmberRig {
  private readonly rest = new Map<string, BoneRest>();
  private readonly legs: LegRig[] = [];
  private readonly root: BoneRest;
  private readonly body: BoneRest;
  private readonly modelQ = new THREE.Quaternion();
  // Scratch
  private readonly q0 = new THREE.Quaternion();
  private readonly q1 = new THREE.Quaternion();
  private readonly qr = new THREE.Quaternion();
  private readonly v0 = new THREE.Vector3();
  private readonly v1 = new THREE.Vector3();

  constructor(private readonly model: THREE.Group) {
    model.updateMatrixWorld(true);
    model.getWorldQuaternion(this.modelQ);
    const add = (name: string): BoneRest | null => {
      const bone = model.getObjectByName(name) as THREE.Bone | undefined;
      if (!bone) return null;
      const parentWorldQ = new THREE.Quaternion();
      if (bone.parent) bone.parent.getWorldQuaternion(parentWorldQ);
      else parentWorldQ.identity();
      const parentQ = this.modelQ.clone().invert().multiply(parentWorldQ).normalize();
      const rest: BoneRest = { bone, pos: bone.position.clone(), quat: bone.quaternion.clone(), parentQ };
      this.rest.set(name, rest);
      return rest;
    };
    this.root = add('Root') ?? this.fallback('Root');
    this.body = add('Body_1') ?? this.fallback('Body_1');
    for (const side of ['L', 'R'] as const) {
      for (const n of ['ClawArm', 'ClawPalm', 'ClawUpper', 'ClawLower']) add(n + side);
    }
    for (const side of ['L', 'R'] as const) {
      for (let i = 1; i <= 4; i++) {
        const upper = add(`Leg${i}Upper${side}`);
        const lower = add(`Leg${i}Lower${side}`);
        if (!upper || !lower) continue;
        // Outward direction from the body center to the leg, in model-space XZ.
        const up = model.worldToLocal(upper.bone.getWorldPosition(this.v0)).clone();
        const lo = model.worldToLocal(lower.bone.getWorldPosition(this.v1)).clone();
        const mid = up.add(lo).multiplyScalar(0.5);
        const out = new THREE.Vector3(mid.x, 0, mid.z);
        if (out.lengthSq() < 1e-6) out.set(side === 'L' ? 1 : -1, 0, 0);
        out.normalize();
        const liftAxis = new THREE.Vector3().crossVectors(out, Y).normalize();
        this.legs.push({ side, index: i, front: i <= 2, upper, lower, liftAxis });
      }
    }
  }

  private fallback(name: string): BoneRest {
    const bone = this.model.getObjectByName(name) as THREE.Bone | undefined;
    const rest: BoneRest = {
      bone: bone ?? new THREE.Bone(),
      pos: bone ? bone.position.clone() : new THREE.Vector3(),
      quat: bone ? bone.quaternion.clone() : new THREE.Quaternion(),
      parentQ: new THREE.Quaternion(),
    };
    return rest;
  }

  private get(name: string) {
    return this.rest.get(name);
  }

  /** Set a bone's rotation from a model-space delta quaternion, and optional root translation offset (model local). */
  private applyRot(r: BoneRest, delta: THREE.Quaternion) {
    // localDelta = parentQ⁻¹ · delta · parentQ (qr is separate from delta so callers may pass q0/q1)
    this.qr.copy(r.parentQ).invert().multiply(delta).multiply(r.parentQ);
    r.bone.quaternion.copy(this.qr).multiply(r.quat);
  }

  private rotXYZ(out: THREE.Quaternion, rx: number, ry: number, rz: number) {
    out.setFromAxisAngle(X, rx);
    if (ry) out.premultiply(this.q1.setFromAxisAngle(Y, ry));
    if (rz) out.premultiply(this.q1.setFromAxisAngle(Z, rz));
    return out;
  }

  /** Apply a computed pose to the skeleton. Call once per rendered frame. */
  apply(pose: EmberPose) {
    const t = pose.time;
    const gait = pose.gait;
    const breath = pose.breathing;

    // --- Root: body tilt / lift / push plus slow idle breathing and gait bob ---
    let rootPitch = pose.rootPitch + breath * 0.0035 * Math.sin(t * 0.42 + 0.5);
    let rootRoll = pose.rootRoll + breath * 0.006 * Math.sin(t * 0.33);
    let rootYaw = pose.rootYaw;
    let rootLift = pose.rootLift + breath * (0.005 * Math.sin(t * 0.5) + 0.0015 * Math.sin(t * 0.23));
    if (gait > 0) {
      rootLift += gait * 0.011 * Math.sin(pose.gaitPhase * 2);
      rootRoll += gait * 0.018 * Math.sin(pose.gaitPhase);
      rootYaw += gait * 0.012 * Math.sin(pose.gaitPhase + 0.4);
    }
    this.rotXYZ(this.q0, -rootPitch, rootYaw, rootRoll);
    this.applyRot(this.root, this.q0);
    this.root.bone.position.set(this.root.pos.x, this.root.pos.y + rootLift, this.root.pos.z + pose.rootPush);

    // --- Body_1: extra torso lean ---
    this.rotXYZ(this.q0, -pose.bodyPitch, pose.bodyYaw, pose.bodyRoll);
    this.applyRot(this.body, this.q0);

    // --- Claws ---
    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const c = pose.claws[side];
      const phase = side === 'L' ? 0 : 1.9;
      const raise = c.raise + breath * 0.022 * Math.sin(t * 0.4 + phase);
      const inward = c.inward + breath * 0.018 * Math.sin(t * 0.27 + phase * 0.7);
      const open = c.open + breath * 0.035 * Math.sin(t * 0.36 + phase + 0.4);
      // Arm: twist (roll) → raise → yaw inward.
      const arm = this.get('ClawArm' + side);
      if (arm) {
        this.q0.setFromAxisAngle(X, -raise);
        this.q1.setFromAxisAngle(Y, -sx * inward);
        this.q0.premultiply(this.q1);
        if (c.roll) this.q0.premultiply(this.q1.setFromAxisAngle(Z, sx * c.roll));
        this.applyRot(arm, this.q0);
      }
      // Palm: extra pitch/yaw.
      const palm = this.get('ClawPalm' + side);
      if (palm) {
        this.q0.setFromAxisAngle(X, -c.palmPitch);
        if (c.palmYaw) this.q0.premultiply(this.q1.setFromAxisAngle(Y, -sx * c.palmYaw));
        this.applyRot(palm, this.q0);
      }
      // Pincer jaws: upper lifts, lower drops as `open` grows; negative squeezes.
      const upper = this.get('ClawUpper' + side);
      if (upper) {
        this.q0.setFromAxisAngle(X, -open * JAW_OPEN_ANGLE);
        this.applyRot(upper, this.q0);
      }
      const lower = this.get('ClawLower' + side);
      if (lower) {
        this.q0.setFromAxisAngle(X, open * JAW_OPEN_ANGLE);
        this.applyRot(lower, this.q0);
      }
    }

    // --- Legs: scuttle gait + brace + idle micro-sway ---
    for (const leg of this.legs) {
      const parity = (leg.index % 2 === 0 ? Math.PI : 0) + (leg.side === 'R' ? Math.PI : 0);
      const ph = pose.gaitPhase + parity;
      let lift = 0;
      let swing = 0;
      if (gait > 0) {
        lift += gait * UPPER_LEG_LIFT * Math.max(0, Math.sin(ph));
        swing += gait * UPPER_LEG_SWING * Math.cos(ph);
      }
      if (pose.brace) {
        lift += pose.brace * (leg.front ? 0.3 : -0.1);
        swing += pose.brace * (leg.front ? -0.06 : 0.05);
      }
      if (breath) {
        const bp = t * 0.31 + leg.index * 0.8 + (leg.side === 'R' ? 1.7 : 0);
        lift += breath * 0.01 * Math.sin(bp);
        swing += breath * 0.006 * Math.sin(bp * 0.8 + 1.1);
      }
      // Upper: lift around the leg's lift axis, then fore-aft sweep around Y.
      this.q0.setFromAxisAngle(leg.liftAxis, lift);
      this.q1.setFromAxisAngle(Y, swing);
      this.q0.premultiply(this.q1);
      this.applyRot(leg.upper, this.q0);
      // Lower: knee counter-bend (keeps the foot roughly under the lifted leg).
      this.q0.setFromAxisAngle(leg.liftAxis, -lift * 1.15);
      this.q1.setFromAxisAngle(Y, -swing * 0.35);
      this.q0.premultiply(this.q1);
      this.applyRot(leg.lower, this.q0);
    }
  }
}
