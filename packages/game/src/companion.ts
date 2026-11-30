// Companion: the Sentinel (art/characters/companion-sentinel-game.glb, loaded with load()) + follow behaviour.
// Conversations park it facing the player (see dialogue/stage.ts). Its center floats at HEAD_Y so conversation
// framing works; MODEL_WIDTH scales it.
//
// Following is lazy, like a pet that keeps you company:
//   - It is happy anywhere in a ring around the player (minRadius..maxRadius, within a height band) and idles there,
//     drifting slightly, now and then wandering to another spot in the ring.
//   - When the player leaves it outside the ring it waits a moment (waitMin..waitMax seconds) before moving, then
//     picks a spot in the ring and floats there. If the player keeps going it keeps pace, settling beside them.
//     Far behind (catchUp × maxRadius) it goes right away.
//   - It stays out of the middle of the view: spots there are avoided, and if it sits in the center of the screen
//     for a moment it moves aside. If it still fills a big part of the screen (camera swings past it) it fades out,
//     and moves aside if that lasts.
//
// Portals: it lives in the player's frame, as if portals weren't there (so it keeps its place beside you). When a
// portal lies between it and the player, it is drawn on the far side of that portal (portalBody, see doorways.ts),
// and its line of sight follows the portal. When the player walks through, it's carried through with them (carry).

import * as THREE from 'three/webgpu';
import { assets } from './assets';
import { pbrCharacterMaterial, type PortalIndex, type PortalLink } from '@game/engine';
import { objectBody, type PortalBody } from './doorways';
import { yawOf } from './pads';
import modelUrl from '../../../art/characters/companion-sentinel-game.glb?url';
import type { Physics, Vec3 } from '@game/box3d-wasm';

const skinTint = new THREE.Color(0xffffff);

export const companionTuning = {
  /** sRGB housing tint (0xRRGGBB). White shows the authored off-white texture. */
  get skinColor() {
    return skinTint.getHex();
  },
  set skinColor(hex: number) {
    if (!Number.isInteger(hex) || hex < 0 || hex > 0xffffff) throw new RangeError('skinColor must be a 24-bit RGB integer');
    skinTint.setHex(hex);
  },
  /** Where it's happy: horizontal distance from the player (m) ... */
  minRadius: 2,
  maxRadius: 6.5,
  /** ... and height of its root above the player's feet (m; the head is HEAD_Y higher). */
  minHeight: -0.4,
  maxHeight: 1.6,
  /** Seconds it waits after ending up outside its ring before it moves (random in this range). */
  waitMin: 0.8,
  waitMax: 2,
  /** This many times maxRadius away: no waiting. */
  catchUp: 1.6,
  /** Cruise speed toward its spot (m/s) on top of the player's own velocity while catching up. */
  speed: 6,
  /** How softly it speeds up and turns (1/s; lower = floatier). */
  accel: 3.5,
  /** Seconds between idle wanders (random up to twice this). */
  wander: 6,
  /** Screen center it avoids (NDC half extents) and how long it tolerates sitting there (s). */
  centerX: 0.4,
  centerY: 0.45,
  centerTime: 0.6,
  /** Fade (dither) when its on-screen height is between these fractions of the view height; maxFade at the top. */
  fadeFrom: 0.35,
  fadeTo: 0.6,
  maxFade: 0.8,
  /** Turn rate toward its facing (1/s). */
  turn: 4,
  /** Further than this (m): teleport (respawn, travel). */
  teleport: 35,
  /** Hover bob amplitude (m). */
  hover: 0.06,
};

/** Eye height of the model above its root (m). Conversations put this at the player's eye level. */
export const HEAD_Y = 1.62;
/** Rough on-screen extent of the model (m), for fading. */
const MODEL_HEIGHT = 1.25;
/** Emissive multiplier: the glow's brightness (above the bloom threshold, so it blooms). */
const EMISSIVE_BOOST = 4;
/** The model is scaled so its widest side is this many meters. */
const MODEL_WIDTH = 1.25;
/** Which way the model's nose points in the glTF (yaw, radians, added so it faces -Z like the camera's yaw). */
const MODEL_YAW = Math.PI;

type Mode = 'idle' | 'waiting' | 'moving';

const tmp = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const tmp2 = new THREE.Vector3();
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class Companion {
  readonly object = new THREE.Group();
  /** Root position (the model's "feet": it floats, so nothing is actually there). */
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  yaw = 0;
  /** Name its lines use in the story (`Companion: ...`). */
  name = 'Companion';
  mode: Mode = 'idle';
  /** Current fade (0 = solid). */
  fade = 0;
  private model = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private hold: { pos: THREE.Vector3; yaw: number } | null = null;
  private placed = false;
  private talkLeft = 0;
  private t = 0;
  /**
   * Its spot relative to the player's feet, in a frame turned by `frameYaw`. The frame follows the player's
   * heading while they move (so "beside you" stays beside you through turns) and holds still when they stop (so it
   * doesn't swing around when you only turn the camera).
   */
  private goal = new THREE.Vector3(-2.6, 0.75, -1.2);
  private frameYaw = 0;
  private waitLeft = 0;
  private wanderLeft = 0;
  private centerFor = 0;
  private repickLeft = 0;
  /** Seconds left of a quick sidestep out of the view center (moves faster, ignores laziness). */
  private dodgeLeft = 0;
  /** Player velocity, smoothed (so a jump or strafe flick doesn't yank it). */
  private playerVel = new THREE.Vector3();
  /** Player's chest this frame (what it's anchored to across portals). */
  private anchor = new THREE.Vector3();
  /** See-through portals (line of sight follows them). */
  portals?: PortalIndex;

  constructor(
    private physics?: Physics,
    /** Line-of-sight mask (level geometry; it picks spots the player can see). */
    private mask = 0xffffffff,
  ) {
    this.object.name = 'companion';
    this.object.add(this.model);
    this.wanderLeft = rand(companionTuning.wander, companionTuning.wander * 2);
  }

  /** Load the model (await before the shader warm-up so its material is compiled behind the loading screen). */
  async load() {
    const gltf = await assets.keep(modelUrl); // with the player everywhere: never unloaded
    const material = new Map<THREE.Material, THREE.Material>();
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = MODEL_WIDTH / Math.max(size.x, size.z);
    const holder = new THREE.Group(); // centered on the model's middle, scaled, at head height
    holder.add(gltf.scene);
    gltf.scene.position.sub(center);
    holder.scale.setScalar(scale);
    holder.position.y = HEAD_Y;
    holder.rotation.y = MODEL_YAW;
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (!material.has(src)) {
        const surface = pbrCharacterMaterial(src, EMISSIVE_BOOST);
        surface.color = skinTint;
        material.set(src, surface);
      }
      mesh.material = material.get(src)!;
      this.meshes.push(mesh);
    });
    this.model.add(holder);
  }

  /** World position of the eyes. */
  head(out = new THREE.Vector3()) {
    return out.copy(this.position).setY(this.position.y + HEAD_Y + this.bob());
  }

  private bob() {
    return Math.sin(this.t * 1.7) * companionTuning.hover;
  }

  /** Conversation: float to `pos` (root) facing `yaw`. */
  park(pos: THREE.Vector3, yaw: number) {
    this.hold = { pos: pos.clone(), yaw };
  }

  /** Back to following the player (it stays where it is until the player wanders off). */
  release() {
    this.hold = null;
    this.mode = 'idle';
  }

  get parked() {
    return this.hold !== null;
  }

  /** Glows pulse for `seconds` (speaking). */
  speak(seconds: number) {
    this.talkLeft = Math.max(this.talkLeft, seconds);
  }

  /** Jump to a spot ahead-left of the player (respawn, travel). */
  snap(feet: Vec3, viewYaw: number) {
    this.frameYaw = viewYaw;
    this.goal.set(-2.6, 0.75, -1.2); // left, up, ahead
    this.position.set(feet.x, feet.y, feet.z).add(this.goalWorld());
    this.velocity.set(0, 0, 0);
    this.yaw = viewYaw;
    this.mode = 'idle';
    this.placed = true;
  }

  /**
   * The player went through a portal: take it along (everything maps through the link, so it keeps its place
   * relative to the player; if it was still on the near side it now shows through the portal behind them).
   */
  carry(link: PortalLink) {
    this.position.applyMatrix4(link.xf);
    this.velocity.applyQuaternion(link.turn);
    this.playerVel.applyQuaternion(link.turn);
    const turn = yawOf(link.turn);
    this.yaw += turn;
    this.frameYaw += turn;
    if (this.hold) {
      this.hold.pos.applyMatrix4(link.xf);
      this.hold.yaw += turn;
    }
    this.object.position.copy(this.position);
    this.object.rotation.set(0, this.yaw, 0);
  }

  /** For Doorways (after update): drawn through a portal when one lies between it and the player. */
  portalBody(): PortalBody {
    const body = objectBody(this.object, MODEL_WIDTH * 0.6);
    body.center.y += HEAD_Y;
    body.anchor = this.anchor;
    return body;
  }

  /** Nothing solid between a and b, following the ray through a portal on the way. */
  private clear(a: THREE.Vector3, b: THREE.Vector3) {
    if (!this.physics) return true;
    const crossing = this.portals?.cross(a, b);
    const ray = new THREE.Vector3();
    if (!crossing) return !this.physics.raycast(a, ray.copy(b).sub(a), this.mask);
    const at = a.clone().lerp(b, crossing.t);
    if (this.physics.raycast(a, ray.copy(at).sub(a), this.mask)) return false;
    const to = b.clone().applyMatrix4(crossing.link.xf);
    const from = at.applyMatrix4(crossing.link.xf);
    from.addScaledVector(ray.copy(to).sub(from).normalize(), 0.01); // just past the exit plane
    return !this.physics.raycast(from, ray.copy(to).sub(from), this.mask);
  }

  /**
   * Per rendered frame (real time: it keeps floating while a conversation pauses the game).
   * `playerVel` is the player's velocity; `camera` the game camera (for staying out of view and fading).
   */
  update(dt: number, feet: Vec3, viewYaw: number, camera?: THREE.PerspectiveCamera, playerVel?: Vec3) {
    const c = companionTuning;
    this.t += dt;
    this.anchor.set(feet.x, feet.y + 1, feet.z);
    if (!this.placed) this.snap(feet, viewYaw);
    if (playerVel) this.playerVel.lerp(tmp.set(playerVel.x, 0, playerVel.z), 1 - Math.exp(-4 * dt));
    const k = 1 - Math.exp(-c.accel * dt);
    let face = viewYaw;

    if (this.hold) {
      this.position.lerp(this.hold.pos, 1 - Math.exp(-4 * dt));
      this.velocity.set(0, 0, 0);
      face = this.hold.yaw;
    } else {
      const rel = tmp.copy(this.position).sub(feet as THREE.Vector3Like);
      const dist = Math.hypot(rel.x, rel.z);
      if (dist > c.teleport) {
        this.snap(feet, viewYaw);
        rel.copy(this.position).sub(feet as THREE.Vector3Like);
      }
      const inRing = dist >= c.minRadius && dist <= c.maxRadius && rel.y >= c.minHeight && rel.y <= c.maxHeight;
      const playerSpeed = this.playerVel.length();
      if (playerSpeed > 3) {
        const heading = Math.atan2(-this.playerVel.x, -this.playerVel.z);
        const dh = Math.atan2(Math.sin(heading - this.frameYaw), Math.cos(heading - this.frameYaw));
        this.frameYaw += dh * (1 - Math.exp(-3 * dt));
      }
      // In the way: in the middle of the view, or so close to the camera that it's fading
      const inWay = (camera ? this.inViewCenter(camera) : false) || this.fade > 0.25;
      this.centerFor = inWay ? this.centerFor + dt : 0;

      switch (this.mode) {
        case 'idle':
          if (!inRing) {
            this.mode = 'waiting';
            this.waitLeft = rand(c.waitMin, c.waitMax);
          } else if (this.centerFor > c.centerTime) {
            this.dodge(feet, camera); // in the way: move aside now
          } else if ((this.wanderLeft -= dt) <= 0) {
            this.wanderLeft = rand(c.wander, c.wander * 2);
            if (playerSpeed < 1) this.moveTo(this.pickSpot(feet, camera, 3));
          }
          break;
        case 'waiting':
          this.waitLeft -= dt;
          if (inRing && this.centerFor <= c.centerTime) this.mode = 'idle'; // the player came back
          else if (this.centerFor > c.centerTime) this.dodge(feet, camera);
          else if (this.waitLeft <= 0 || dist > c.maxRadius * c.catchUp) this.moveTo(this.pickSpot(feet, camera));
          break;
        case 'moving': {
          const to = tmp2.copy(this.goalWorld()).add(feet as THREE.Vector3Like).sub(this.position);
          // Arrived, and the player isn't going anywhere: settle
          if (to.length() < 0.4 && playerSpeed < 1.5) this.mode = 'idle';
          // Player on the move: keep the spot beside them fresh as they turn (and out of the view center)
          this.repickLeft -= dt;
          if (this.centerFor > c.centerTime) this.dodge(feet, camera);
          else if (playerSpeed > 3 && this.repickLeft <= 0) {
            this.setGoal(this.pickSpot(feet, camera));
            this.repickLeft = 1.5;
          }
          break;
        }
      }

      // Steering: idle drifts to a stop; moving = keep pace with the player + head for the spot
      const want = tmp2.set(0, 0, 0);
      if (this.mode === 'moving') {
        const to = tmp.copy(this.goalWorld()).add(feet as THREE.Vector3Like).sub(this.position);
        // Tracks harder the faster the player goes (keeping even), and while sidestepping
        const boost = this.dodgeLeft > 0 ? 2 : 1;
        const approach = to.multiplyScalar((1.6 + playerSpeed * 0.15) * boost);
        const cap = (c.speed + playerSpeed * 0.5) * boost;
        if (approach.length() > cap) approach.setLength(cap);
        want.copy(this.playerVel).add(approach);
      }
      // Speeds up softly, brakes a bit harder (no big overshoot when the player stops)
      this.dodgeLeft = Math.max(0, this.dodgeLeft - dt);
      const rate = this.mode !== 'moving' ? 1.5 : want.lengthSq() < this.velocity.lengthSq() || this.dodgeLeft > 0 ? c.accel * 2 : c.accel;
      this.velocity.lerp(want, 1 - Math.exp(-rate * dt));
      this.position.addScaledVector(this.velocity, dt);
      const hs = Math.hypot(this.velocity.x, this.velocity.z);
      if (hs > 1.5) face = Math.atan2(-this.velocity.x, -this.velocity.z); // look where it's going
    }

    let dy = face - this.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * (1 - Math.exp(-companionTuning.turn * dt));

    this.object.position.copy(this.position);
    this.object.rotation.set(0, this.yaw, 0);
    this.model.position.y = this.bob();
    this.talkLeft = Math.max(0, this.talkLeft - dt);
    const flash = this.talkLeft > 0 ? 0.12 + 0.12 * Math.sin(this.t * 22) : 0;
    for (const m of this.meshes) m.userData.flash = flash;
    this.updateFade(dt, camera);
  }

  private moveTo(spot: THREE.Vector3) {
    this.setGoal(spot);
    this.mode = 'moving';
    this.centerFor = 0;
  }

  /** Sidestep out of the view center: a spot clear of it, however far, reached quickly. */
  private dodge(feet: Vec3, camera?: THREE.Camera) {
    this.moveTo(this.pickSpot(feet, camera, Infinity, true));
    this.dodgeLeft = 1.2;
    this.repickLeft = 1.5;
  }

  /** The spot as a world-axes offset from the feet. */
  private goalWorld() {
    return this.goal.clone().applyAxisAngle(UP, this.frameYaw);
  }

  /** Set the spot from a world-axes offset. */
  private setGoal(offset: THREE.Vector3) {
    this.goal.copy(offset).applyAxisAngle(UP, -this.frameYaw);
  }

  /** Screen position (NDC) of the model's middle, or null when behind the camera. */
  private ndc(camera: THREE.Camera, worldPos: THREE.Vector3) {
    const p = worldPos.clone().applyMatrix4(camera.matrixWorldInverse);
    if (p.z > -0.1) return null;
    return worldPos.clone().project(camera);
  }

  private inViewCenter(camera: THREE.Camera) {
    const c = companionTuning;
    const n = this.ndc(camera, tmp.copy(this.position).setY(this.position.y + HEAD_Y - 0.3));
    return !!n && Math.abs(n.x) < c.centerX && Math.abs(n.y) < c.centerY;
  }

  /**
   * A spot in the ring (relative to the feet). Prefers: out of the view center, beside or ahead when the player
   * is moving, close to where it already is (lazy), and in sight of the player (no hiding in walls).
   */
  private pickSpot(feet: Vec3, camera?: THREE.Camera, maxMove = Infinity, dodging = false) {
    const c = companionTuning;
    const here = tmp.copy(this.position).sub(feet as THREE.Vector3Like);
    const moveDir = this.playerVel.lengthSq() > 4 ? this.playerVel.clone().normalize() : null;
    const eye = new THREE.Vector3(feet.x, feet.y + 1.55, feet.z);
    let best: THREE.Vector3 | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = rand(c.minRadius + 0.5, c.maxRadius - 1);
      const cand = new THREE.Vector3(Math.cos(a) * r, rand(Math.max(c.minHeight, 0.2), Math.min(c.maxHeight, 1.2)), Math.sin(a) * r);
      const travel = cand.distanceTo(here);
      if (travel > maxMove) continue;
      let score = dodging ? -0.03 * travel : -0.15 * travel;
      if (moveDir) {
        // Beside the player (a little ahead) reads as keeping pace; behind reads as lagging
        const along = (cand.x * moveDir.x + cand.z * moveDir.z) / r;
        score -= Math.abs(along - 0.25) * 1.5;
      }
      const world = cand.clone().add(feet as THREE.Vector3Like);
      if (camera) {
        const n = this.ndc(camera, tmp2.copy(world).setY(world.y + HEAD_Y - 0.3));
        if (n) {
          const cx = Math.abs(n.x) / c.centerX,
            cy = Math.abs(n.y) / c.centerY;
          if (cx < 1.2 && cy < 1.2) score -= 4 * (1.2 - Math.max(cx, cy)) + 1; // in (or near) the middle of the view
          else if (Math.abs(n.x) < 0.9 && Math.abs(n.y) < 0.8) score += 0.8; // in view, off to the side: nice company
        } else score -= moveDir ? 1.5 : 0.3; // behind the camera: out of the way, but you lose track of it (worse on the move)
        const dc = world.distanceTo(camera.position);
        if (dc < 3) score -= 4 * (1 - dc / 3); // right by the camera: it would fill the screen
      }
      if (!this.clear(eye, world.clone().setY(world.y + HEAD_Y))) continue; // a wall between them
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    return best ?? this.goalWorld();
  }

  /** Fade out while it fills a big part of the screen. */
  private updateFade(dt: number, camera?: THREE.PerspectiveCamera) {
    const c = companionTuning;
    let target = 0;
    if (camera && !this.hold) {
      const center = tmp.copy(this.position).setY(this.position.y + 1.2);
      const n = this.ndc(camera, center);
      // Only while it's on screen (off to the side of the camera it blocks nothing)
      if (n && Math.abs(n.x) < 1.3 && Math.abs(n.y) < 1.3) {
        const d = Math.max(0.05, -center.applyMatrix4(camera.matrixWorldInverse).z);
        const frac = MODEL_HEIGHT / (2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
        target = THREE.MathUtils.clamp((frac - c.fadeFrom) / (c.fadeTo - c.fadeFrom), 0, 1) * c.maxFade;
        if (d < 0.3) target = 1; // inside the camera
      }
    }
    this.fade += (target - this.fade) * (1 - Math.exp(-10 * dt));
    for (const m of this.meshes) m.userData.fade = this.fade;
    this.object.visible = this.fade < 0.99;
  }
}
