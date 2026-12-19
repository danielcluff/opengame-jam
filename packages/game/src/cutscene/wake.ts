// Opening cutscene in the wake chamber: fade in from black on a top-down shot of her lying on the bed, cut to
// a diagonal shot from halfway up the room as she sits up on the edge, then the companion's first conversation
// (Ink `hub_intro`), then a short stand-up into normal play.
//
// The simulation is frozen while the cutscene runs (main gates the fixed tick and input). The player's logical
// position is already the standing spot on the floor beside the bed; the avatar is posed on the bed/edge by
// PlayerAvatar.updateCutscene() while this director drives the shot, the pose parameters and the fade overlay.

import * as THREE from 'three/webgpu';
import type { Entity, World } from '@game/engine';
import type { Player } from '../pmove';
import type { PlayerAvatar } from '../player-avatar';
import { HEAD_Y, type Companion } from '../companion';
import type { ThirdPersonCamera } from '../camera';
import type { ConversationStage } from '../dialogue/stage';
import type { Dialogue } from '../dialogue/dialogue';

export const wakeCutsceneTuning = {
  /** Seconds of fading in from black over the top-down shot. */
  fadeIn: 1.7,
  /** Beat on the top-down shot after the fade finishes before the cut. */
  topHold: 0.85,
  topFov: 34,
  /** Top-down camera height above the bed surface (m) at the end of its slow push-in... */
  topHeight: 4.8,
  /** ...and how much higher it starts. */
  topPush: 0.6,
  /** Companion pitch (rad) in the top-down shot: upright / level (looking straight ahead), not tilted at the camera or player. */
  companionTopTilt: 0,
  sitFov: 29,
  /** Beat after the cut before she starts to sit up. */
  sitDelay: 0.35,
  sitDuration: 2.3,
  /** Beat after she is sitting before the conversation starts. */
  sitSettle: 0.45,
  /** Stand-up blend at the end (as the conversation camera blends back to the gameplay rig). */
  outro: 0.8,
  /** Diagonal shot: camera offset from the bed center (m), height relative to the room's half height, and push-in. */
  // Camera on her left-front side (north-west of the bed) so we see her face as she sits up and looks at the companion.
  sitCam: { dx: -2.6, dz: 3.8, dyHalf: 0.12, push: 0.5 },
};

export type WakePhase = 'off' | 'top' | 'sit' | 'dialogue' | 'outro';
export type WakeShot = 'top' | 'sit';

export interface WakeLayout {
  centerX: number;
  centerZ: number;
  bedTop: number;
  bedHalfW: number;
  bedHalfL: number;
  floorY: number;
  roomTopY: number;
  halfY: number;
  /** World hip targets for lying on her back (head toward +Z) and sitting on the bed's west edge. */
  lyingHip: THREE.Vector3;
  seatedHip: THREE.Vector3;
  /** Where she stands after waking (floor beside the west edge) and the yaw she faces once up (south, the door). */
  standPos: THREE.Vector3;
  standYaw: number;
  /** Yaw she faces while sitting on the edge facing the companion (west, -X); also the conversation's view yaw. */
  seatedYaw: number;
  /** Where the companion hovers during the diagonal shot and the conversation (root position, facing her). */
  companionPos: THREE.Vector3;
  companionYaw: number;
  /** Where it hovers in the top-down shot (above the bed beside her, level / looking straight ahead). */
  companionTopPos: THREE.Vector3;
  companionTopYaw: number;
  /** Framing reference for the player's eyes while she is seated during the conversation. */
  seatedEye: THREE.Vector3;
  /** Center of the wake chamber door (for the last line's two-shot framing the doorway between them). */
  doorPoint: THREE.Vector3;
}

/** Avatar pose parameters for PlayerAvatar.updateCutscene. */
export interface WakeAvatarPose {
  /** World target for the hips while lying/sitting on the bed. */
  hip: THREE.Vector3;
  /** 0 = lying, 1 = seated on the edge. */
  sit: number;
  /** 0..1 turn toward the companion. */
  look: number;
  /** 0..1 blend from the bed pose to standing at the avatar root. */
  stand: number;
  /** Seconds (breathing / small motion). */
  time: number;
  /** Facing yaw while sitting on the edge (west) and once standing (south, toward the door). */
  seatedYaw: number;
  standYaw: number;
}

export interface WakeCutsceneDeps {
  player: Player;
  avatar: PlayerAvatar;
  companion: Companion;
  camera: THREE.PerspectiveCamera;
  rig: ThirdPersonCamera;
  stage: ConversationStage;
  dialogue: Dialogue;
  overlay: HTMLElement;
  /** Start the first conversation (hub_intro). Returns false if it couldn't start (no knot / story off / busy). */
  startDialogue: (knot: string) => boolean;
  /** Called when the cutscene is completely over (give control, start the tutorial prompts). */
  onFinished?: () => void;
  /** Knot the cutscene drops into. */
  knot?: string;
}

const UP = new THREE.Vector3(0, 1, 0);
const TOP_UP = new THREE.Vector3(1, 0, 0);
const LOOK_M = new THREE.Matrix4();
const ease = (t: number) => {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
};
const smooth = (x: number, a: number, b: number) => THREE.MathUtils.smoothstep(x, a, b);

/** Read the wake chamber's bed, floor and wall from the loaded zone. Null if the zone has no bed (not wake-chamber). */
export function readWakeLayout(world: World): WakeLayout | null {
  const zone = world.current;
  if (!zone) return null;
  const defs = new Map<string, Entity>();
  for (const { key, def } of world.entities()) {
    if (key.startsWith(zone.id + '/')) defs.set(def.id, def);
  }
  const bed = defs.get('bed-slab');
  if (!bed || bed.type !== 'box') return null;
  const floor = defs.get('floor');
  const wall = defs.get('wall');
  const [cx, by, cz] = bed.position;
  const [w, h, l] = bed.size;
  const bedTop = by + h / 2;
  const halfW = w / 2;
  const halfL = l / 2;
  const floorY = floor?.type === 'cylinder' ? floor.position[1] + (floor.height ?? 1) / 2 : bedTop - 1.172;
  const roomTopY = wall?.type === 'cylinder' ? wall.position[1] + (wall.height ?? 11) / 2 : floorY + 11;
  const halfY = (floorY + roomTopY) / 2;
  const door = defs.get('door');
  const doorPoint = door?.type === 'door'
    ? new THREE.Vector3(door.position[0], door.position[1] + door.size[1] / 2, door.position[2])
    : new THREE.Vector3(cx, floorY + 1.5, cz - 17);

  const seatZ = cz - 0.1;
  const lyingHip = new THREE.Vector3(cx, bedTop + 0.11, cz + 0.1);
  const seatedHip = new THREE.Vector3(cx - halfW + 0.08, bedTop + 0.11, seatZ);
  const standPos = new THREE.Vector3(cx - halfW - 0.48, floorY, seatZ);
  const standYaw = 0; // facing -Z (south, toward the door)
  const seatedYaw = Math.PI / 2; // facing -X (west, toward the companion on the edge)
  const seatedEye = new THREE.Vector3(cx - halfW - 0.02, bedTop + 0.82, seatZ);
  const companionPos = new THREE.Vector3(cx - 1.95, seatedEye.y + 0.08 - HEAD_Y, cz + 0.3);
  const companionYaw = -Math.PI / 2; // facing +X (toward her)
  // Top-down shot: hover low in the dark floor pocket between the bed's bottom edge and the red diagonal floor
  // strip (floor-strip-5) at the screen bottom-right. Keeping the model near bed height (center just below the
  // bed top) limits its perspective enlargement, so through the whole push-in it keeps a clear gap from the bed
  // edge above, the glowing strip to the lower-left, and the bottom/right screen edges.
  const companionTopPos = new THREE.Vector3(cx - 1.125, seatedEye.y - 0.93 - HEAD_Y, cz + 1.6);
  const companionTopYaw = -Math.PI / 2;
  return { centerX: cx, centerZ: cz, bedTop, bedHalfW: halfW, bedHalfL: halfL, floorY, roomTopY, halfY, lyingHip, seatedHip, standPos, standYaw, seatedYaw, companionPos, companionYaw, companionTopPos, companionTopYaw, seatedEye, doorPoint };
}

export class WakeCutscene {
  phase: WakePhase = 'off';
  /** Camera shot currently overriding the view (null while the conversation stage / rig owns the camera). */
  shot: WakeShot | null = null;
  t = 0;
  sit = 0;
  look = 0;
  stand = 0;
  fade = 0;
  /** Wall-clock seconds of the cutscene (breathing/head motion while sitting). */
  clock = 0;
  layout: WakeLayout | null = null;
  /** Dev preview: timeline stopped at the shown pose. */
  frozen = false;
  readonly knot: string;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly hip = new THREE.Vector3();

  constructor(private readonly deps: WakeCutsceneDeps) {
    this.knot = deps.knot ?? 'hub_intro';
  }

  get active() {
    return this.phase !== 'off';
  }

  /** Simulation, input and pause are held while the cutscene runs (including the conversation and the stand-up). */
  get blocking() {
    return this.phase !== 'off';
  }

  /** Black overlay up and HUD hidden, before the zone/menu settle (so the first visible frame is black). */
  prepare() {
    this.deps.overlay.style.opacity = '1';
    this.deps.overlay.style.display = 'block';
    document.body.classList.add('cutscene');
    this.fade = 1;
  }

  /** Drop the black overlay without running the cutscene (start aborted / cancelled). */
  abort() {
    this.phase = 'off';
    this.shot = null;
    this.frozen = false;
    this.t = 0;
    this.setFade(0);
    this.deps.stage.eyeOverride = null;
    this.deps.companion.release();
    this.deps.companion.setTilt(0, true);
    this.deps.companion.snap(this.deps.player.position, this.deps.rig.yaw);
    document.body.classList.remove('cutscene');
  }

  /** Begin the cutscene at `layout` (from the wake chamber). False if it couldn't start. */
  start(layout: WakeLayout | null): boolean {
    if (!layout) {
      this.abort();
      return false;
    }
    if (this.active) this.abort();
    this.setup(layout);
    this.phase = 'top';
    this.shot = 'top';
    this.frozen = false;
    this.t = 0;
    this.sit = 0;
    this.look = 0;
    this.stand = 0;
    this.clock = 0;
    this.setFade(1);
    this.placeCompanion(layout, 'top');
    return true;
  }

  /** Park the companion for a shot (the cut between the top-down and diagonal shots teleports it as well). */
  private placeCompanion(layout: WakeLayout, shot: WakeShot) {
    const c = this.deps.companion;
    const pos = shot === 'top' ? layout.companionTopPos : layout.companionPos;
    const yaw = shot === 'top' ? layout.companionTopYaw : layout.companionYaw;
    c.position.copy(pos);
    c.velocity.set(0, 0, 0);
    c.yaw = yaw;
    c.park(pos, yaw);
    c.setTilt(shot === 'top' ? wakeCutsceneTuning.companionTopTilt : 0, true);
  }

  /** Put the world into its cutscene start state (player on the standing spot, companion hovering, avatar posed). */
  private setup(layout: WakeLayout) {
    const { player, avatar, companion, rig, overlay } = this.deps;
    this.layout = layout;
    this.prepare();
    void overlay;
    // Stand on the floor beside the bed, facing west (where she will sit on the edge and the companion hovers).
    player.teleport(layout.standPos, { x: 0, y: 0, z: 0 });
    player.prevPosition = { ...player.position };
    rig.yaw = layout.standYaw;
    rig.bodyOffset = 0;
    rig.pitch = 0;
    rig.bodyPitch = 0;
    rig.dolly = 0;
    avatar.resetPoseState();
    // Companion hovering beside the bed waiting for her (re-placed per shot by placeCompanion).
    this.placeCompanion(layout, 'sit');
  }

  /** Current avatar pose parameters (null when normal gameplay animation should run). */
  get pose(): WakeAvatarPose | null {
    const layout = this.layout;
    if (!layout || this.phase === 'off') return null;
    const move = smooth(this.sit, 0.42, 1);
    this.hip.lerpVectors(layout.lyingHip, layout.seatedHip, move);
    // Small lift as she shifts onto the edge, then settling on it.
    this.hip.y += Math.sin(Math.PI * move) * 0.015;
    return {
      hip: this.hip,
      sit: this.sit,
      look: this.look,
      stand: this.stand,
      time: this.clock,
      seatedYaw: layout.seatedYaw,
      standYaw: layout.standYaw,
    };
  }

  /** View yaw the conversation stage uses to park the companion: in front of her seated self (west). */
  get dialogueViewYaw() {
    return this.layout?.seatedYaw ?? this.deps.rig.yaw;
  }

  /** Center of the wake chamber door, framed between the pair on the closing line. */
  get doorPoint() {
    return this.layout?.doorPoint ?? null;
  }

  /** Per rendered frame (real time, frozen while the game is paused/menu). */
  update(dt: number) {
    if (this.phase === 'off' || this.frozen) return;
    const T = wakeCutsceneTuning;
    const d = Math.min(dt, 0.1);
    if (this.phase !== 'dialogue') this.clock += d;
    switch (this.phase) {
      case 'top': {
        this.t += d;
        const total = T.fadeIn + T.topHold;
        this.setFade(1 - smooth(this.t / T.fadeIn, 0, 1));
        if (this.t >= total) {
          this.phase = 'sit';
          this.shot = 'sit';
          this.t = 0;
          this.setFade(0);
          this.placeCompanion(this.layout!, 'sit'); // cut to the diagonal shot: upright, in front of the edge
        }
        break;
      }
      case 'sit': {
        this.t += d;
        this.sit = ease((this.t - T.sitDelay) / T.sitDuration);
        this.look = smooth(this.sit, 0.58, 0.96);
        if (this.t >= T.sitDelay + T.sitDuration + T.sitSettle) {
          this.sit = 1;
          this.look = 1;
          this.enterDialogue();
        }
        break;
      }
      case 'dialogue': {
        this.clock += d;
        if (!this.deps.dialogue.active) this.enterOutro();
        break;
      }
      case 'outro': {
        this.t += d;
        this.clock += d;
        this.stand = ease(this.t / T.outro);
        if (this.t >= T.outro) this.finish();
        break;
      }
    }
  }

  private enterDialogue() {
    const layout = this.layout!;
    this.deps.stage.eyeOverride = layout.seatedEye;
    if (this.deps.startDialogue(this.knot)) {
      this.phase = 'dialogue';
      this.shot = null;
      this.t = 0;
    } else {
      // Story off / no knot / another conversation running: skip straight to standing up.
      this.deps.stage.eyeOverride = null;
      this.enterOutro();
    }
  }

  private enterOutro() {
    if (this.phase === 'outro' || this.phase === 'off') return;
    this.phase = 'outro';
    this.shot = null;
    this.t = 0;
    this.sit = 1;
    this.look = 1;
    this.stand = 0;
    this.deps.stage.eyeOverride = null;
  }

  /** Conversation ended (main's dialogue.onActiveChange): if it was ours, stand up and hand control back. */
  onDialogueEnd(knot: string | null) {
    if (this.phase === 'dialogue' && (!knot || knot === this.knot)) this.enterOutro();
  }

  /** Cutscene over: clear the overlay, restore normal avatar animation and hand control back. */
  finish() {
    if (this.phase === 'off') return;
    this.phase = 'off';
    this.shot = null;
    this.frozen = false;
    this.t = 0;
    this.sit = 0;
    this.look = 0;
    this.stand = 0;
    this.setFade(0);
    this.deps.stage.eyeOverride = null;
    this.deps.companion.release();
    this.deps.companion.setTilt(0, true);
    this.deps.companion.snap(this.deps.player.position, this.deps.rig.yaw);
    document.body.classList.remove('cutscene');
    this.deps.avatar.resetPoseState();
    this.deps.rig.bodyOffset = 0;
    this.deps.rig.pitch = 0;
    this.deps.rig.bodyPitch = 0;
    this.deps.onFinished?.();
  }

  /** Skip the whole thing (debug/tests): end the conversation if we started it and hand control back. */
  skip() {
    if (this.phase === 'off') return;
    if (this.phase === 'dialogue' && this.deps.dialogue.active) this.deps.dialogue.end();
    this.finish();
  }

  /** Apply the cutscene's shot to the camera (called after the conversation stage, before companion.update). */
  renderCamera(camera: THREE.PerspectiveCamera) {
    const layout = this.layout;
    if (!layout || !this.shot) return;
    const T = wakeCutsceneTuning;
    if (this.shot === 'top') {
      const total = T.fadeIn + T.topHold;
      const k = ease(Math.min(1, this.t / total));
      const height = T.topHeight + T.topPush * (1 - k);
      this.tmpA.set(layout.centerX, layout.bedTop + height, layout.centerZ);
      this.tmpB.set(layout.centerX, layout.bedTop, layout.centerZ);
      this.setLook(camera, this.tmpA, this.tmpB, TOP_UP, T.topFov);
      return;
    }
    // Diagonal shot: halfway up the room, diagonally in front of her, looking down at the bed.
    const k = ease(Math.min(1, this.t / (T.sitDelay + T.sitDuration + T.sitSettle)));
    const c = T.sitCam;
    this.tmpA.set(layout.centerX + c.dx, layout.halfY + c.dyHalf, layout.centerZ + c.dz);
    // Look at her body while lying, drifting up to her seated chest/face as she sits up.
    this.tmpB.lerpVectors(
      this.tmpC.set(layout.centerX, layout.bedTop + 0.32, layout.centerZ + 0.02),
      this.tmpC.set(layout.seatedHip.x - 0.06, layout.bedTop + 0.62, layout.seatedHip.z),
      smooth(this.sit, 0, 1),
    );
    // Slow push-in toward the subject.
    this.tmpA.sub(this.tmpB).multiplyScalar(1 - 0.075 * k).add(this.tmpB);
    this.setLook(camera, this.tmpA, this.tmpB, UP, T.sitFov);
  }

  private setLook(camera: THREE.PerspectiveCamera, eye: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3, fov: number) {
    camera.position.copy(eye);
    LOOK_M.lookAt(eye, target, up);
    camera.quaternion.setFromRotationMatrix(LOOK_M);
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }

  private setFade(v: number) {
    const f = Math.round(THREE.MathUtils.clamp(v, 0, 1) * 1000) / 1000;
    if (f === this.fade && this.fade <= 0.0005) return;
    this.fade = f;
    this.deps.overlay.style.opacity = String(f);
    this.deps.overlay.style.display = f > 0.0005 ? 'block' : 'none';
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Dev preview: hold a chosen moment of the cutscene so poses/cameras can be tuned from the console/MCP.

  preview(layout: WakeLayout | null, opts: { shot?: WakeShot; sit?: number; look?: number; stand?: number; fade?: number } = {}): boolean {
    if (!layout) return false;
    if (this.deps.dialogue.active) this.deps.dialogue.end();
    if (this.active) this.abort();
    this.setup(layout);
    const shot = opts.shot ?? 'sit';
    this.phase = shot === 'top' ? 'top' : 'sit';
    this.shot = shot;
    this.frozen = true;
    this.t = 0;
    this.clock = 2.4;
    this.sit = opts.sit ?? (shot === 'top' ? 0 : 1);
    this.look = opts.look ?? (shot === 'top' ? 0 : 1);
    this.stand = opts.stand ?? 0;
    this.setFade(opts.fade ?? 0);
    this.placeCompanion(layout, shot);
    return true;
  }

  state() {
    return { phase: this.phase, shot: this.shot, t: +this.t.toFixed(2), sit: +this.sit.toFixed(2), look: +this.look.toFixed(2), stand: +this.stand.toFixed(2), fade: +this.fade.toFixed(2), frozen: this.frozen };
  }
}
