// Four quick "in pain" death poses, authored procedurally on top of the neutral Idle clip.
// They run while the character is frozen (the simulation stops during the death sequence) and hold
// while the dissolve effect eats the model. Each pose is a small 3D animation: hit snap, overshoot,
// tremble, then a settle/slump as the dissolve starts.
//
// Axes in figure space: +X = character's left, +Y = up, +Z = forward.
// Positive X on the spine bends forward; negative arches back. On an upper arm, -X swings it forward,
// +Z lifts the left arm out (mirrored for the right: side * angle). On a leg, -X lifts the thigh
// forward and +X on the shin bends the knee.

import * as THREE from 'three/webgpu';

export const DEATH_POSES = [
  {
    id: 'backlash',
    name: 'Backlash',
    blurb: 'Hit from the front: the spine whips backward, arms fly wide, knees give out, then the body folds forward as it dissolves.',
    /** Seconds of hit pose before the derez starts. */
    duration: 0.42,
  },
  {
    id: 'gutfold',
    name: 'Gut Fold',
    blurb: 'Doubles over around a core hit: forearms wrap across her stomach, hands grab her sides, shoulders hunch, knees buckle and the body heaves.',
    duration: 0.42,
  },
  {
    id: 'shortcircuit',
    name: 'Short Circuit',
    blurb: 'Electrocuted while standing: the whole body locks upright and rattles — shoulders jump, elbows stay in by her ribs, both clawed hands snap up in front of her shoulders, head juddering side to side.',
    duration: 0.44,
  },
  {
    id: 'voidpull',
    name: 'Void Pull',
    blurb: 'Something lifts her off the floor: boots leave the ground, her torso tilts back only slightly, arms spread wide and twitch, legs dangle and spasm as she rises.',
    duration: 0.46,
  },
] as const;

export type DeathPoseId = (typeof DEATH_POSES)[number]['id'];
export const DEATH_POSE_IDS: readonly DeathPoseId[] = DEATH_POSES.map((p) => p.id);
export type DeathPose = (typeof DEATH_POSES)[number];

export function getDeathPose(id: string | null | undefined): DeathPose | undefined {
  return DEATH_POSES.find((p) => p.id === id);
}

/** The joints a death pose touches. [0] = left, [1] = right. */
export interface DeathRig {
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
}

export interface DeathPoseFrame {
  pose: DeathPoseId;
  /** Seconds since death started. */
  time: number;
  /** 0 = hit peak, 1 = fully slumped/settled (grows over the pain phase and into the dissolve). */
  settle: number;
}

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();
const swing = new THREE.Quaternion();
const counter = new THREE.Quaternion();
const { clamp } = THREE.MathUtils;

/** Apply the target death pose on top of the neutral Idle pose currently loaded on the bones. Returns figure lift (m). */
export function applyDeathPose(rig: DeathRig, frame: DeathPoseFrame): number {
  const { time: t, settle: s } = frame;
  const turn = (bone: THREE.Object3D, axis: THREE.Vector3, angle: number) =>
    bone.quaternion.premultiply(q1.setFromAxisAngle(axis, angle));

  // Rotate an upper arm around the shoulder in the chest's frame (same conjugation the live poses use).
  const arm = (i: number, x: number, y: number, z: number) => {
    swing.setFromAxisAngle(X, x).multiply(q2.setFromAxisAngle(Y, y)).multiply(q3.setFromAxisAngle(Z, z));
    counter.copy(rig.shoulders[i].quaternion).invert().multiply(swing).multiply(rig.shoulders[i].quaternion);
    rig.upperArms[i].quaternion.premultiply(counter);
  };
  const elbow = (i: number, bend: number) => rig.elbows[i].quaternion.multiply(q1.setFromAxisAngle(Z, (i === 0 ? 1 : -1) * bend));
  const leg = (i: number, hip: number, out: number, knee: number) => {
    rig.thighs[i].quaternion.premultiply(q1.setFromAxisAngle(X, hip));
    if (out) rig.thighs[i].quaternion.premultiply(q1.setFromAxisAngle(Z, out * (i === 0 ? 1 : -1)));
    rig.shins[i].quaternion.premultiply(q1.setFromAxisAngle(X, knee));
  };
  const shiftHips = (x: number, y: number, z: number) => {
    rig.hips.position.x += x;
    rig.hips.position.y += y;
    rig.hips.position.z += z;
  };

  switch (frame.pose) {
    case 'backlash': {
      // Struck from the front: chest opens, head snaps back, arms thrown wide; then the knees fold and she tips forward.
      const arch = 1 - 0.55 * s;
      const shiver = Math.sin(t * 54) * 0.02 * (1 - s);
      shiftHips(0.02, (-0.07 - 0.1 * s) * 0.9, 0.02);
      turn(rig.hips, X, -0.12 * arch + 0.12 * s);
      turn(rig.hips, Z, 0.08 + shiver);
      turn(rig.spine, X, -0.52 * arch + 0.3 * s + shiver);
      turn(rig.spine, Z, 0.2 + 0.04 * arch);
      turn(rig.chest, X, -0.36 * arch + 0.22 * s);
      turn(rig.chest, Y, 0.16 * arch);
      turn(rig.chest, Z, 0.12);
      turn(rig.upperChest, X, -0.24 * arch + 0.16 * s);
      turn(rig.upperChest, Y, -0.08 * arch);
      turn(rig.neck, X, -0.26 * arch + 0.2 * s);
      turn(rig.head, X, -0.42 * arch + 0.32 * s);
      turn(rig.head, Z, 0.2 * arch);
      arm(0, -0.14 + 0.2 * s, -0.05, 1.96 - 0.76 * s);
      elbow(0, 0.38 + 0.35 * s);
      arm(1, -0.2 + 0.2 * s, -0.06, -(1.62 - 0.62 * s));
      elbow(1, 0.3 + 0.35 * s);
      leg(0, -0.36 + 0.12 * s, 0.06, 0.72 + 0.18 * s);
      leg(1, -0.22 + 0.1 * s, 0.07, 0.56 + 0.22 * s);
      return 0;
    }
    case 'gutfold': {
      // Doubled over: upper arms hang by her sides, forearms fold across the stomach (staggered so they don't overlap)
      // and the hands press toward her opposite sides; shoulders hunch, knees knock, a heave runs through the spine.
      const heave = Math.sin(t * 31) * 0.025 * (1 - 0.7 * s);
      const coil = 1 - 0.2 * s;
      const tighten = 0.06 * s;
      shiftHips(0, (-0.18 - 0.09 * s) * 0.9, 0.03);
      turn(rig.hips, X, 0.12 + 0.05 * s);
      turn(rig.hips, Z, Math.sin(t * 23) * 0.03 * (1 - 0.5 * s));
      turn(rig.spine, X, 0.33 * coil + 0.12 * s + heave);
      turn(rig.spine, Y, -0.08);
      turn(rig.chest, X, 0.23 * coil + 0.08 * s - heave * 0.6);
      turn(rig.chest, Y, 0.1);
      turn(rig.upperChest, X, 0.12 * coil);
      turn(rig.neck, X, 0.14);
      turn(rig.head, X, 0.2 + 0.1 * s);
      // Upper arms hang close to vertical in the bowed torso (x ≈ -0.8 cancels the chest bend), elbows in by her sides;
      // the partly bent forearms then wrap inward and down across her stomach instead of pointing up at her chest.
      arm(0, -0.74 - tighten * 0.5, 0.0, -0.32 - tighten * 0.5);
      elbow(0, 1.16 + tighten);
      arm(1, -0.86 - tighten * 0.5, 0.0, 0.29 + tighten * 0.5);
      elbow(1, 1.06 + tighten);
      leg(0, -0.52 - 0.06 * s, -0.10, 1.0);
      leg(1, -0.44 - 0.06 * s, -0.09, 0.95);
      return 0;
    }
    case 'shortcircuit': {
      // Full-body electrocution while standing: spine stays upright with a slight back-arch, shoulders jump up,
      // elbows stay pinned in front with the hands clawed up near her chest, knees knock, and the whole figure
      // rattles at once (head, torso, hips and all four limbs judder at different high frequencies).
      const amp = 1 - 0.25 * s;
      const jit = (f: number, phase = 0) => Math.sin(t * f + phase) * amp;
      // Hips: tight bounce and side-to-side shake, knees flexed and knocking.
      shiftHips(0.016 * jit(33, 0.4), -0.05 + 0.014 * jit(37), 0);
      turn(rig.hips, X, 0.02 + 0.015 * jit(31, 0.8));
      turn(rig.hips, Z, 0.025 * jit(29, 0));
      turn(rig.hips, Y, 0.02 * jit(27, 1.3));
      // Rigid torso: a clear but moderate arch, shoulders pulled up, spine/chest counter-rolling in a fast tremble.
      turn(rig.spine, X, -0.10 + 0.035 * jit(43, 0.3));
      turn(rig.spine, Z, 0.06 * jit(41));
      turn(rig.spine, Y, 0.03 * jit(39, 0.7));
      turn(rig.chest, X, -0.13 + 0.03 * jit(45, 1.1));
      turn(rig.chest, Z, -0.045 * jit(41, 0.6));
      turn(rig.chest, Y, -0.025 * jit(37, 1.9));
      turn(rig.upperChest, X, -0.08);
      turn(rig.upperChest, Z, -0.028 * jit(43));
      // Shoulders jump up and buzz.
      turn(rig.shoulders[0], Z, 0.32 + 0.055 * jit(47));
      turn(rig.shoulders[1], Z, -0.32 + 0.055 * jit(47, Math.PI));
      // Head judders left/right and around, chin lifted in a strained clench (well short of a back-break whip).
      turn(rig.neck, X, -0.10 + 0.035 * jit(53, 0.2));
      turn(rig.neck, Z, 0.05 * jit(49, 0.5));
      turn(rig.head, X, -0.14 + 0.04 * jit(51, 1.2));
      turn(rig.head, Z, 0.08 + 0.1 * jit(47, 0.4));
      turn(rig.head, Y, 0.06 * jit(43, 1.5));
      // Arms: elbows stay down by her ribs (twist + abduction keep the upper arms close to the body), while the
      // bent elbows snap both forearms up so the hands claw the air in front of her upper chest, fingers up;
      // every joint twitches out of phase with the other arm.
      arm(0, -2.50 + 0.07 * jit(59), 0.50 + 0.04 * jit(57, 0.7), 1.10 + 0.05 * jit(53, 0.9));
      elbow(0, 1.95 + 0.12 * jit(67, 0.2));
      arm(1, -2.54 + 0.07 * jit(59, Math.PI), -0.50 + 0.04 * jit(57, Math.PI + 0.7), -1.10 + 0.05 * jit(53, Math.PI + 0.9));
      elbow(1, 2.0 + 0.12 * jit(67, Math.PI + 0.2));
      // Knees flexed and knocking together, bouncing on the spot.
      leg(0, -0.08 + 0.025 * jit(41, 0.3), -0.06, 0.22 + 0.05 * Math.max(0, jit(49)));
      leg(1, -0.08 + 0.025 * jit(41, 1.8), -0.06, 0.24 + 0.05 * Math.max(0, jit(49, Math.PI)));
      return 0;
    }
    case 'voidpull': {
      // Lifted off the floor by the void: boots rise, the torso keeps a mild arch (no broken-back whip), arms spread
      // out wide and twitch, legs dangle and spasm, and the head only lifts and shudders as she rises into the derez.
      const rise = clamp(0.68 + 0.32 * s, 0, 1);
      const float = Math.sin(t * 11) * 0.014;
      const lift = 0.09 + 0.18 * s + float;
      turn(rig.hips, X, -0.02);
      turn(rig.hips, Z, Math.sin(t * 13) * 0.03);
      turn(rig.spine, X, -0.10 - 0.03 * rise + Math.sin(t * 17) * 0.025);
      turn(rig.spine, Z, Math.sin(t * 9 + 0.6) * 0.045);
      turn(rig.chest, X, -0.10 - 0.02 * rise);
      turn(rig.chest, Y, Math.sin(t * 8.5) * 0.06);
      turn(rig.upperChest, X, -0.06);
      turn(rig.upperChest, Y, Math.sin(t * 7.3) * 0.04);
      turn(rig.neck, X, -0.05 + Math.sin(t * 21) * 0.03);
      turn(rig.head, X, -0.07 + Math.sin(t * 19) * 0.035);
      turn(rig.head, Z, 0.03 + Math.sin(t * 27) * 0.075);
      turn(rig.head, Y, Math.sin(t * 23 + 1.1) * 0.06);
      turn(rig.shoulders[0], Z, 0.12 * rise);
      turn(rig.shoulders[1], Z, -0.12 * rise);
      // Arms fly out wide (just past horizontal at full rise) and shiver; no overhead fling.
      arm(0, -0.22 - 0.10 * rise + 0.05 * Math.sin(t * 31), 0.0, 1.30 + 0.34 * rise + 0.07 * Math.sin(t * 29));
      elbow(0, 0.55 + 0.12 * Math.sin(t * 33));
      arm(1, -0.28 - 0.08 * rise + 0.05 * Math.sin(t * 31 + 2.1), 0.0, -(1.20 + 0.34 * rise + 0.07 * Math.sin(t * 29 + 1.7)));
      elbow(1, 0.45 + 0.12 * Math.sin(t * 35 + 0.8));
      // Legs dangle and pedal weakly out of phase.
      const kick = Math.sin(t * 24);
      leg(0, -0.16 + 0.07 * kick, -0.05, 0.58 + 0.08 * Math.sin(t * 26));
      leg(1, 0.08 - 0.07 * kick, 0.06, 0.50 - 0.08 * Math.sin(t * 26));
      return lift;
    }
  }
}

/** 0..1 feel of the hit snap (fast start, slight overshoot) for the blend from the live pose. */
export function deathSnap(progress: number) {
  const t = clamp(progress, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}
