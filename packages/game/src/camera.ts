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
  /** Feet position in NDC y when the weapon is stowed (centered camera). -0.9 = feet just in view at pitch 0. */
  stowedFeetY: -1,
  /** Vertical FOV degrees at rest (65 ≈ 98° across at 16:9; 75 stretched the screen edges). */
  baseFov: 65,
  /** Vertical FOV degrees added per m/s of horizontal speed, up to maxSpeedFov m/s (at most +10°). */
  speedFov: 0.25,
  maxSpeedFov: 40,
  probeRadius: 0.2,
  /** How fast the framing eases between over-the-shoulder and centered (per second). */
  frameEase: 6,
  /** How fast the spring arm lets back out after being pulled in (per second). Pulling in is instant. */
  armEaseOut: 5,
  sensitivity: 0.0022,
  /**
   * Free look: while the player isn't pressing anything (no move/jump/crouch/walk key, not attacking) the mouse orbits
   * the camera around the character, who keeps facing where they were. Pressing something turns the body back to the
   * camera's facing at bodyTurnRate (exponential, per second), and it follows the camera while anything is held.
   */
  bodyTurnRate: 14,
  /** Seconds the body keeps following the camera after the last key is let go (a shot or melee turns it fully). */
  bodyHold: 0.35,
  /** Mouse up looks down (settings). */
  invertY: false,
  /**
   * Minimum height (m) between the camera eye and a water surface over the same x/z. The near plane (0.05 m, reversed
   * depth) reaches at most ~0.07 m below the eye at the widest speed FOV (75°), so this keeps it above the surface
   * (close enough to rest right on it).
   */
  waterClearance: 0.16,
};

const ORIGIN = { x: 0, y: 0, z: 0 };
/** The camera never ends closer than this (m) past a portal's plane it reached through (see update). */
const PORTAL_MARGIN = 0.05;
const PORTAL_NORMAL = new THREE.Vector3();
/** Arm length behind the pivot when fully zoomed in (m): close enough to inspect the character's hair. */
const ZOOM_MIN_DISTANCE = 0.3;

/**
 * Keep a camera eye above water: if there is a water surface at its x/z, lift it to `waterClearance` above the
 * surface (never past it). All water in the game is the shallow GC basin, so the gameplay/conversation/cutscene
 * cameras stay on top of it instead of dipping under the surface (where the water plane seen from below and the
 * underwater overlay look wrong). Continuous (a max), so it rests pinned on the surface without jitter.
 */
export function clampCameraAboveWater(
  camera: THREE.PerspectiveCamera,
  waterTop: (x: number, z: number) => number | null,
  clearance = cameraTuning.waterClearance,
) {
  const p = camera.position;
  const surface = waterTop(p.x, p.z);
  if (surface === null) return;
  const minY = surface + clearance;
  if (p.y < minY) p.y = minY;
}

export class ThirdPersonCamera {
  yaw = 0;
  pitch = 0;
  /** Solved camera distance behind the pivot (m), for debugging/tools. */
  distance = 0;
  /**
   * Extra zoom-in for inspecting the character: 0 = the normal framing (farthest distance, the default), 1 = fully
   * zoomed in (ZOOM_MIN_DISTANCE from the pivot). The editor route drives it with the mouse wheel; the game leaves it at 0.
   */
  zoom = 0;
  /** Solved shoulder offset to the left of the pivot (m); negative = camera to the right. */
  shoulder = 0;
  /**
   * The character's facing relative to the camera's (radians; bodyYaw = yaw + bodyOffset). Mouse look during free
   * look moves only the camera (the offset takes it up); yaw changes from teleports and portals turn both.
   */
  bodyOffset = 0;
  /**
   * The pitch the character aims at (the held gun): follows the camera's pitch while engaged, stays where it was in
   * free look (with bodyYaw: the gun keeps pointing where she last faced).
   */
  bodyPitch = 0;
  /** Free look is on (set per frame by turnBody): mouse look orbits the camera only. */
  private freeLook = false;
  private bodyHoldLeft = 0;
  /** Collision mask for the spring-arm probe (exclude enemies so they don't shove the camera). */
  mask = 0xffffffff;
  /** See-through portals: the camera arm can pass through one (the camera then sits on the far side). */
  portals?: PortalIndex;
  /** Water surface height over (x, z), else null (set by the game from the World). Set: the camera stays above water. */
  waterTop: ((x: number, z: number) => number | null) | null = null;
  /**
   * The portal the arm passed through this frame (null: none). The camera is then in the exit's space, looking back
   * at the player through it: render that view's zone and sky.
   */
  through: PortalLink | null = null;
  /** Extra arm length (m) on top of the solved framing: the speed dolly (speedfx.ts) pulls the camera back with it. */
  dolly = 0;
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
  /** Current spring-arm length along its path (m): snaps shorter, eases longer. */
  private armLength = Infinity;
  private portalMargin = 0;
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

  /** Where the character faces (radians, same convention as yaw). */
  get bodyYaw() {
    return this.yaw + this.bodyOffset;
  }

  /**
   * Per frame: `engaged` = the player is pressing a move/jump/crouch/walk key or attacking. Engaged (or within bodyHold
   * s of it) the body turns to the camera's facing and follows it; otherwise mouse look orbits around the body.
   */
  turnBody(dt: number, engaged: boolean) {
    if (engaged) this.bodyHoldLeft = cameraTuning.bodyHold;
    else this.bodyHoldLeft = Math.max(0, this.bodyHoldLeft - dt);
    this.freeLook = this.bodyHoldLeft <= 0;
    if (this.freeLook) return;
    // Shortest way round, then ease toward 0
    const o = Math.atan2(Math.sin(this.bodyOffset), Math.cos(this.bodyOffset));
    const k = Math.exp(-cameraTuning.bodyTurnRate * dt);
    this.bodyOffset = Math.abs(o) < 1e-3 ? 0 : o * k;
    this.bodyPitch = this.pitch + (this.bodyPitch - this.pitch) * k;
  }

  look(dx: number, dy: number) {
    const turn = dx * cameraTuning.sensitivity;
    this.yaw -= turn;
    if (this.freeLook) this.bodyOffset += turn; // the body stays put
    this.pitch = THREE.MathUtils.clamp(this.pitch - (cameraTuning.invertY ? -dy : dy) * cameraTuning.sensitivity, -1.4, 1.2);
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
    const baseD = t.pivotHeight / (-this.feetNdc * tanHalf) + this.dolly;
    // Optional zoom-in: pull the arm (and the shoulder offset solved from it) in toward the pivot.
    const z = THREE.MathUtils.clamp(this.zoom, 0, 1);
    const d = z > 0 ? THREE.MathUtils.lerp(baseD, Math.min(baseD, ZOOM_MIN_DISTANCE), z) : baseD;
    this.crouchOffset += (this.crouchTarget - this.crouchOffset) * Math.min(1, dt * 12);
    // Character at depth d projects to `frame` when shifted by frame * half-width at that depth.
    const s = this.frame * d * tanHalf * (cam.aspect > 0 && Number.isFinite(cam.aspect) ? cam.aspect : 1);
    this.distance = d;
    this.shoulder = s;

    this.pivot.set(feet.x, feet.y + t.pivotHeight - this.crouchOffset, feet.z);
    this.back.set(0, 0, 1).applyEuler(this.euler.set(this.pitch, this.yaw, 0));
    this.right.set(1, 0, 0).applyEuler(this.euler.set(0, this.yaw, 0));
    const arm = this.back.multiplyScalar(d).addScaledVector(this.right, -s);

    // Spring arm: pull in toward the pivot if the camera would end up inside geometry. The arm's free length is
    // measured along its path (through a portal it continues from the exit). It pulls in at once (never into a
    // wall) and lets out over time (armEaseOut), so the camera doesn't jump back when the arm clears an edge.
    this.through = null;
    const L = arm.length();
    const crossing = this.portals?.cross(this.pivot, this.end.copy(this.pivot).add(arm));
    const reach = crossing ? crossing.t : 1;
    const hit = this.physics.shapeCast(this.pivot, { c1: ORIGIN, c2: ORIGIN, radius: t.probeRadius }, this.end.copy(arm).multiplyScalar(reach), this.mask);
    const blocked = !!hit && Number.isFinite(hit.fraction);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    let free = blocked ? Math.max(hit!.fraction * reach - 0.02, 0) * L : L;
    // Through a portal: the length before the plane, and the last spot on this side that keeps PORTAL_MARGIN off it
    let link: PortalLink | null = null;
    let atPlane = 0;
    let nearSide = 0;
    let at: THREE.Vector3 | null = null;
    let restDir: THREE.Vector3 | null = null;
    if (crossing && !blocked) {
      link = crossing.link;
      atPlane = reach * L;
      // How far past the plane the camera is, per meter along the arm. Closer than PORTAL_MARGIN to the plane, which
      // side the camera is on is a rounding error (a view from the wrong side: the room seen from outside, the far
      // zone's other side), so the camera stays on this side, short of the plane, until it can be that far past it.
      const nz = Math.max(Math.abs(PORTAL_NORMAL.set(0, 0, 1).transformDirection(link.matrix).dot(arm) / Math.max(L, 1e-6)), 1e-3);
      const margin = PORTAL_MARGIN / nz;
      nearSide = Math.max(atPlane - margin, 0);
      at = this.end.copy(this.pivot).addScaledVector(arm, reach).applyMatrix4(link.xf);
      const rest = arm.clone().multiplyScalar(1 - reach).applyQuaternion(link.turn);
      const hit2 = this.physics.shapeCast(at, { c1: ORIGIN, c2: ORIGIN, radius: t.probeRadius }, rest, this.mask);
      const f2 = hit2 && Number.isFinite(hit2.fraction) ? Math.max(hit2.fraction - 0.02 / Math.max((1 - reach) * L, 1e-6), 0) : 1;
      const beyond = (1 - reach) * L * f2;
      free = beyond >= margin ? atPlane + beyond : nearSide;
      restDir = rest.normalize();
      this.portalMargin = margin;
    }
    // Ease out, snap in
    if (!(this.armLength <= free) || !Number.isFinite(this.armLength)) this.armLength = free;
    else this.armLength += (free - this.armLength) * Math.min(1, dt * t.armEaseOut);
    const len = this.armLength;
    if (link && at && restDir && len >= atPlane + this.portalMargin) {
      cam.position.copy(at).addScaledVector(restDir, len - atPlane);
      cam.quaternion.premultiply(link.turn);
      this.through = link;
    } else {
      const along = link ? Math.min(len, nearSide) : len;
      cam.position.copy(this.pivot).addScaledVector(arm, along / Math.max(L, 1e-6));
    }
    if (this.waterTop) clampCameraAboveWater(cam, this.waterTop);
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
