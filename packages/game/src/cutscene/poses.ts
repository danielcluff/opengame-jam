// Procedural poses for the opening cutscene: lying on her back on the wake-chamber bed, then sitting up
// (torso lifts, body turns to the edge and the legs swing off the side). There are no clips for either pose,
// so these offsets sit on top of the neutral Idle clip the same way death/poses.ts builds its pain poses.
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

/** Apply the wake cutscene pose on top of the neutral Idle pose loaded on the bones. */
export function applyWakePose(rig: WakeRig, frame: WakePoseFrame) {
  const w = 1 - clamp(frame.standing, 0, 1);
  if (w <= 0.0001) return;
  const sit = clamp(frame.sit, 0, 1);
  const up = smoothstep(sit, 0, 1);
  const look = clamp(frame.look, 0, 1);
  const breathe = Math.sin(frame.time * 1.65) * 0.014;
  const breatheSlow = Math.sin(frame.time * 1.35 + 0.7) * 0.01;

  const turn = (bone: THREE.Object3D, axis: THREE.Vector3, angle: number) => {
    if (Math.abs(angle) < 1e-6) return;
    bone.quaternion.premultiply(q1.setFromAxisAngle(axis, angle * w));
  };
  // Rotate an upper arm around the shoulder in the chest's frame (same conjugation death/poses.ts uses).
  const arm = (i: number, x: number, y: number, z: number) => {
    swing.setFromAxisAngle(X, x * w).multiply(q2.setFromAxisAngle(Y, y * w)).multiply(q3.setFromAxisAngle(Z, z * w));
    counter.copy(rig.shoulders[i].quaternion).invert().multiply(swing).multiply(rig.shoulders[i].quaternion);
    rig.upperArms[i].quaternion.premultiply(counter);
  };
  const elbow = (i: number, bend: number) => rig.elbows[i].quaternion.multiply(q1.setFromAxisAngle(Z, (i === 0 ? 1 : -1) * bend * w));

  // Torso lifts from the bed: the pelvis rotates the upper body upright in the lying frame while the thighs
  // counter-rotate to stay on the bed (a sit-up). A forward curl peaks mid-motion, then relaxes as she sits up.
  const lift = Math.PI * 0.5 * up;
  const curl = Math.sin(Math.PI * sit);
  // Pelvis rolls back a touch as she settles upright.
  turn(rig.hips, X, lift - 0.04 * up);
  turn(rig.spine, X, 0.09 * up + curl * 0.52 + breathe);
  turn(rig.chest, X, 0.055 * up + curl * 0.34 + breatheSlow);
  turn(rig.upperChest, X, 0.03 * up + curl * 0.2);

  // Head: tucked into the lift, then up and turning toward the companion (her left).
  const tuck = curl * 0.2;
  turn(rig.neck, X, 0.04 * up + tuck * 0.55 - 0.1 * look * up - 0.02 * look * (1 - up));
  turn(rig.head, X, 0.02 * up + tuck * 0.4 - 0.08 * look * up);
  turn(rig.head, Y, 0.38 * look * up + 0.12 * look * (1 - up)); // lying: rolls toward her left; seated: turns left
  turn(rig.head, Z, -0.05 * look * up);

  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1;
    // Counter the pelvis lift so the legs stay on the bed; as she reaches the edge the knees bend over it.
    turn(rig.thighs[i], X, -lift + 0.03 * up);
    turn(rig.thighs[i], Z, side * (0.07 + 0.06 * up));
    turn(rig.shins[i], X, 0.08 + 0.28 * up + curl * 0.12);
    turn(rig.feet[i], X, 0.22 * up);
  }

  // Arms: resting at her sides while asleep; they swing forward with the lift, then settle beside her hips.
  const reach = Math.sin(Math.PI * sit);
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? 1 : -1;
    // Lying: slight forward lift (negative X) would raise them at the ceiling; keep them flat (near 0) and a little out.
    const x = -0.1 * up - reach * 0.62 + 0.035 * (1 - up);
    const z = side * (0.2 + 0.04 * up + reach * 0.12);
    arm(i, x, 0, z);
    elbow(i, lerp(0.16, 0.42, up) + reach * 0.5);
    // Small left-hand rest on her stomach while asleep, relaxing as she wakes.
    if (i === 0) arm(i, -0.62 * (1 - up) * (1 - smoothstep(sit, 0.0, 0.22)), 0, -0.6 * (1 - up) * (1 - smoothstep(sit, 0.0, 0.22)));
  }
}
