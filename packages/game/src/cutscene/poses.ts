// Procedural poses for the opening cutscene: lying on her back on the wake-chamber bed, sitting up (a real
// sit-up: the pelvis lifts the torso upright from the lying frame while the thighs stay on the bed), then
// swivelling to face the edge as her legs swing over it. There are no clips for either pose, so these offsets
// sit on top of the neutral Idle clip, the same way death/poses.ts builds its pain poses. The whole-figure
// swivel (wakeSwivel, a yaw about world up in PlayerAvatar.updateCutscene) runs alongside the same weights.
//
// Axes in figure space: +X = character's left, +Y = up, +Z = forward. Positive X on the spine bends forward;
// negative arches back. On an upper arm, -X swings it forward, +Z lifts the left arm out (mirrored for the
// right: side * angle). On a leg, -X lifts the thigh forward and +X on the shin bends the knee.

import * as THREE from 'three/webgpu';

export interface WakeRig {
  figure: THREE.Group;
  hips: THREE.Object3D;
  spine: THREE.Object3D;
  chest: THREE.Object3D;
  upperChest: THREE.Object3D;
  neck: THREE.Object3D;
  head: THREE.Object3D;
  /** [left, right] */
  shoulders: THREE.Object3D[];
  upperArms: THREE.Object3D[];
  elbows: THREE.Object3D[];
  thighs: THREE.Object3D[];
  shins: THREE.Object3D[];
  feet: THREE.Object3D[];
}

export interface WakePoseFrame {
  /** 0 = lying on her back, 1 = sitting upright on the edge of the bed. */
  sit: number;
  /** 0..1 head/eyes turn toward the companion. */
  look: number;
  /** 0..1 blend from the wake pose to the neutral standing Idle pose (standing up at the end). */
  standing: number;
  /** Seconds (breathing and small idle motion). */
  time: number;
}

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();
const swing = new THREE.Quaternion();
const counter = new THREE.Quaternion();
const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** Phase A weight: torso lifts upright from the bed (0..1 over the first part of the sit-up). */
export const wakeLift = (sit: number) => smoothstep(clamp(sit, 0, 1), 0, 0.62);
/** Phase B weight: swivel to face the edge and swing the legs over it (0..1 over the second part). */
export const wakeSwivel = (sit: number) => smoothstep(clamp(sit, 0, 1), 0.46, 1);
/** Hip slide from the middle of the bed to the edge (follows the swivel). */
export const wakeHipSlide = (sit: number) => smoothstep(clamp(sit, 0, 1), 0.42, 1);

/** Apply the wake cutscene pose on top of the neutral Idle pose loaded on the bones. */
export function applyWakePose(rig: WakeRig, frame: WakePoseFrame) {
  const w = 1 - clamp(frame.standing, 0, 1);
  if (w <= 0.0001) return;
  const sit = clamp(frame.sit, 0, 1);
  const look = clamp(frame.look, 0, 1);
  const lift = wakeLift(sit);
  const swivel = wakeSwivel(sit);
  const lieW = w * (1 - sit);
  const sitW = w * sit;
  const liftAngle = Math.PI * 0.5 * lift * w;
  // Forward curl peaks mid-lift (the sit-up crunch) and relaxes as she comes upright.
  const curl = Math.sin(Math.PI * lift) * w;
  const breathe = Math.sin(frame.time * 1.65) * 0.014;
  const breatheSlow = Math.sin(frame.time * 1.35 + 0.7) * 0.01;

  const turn = (bone: THREE.Object3D, axis: THREE.Vector3, angle: number) => {
    if (Math.abs(angle) < 1e-6) return;
    bone.quaternion.premultiply(q1.setFromAxisAngle(axis, angle));
  };
  // Rotate an upper arm around the shoulder in the chest's frame (same conjugation death/poses.ts uses).
  const arm = (i: number, x: number, y: number, z: number) => {
    swing.setFromAxisAngle(X, x).multiply(q2.setFromAxisAngle(Y, y)).multiply(q3.setFromAxisAngle(Z, z));
    counter.copy(rig.shoulders[i].quaternion).invert().multiply(swing).multiply(rig.shoulders[i].quaternion);
    rig.upperArms[i].quaternion.premultiply(counter);
  };
  const elbow = (i: number, bend: number) => rig.elbows[i].quaternion.multiply(q1.setFromAxisAngle(Z, (i === 0 ? 1 : -1) * bend));

  // Torso: the pelvis lifts the upper body upright in the lying frame (the sit-up); a forward curl peaks mid-way,
  // then she settles into a slight seated slouch.
  turn(rig.hips, X, liftAngle - 0.04 * sitW);
  turn(rig.spine, X, 0.08 * sitW + curl * 0.26 + breathe);
  turn(rig.chest, X, 0.045 * sitW + curl * 0.16 + breatheSlow);
  turn(rig.upperChest, X, 0.025 * sitW + curl * 0.08);
  // A little lean toward the companion (her left) once turned to the edge.
  turn(rig.spine, Z, (0.04 * look * swivel + 0.03 * look * lieW) * w);

  // Head: tucked into the lift, then up and turned toward the companion (her left) once seated.
  const tuck = curl * 0.16;
  turn(rig.neck, X, 0.03 * sitW + tuck * 0.5 - 0.08 * look * swivel * w);
  turn(rig.head, X, 0.02 * sitW + tuck * 0.35 - 0.06 * look * swivel * w);
  turn(rig.neck, Y, 0.1 * look * swivel * w);
  turn(rig.head, Y, 0.34 * look * swivel * w + 0.16 * look * lieW); // lying: rolls left; seated: turns to the companion
  turn(rig.head, Z, -0.05 * look * swivel * w + 0.03 * look * lieW);

  // Legs: the thighs counter the pelvis lift so they stay on the bed during the sit-up; the whole figure then
  // swivels about its hips to the edge and the knees fold over it.
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1;
    turn(rig.thighs[i], X, -liftAngle + 0.04 * lieW);
    turn(rig.thighs[i], Z, side * (0.05 * lieW + 0.1 * swivel * w));
    turn(rig.shins[i], X, 0.03 * lieW + (1.32 * swivel + 0.08 * curl) * w);
    turn(rig.feet[i], X, -0.05 * lieW + 0.18 * swivel * w);
  }

  // Arms: resting at her sides while asleep; they swing forward as she levers up, then relax beside her hips.
  const reach = Math.sin(Math.PI * lift) * w * (1 - 0.35 * swivel);
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1;
    const x = 0.06 * sitW - 0.04 * lieW - reach * 0.55;
    const z = side * (0.2 * lieW + 0.14 * sitW + reach * 0.1);
    arm(i, x, 0, z);
    elbow(i, lerp(0.12, 0.42, sit) * w + reach * 0.4);
  }
}
