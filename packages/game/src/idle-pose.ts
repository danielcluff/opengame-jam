// Procedural "bored / playful" idle routine that plays on top of the neutral Idle clip after a stretch of no
// player input. It is authored the same way as the death and wake poses (figure-space rotations layered over the
// sampled Idle clip), with leg IK so the feet stay planted while she rises on her toes, dips her knees and sways.
//
// Routine timeline (idle clock, seconds):
//   0.0 .. 5.2   sky stretch: small anticipation dip, arms sweep out and up overhead, heels lift, back arches
//                and chin tilts up; a little extra push and a gentle side reach, then she lowers back down.
//   5.2 .. 6.6   settle (the plain Idle clip breathes on its own).
//   6.6 .. 17.4  playful childlike rocking: both arms swing back and forth together (never alternating) while
//                her body rocks back and forth with them (hips, torso, a little knee dip) and she looks around
//                left and right.
// After the routine ends she returns to the normal Idle clip, and another 20 s of no input starts it again.
//
// Axes in figure space: +X = character's left, +Y = up, +Z = forward. Positive X on the spine bends forward;
// negative arches back. On an upper arm, -X swings it forward, +Z lifts the left arm out (mirrored for the
// right: side * angle). Positive Y turns the head toward her left.

import * as THREE from 'three/webgpu';
import { TwoBoneIK } from './two-bone-ik';

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const V = THREE.Vector3;
const Q = THREE.Quaternion;
const { clamp, damp, smoothstep } = THREE.MathUtils;

/** How long the Idle clip plays without any player input before the special routine starts (and again after it ends). */
export const IDLE_DELAY = 20;

export const idleTuning = {
  /** Seconds without any player input before the special idle routine starts; also the wait again after it finishes. */
  after: IDLE_DELAY,
  /** 1/s damping rate of the blend back to normal pose when the player gives input mid-routine. */
  releaseRate: 16,
};

export const IDLE_STRETCH = { start: 0, duration: 5.2 };
export const IDLE_SWING = {
  start: 6.6,
  /** Blend in from neutral / blend back out to neutral on each side of the swinging. */
  edge: 0.8,
  cycles: 7,
  period: 1.32,
};
export const IDLE_SWING_TIME = IDLE_SWING.cycles * IDLE_SWING.period + 2 * IDLE_SWING.edge;
export const IDLE_ROUTINE_DURATION = IDLE_SWING.start + IDLE_SWING_TIME;

export type IdleBeat = 'waiting' | 'rest' | 'stretch' | 'swing';

export interface IdleState {
  /** Routine is running (including its short blend-out after input). */
  running: boolean;
  /** Input arrived (or the pose stopped being valid): blending back to normal pose. */
  releasing: boolean;
  /** Routine is running and not releasing: the special idle owns the pose (and the held weapon is hidden). */
  active: boolean;
  /** True while the routine is being previewed at a frozen clock (dev). */
  preview: boolean;
  /** Seconds of routine played (frozen while releasing). */
  clock: number;
  /** 0..1 blend weight of the procedural pose. */
  weight: number;
  /** Seconds since the last input while waiting for the routine to start. */
  waiting: number;
  /** Seconds of waiting still to go before the routine starts (0 while running). */
  remaining: number;
  beat: IdleBeat;
  /** 0..1 progress through the whole routine. */
  progress: number;
}

/** The joints the idle pose touches. [0] = left, [1] = right. */
export interface IdleRig {
  figure: THREE.Group;
  hips: THREE.Object3D;
  spine: THREE.Object3D;
  chest: THREE.Object3D;
  upperChest: THREE.Object3D;
  neck: THREE.Object3D;
  head: THREE.Object3D;
  shoulders: THREE.Object3D[];
  upperArms: THREE.Object3D[];
  elbows: THREE.Object3D[];
  thighs: THREE.Object3D[];
  shins: THREE.Object3D[];
  feet: THREE.Object3D[];
}

interface PoseParams {
  // Torso (rad, figure axes, positive X bends forward).
  spineX: number;
  spineY: number;
  spineZ: number;
  chestX: number;
  chestY: number;
  chestZ: number;
  upperX: number;
  upperY: number;
  upperZ: number;
  hipsX: number;
  hipsY: number;
  hipsZ: number;
  // Head.
  neckX: number;
  neckY: number;
  neckZ: number;
  headX: number;
  headY: number;
  headZ: number;
  // Arms: per side arrays [left, right]. Arm angles are encoded by the arm() helper (chest frame).
  armX: [number, number];
  armY: [number, number];
  armZ: [number, number];
  elbow: [number, number];
  /** Shoulder shrug rotation about figure Z (positive raises the left shoulder, negative the right). */
  shoulderZ: [number, number];
  // Body offset (figure space, m) and heel raise (rad; both feet pivot on their toes, ankles stay planted).
  dx: number;
  dy: number;
  dz: number;
  toeAngle: number;
}

const HEEL_Y = 0.097; // ankle height above the sole in the Idle stance (m)
const TOE_Z = 0.13; // toe distance ahead of the ankle in the Idle stance (m)

/** Vertical / forward travel of the ankle when a flat foot pivots up onto its toe by `a` radians. */
const tiptoeRise = (a: number) => HEEL_Y * (Math.cos(a) - 1) + TOE_Z * Math.sin(a);
const tiptoeForward = (a: number) => HEEL_Y * Math.sin(a) + TOE_Z * (1 - Math.cos(a));

function blank(): PoseParams {
  return {
    spineX: 0, spineY: 0, spineZ: 0, chestX: 0, chestY: 0, chestZ: 0, upperX: 0, upperY: 0, upperZ: 0,
    hipsX: 0, hipsY: 0, hipsZ: 0, neckX: 0, neckY: 0, neckZ: 0, headX: 0, headY: 0, headZ: 0,
    armX: [0, 0], armY: [0, 0], armZ: [0, 0], elbow: [0, 0], shoulderZ: [0, 0],
    dx: 0, dy: 0, dz: 0, toeAngle: 0,
  };
}

/** Sky stretch, local stretch seconds. Returns zero before and after the stretch. */
function stretchPose(t: number): PoseParams {
  if (t <= 0 || t >= IDLE_STRETCH.duration) return blank();
  // Anticipation dip: a small knee bend and shoulder roll before the arms go up.
  const dip = smoothstep(t, 0, 0.36) * (1 - smoothstep(t, 0.36, 0.95));
  // Arms sweep up and come back down, body arches with the rise and settles a touch later.
  const up = smoothstep(t, 0.45, 1.75);
  const down = 1 - smoothstep(t, 3.35, 4.75);
  const reach = up * down;
  const arch = smoothstep(t, 0.65, 1.95) * (1 - smoothstep(t, 3.25, 4.55));
  // Heels lift after the arms are on their way, then come down just before the arms finish dropping.
  const tip = smoothstep(t, 0.75, 1.95) * (1 - smoothstep(t, 3.45, 4.45));
  // Extra "one more push" near the top, and a gentle side reach while she holds the stretch.
  const pulse = smoothstep(t, 1.95, 2.35) * (1 - smoothstep(t, 2.7, 3.2));
  const hold = smoothstep(t, 1.7, 2.15) * (1 - smoothstep(t, 3.0, 3.45));
  const sway = Math.sin((t - 1.75) * 2.0) * hold;

  const toeAngle = 0.37 * tip + 0.05 * pulse;
  const p = blank();
  p.dx = 0.018 * sway;
  p.dz = 0.035 * arch;
  p.dy = tiptoeRise(toeAngle) - 0.035 * dip;
  p.toeAngle = toeAngle;

  // Torso opens into a soft arch; the sides sway toward the arm that is stretching higher.
  p.spineX = 0.10 * dip - 0.16 * arch - 0.03 * pulse;
  p.spineY = 0.035 * sway;
  p.spineZ = -0.045 * sway;
  p.chestX = 0.06 * dip - 0.15 * arch - 0.02 * pulse;
  p.chestZ = -0.028 * sway;
  p.upperX = -0.09 * arch - 0.02 * pulse;
  p.hipsX = 0.018 * arch; // pelvis tucks under the arch a little
  p.hipsZ = 0.025 * sway;

  // Chin lifts toward the sky, with a small side tilt as she looks up.
  p.neckX = 0.06 * dip - 0.11 * arch - 0.03 * pulse;
  p.headX = 0.05 * dip - 0.16 * arch - 0.04 * pulse;
  p.neckY = 0.10 * sway;
  p.headY = 0.16 * sway;
  p.neckZ = -0.02 * sway;
  p.headZ = -0.06 * sway;

  // Arms: out along a wide arc, straight overhead at the top, then back down along the same arc.
  const arc = Math.sin(Math.PI * reach);
  const armX = 0.10 * dip - 2.84 * reach - 0.08 * pulse * reach;
  const armZ = reach * (0.32 + 0.75 * arc) - 0.04 * pulse * reach;
  const bend = 0.20 * dip + 0.10 * reach + 0.55 * arc + 0.04 * pulse * reach;
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1;
    p.armX[i] = armX - 0.06 * sway * side;
    p.armZ[i] = side * (armZ + 0.05 * sway * side);
    p.elbow[i] = bend;
    p.shoulderZ[i] = side * (0.18 * reach + 0.06 * pulse);
  }
  return p;
}

/** Playful arm swings while looking around, local swing seconds. Returns zero outside the swing. */
function swingPose(t: number): PoseParams {
  const s = t - IDLE_SWING.start;
  const active = IDLE_SWING.cycles * IDLE_SWING.period;
  const total = active + 2 * IDLE_SWING.edge;
  if (s <= 0 || s >= total) return blank();
  const p = blank();
  // Ease the arms out into the swinging stance, and back down at the end. The arm sine starts and ends at a zero
  // crossing, so the swing itself never pops at the edges.
  const env = smoothstep(s, 0, IDLE_SWING.edge) * (1 - smoothstep(s, active + IDLE_SWING.edge, total));
  const u = clamp(s - IDLE_SWING.edge, 0, active);
  const phase = (2 * Math.PI * u) / IDLE_SWING.period;
  const raw = Math.sin(phase);
  // Signed forward/back swing, the same for both arms: +1 = both arms swung forward, -1 = both swung back.
  const sw = raw * env;
  // Look around: two slow full cycles per swing section (+left, -right, +left, -right, back to center), with a
  // soft hold near each side so she seems to notice something rather than sweeping mechanically.
  const lookWave = Math.sin((4 * Math.PI * u) / active);
  const look = (Math.tanh(2.4 * lookWave) / Math.tanh(2.4)) * env;
  const lookAmt = Math.abs(look);
  const beat = raw * raw * env; // 1 at the front/back extremes, 0 as the arms pass her sides

  // Rocking body, like a little kid swinging both arms together. Arms forward (sw > 0): belly/hips ease forward
  // and the torso leans back to balance. Arms back (sw < 0): hips ease back and the torso leans forward. The knees
  // give a small dip at each end of the rock. The chest rock is subtracted from the arm angles below so the arms
  // still swing the full distance in world space instead of riding the lean.
  const rockHips = -0.055 * sw;
  const rockSpine = -0.10 * sw;
  const rockChest = -0.06 * sw;
  const rockUpper = -0.035 * sw;
  const rockTotal = rockHips + rockSpine + rockChest + rockUpper;
  p.dx = 0;
  p.dy = -0.022 * beat;
  p.dz = 0.020 * sw;
  p.hipsX = rockHips;
  p.spineX = 0.018 * env + 0.010 * beat - 0.025 * lookAmt + rockSpine;
  p.spineY = 0.055 * look;
  p.spineZ = -0.045 * look;
  p.chestX = 0.008 * env + rockChest;
  p.chestY = 0.035 * look;
  p.chestZ = -0.020 * look;
  p.upperX = -0.020 * lookAmt + rockUpper;
  p.upperY = 0.020 * look;

  // Curious head: counter-rolls against the rocking torso so her face stays mostly level, then turns toward the
  // look with a tilt and chin slightly up.
  p.neckX = -0.025 * lookAmt + 0.040 * sw;
  p.neckY = 0.34 * look;
  p.neckZ = -0.02 * look;
  p.headX = 0.015 * env - 0.055 * lookAmt + 0.055 * sw;
  p.headY = 0.54 * look;
  p.headZ = -0.09 * look;

  // Both arms pendulum together in the sagittal plane. Centered a little forward of vertical (the Idle arm hangs
  // slightly behind the shoulder) so the forward swing reaches up into view and the back swing stays low by her
  // hips instead of turning into raised wings. A small outward spread keeps the sleeves clear of the dress.
  const swingWorld = -0.26 * env - 0.72 * sw;
  const armX = swingWorld - rockTotal;
  const fwd = Math.max(0, sw);
  const back = Math.max(0, -sw);
  const spread = env * 0.11 + 0.15 * back;
  p.armX[0] = armX;
  p.armX[1] = armX;
  p.armZ[0] = spread;
  p.armZ[1] = -spread;
  p.elbow[0] = env * 0.14 + 0.16 * fwd;
  p.elbow[1] = env * 0.14 + 0.16 * fwd;
  p.shoulderZ[0] = 0.020 * env + 0.030 * fwd;
  p.shoulderZ[1] = -0.020 * env - 0.030 * fwd;
  return p;
}

/** Pose deltas at routine clock `t` seconds (zero during the rest gap and after the routine). */
function idlePoseAt(t: number): PoseParams {
  if (t > IDLE_STRETCH.start && t < IDLE_STRETCH.duration) return stretchPose(t);
  if (t > IDLE_SWING.start && t < IDLE_ROUTINE_DURATION) return swingPose(t);
  return blank();
}

function idleBeatAt(t: number): IdleBeat {
  if (t > IDLE_STRETCH.start && t < IDLE_STRETCH.duration) return 'stretch';
  if (t > IDLE_SWING.start && t < IDLE_ROUTINE_DURATION) return 'swing';
  return 'rest';
}

/**
 * State machine + pose applier for the special idle. One instance lives on PlayerAvatar. Rendering only does work
 * while the routine runs or its short blend-out decays.
 */
export class IdlePose {
  private mode: 'off' | 'run' = 'off';
  private releasing = false;
  private clock = 0;
  private weight = 0;
  private wait = 0;
  /** Dev preview: a frozen routine clock (null = normal running). */
  private preview: number | null = null;
  private readonly legs: TwoBoneIK[];

  // Scratch
  private readonly swingQ = new Q();
  private readonly counterQ = new Q();
  private readonly targetQ = new Q();
  private readonly q1 = new Q();
  private readonly q2 = new Q();
  private readonly figQ = new Q();
  private readonly footBaseQ = [new Q(), new Q()];
  private readonly footGoalQ = new Q();
  private readonly v = new V();
  private readonly hipsBase = new V();
  private readonly hipTarget = new V();
  private readonly footGoal = [new V(), new V()];
  private readonly kneeHint = new V();

  constructor(private readonly rig: IdleRig) {
    this.legs = [0, 1].map((i) => new TwoBoneIK(rig.thighs[i], rig.shins[i], rig.feet[i]));
  }

  /** Routine is running and not releasing: the special idle owns the pose and the held weapon is hidden. */
  get active() {
    return this.mode === 'run' && !this.releasing;
  }

  /** 0..1 blend weight of the procedural pose. */
  get blend() {
    return this.weight;
  }

  state(): IdleState {
    return {
      running: this.mode === 'run',
      releasing: this.releasing,
      active: this.active,
      preview: this.preview !== null,
      clock: this.clock,
      weight: this.weight,
      waiting: this.mode === 'off' ? Math.min(this.wait, idleTuning.after) : 0,
      remaining: this.mode === 'off' ? Math.max(0, idleTuning.after - this.wait) : 0,
      beat: this.mode === 'off' ? 'waiting' : idleBeatAt(this.clock),
      progress: clamp(this.clock / IDLE_ROUTINE_DURATION, 0, 1),
    };
  }

  /** Any real player input: restart the idle countdown and ease out of the routine if it is playing. */
  noteActivity() {
    this.wait = 0;
    if (this.preview !== null) {
      // Dev preview: input puts the avatar back under normal control at once.
      this.reset();
      return;
    }
    if (this.mode === 'run' && !this.releasing) this.releasing = true;
  }

  /** Start the routine right away (dev preview / tests). */
  start() {
    this.preview = null;
    this.mode = 'run';
    this.releasing = false;
    this.clock = 0;
    this.weight = 1;
    this.wait = 0;
  }

  /** Hold the routine frozen at `t` seconds for screenshots/tuning (null clears the preview). */
  freeze(t: number | null) {
    if (t === null) {
      this.reset();
      return;
    }
    this.mode = 'run';
    this.releasing = false;
    this.preview = clamp(t, 0, IDLE_ROUTINE_DURATION);
    this.clock = this.preview;
    this.weight = 1;
    this.wait = 0;
  }

  /** Put the routine back to rest (respawn, death, cutscene). */
  reset() {
    this.mode = 'off';
    this.releasing = false;
    this.clock = 0;
    this.weight = 0;
    this.wait = 0;
    this.preview = null;
  }

  /** Stop immediately (without blending): the pose is no longer valid (death, cutscene). */
  cancel() {
    this.reset();
  }

  /**
   * Advance the idle state. `eligible` = in normal gameplay, standing still on the ground (no crouch/slide/water).
   * `dt` is frame time (0 while paused, so the countdown and animation hold there).
   */
  tick(dt: number, eligible: boolean) {
    if (this.preview !== null) return;
    if (dt <= 0) return;
    if (this.mode === 'off') {
      if (!eligible) {
        this.wait = 0;
        return;
      }
      this.wait += dt;
      if (this.wait >= idleTuning.after) this.start();
      return;
    }
    if (this.releasing) {
      this.weight = damp(this.weight, 0, idleTuning.releaseRate, dt);
      if (this.weight < 0.002) this.reset();
      return;
    }
    if (!eligible) {
      // Lost the stance without a key press (knocked into the air, a ramp, a teleporter, ...): ease out quickly.
      this.releasing = true;
      return;
    }
    this.weight = 1;
    this.clock += dt;
    if (this.clock >= IDLE_ROUTINE_DURATION) this.reset();
  }

  private turn(bone: THREE.Object3D, axis: THREE.Vector3, angle: number, weight: number) {
    if (Math.abs(angle) < 1e-6) return;
    this.targetQ.copy(this.swingQ.setFromAxisAngle(axis, angle)).multiply(bone.quaternion);
    bone.quaternion.slerp(this.targetQ, weight);
  }

  /** Rotate an upper arm around the shoulder in the chest's frame, keeping the clavicle anchored. */
  private arm(i: number, x: number, y: number, z: number, weight: number) {
    if (Math.abs(x) + Math.abs(y) + Math.abs(z) < 1e-6) return;
    this.swingQ.setFromAxisAngle(X, x).multiply(this.q1.setFromAxisAngle(Y, y)).multiply(this.q2.setFromAxisAngle(Z, z));
    this.counterQ.copy(this.rig.shoulders[i].quaternion).invert().multiply(this.swingQ).multiply(this.rig.shoulders[i].quaternion);
    this.targetQ.copy(this.counterQ).multiply(this.rig.upperArms[i].quaternion);
    this.rig.upperArms[i].quaternion.slerp(this.targetQ, weight);
  }

  private elbow(i: number, bend: number, weight: number) {
    if (Math.abs(bend) < 1e-6) return;
    const side = i === 0 ? 1 : -1;
    this.targetQ.copy(this.rig.elbows[i].quaternion).multiply(this.q1.setFromAxisAngle(Z, side * bend));
    this.rig.elbows[i].quaternion.slerp(this.targetQ, weight);
  }

  /**
   * Blend the idle pose onto whatever the Idle clip (and live-pose code) already loaded on the bones. Call after the
   * base clips have been sampled and before anything that should react on top of the special idle (nothing does:
   * it only runs standing still).
   */
  apply(weight = this.weight) {
    if (weight <= 0.0005) return;
    const pose = idlePoseAt(this.clock);
    const rig = this.rig;
    const figure = rig.figure;

    // Base foot transforms in figure space before the hips move; IK plants the feet again afterwards.
    // getWorldPosition updates the ancestor chain, so figure.matrixWorld is current for the worldToLocal calls.
    for (let i = 0; i < 2; i++) {
      const foot = rig.feet[i];
      this.footGoal[i].copy(figure.worldToLocal(foot.getWorldPosition(this.v)));
      this.footBaseQ[i].copy(foot.getWorldQuaternion(this.q1));
    }
    this.hipsBase.copy(figure.worldToLocal(rig.hips.getWorldPosition(new V())));
    figure.getWorldQuaternion(this.figQ);

    // Hips: move in figure space, then write the result back through the parent's transform.
    this.hipTarget.copy(this.hipsBase).add(this.v.set(pose.dx, pose.dy, pose.dz));
    rig.hips.position.lerp(rig.hips.parent!.worldToLocal(figure.localToWorld(this.hipTarget)), weight);

    // Torso and head.
    this.turn(rig.hips, X, pose.hipsX, weight);
    this.turn(rig.hips, Y, pose.hipsY, weight);
    this.turn(rig.hips, Z, pose.hipsZ, weight);
    this.turn(rig.spine, X, pose.spineX, weight);
    this.turn(rig.spine, Y, pose.spineY, weight);
    this.turn(rig.spine, Z, pose.spineZ, weight);
    this.turn(rig.chest, X, pose.chestX, weight);
    this.turn(rig.chest, Y, pose.chestY, weight);
    this.turn(rig.chest, Z, pose.chestZ, weight);
    this.turn(rig.upperChest, X, pose.upperX, weight);
    this.turn(rig.upperChest, Y, pose.upperY, weight);
    this.turn(rig.upperChest, Z, pose.upperZ, weight);
    this.turn(rig.neck, X, pose.neckX, weight);
    this.turn(rig.neck, Y, pose.neckY, weight);
    this.turn(rig.neck, Z, pose.neckZ, weight);
    this.turn(rig.head, X, pose.headX, weight);
    this.turn(rig.head, Y, pose.headY, weight);
    this.turn(rig.head, Z, pose.headZ, weight);

    // Shoulders first, then the upper arms are expressed relative to the rotated clavicles (as in the other poses).
    for (let i = 0; i < 2; i++) this.turn(rig.shoulders[i], Z, pose.shoulderZ[i], weight);
    for (let i = 0; i < 2; i++) {
      this.arm(i, pose.armX[i], pose.armY[i], pose.armZ[i], weight);
      this.elbow(i, pose.elbow[i], weight);
    }

    // Legs: heels rise around the toes, so the ankles travel up and forward by the tiptoe geometry. The knees bend
    // forward (and stay planted) while the hips dip, shift sideways or bounce.
    const toeA = pose.toeAngle;
    const lift = tiptoeRise(toeA);
    const forward = tiptoeForward(toeA);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? 1 : -1;
      const goal = this.footGoal[i];
      goal.y += lift;
      goal.z += forward;
      // Target world rotation = figure's rotation * foot pitch about figure X * the foot's base world rotation.
      this.q1.copy(this.figQ).multiply(this.swingQ.setFromAxisAngle(X, toeA)).multiply(this.q2.copy(this.figQ).invert());
      this.footGoalQ.copy(this.q1).multiply(this.footBaseQ[i]);
      // Knee pole: forward (+Z) with a slight outward bias.
      this.legs[i].place(figure, goal, this.kneeHint.set(side * 0.08, 0, 1), this.footGoalQ, weight);
    }
  }
}
