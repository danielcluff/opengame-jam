// Third-person over-the-shoulder camera.
//
// Framing is defined on screen, not as a fixed arm length. Looking straight ahead (pitch 0):
//   - the character's feet sit just inside the bottom edge (NDC y = feetY)
//   - the character stands a little left of screen center (NDC x = frameX), camera behind and to the right
// The camera distance and shoulder offset are solved from those every frame, so the framing holds
// for any FOV (speed kick) and aspect ratio. Pitch orbits around a pivot at pivotHeight above the feet.

import * as THREE from 'three/webgpu';
import type { Physics, Vec3 } from '@game/box3d-wasm';
import type { PortalIndex, PortalLink } from '@game/engine';

export const cameraTuning = {
  /** Orbit pivot and camera height above the feet at pitch 0 (character is 1.8 m tall). */
  pivotHeight: 1.65,
  /** Feet position in NDC y at pitch 0. -1 = bottom edge; -0.92 = feet just barely in view. */
  feetY: -0.92,
  /** Character position in NDC x. Negative = camera over the character's right shoulder (character left of center). */
  frameX: -0.14,
  /** Feet position in NDC y when the weapon is stowed (camera pulls back to show more of the character). */
  stowedFeetY: -0.7,
  baseFov: 75,
  /** Vertical FOV degrees added per m/s of horizontal speed, up to maxSpeedFov m/s. */
  speedFov: 0.35,
  maxSpeedFov: 40,
  probeRadius: 0.2,
  /** How fast the framing eases between over-the-shoulder and centered (per second). */
  frameEase: 6,
  sensitivity: 0.0022,
};

const ORIGIN = { x: 0, y: 0, z: 0 };
/** The camera never ends closer than this (m) past a portal's plane it reached through (see update). */
const PORTAL_MARGIN = 0.05;
const PORTAL_NORMAL = new THREE.Vector3();
const TMP = new THREE.Vector3();

export class ThirdPersonCamera {
  yaw = 0;
  pitch = 0;
  /** Solved camera distance behind the pivot (m), for debugging/tools. */
  distance = 0;
  /** Solved shoulder offset to the left of the pivot (m); negative = camera to the right. */
  shoulder = 0;
  /** Collision mask for the spring-arm probe (exclude enemies so they don't shove the camera). */
  mask = 0xffffffff;
  /** See-through portals: the camera arm can pass through one (the camera then sits on the far side). */
  portals?: PortalIndex;
  /**
   * The portal the arm passed through this frame (null: none). The camera is then in the exit's space, looking back
   * at the player through it: render that view's zone and sky.
   */
  through: PortalLink | null = null;
  /** Weapon stowed: frame the character in the screen center, camera directly behind. */
  centered = false;
  /** Current horizontal framing (eases toward frameX, or 0 when centered). */
  private frame: number = cameraTuning.frameX;
  /** Current feet NDC y (eases toward feetY, or stowedFeetY when centered). */
  private feetNdc: number = cameraTuning.feetY;
  /** How far the pivot is lowered for crouching (eases toward crouchTarget). */
  private crouchOffset = 0;
  private crouchTarget = 0;
  private lastUpdate = 0;
  private back = new THREE.Vector3();
  private right = new THREE.Vector3();
  private pivot = new THREE.Vector3();
  private end = new THREE.Vector3();
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private physics: Physics,
  ) {}

  /**
   * Lower the camera by `drop` meters (crouching). `snap`: the feet moved instead of the head
   * (crouching/standing in the air), so shift the current offset with it and keep the view still.
   */
  setCrouch(drop: number, snap = false) {
    if (snap) this.crouchOffset += drop - this.crouchTarget;
    this.crouchTarget = drop;
  }

  look(dx: number, dy: number) {
    this.yaw -= dx * cameraTuning.sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * cameraTuning.sensitivity, -1.4, 1.2);
  }

  update(feet: Vec3, horizontalSpeed: number) {
    const t = cameraTuning;
    const cam = this.camera;
    const fov = t.baseFov + Math.min(horizontalSpeed, t.maxSpeedFov) * t.speedFov;
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(fov / 2));

    // Ease between shoulder framing and centered (stowed). Time-based so extra calls (aim rays) don't speed it up.
    const now = performance.now() / 1000;
    const dt = this.lastUpdate ? Math.min(now - this.lastUpdate, 0.1) : 0;
    this.lastUpdate = now;
    const goal = this.centered ? 0 : t.frameX;
    this.frame += (goal - this.frame) * Math.min(1, dt * t.frameEase);
    this.feetNdc += ((this.centered ? t.stowedFeetY : t.feetY) - this.feetNdc) * Math.min(1, dt * t.frameEase);
    // Feet are pivotHeight below the camera at depth d: feetY = -pivotHeight / (d * tanHalf).
    const d = t.pivotHeight / (-this.feetNdc * tanHalf);
    this.crouchOffset += (this.crouchTarget - this.crouchOffset) * Math.min(1, dt * 12);
    // Character at depth d projects to `frame` when shifted by frame * half-width at that depth.
    const s = this.frame * d * tanHalf * (cam.aspect > 0 && Number.isFinite(cam.aspect) ? cam.aspect : 1);
    this.distance = d;
    this.shoulder = s;

    this.pivot.set(feet.x, feet.y + t.pivotHeight - this.crouchOffset, feet.z);
    this.back.set(0, 0, 1).applyEuler(this.euler.set(this.pitch, this.yaw, 0));
    this.right.set(1, 0, 0).applyEuler(this.euler.set(0, this.yaw, 0));
    const arm = this.back.multiplyScalar(d).addScaledVector(this.right, -s);

    // Spring arm: pull in toward the pivot if the camera would end up inside geometry.
    this.through = null;
    const crossing = this.portals?.cross(this.pivot, this.end.copy(this.pivot).add(arm));
    const reach = crossing ? crossing.t : 1;
    const hit = this.physics.shapeCast(this.pivot, { c1: ORIGIN, c2: ORIGIN, radius: t.probeRadius }, this.end.copy(arm).multiplyScalar(reach), this.mask);
    const blocked = !!hit && Number.isFinite(hit.fraction);
    const fr = blocked ? hit!.fraction * reach : 1;
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    let placed = false;
    if (crossing && !blocked) {
      // The arm goes through a portal: the rest of it continues from the exit, in the exit's space
      const link = crossing.link;
      const at = this.end.copy(this.pivot).addScaledVector(arm, reach).applyMatrix4(link.xf);
      const rest = arm.clone().multiplyScalar(1 - reach).applyQuaternion(link.turn);
      const hit2 = this.physics.shapeCast(at, { c1: ORIGIN, c2: ORIGIN, radius: t.probeRadius }, rest, this.mask);
      const f2 = hit2 && Number.isFinite(hit2.fraction) ? Math.max(hit2.fraction - 0.02 / (1 - reach), 0) : 1;
      // How far past the plane that leaves the camera. Blocked right after it (the frame), the camera would sit on
      // the plane itself, where which side it's on is a rounding error: a view from the wrong side (the room seen
      // from outside, the far zone's other side). Then it stays on this side, just short of the plane.
      const nz = Math.abs(PORTAL_NORMAL.set(0, 0, 1).transformDirection(link.matrix).dot(arm) / arm.length());
      const past = arm.length() * (1 - reach) * f2 * nz;
      if (past >= PORTAL_MARGIN) {
        cam.position.copy(at).addScaledVector(rest, f2);
        cam.quaternion.premultiply(link.turn);
        this.through = link;
        placed = true;
      } else {
        // Where the arm meets the plane, stepped off it toward the pivot's side
        const cross = this.end.copy(this.pivot).addScaledVector(arm, reach);
        const side = PORTAL_NORMAL.dot(TMP.copy(this.pivot).sub(cross)) < 0 ? -1 : 1;
        cam.position.copy(cross).addScaledVector(PORTAL_NORMAL, side * PORTAL_MARGIN);
        placed = true;
      }
    }
    if (!placed) cam.position.copy(this.pivot).addScaledVector(arm, blocked ? Math.max(fr - 0.02, 0) : 1);
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
