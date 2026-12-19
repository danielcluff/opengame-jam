// Conversation staging and camera. When a conversation starts the companion floats to a spot in front of the
// player, facing them, and the camera blends from the gameplay rig into film-style coverage:
//   speaker  over the player's shoulder onto the companion (companion lines, and while the wheel is up)
//   player   over the companion's shoulder onto the player (the player's own lines)
//   two      wide two-shot from the side (narration, other speakers)
//   door     wide two-shot from behind the pair with a doorway centered between them (a line tagged #shot:door in
//            Ink, when the stage was given that doorway's center; falls back to two without one)
//   reveal   establishing pull-back (a line tagged #shot:reveal, e.g. the hub bottom arrival): holds a long-lens
//            shot on a destination doorway, then zooms out and pulls back into a wide two-shot behind the pair with
//            the route/door up ahead in frame (needs the stage's reveal target; falls back to two without one)
//   focus    a line tagged #shot:focus holds a long lens on a distant landmark (the same target) for the whole line,
//            camera perched behind and above the pair, slowly pushing in (e.g. GC's destination platform)
//   gcArrival  Garbage Collection entry: the companion is parked front-left of the player's entry facing and the
//            player turns toward them; the camera pans left into a wide shot with the companion on the left third
//            and the streams/arena in the distance across the middle and right
// Shots cut on line changes and keep to one side of the line between the two (the 180° rule), chosen at the
// start: the side the gameplay camera is on, unless the other side has more room. Each shot pushes in slowly
// from the near speaker's eye height, with a subtle lateral drift. A conversation depth of field (engine
// conversationPost, applied in the post pass) focuses on the speaker: the near character's shoulder/head in the
// foreground of an over-the-shoulder shot softens into a bokeh blur while the speaker stays sharp, and the
// background falls off gently. Camera positions are pulled in front of walls (shape cast from the subject).
// Ending blends back to the rig and fades the depth of field out.

import * as THREE from 'three/webgpu';
import { conversationPost } from '@game/engine';
import type { Physics, Vec3 } from '@game/box3d-wasm';
import { HEAD_Y, type Companion } from '../companion';
import type { DialogueLine } from './dialogue';

export const convCameraTuning = {
  /** Seconds to blend from the gameplay camera into the first shot, and back out at the end. */
  blendIn: 0.8,
  blendOut: 0.6,
  /** Companion distance in front of the player (m). */
  distance: 2.6,
  /** Over-the-shoulder camera: behind and beside the near character's eyes (m), and at their eye level (+ up m).
   * The reverse shot (the player speaking, over the companion's shoulder) uses its own side/back because the
   * companion is wider than a shoulder. */
  otsBack: 1.75,
  otsBackReverse: 1.75,
  otsSide: 1.05,
  otsSideReverse: 1.5,
  otsUp: 0.03,
  otsFov: 27,
  twoFov: 40,
  /** Door two-shot (`#shot:door`): distance behind the pair's midpoint, camera lift and look-down (m), lens (deg). */
  doorBack: 4,
  doorUp: 0.15,
  doorDrop: 0.2,
  doorFov: 40,
  /** Focus (`#shot:focus`): hold a long lens on a distant landmark for the whole line (no pull-back). */
  focusBack: 6.0,
  focusSide: 1.6,
  focusUp: 5.0,
  focusFov: 10,
  focusPush: 1.4,
  focusPushTime: 7.0,
  focusDofAmount: 0.12,
  /** Reveal (`#shot:reveal`): hold on the destination from a long lens, then pull back/out to a wide two-shot. */
  revealHold: 1.0,
  revealTime: 3.2,
  revealFovIn: 26,
  /** Start shot position behind/beside/above the pair midpoint (m). */
  revealStartBack: 2.8,
  revealStartSide: 0.6,
  revealStartUp: 0.4,
  /** End two-shot position behind/beside/above the midpoint (m) and where it looks (m along the pair's facing, m up). */
  revealBack: 6,
  revealSide: 5,
  revealUp: -1.5,
  revealLookAhead: 8,
  revealLookUp: 2,
  revealFovOut: 56,
  dofRevealAmount: 0.35,
  /** Subject's horizontal position on screen (NDC), on the side away from the near shoulder. Lower = the shoulder sits nearer the edge. */
  frameX: 0.08,
  /** Speaker's eyes vertical position on screen (NDC), a little above center so the dialogue panel stays clear. */
  frameY: 0.15,
  /** Slow push-in per shot (m over pushTime seconds), and a gentle sideways drift (m) so the shot breathes. */
  push: 0.42,
  pushTime: 6.5,
  drift: 0.02,
  /** Player eye height above the feet (m). */
  playerEye: 1.55,
  /** Depth of field around the focused speaker (metres along the view axis): foreground/near and background/far falloff. */
  dofNearStart: 0.55,
  dofNearEnd: 2.2,
  dofFarStart: 1.3,
  dofFarEnd: 6,
  /** Bokeh disk radius at full near/far blur (fraction of view height). */
  dofNearRadius: 0.018,
  dofFarRadius: 0.007,
  /** Wide two-shot: keep both speakers sharp, only soften the background (scale of the depth-of-field amount). */
  dofTwoAmount: 0.6,
  /** Armory/Garbage Collection beat (`hub_armory_dialog`): the player faces the gateway and the companion floats out
   *  over the void on the sight line to it; camera behind the player's shoulder framing both plus the gateway. */
  gatewayBlendIn: 1.6,
  gatewayCompanionDist: 6.1,
  gatewayCompanionLift: 0.32,
  gatewayBack: 1.75,
  gatewaySide: 1.18,
  gatewayUp: 0.2,
  gatewayFov: 38,
  gatewayPitchBias: 0,
  dofGatewayAmount: 0.22,
  /** Garbage Collection arrival cutscene: park the companion this many degrees left of the player's entry facing
   *  (the player turns to face them), then pan left into a wide shot with the companion on the left third. */
  gcArriveTurn: 85,
  gcArriveDistance: 2.3,
  gcArriveBack: 0.75,
  gcArriveSide: -1.0,
  gcArriveUp: -0.05,
  gcArriveFov: 43,
  gcArriveFrameX: -0.44,
  gcArriveFrameY: -0.05,
  gcArriveBlendIn: 1.8,
  gcArrivePush: 0.3,
  gcArrivePushTime: 8,
  gcArriveDrift: 0.015,
  gcArriveDof: 0.34,
};

export type Shot = 'speaker' | 'player' | 'two' | 'door' | 'reveal' | 'focus' | 'gateway' | 'gcArrival';

export interface ConversationContext {
  /** Center of a doorway for `#shot:door` lines. */
  doorPoint?: THREE.Vector3 | null;
  /** Destination doorway/landmark for `#shot:reveal` and `#shot:focus` lines. */
  revealTarget?: THREE.Vector3 | null;
  /**
   * Armory/gateway conversation: turn the player toward this objective, float the companion out off the roof on its
   * sight line (over the void), and use the gateway shot looking over the player's shoulder with the gateway below.
   */
  gatewayTarget?: THREE.Vector3 | null;
  /**
   * Garbage Collection arrival cutscene: park the companion front-left of the player's entry facing (the caller
   * turns the player toward them) and use the gcArrival wide shot showing the viewer the route ahead.
   */
  gcArrival?: boolean;
}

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
  /** Center of the doorway framed between the pair on a `#shot:door` line, or null (falls back to `two`). */
  private doorPoint: THREE.Vector3 | null = null;
  /** Destination shown before the pull-back on a `#shot:reveal` line, or null (falls back to `two`). */
  private revealTarget: THREE.Vector3 | null = null;
  /** Objective framed in the background of the armory gateway shot, or null for ordinary conversations. */
  private gatewayTarget: THREE.Vector3 | null = null;
  /** Garbage Collection entry: companion front-left, wide shot with the route ahead. */
  private gcArrival = false;
  private talking = false;
  private blend = 1;
  private blendDur = 1;
  private from: Pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 60 };
  private shotTime = 0;
  private lastLine: DialogueLine | null = null;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private pose: Pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 60 };
  /** World point the conversation lens focuses on (the photographed speaker's eyes). */
  private focusPoint = new THREE.Vector3();
  private tmpFocus = new THREE.Vector3();
  private tmpForward = new THREE.Vector3();

  constructor(
    private physics: Physics,
    private companion: Companion,
    private camera: THREE.PerspectiveCamera,
  ) {}

  /** Conversation started: park the companion in front of the player and start blending in. */
  begin(feet: Vec3, viewYaw: number, context: ConversationContext = {}) {
    const t = convCameraTuning;
    this.doorPoint = context.doorPoint ? context.doorPoint.clone() : null;
    this.revealTarget = context.revealTarget ? context.revealTarget.clone() : null;
    this.gatewayTarget = context.gatewayTarget ? context.gatewayTarget.clone() : null;
    this.gcArrival = context.gcArrival === true;
    const eye = this.eyeOverride ? this.eyeOverride.clone() : new THREE.Vector3(feet.x, feet.y + t.playerEye, feet.z);
    let spot: THREE.Vector3;
    let yaw = viewYaw;
    if (this.gcArrival) {
      // Park the companion front-left of the player's entry facing; the caller turns the player toward them.
      yaw = viewYaw + THREE.MathUtils.degToRad(t.gcArriveTurn);
      const dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      const hit = this.physics.raycast(eye, dir.clone().multiplyScalar(t.gcArriveDistance + 0.4), this.mask);
      const dist = hit ? Math.max(0.8, hit.fraction * (t.gcArriveDistance + 0.4) - 0.4) : t.gcArriveDistance;
      spot = eye.clone().addScaledVector(dir, dist);
      spot.y -= HEAD_Y;
      this.companion.park(spot, yaw + Math.PI);
    } else if (this.gatewayTarget) {
      // Player faces the gateway; companion floats out over the void on the camera→gateway sight line so the
      // gateway sits directly behind/below him in the over-the-shoulder shot.
      const dx = this.gatewayTarget.x - feet.x;
      const dz = this.gatewayTarget.z - feet.z;
      const len = Math.hypot(dx, dz) || 1;
      const u = new THREE.Vector3(dx / len, 0, dz / len);
      yaw = Math.atan2(-u.x, -u.z);
      const right = new THREE.Vector3().crossVectors(u, UP).normalize(); // camera's right (over the player's shoulder)
      const cam = eye
        .clone()
        .addScaledVector(u, -t.gatewayBack)
        .addScaledVector(right, t.gatewaySide)
        .addScaledVector(UP, t.gatewayUp);
      const camGround = cam.clone().setY(0);
      const sight = this.gatewayTarget.clone().setY(0).sub(camGround).normalize();
      const head = camGround.clone().addScaledVector(sight, t.gatewayCompanionDist);
      head.y = eye.y + t.gatewayCompanionLift;
      // Face back toward the player/camera.
      const toPlayer = new THREE.Vector3(eye.x - head.x, 0, eye.z - head.z).normalize();
      const faceYaw = Math.atan2(-toPlayer.x, -toPlayer.z);
      spot = head.clone().setY(head.y - HEAD_Y);
      this.companion.park(spot, faceYaw);
    } else {
      // First clear spot, trying straight ahead (where the player looks), then fanning out
      let found: THREE.Vector3 | null = null;
      for (const deg of [0, 35, -35, 70, -70, 110, -110, 150, -150, 180]) {
        yaw = viewYaw + THREE.MathUtils.degToRad(deg);
        const dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
        const ray = dir.clone().multiplyScalar(t.distance + 0.4);
        if (!this.physics.raycast(eye, ray, this.mask)) {
          found = eye.clone().addScaledVector(dir, t.distance);
          break;
        }
      }
      if (!found) {
        // Boxed in: as far as it fits straight ahead
        yaw = viewYaw;
        const dir = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
        const hit = this.physics.raycast(eye, dir.clone().multiplyScalar(t.distance), this.mask);
        found = eye.clone().addScaledVector(dir, Math.max(0.8, (hit ? hit.fraction : 1) * t.distance - 0.4));
      }
      // Root so the eyes are level with the player's; facing back at the player
      found.y -= HEAD_Y;
      spot = found;
      this.companion.park(spot, yaw + Math.PI);
    }

    this.a.copy(eye);
    this.b.copy(spot).setY(spot.y + HEAD_Y);
    this.focusPoint.copy(this.b);
    this.side = this.gatewayTarget ? 1 : this.chooseSide();
    this.capture(this.from);
    this.blend = 0;
    this.blendDur = this.gatewayTarget ? t.gatewayBlendIn : this.gcArrival ? t.gcArriveBlendIn : t.blendIn;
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
    if (!this.active) {
      conversationPost.amount.value = 0; // no conversation: depth of field off
      return;
    }
    const t = convCameraTuning;
    this.blend = Math.min(1, this.blend + dt / this.blendDur);
    if (!this.talking) {
      // Blending out toward wherever the rig put the camera this frame
      this.capture(this.pose);
      this.apply(this.from, this.pose, ease(this.blend));
      this.updateDof(1 - ease(this.blend));
      if (this.blend >= 1) {
        this.active = false;
        this.shot = null;
        conversationPost.amount.value = 0;
      }
      return;
    }
    if (this.eyeOverride) this.a.copy(this.eyeOverride);
    else this.a.set(feet.x, feet.y + t.playerEye, feet.z);
    this.companion.head(this.b);
    if (line !== this.lastLine) {
      this.lastLine = line;
      const shot = this.gatewayTarget ? 'gateway' : this.gcArrival ? 'gcArrival' : shotFor(line, this.companion.name, playerName);
      if (shot !== this.shot) {
        this.shot = shot;
        this.shotTime = 0; // cut (during the blend in, the blend just retargets)
      }
      if (line && line.speaker?.toLowerCase() === this.companion.name.toLowerCase()) this.companion.speak(0.75 + line.text.length / 70);
    }
    this.shotTime += dt;
    this.shotPose(this.shot ?? 'two', this.pose);
    if (this.blend < 1) this.apply(this.from, this.pose, ease(this.blend));
    else this.apply(this.pose, this.pose, 1);
    this.updateDof(this.blend < 1 ? ease(this.blend) : 1);
  }

  /** Drive the post-pass depth of field: focus on the photographed subject, blur foreground shoulder and background. */
  private updateDof(amount: number) {
    const t = convCameraTuning;
    const cam = this.camera;
    this.tmpForward.set(0, 0, -1).applyQuaternion(cam.quaternion);
    const focus = Math.max(0.3, this.tmpForward.dot(this.tmpFocus.copy(this.focusPoint).sub(cam.position)));
    const u = conversationPost;
    u.amount.value = amount * (this.shot === 'gcArrival' ? t.gcArriveDof : this.shot === 'focus' ? t.focusDofAmount : this.shot === 'reveal' ? t.dofRevealAmount : this.shot === 'gateway' ? t.dofGatewayAmount : this.shot === 'two' || this.shot === 'door' ? t.dofTwoAmount : 1);
    u.focus.value = focus;
    u.nearStart.value = t.dofNearStart;
    u.nearEnd.value = t.dofNearEnd;
    u.farStart.value = t.dofFarStart;
    u.farEnd.value = t.dofFarEnd;
    u.nearRadius.value = t.dofNearRadius;
    u.farRadius.value = t.dofFarRadius;
  }

  state() {
    return {
      active: this.active,
      talking: this.talking,
      shot: this.shot,
      side: this.side,
      blend: +this.blend.toFixed(2),
      dof: +conversationPost.amount.value.toFixed(2),
      focus: +conversationPost.focus.value.toFixed(2),
    };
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
    if (shot === 'gcArrival') {
      // Wide establishing shot from behind-left of the player: park the companion at the left third and lower
      // third, leaving the middle/right of the frame open on the streams and arena in the distance.
      const right = new THREE.Vector3().crossVectors(u, UP).normalize();
      const subject = this.b.clone();
      const pushIn = t.gcArrivePush * ease(Math.min(1, this.shotTime / t.gcArrivePushTime));
      const drift = Math.sin(this.shotTime * 0.35) * t.gcArriveDrift;
      const pos = this.a
        .clone()
        .addScaledVector(u, -t.gcArriveBack + pushIn)
        .addScaledVector(right, t.gcArriveSide + drift)
        .addScaledVector(UP, t.gcArriveUp);
      const dir = subject.clone().sub(pos);
      let yaw = Math.atan2(-dir.x, -dir.z);
      let pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
      const tanV = Math.tan(THREE.MathUtils.degToRad(t.gcArriveFov / 2));
      const camRight = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      const s = Math.sign(camRight.dot(right)) || 1;
      yaw += s * Math.atan(t.gcArriveFrameX * tanV * this.camera.aspect);
      pitch -= Math.atan(t.gcArriveFrameY * tanV);
      if (probeOnly) return 1;
      this.focusPoint.copy(subject);
      out.pos.copy(pos);
      out.quat.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
      out.fov = t.gcArriveFov;
      return 1;
    }
    if (shot === 'gateway' && this.gatewayTarget) {
      // Over the player's shoulder (camera behind and to the side) toward the companion floating over the void on
      // the camera→gateway sight line; aim between companion and gateway so the gateway sits below him in frame.
      const right = new THREE.Vector3().crossVectors(u, UP).normalize();
      const subject = this.b;
      const pos = this.a
        .clone()
        .addScaledVector(u, -t.gatewayBack)
        .addScaledVector(right, t.gatewaySide)
        .addScaledVector(UP, t.gatewayUp);
      const dx = this.gatewayTarget.x - pos.x;
      const dz = this.gatewayTarget.z - pos.z;
      const yaw = Math.atan2(-dx, -dz);
      const compPitch = Math.atan2(subject.y - pos.y, Math.hypot(subject.x - pos.x, subject.z - pos.z));
      const gatePitch = Math.atan2(this.gatewayTarget.y - pos.y, Math.hypot(dx, dz));
      const pitch = (compPitch + gatePitch) / 2 + THREE.MathUtils.degToRad(t.gatewayPitchBias);
      if (!probeOnly) {
        pos.addScaledVector(new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), push * 0.35);
        pos.addScaledVector(right, Math.sin(this.shotTime * 0.45) * t.drift);
      }
      // Keep the camera inside the bay/out of geometry behind the player; normally clear.
      const arm = pos.clone().sub(this.a);
      const hit = this.physics.shapeCast(this.a, { c1: ORIGIN, c2: ORIGIN, radius: PROBE }, arm, this.mask);
      const f = hit ? Math.max(hit.fraction - 0.03, 0) : 1;
      if (probeOnly) return f;
      this.focusPoint.copy(subject);
      out.pos.copy(this.a).addScaledVector(arm, f);
      out.quat.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
      out.fov = t.gatewayFov;
      return f;
    }
    if (shot === 'focus' && this.revealTarget) {
      // Hold a long lens on a distant landmark for the whole line: camera perched behind and above the pair,
      // offset to the side for a diagonal composition, pushing in slowly while the landmark stays centered.
      const mid = this.a.clone().add(this.b).multiplyScalar(0.5);
      const to = this.revealTarget.clone().sub(mid);
      const horiz = new THREE.Vector3(to.x, 0, to.z).normalize();
      const right = new THREE.Vector3().crossVectors(horiz, UP).normalize();
      const k = ease(Math.min(1, this.shotTime / t.focusPushTime));
      const pos = mid
        .clone()
        .addScaledVector(horiz, -(t.focusBack - t.focusPush * k))
        .addScaledVector(right, t.focusSide + Math.sin(this.shotTime * 0.35) * t.drift)
        .addScaledVector(UP, t.focusUp);
      if (probeOnly) return 1;
      this.focusPoint.copy(this.revealTarget);
      out.pos.copy(pos);
      out.quat.setFromEuler(this.lookEuler(pos, this.revealTarget));
      out.fov = t.focusFov;
      return 1;
    }
    if (shot === 'reveal' && this.revealTarget) {
      // Hold on the destination doorway up the route, then pull back and widen into a two-shot behind the pair.
      const mid = this.a.clone().add(this.b).multiplyScalar(0.5);
      const right = u.clone().cross(UP).normalize();
      const p0 = mid.clone().addScaledVector(u, -t.revealStartBack).addScaledVector(right, t.revealStartSide).addScaledVector(UP, t.revealStartUp);
      const p1 = mid.clone().addScaledVector(u, -t.revealBack).addScaledVector(right, t.revealSide).addScaledVector(UP, t.revealUp);
      // Subtle breathing drift once settled.
      p1.addScaledVector(right, Math.sin(this.shotTime * 0.4) * t.drift);
      const k = ease(Math.min(1, Math.max(0, this.shotTime - t.revealHold) / t.revealTime));
      const look1 = mid.clone().addScaledVector(u, t.revealLookAhead).addScaledVector(UP, t.revealLookUp);
      const q0 = new THREE.Quaternion().setFromEuler(this.lookEuler(p0, this.revealTarget));
      const q1 = new THREE.Quaternion().setFromEuler(this.lookEuler(p1, look1));
      if (probeOnly) return 1;
      this.focusPoint.copy(mid);
      out.pos.lerpVectors(p0, p1, k);
      out.quat.slerpQuaternions(q0, q1, k);
      out.fov = THREE.MathUtils.lerp(t.revealFovIn, t.revealFovOut, k);
      return 1;
    }
    if (shot === 'door' && this.doorPoint) {
      // Both characters from behind their midpoint, on the line through the doorway: the door sits centered
      // between them in the background while they face each other across the frame.
      subject = this.a.clone().add(this.b).multiplyScalar(0.5);
      const away = subject.clone().sub(this.doorPoint).setY(0);
      if (away.lengthSq() < 1e-4) away.set(0, 0, 1);
      away.normalize();
      fov = t.doorFov;
      pos = subject.clone().addScaledVector(away, t.doorBack - push).addScaledVector(UP, t.doorUp);
      subject.y -= t.doorDrop;
      frameX = 0;
    } else if (shot === 'two' || (shot === 'door' && !this.doorPoint)) {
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
      const reverse = shot === 'player';
      fov = t.otsFov;
      pos = near
        .clone()
        .addScaledVector(toSubject, -(reverse ? t.otsBackReverse : t.otsBack) + push)
        .addScaledVector(n, reverse ? t.otsSideReverse : t.otsSide)
        .addScaledVector(UP, t.otsUp);
      // Gentle sideways drift so the shot breathes instead of sitting on a tripod.
      if (!probeOnly) pos.addScaledVector(n, Math.sin(this.shotTime * 0.55) * t.drift);
    }
    // Pull in front of geometry (cast from the subject out to the camera)
    const arm = pos.clone().sub(subject);
    const hit = this.physics.shapeCast(subject, { c1: ORIGIN, c2: ORIGIN, radius: PROBE }, arm, this.mask);
    const f = hit ? Math.max(hit.fraction - 0.03, 0) : 1;
    if (probeOnly) return f;
    this.focusPoint.copy(subject);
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

  /** Euler (pitch, yaw, 0) looking from `pos` toward `target`, matching the game camera's YXZ convention. */
  private lookEuler(pos: THREE.Vector3, target: THREE.Vector3) {
    const dir = target.clone().sub(pos);
    const yaw = Math.atan2(-dir.x, -dir.z);
    const pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z));
    return new THREE.Euler(pitch, yaw, 0, 'YXZ');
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

/** Which shot a line gets: `#shot:door` frames both with a doorway, `#shot:reveal` pulls back from the destination
 * to a wide two-shot, the companion's lines are on the companion, the player's on the player. */
export function shotFor(line: DialogueLine | null, companionName: string, playerName: string): Shot {
  if (!line?.speaker) return line?.text ? 'two' : 'speaker'; // choices with no line: on the companion
  if (line.tags.some((tag) => /^shot:\s*reveal$/i.test(tag.trim()))) return 'reveal';
  if (line.tags.some((tag) => /^shot:\s*focus$/i.test(tag.trim()))) return 'focus';
  if (line.tags.some((tag) => /^shot:\s*door$/i.test(tag.trim()))) return 'door';
  const s = line.speaker.toLowerCase();
  if (s === companionName.toLowerCase()) return 'speaker';
  if (s === playerName.toLowerCase()) return 'player';
  return 'two';
}
