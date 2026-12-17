// Conversation staging and camera. When a conversation starts the companion floats to a spot in front of the
// player, facing them, and the camera blends from the gameplay rig into film-style coverage:
//   speaker  over the player's shoulder onto the companion (companion lines, and while the wheel is up)
//   player   over the companion's shoulder onto the player (the player's own lines)
//   two      wide two-shot from the side (narration, other speakers)
// Shots cut on line changes and keep to one side of the line between the two (the 180° rule), chosen at the
// start: the side the gameplay camera is on, unless the other side has more room. Each shot pushes in slowly.
// Camera positions are pulled in front of walls (shape cast from the subject). Ending blends back to the rig.

import * as THREE from 'three/webgpu';
import type { Physics, Vec3 } from '@game/box3d-wasm';
import { HEAD_Y, type Companion } from '../companion';
import type { DialogueLine } from './dialogue';

export const convCameraTuning = {
  /** Seconds to blend from the gameplay camera into the first shot, and back out at the end. */
  blendIn: 0.8,
  blendOut: 0.6,
  /** Companion distance in front of the player (m). */
  distance: 2.6,
  /** Over-the-shoulder camera: behind and beside the near character's eyes, and above them (m). */
  otsBack: 2.2,
  otsSide: 1.3,
  otsUp: 0.12,
  otsFov: 30,
  twoFov: 42,
  /** Subject's horizontal position on screen (NDC), on the side away from the near shoulder. Lower = the shoulder sits nearer the edge. */
  frameX: 0.2,
  /** Speaker's eyes vertical position on screen (NDC). */
  frameY: 0.22,
  /** Slow push-in per shot (m over pushTime seconds). */
  push: 0.35,
  pushTime: 7,
  /** Player eye height above the feet (m). */
  playerEye: 1.55,
};

export type Shot = 'speaker' | 'player' | 'two';

interface Pose {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  fov: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const ORIGIN = { x: 0, y: 0, z: 0 };
const PROBE = 0.15;
const ease = (t: number) => t * t * (3 - 2 * t);

export class ConversationStage {
  /** Running (including the blend out). */
  active = false;
  shot: Shot | null = null;
  /** Side of the line the camera keeps to (+1 / -1). */
  side = 1;
  /** Collision mask for the camera probe and the companion's line of sight. */
  mask = 0xffffffff;
  /** When set, where the player's eyes are for framing (the opening cutscene seats her on the bed away from the
   * logical standing spot). Cleared for normal conversations. */
  eyeOverride: THREE.Vector3 | null = null;
  private talking = false;
  private blend = 1;
  private blendDur = 1;
  private from: Pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 60 };
  private shotTime = 0;
  private lastLine: DialogueLine | null = null;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private pose: Pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 60 };

  constructor(
    private physics: Physics,
    private companion: Companion,
    private camera: THREE.PerspectiveCamera,
  ) {}

  /** Conversation started: park the companion in front of the player and start blending in. */
  begin(feet: Vec3, viewYaw: number) {
    const t = convCameraTuning;
    const eye = this.eyeOverride ? this.eyeOverride.clone() : new THREE.Vector3(feet.x, feet.y + t.playerEye, feet.z);
    // First clear spot, trying straight ahead (where the player looks), then fanning out
    let spot: THREE.Vector3 | null = null;
    let yaw = viewYaw;
    for (const deg of [0, 35, -35, 70, -70, 110, -110, 150, -150, 180]) {
      yaw = viewYaw + THREE.MathUtils.degToRad(deg);
      const dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      const ray = dir.clone().multiplyScalar(t.distance + 0.4);
      if (!this.physics.raycast(eye, ray, this.mask)) {
        spot = eye.clone().addScaledVector(dir, t.distance);
        break;
      }
    }
    if (!spot) {
      // Boxed in: as far as it fits straight ahead
      yaw = viewYaw;
      const dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      const hit = this.physics.raycast(eye, dir.clone().multiplyScalar(t.distance), this.mask);
      spot = eye.clone().addScaledVector(dir, Math.max(0.8, (hit ? hit.fraction : 1) * t.distance - 0.4));
    }
    // Root so the eyes are level with the player's; facing back at the player
    spot.y -= HEAD_Y;
    this.companion.park(spot, yaw + Math.PI);

    this.a.copy(eye);
    this.b.copy(spot).setY(spot.y + HEAD_Y);
    this.side = this.chooseSide();
    this.capture(this.from);
    this.blend = 0;
    this.blendDur = t.blendIn;
    this.shot = null;
    this.lastLine = null;
    this.talking = true;
    this.active = true;
  }

  /** Conversation over: companion back to following, camera blends back to the rig. */
  end() {
    if (!this.talking) return;
    this.talking = false;
    this.companion.release();
    this.capture(this.from);
    this.blend = 0;
    this.blendDur = convCameraTuning.blendOut;
  }

  /**
   * Per rendered frame, after the gameplay rig has placed the camera: overrides it while a conversation runs
   * (and blends back out after). `line` is the line on screen; the shot follows its speaker.
   */
  render(dt: number, feet: Vec3, line: DialogueLine | null, playerName: string) {
    if (!this.active) return;
    const t = convCameraTuning;
    this.blend = Math.min(1, this.blend + dt / this.blendDur);
    if (!this.talking) {
      // Blending out toward wherever the rig put the camera this frame
      this.capture(this.pose);
      this.apply(this.from, this.pose, ease(this.blend));
      if (this.blend >= 1) {
        this.active = false;
        this.shot = null;
      }
      return;
    }
    if (this.eyeOverride) this.a.copy(this.eyeOverride);
    else this.a.set(feet.x, feet.y + t.playerEye, feet.z);
    this.companion.head(this.b);
    if (line !== this.lastLine) {
      this.lastLine = line;
      const shot = shotFor(line, this.companion.name, playerName);
      if (shot !== this.shot) {
        this.shot = shot;
        this.shotTime = 0; // cut (during the blend in, the blend just retargets)
      }
      if (line && line.speaker?.toLowerCase() === this.companion.name.toLowerCase()) this.companion.speak(0.4 + line.text.length / 70);
    }
    this.shotTime += dt;
    this.shotPose(this.shot ?? 'two', this.pose);
    if (this.blend < 1) this.apply(this.from, this.pose, ease(this.blend));
    else this.apply(this.pose, this.pose, 1);
  }

  state() {
    return { active: this.active, talking: this.talking, shot: this.shot, side: this.side, blend: +this.blend.toFixed(2) };
  }

  // -----------------------------------------------------------------------------------------------

  /** Keep the gameplay camera's side of the line, unless the other side gives the shots much more room. */
  private chooseSide() {
    const u = this.b.clone().sub(this.a).setY(0).normalize();
    const n = u.clone().cross(UP); // right of the player→companion line
    const camSide = Math.sign(this.camera.position.clone().sub(this.a).dot(n)) || 1;
    const room = (side: number) => {
      this.side = side;
      let sum = 0;
      for (const s of ['speaker', 'player', 'two'] as Shot[]) sum += this.shotPose(s, this.pose, true);
      return sum;
    };
    const mine = room(camSide);
    const other = room(-camSide);
    return other > mine + 0.6 ? -camSide : camSide;
  }

  /** Camera pose for a shot. Returns how much of the intended distance was clear (0..1). */
  private shotPose(shot: Shot, out: Pose, probeOnly = false): number {
    const t = convCameraTuning;
    const u = this.b.clone().sub(this.a).setY(0);
    const sep = Math.max(u.length(), 0.5);
    u.divideScalar(sep);
    const n = u.clone().cross(UP).multiplyScalar(this.side); // the camera's side of the line
    const push = t.push * ease(Math.min(1, this.shotTime / t.pushTime));
    let subject: THREE.Vector3;
    let pos: THREE.Vector3;
    let fov: number;
    let frameX = t.frameX;
    if (shot === 'two') {
      subject = this.a.clone().add(this.b).multiplyScalar(0.5);
      fov = t.twoFov;
      const tanH = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * this.camera.aspect;
      const d = sep / 2 / (0.55 * tanH) + 0.5 - push;
      pos = subject.clone().addScaledVector(n, d).addScaledVector(UP, 0.15);
      subject.y -= 0.2;
      frameX = 0;
    } else {
      // Over the near character's shoulder onto the subject
      const near = shot === 'speaker' ? this.a : this.b;
      subject = shot === 'speaker' ? this.b.clone() : this.a.clone();
      const toSubject = shot === 'speaker' ? u : u.clone().negate();
      fov = t.otsFov;
      pos = near.clone().addScaledVector(toSubject, -t.otsBack + push).addScaledVector(n, t.otsSide).addScaledVector(UP, t.otsUp);
    }
    // Pull in front of geometry (cast from the subject out to the camera)
    const arm = pos.clone().sub(subject);
    const hit = this.physics.shapeCast(subject, { c1: ORIGIN, c2: ORIGIN, radius: PROBE }, arm, this.mask);
    const f = hit ? Math.max(hit.fraction - 0.03, 0) : 1;
    if (probeOnly) return f;
    out.pos.copy(subject).addScaledVector(arm, f);
    out.fov = fov;
    // Look at the subject, then turn so it sits at (frameX, frameY) on screen, on the camera's side
    const tanV = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const dir = subject.clone().sub(out.pos);
    let yaw = Math.atan2(-dir.x, -dir.z);
    let pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    if (frameX) {
      // Screen right is (cos yaw, 0, -sin yaw); is the camera's side (n) on the right?
      const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      const s = Math.sign(right.dot(n)) || 1;
      yaw += s * Math.atan(frameX * tanV * this.camera.aspect); // turning left moves the subject right
    }
    pitch -= Math.atan(t.frameY * tanV);
    out.quat.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    return f;
  }

  private capture(out: Pose) {
    out.pos.copy(this.camera.position);
    out.quat.copy(this.camera.quaternion);
    out.fov = this.camera.fov;
  }

  private apply(from: Pose, to: Pose, k: number) {
    const cam = this.camera;
    cam.position.lerpVectors(from.pos, to.pos, k);
    cam.quaternion.slerpQuaternions(from.quat, to.quat, k);
    cam.rotation.setFromQuaternion(cam.quaternion, 'YXZ');
    const fov = from.fov + (to.fov - from.fov) * k;
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}

/** Which shot a line gets: the companion's lines are on the companion, the player's on the player. */
export function shotFor(line: DialogueLine | null, companionName: string, playerName: string): Shot {
  if (!line?.speaker) return line?.text ? 'two' : 'speaker'; // choices with no line: on the companion
  const s = line.speaker.toLowerCase();
  if (s === companionName.toLowerCase()) return 'speaker';
  if (s === playerName.toLowerCase()) return 'player';
  return 'two';
}
