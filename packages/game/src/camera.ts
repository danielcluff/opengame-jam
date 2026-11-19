// Third-person over-the-shoulder camera.
//
// Framing is defined on screen, not as a fixed arm length. Looking straight ahead (pitch 0):
//   - the character's feet sit just inside the bottom edge (NDC y = feetY)
//   - the character stands on the right third line (NDC x = frameX)
// The camera distance and shoulder offset are solved from those every frame, so the framing holds
// for any FOV (speed kick) and aspect ratio. Pitch orbits around a pivot at pivotHeight above the feet.

import * as THREE from 'three/webgpu';
import type { Physics, Vec3 } from '@game/box3d-wasm';

export const cameraTuning = {
  /** Orbit pivot and camera height above the feet at pitch 0 (character is 1.8 m tall). */
  pivotHeight: 1.65,
  /** Feet position in NDC y at pitch 0. -1 = bottom edge; -0.92 = feet just barely in view. */
  feetY: -0.92,
  /** Character position in NDC x. +1/3 = right third line. */
  frameX: 1 / 3,
  baseFov: 75,
  /** Vertical FOV degrees added per m/s of horizontal speed, up to maxSpeedFov m/s. */
  speedFov: 0.35,
  maxSpeedFov: 40,
  probeRadius: 0.2,
  sensitivity: 0.0022,
};

const ORIGIN = { x: 0, y: 0, z: 0 };

export class ThirdPersonCamera {
  yaw = 0;
  pitch = 0;
  /** Solved camera distance behind the pivot (m), for debugging/tools. */
  distance = 0;
  /** Solved shoulder offset to the left of the pivot (m). */
  shoulder = 0;
  private back = new THREE.Vector3();
  private right = new THREE.Vector3();
  private pivot = new THREE.Vector3();
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private physics: Physics,
  ) {}

  look(dx: number, dy: number) {
    this.yaw -= dx * cameraTuning.sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * cameraTuning.sensitivity, -1.4, 1.2);
  }

  update(feet: Vec3, horizontalSpeed: number) {
    const t = cameraTuning;
    const cam = this.camera;
    const fov = t.baseFov + Math.min(horizontalSpeed, t.maxSpeedFov) * t.speedFov;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(fov / 2));

    // Feet are pivotHeight below the camera at depth d: feetY = -pivotHeight / (d * tanHalf).
    const d = t.pivotHeight / (-t.feetY * tanHalf);
    // Character at depth d projects to frameX when shifted by frameX * half-width at that depth.
    const s = t.frameX * d * tanHalf * cam.aspect;
    this.distance = d;
    this.shoulder = s;

    this.pivot.set(feet.x, feet.y + t.pivotHeight, feet.z);
    this.back.set(0, 0, 1).applyEuler(this.euler.set(this.pitch, this.yaw, 0));
    this.right.set(1, 0, 0).applyEuler(this.euler.set(0, this.yaw, 0));
    const arm = this.back.multiplyScalar(d).addScaledVector(this.right, -s);

    // Spring arm: pull in toward the pivot if the camera would end up inside geometry.
    const hit = this.physics.shapeCast(this.pivot, { c1: ORIGIN, c2: ORIGIN, radius: t.probeRadius }, arm);
    const f = hit ? Math.max(hit.fraction - 0.02, 0) : 1;
    cam.position.copy(this.pivot).addScaledVector(arm, f);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
