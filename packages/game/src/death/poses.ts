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
    blurb: 'Doubles over around a core hit: shoulders hunch, both arms clutch the midsection, knees buckle and the body heaves.',
    duration: 0.42,
  },
  {
    id: 'shortcircuit',
    name: 'Short Circuit',
    blurb: 'A whiplash twist to one side: one hand flies to the head, the other arm is thrown out for balance, and one knee drops.',
    duration: 0.44,
  },
  {
    id: 'voidpull',
    name: 'Void Pull',
    blurb: 'Something yanks her upward: back arches, chin lifts, arms reach overhead and her boots leave the floor as she rises into the derez.',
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
      // Doubled over: arms fold around the stomach, shoulders curl in, knees knock together, a heave runs through the spine.
      const heave = Math.sin(t * 31) * 0.025 * (1 - 0.7 * s);
      const coil = 1 - 0.2 * s;
      shiftHips(0, (-0.18 - 0.09 * s) * 0.9, 0.03);
      turn(rig.hips, X, 0.12 + 0.05 * s);
      turn(rig.hips, Z, Math.sin(t * 23) * 0.03 * (1 - 0.5 * s));
      turn(rig.spine, X, 0.34 * coil + 0.12 * s + heave);
      turn(rig.spine, Y, -0.08);
      turn(rig.chest, X, 0.24 * coil + 0.08 * s - heave * 0.6);
      turn(rig.chest, Y, 0.1);
      turn(rig.upperChest, X, 0.14 * coil);
      turn(rig.neck, X, 0.14);
      turn(rig.head, X, 0.2 + 0.1 * s);
      arm(0, -1.14, 0.0, -0.40);
      elbow(0, 1.58);
      arm(1, -1.24, 0.0, 0.36);
      elbow(1, 1.68);
      leg(0, -0.52 - 0.06 * s, -0.10, 1.0);
      leg(1, -0.44 - 0.06 * s, -0.09, 0.95);
      return 0;
    }
    case 'shortcircuit': {
      // Whiplash to her left: right hand clamps onto her head, left arm swings out, right knee drops toward the floor.
      const wob = Math.sin(t * 19) * 0.045 * (1 - 0.5 * s);
      const drop = 0.25 + 0.05 * s;
      shiftHips(-0.04, -drop * 0.9, 0.0);
      turn(rig.hips, Z, 0.22 + wob);
      turn(rig.hips, Y, 0.34);
      turn(rig.hips, X, 0.10);
      turn(rig.spine, Y, 0.44);
      turn(rig.spine, Z, 0.27 + wob);
      turn(rig.spine, X, 0.12);
      turn(rig.chest, Y, 0.38);
      turn(rig.chest, Z, 0.21);
      turn(rig.upperChest, Y, 0.24);
      turn(rig.upperChest, Z, 0.12);
      turn(rig.neck, Z, -0.20);
      turn(rig.neck, Y, -0.24);
      turn(rig.head, Z, -0.32);
      turn(rig.head, Y, -0.18);
      turn(rig.head, X, 0.18);
      // Right arm (index 1): elbow up, hand to the side of the head.
      arm(1, -1.52, -0.18, 0.26);
      elbow(1, 2.08);
      // Left arm: flung out and a little back.
      arm(0, 0.22, 0.0, 1.02);
      elbow(0, 0.36);
      // Right knee drops; left leg stays braced under her.
      leg(1, -0.72, -0.04, 1.22);
      leg(0, -0.32, 0.04, 0.82);
      return 0;
    }
    case 'voidpull': {
      // Pulled up and back by an unseen hand: boots leave the floor, chest opens, arms rise overhead.
      const rise = clamp(0.7 + 0.3 * s, 0, 1);
      const float = Math.sin(t * 13) * 0.02;
      const lift = 0.1 + 0.22 * s + float;
      shiftHips(0, -0.01, 0);
      turn(rig.hips, X, -0.12 - 0.04 * s);
      turn(rig.hips, Z, Math.sin(t * 9) * 0.05);
      turn(rig.spine, X, -0.34 - 0.08 * rise + Math.sin(t * 11) * 0.035);
      turn(rig.spine, Z, Math.sin(t * 7 + 0.6) * 0.04);
      turn(rig.chest, X, -0.32 - 0.06 * rise);
      turn(rig.chest, Y, Math.sin(t * 6.5) * 0.07);
      turn(rig.upperChest, X, -0.26);
      turn(rig.neck, X, -0.30);
      turn(rig.head, X, -0.38);
      turn(rig.head, Z, Math.sin(t * 8) * 0.05);
      turn(rig.shoulders[0], Z, 0.15 * rise);
      turn(rig.shoulders[1], Z, -0.15 * rise);
      arm(0, -0.15 - 0.12 * rise, 0, 1.95 + 0.48 * rise);
      elbow(0, 0.42 - 0.16 * rise);
      arm(1, -0.22 - 0.10 * rise, 0, -(1.8 + 0.50 * rise));
      elbow(1, 0.36 - 0.12 * rise);
      leg(0, -0.22, -0.05, 0.50);
      leg(1, 0.16, 0.07, 0.42);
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
