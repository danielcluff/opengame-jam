// Third-person camera: spring arm with collision, character framed on the right third line.

import * as THREE from 'three/webgpu';
import type { Physics, Vec3 } from '@game/box3d-wasm';

export const cameraTuning = {
  armLength: 5,
  headHeight: 1.6,
  baseFov: 75,
  /** FOV degrees added per m/s of horizontal speed, up to maxSpeedFov. */
  speedFov: 0.35,
  maxSpeedFov: 40,
  /** Character's horizontal screen position in NDC (+1/3 = right third line). */
  frameX: 1 / 3,
  probeRadius: 0.25,
  sensitivity: 0.0022,
};

const ORIGIN = { x: 0, y: 0, z: 0 };

export class ThirdPersonCamera {
  yaw = 0;
  pitch = -0.15;
  private back = new THREE.Vector3();
  private right = new THREE.Vector3();
  private head = new THREE.Vector3();
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private physics: Physics,
  ) {}

  look(dx: number, dy: number) {
    this.yaw -= dx * cameraTuning.sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * cameraTuning.sensitivity, -1.5, 1.5);
  }

  update(playerPos: Vec3, horizontalSpeed: number) {
    const t = cameraTuning;
    const cam = this.camera;
    const fov = t.baseFov + Math.min(horizontalSpeed, t.maxSpeedFov) * t.speedFov;

    this.head.set(playerPos.x, playerPos.y + t.headHeight, playerPos.z);
    this.back.set(0, 0, 1).applyEuler(this.euler.set(this.pitch, this.yaw, 0));
    this.right.set(1, 0, 0).applyEuler(this.euler.set(0, this.yaw, 0));

    // Shift the camera left by frameX of the frustum half-width at arm distance, so the character
    // projects at NDC x = frameX. Recomputed per frame (FOV kick, aspect). Shortening the arm on
    // collision scales both terms, so the framing holds.
    const halfWidth = t.armLength * Math.tan(THREE.MathUtils.degToRad(fov / 2)) * cam.aspect;
    const arm = this.back.multiplyScalar(t.armLength).addScaledVector(this.right, -halfWidth * t.frameX);

    const hit = this.physics.shapeCast(this.head, { c1: ORIGIN, c2: ORIGIN, radius: t.probeRadius }, arm);
    const f = hit ? Math.max(hit.fraction - 0.02, 0) : 1;
    cam.position.copy(this.head).addScaledVector(arm, f);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
