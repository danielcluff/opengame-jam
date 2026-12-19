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
//   - While the player is busy (moving, or used a weapon in the last `busyMemory` s) it stays out of the middle of
//     the view: spots there are avoided, and if it sits in the center of the screen for a moment it moves aside.
//     When the player is idle it may hang anywhere around them, in plain view. Either way, if it fills a big part
//     of the screen (camera swings past it) it fades out.
//   - It follows up and down too (lifts, ramps, jump pads, falls): its spot is relative to the feet in 3D.
//   - It collides with the level (a sphere, collide-and-slide). Flying into something head-on bonks it: it bounces
//     off with a wobble and picks another spot. Stuck out of the player's sight for a while, it reappears nearby.
//
// Portals: it lives in the player's frame, as if portals weren't there (so it keeps its place beside you). When a
// portal lies between it and the player, it is drawn on the far side of that portal (portalBody, see doorways.ts),
// and its line of sight follows the portal. When the player walks through, it's carried through with them (carry).

import * as THREE from 'three/webgpu';
import { assets } from './assets';
import { PLAYER_OUTLINE_COLOR, SENTINEL_DEFAULT_SKIN, addCharacterOutlines, isCharacterOutline, pbrCharacterMaterial, type PortalIndex, type PortalLink } from '@game/engine';
import { objectBody, type PortalBody } from './doorways';
import { yawOf } from './pads';
import modelUrl from '../../../art/optimized/characters/companion-sentinel-game.glb?url';
import type { Capsule, Physics, Vec3 } from '@game/box3d-wasm';

// Median sRGB of the companion's authored off-white housing texture (Sentinel family): the material color is
// scaled relative to it so a sentinel swatch (e.g. SENTINEL_DEFAULT_SKIN) lands on the same hue/brightness as
// the enemy flyers' gunmetal textures.
const COMPANION_HOUSING = 0xe2e4e6;
const companionHousing = new THREE.Color(COMPANION_HOUSING);
const inverseCompanionHousing = new THREE.Color(1 / companionHousing.r, 1 / companionHousing.g, 1 / companionHousing.b);
const skinTarget = new THREE.Color(SENTINEL_DEFAULT_SKIN);
const skinTint = new THREE.Color();
const applySkinTarget = () => skinTint.copy(skinTarget).multiply(inverseCompanionHousing);
applySkinTarget();

export const companionTuning = {
  /** sRGB housing color (0xRRGGBB), matching the Sentinel family swatch (default: the enemies' default skin). */
  get skinColor() {
    return skinTarget.getHex();
  },
  set skinColor(hex: number) {
    if (!Number.isInteger(hex) || hex < 0 || hex > 0xffffff) throw new RangeError('skinColor must be a 24-bit RGB integer');
    skinTarget.setHex(hex);
    applySkinTarget();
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
  /** Seconds after the last shot or melee that it still keeps out of the view center (as while moving). */
  busyMemory: 10,
  /** Player speed (m/s) above which they count as moving (busy). */
  busySpeed: 1.5,
  /** Collide with the level (sphere of this radius around the model's middle; 0 = fly through everything). */
  radius: 0.55,
  /** Head-on into a wall faster than this (m/s): a bonk (bounce + wobble + new spot). */
  bonkSpeed: 2.5,
  /** Share of the impact speed it bounces back with. */
  bounce: 0.45,
  /** Blocked (pushing into something) and out of the player's sight this long (s): reappear near the player. */
  stuckTime: 3,
  /** Speaking eye light: throb speed (rad/s) and the floor/peak emissive boost (`userData.flash`, 0..1). */
  talkPulseRate: 11,
  talkPulseMin: 0.06,
  talkPulseMax: 0.4,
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
const MODEL_X = new THREE.Vector3(1, 0, 0);
const MODEL_YAW_Q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const tiltQ = new THREE.Quaternion();
const tmp2 = new THREE.Vector3();
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class Companion {
  readonly object = new THREE.Group();
  /** Hide its visuals (screenshot mode: scenery with no characters); it still moves and collides. */
  hidden = false;
  /** Root position (the model's "feet": it floats, so nothing is actually there). */
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  yaw = 0;
  /** Name its lines use in the story (`Companion: ...`). */
  name = 'Companion';
  mode: Mode = 'idle';
  /** Current fade (0 = solid). */
  fade = 0;
  /** Extra pitch in the model's own frame (rad): optional cutscene pitch (0 = upright, straight ahead). */
  tilt = 0;
  private tiltNow = 0;
  private model = new THREE.Group();
  private holder: THREE.Group | null = null;
  private meshes: THREE.Mesh[] = [];
  private hold: { pos: THREE.Vector3; yaw: number } | null = null;
  private placed = false;
  private talkLeft = 0;
  private talkGlow = 0;
  private talkPhase = 0;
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
  /** Seconds since the player last attacked (shot or melee). */
  private sinceAttack = Infinity;
  /** Bonk wobble: seconds left, and its axis (local, horizontal). */
  private bonkLeft = 0;
  private bonkAxis = new THREE.Vector3(1, 0, 0);
  private bonkCooldown = 0;
  /** Seconds it has been pushing into something while the player can't see it. */
  private stuckFor = 0;
  /** It pushed into something this frame. */
  private blocked = false;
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
        surface.color = skinTint; // shared Color updated by companionTuning.skinColor
        material.set(src, surface);
      }
      mesh.material = material.get(src)!;
      this.meshes.push(mesh);
    });
    // Same charcoal ink outline as the player; the hulls share flash/fade state updates through `this.meshes`.
    const outlines = addCharacterOutlines(gltf.scene, { color: PLAYER_OUTLINE_COLOR });
    this.meshes.push(...outlines);
    this.holder = holder;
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

  /** Set the extra model pitch (rad); `immediate` skips the smoothing (cut between shots). */
  setTilt(angle: number, immediate = false) {
    this.tilt = angle;
    if (immediate) this.tiltNow = angle;
  }

  /** Back to following the player (it stays where it is until the player wanders off). */
  release() {
    this.hold = null;
    this.mode = 'idle';
  }

  get parked() {
    return this.hold !== null;
  }

  /** The player just shot or swung: keep out of the view for a while (busyMemory). */
  noteAttack() {
    this.sinceAttack = 0;
  }

  /** The player is busy (moving or fighting): it keeps out of the middle of the view. */
  get busy() {
    return this.playerVel.length() > companionTuning.busySpeed || this.sinceAttack < companionTuning.busyMemory;
  }

  /** Eye light pulses for `seconds` (speaking; conversations and barks both call this). */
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
    this.sinceAttack += dt;
    this.bonkCooldown = Math.max(0, this.bonkCooldown - dt);
    if (playerVel) {
      // Vertical more softly: a hop shouldn't yank it, a lift or a fall should carry it along
      const ky = 1 - Math.exp(-3 * dt);
      const kh = 1 - Math.exp(-4 * dt);
      this.playerVel.x += (playerVel.x - this.playerVel.x) * kh;
      this.playerVel.z += (playerVel.z - this.playerVel.z) * kh;
      this.playerVel.y += (playerVel.y - this.playerVel.y) * ky;
    }
    const k = 1 - Math.exp(-c.accel * dt);
    let face = viewYaw;

    if (this.hold) {
      this.position.lerp(this.hold.pos, 1 - Math.exp(-4 * dt));
      this.velocity.set(0, 0, 0);
      face = this.hold.yaw;
    } else {
      const rel = tmp.copy(this.position).sub(feet as THREE.Vector3Like);
      const dist = Math.hypot(rel.x, rel.z);
      if (rel.length() > c.teleport) {
        this.snap(feet, viewYaw);
        rel.copy(this.position).sub(feet as THREE.Vector3Like);
      }
      const inRing = dist >= c.minRadius && dist <= c.maxRadius && rel.y >= c.minHeight && rel.y <= c.maxHeight;
      /** Out of its height band by this much (m): a lift or a drop. */
      const heightOff = Math.max(c.minHeight - rel.y, rel.y - c.maxHeight, 0);
      const playerSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
      const climbing = Math.abs(this.playerVel.y) > 2; // riding up or falling: follow without waiting
      const busy = this.busy;
      if (playerSpeed > 3) {
        const heading = Math.atan2(-this.playerVel.x, -this.playerVel.z);
        const dh = Math.atan2(Math.sin(heading - this.frameYaw), Math.cos(heading - this.frameYaw));
        this.frameYaw += dh * (1 - Math.exp(-3 * dt));
      }
      // In the way: in the middle of the view, or so close to the camera that it's fading
      // (Only while the player is busy: idle, it may sit in plain view)
      const inWay = busy && ((camera ? this.inViewCenter(camera) : false) || this.fade > 0.25);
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
            if (playerSpeed < 1) this.moveTo(this.pickSpot(feet, camera, 3, false, busy));
          }
          break;
        case 'waiting':
          this.waitLeft -= dt;
          if (inRing && this.centerFor <= c.centerTime) this.mode = 'idle'; // the player came back
          else if (this.centerFor > c.centerTime) this.dodge(feet, camera);
          else if (this.waitLeft <= 0 || dist > c.maxRadius * c.catchUp || climbing || heightOff > 1.5)
            this.moveTo(this.pickSpot(feet, camera, Infinity, false, busy));
          break;
        case 'moving': {
          const to = tmp2.copy(this.goalWorld()).add(feet as THREE.Vector3Like).sub(this.position);
          // Arrived, and the player isn't going anywhere: settle
          if (to.length() < 0.4 && playerSpeed < 1.5 && !climbing) this.mode = 'idle';
          // Player on the move: keep the spot beside them fresh as they turn (and out of the view center)
          this.repickLeft -= dt;
          if (this.centerFor > c.centerTime) this.dodge(feet, camera);
          else if (playerSpeed > 3 && this.repickLeft <= 0) {
            this.setGoal(this.pickSpot(feet, camera, Infinity, false, busy));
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
        const pace = Math.hypot(playerSpeed, this.playerVel.y);
        const approach = to.multiplyScalar((1.6 + pace * 0.15) * boost);
        const cap = (c.speed + pace * 0.5) * boost;
        if (approach.length() > cap) approach.setLength(cap);
        want.copy(this.playerVel).add(approach);
      }
      // Speeds up softly, brakes a bit harder (no big overshoot when the player stops)
      this.dodgeLeft = Math.max(0, this.dodgeLeft - dt);
      const rate = this.mode !== 'moving' ? 1.5 : want.lengthSq() < this.velocity.lengthSq() || this.dodgeLeft > 0 ? c.accel * 2 : c.accel;
      this.velocity.lerp(want, 1 - Math.exp(-rate * dt));
      // Settled: stop climbing or sinking quickly (a lift stopping shouldn't carry it on past its band)
      if (this.mode !== 'moving') this.velocity.y *= Math.exp(-5 * dt);
      this.integrate(dt);
      this.unstick(dt, feet, camera);
      const hs = Math.hypot(this.velocity.x, this.velocity.z);
      if (hs > 1.5) face = Math.atan2(-this.velocity.x, -this.velocity.z); // look where it's going
    }

    let dy = face - this.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * (1 - Math.exp(-companionTuning.turn * dt));

    this.object.position.copy(this.position);
    this.object.rotation.set(0, this.yaw, 0);
    this.model.position.y = this.bob();
    // Bonk wobble: a quick decaying rock about the hit's axis
    this.bonkLeft = Math.max(0, this.bonkLeft - dt);
    const wob = this.bonkLeft > 0 ? Math.sin((0.6 - this.bonkLeft) * 28) * 0.45 * (this.bonkLeft / 0.6) : 0;
    this.tiltNow = dt > 0 ? THREE.MathUtils.damp(this.tiltNow, this.tilt, 7, dt) : this.tiltNow;
    // Tilt about the model's middle (the holder is centered on it), keeping the base yaw inside the tilt.
    this.holder?.quaternion.copy(tiltQ.setFromAxisAngle(MODEL_X, this.tiltNow)).multiply(MODEL_YAW_Q);
    this.model.quaternion.setFromAxisAngle(this.bonkAxis, wob);
    // Speaking eye light: `userData.flash` brightens the material's emissive (the Sentinel Eye Mask texture), so
    // only the eye glows. A smooth ~1.75 Hz throb with a quick fade in/out; it holds its last phase while fading.
    const talking = this.talkLeft > 0;
    this.talkLeft = Math.max(0, this.talkLeft - dt);
    if (talking) this.talkPhase += dt * companionTuning.talkPulseRate;
    this.talkGlow += ((talking ? 1 : 0) - this.talkGlow) * (dt > 0 ? 1 - Math.exp(-(talking ? 18 : 7) * dt) : 0);
    if (!talking && this.talkGlow < 0.004) {
      this.talkGlow = 0;
      this.talkPhase = 0;
    }
    const throb = 0.5 - 0.5 * Math.cos(this.talkPhase);
    const pulse = this.talkGlow * (companionTuning.talkPulseMin + (companionTuning.talkPulseMax - companionTuning.talkPulseMin) * throb);
    // Only the surface emissive (the blue Sentinel eye mask) pulses; the ink outline hulls must stay dark.
    for (const m of this.meshes) if (!isCharacterOutline(m)) m.userData.flash = pulse;
    this.updateFade(dt, camera);
  }

  /**
   * Move by velocity·dt, sliding along the level. Past a portal (one between it and the player) it collides with
   * what's there: the move is done through the link and mapped back. Head-on into something: bonk.
   */
  private integrate(dt: number) {
    const c = companionTuning;
    this.blocked = false;
    if (!this.physics || c.radius <= 0) {
      this.position.addScaledVector(this.velocity, dt);
      return;
    }
    const body: Capsule = { c1: { x: 0, y: HEAD_Y, z: 0 }, c2: { x: 0, y: HEAD_Y, z: 0 }, radius: c.radius };
    const center = new THREE.Vector3(this.position.x, this.position.y + HEAD_Y, this.position.z);
    const link = this.portals?.cross(this.anchor, center)?.link;
    const p = this.position.clone();
    const v = this.velocity.clone();
    if (link) {
      p.applyMatrix4(link.xf);
      v.applyQuaternion(link.turn);
    }
    const r = this.physics.moveCapsule(p, body, v, dt, this.mask);
    const out = new THREE.Vector3(r.position.x, r.position.y, r.position.z);
    const vOut = new THREE.Vector3(r.velocity.x, r.velocity.y, r.velocity.z);
    // The hardest hit: the plane most against the way it was going
    let impact = 0;
    const n = new THREE.Vector3();
    for (const pl of r.planes) {
      const into = -(pl.normal.x * v.x + pl.normal.y * v.y + pl.normal.z * v.z);
      if (into > impact) {
        impact = into;
        n.set(pl.normal.x, pl.normal.y, pl.normal.z);
      }
    }
    this.blocked = impact > 0.5;
    if (impact > c.bonkSpeed && this.bonkCooldown <= 0) {
      vOut.addScaledVector(n, impact * c.bounce); // bounce off
      this.bonkLeft = 0.6;
      this.bonkCooldown = 0.8;
      // Rock about the horizontal axis across the hit (in the model's frame)
      const axis = new THREE.Vector3(n.z, 0, -n.x);
      if (axis.lengthSq() < 1e-4) axis.set(1, 0, 0);
      this.bonkAxis.copy(axis.normalize().applyAxisAngle(UP, -this.yaw));
      this.bonked = true;
    }
    if (link) {
      out.applyMatrix4(link.xf.clone().invert());
      vOut.applyQuaternion(link.turn.clone().invert());
    }
    this.position.copy(out);
    this.velocity.copy(vOut);
  }

  /** Set by integrate: it bonked this frame (update then picks another spot). */
  private bonked = false;

  /** After a bonk, head somewhere else; pushing into something out of the player's sight too long, reappear. */
  private unstick(dt: number, feet: Vec3, camera?: THREE.Camera) {
    const c = companionTuning;
    if (this.bonked) {
      this.bonked = false;
      this.moveTo(this.pickSpot(feet, camera, Infinity, false, this.busy, true));
      this.repickLeft = 1.5;
    }
    const eye = new THREE.Vector3(feet.x, feet.y + 1.55, feet.z);
    const seen = this.clear(eye, this.position.clone().setY(this.position.y + HEAD_Y));
    this.stuckFor = this.blocked && !seen ? this.stuckFor + dt : 0;
    if (this.stuckFor > c.stuckTime) {
      this.stuckFor = 0;
      const spot = this.pickSpot(feet, camera, Infinity, true, true);
      this.position.copy(spot).add(feet as THREE.Vector3Like);
      this.velocity.copy(this.playerVel);
      this.mode = 'idle';
    }
  }

  private moveTo(spot: THREE.Vector3) {
    this.setGoal(spot);
    this.mode = 'moving';
    this.centerFor = 0;
  }

  /** Sidestep out of the view center: a spot clear of it, however far, reached quickly. */
  private dodge(feet: Vec3, camera?: THREE.Camera) {
    this.moveTo(this.pickSpot(feet, camera, Infinity, true, true));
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
   * A spot in the ring (relative to the feet). Prefers: out of the view center (`avoidView`: the player is busy),
   * beside or ahead when the player is moving, close to where it already is (lazy), a clear flight there
   * (`rerouting`: strongly, after a bonk), and in sight of the player (no hiding in walls).
   */
  private pickSpot(feet: Vec3, camera?: THREE.Camera, maxMove = Infinity, dodging = false, avoidView = true, rerouting = false) {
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
          if (avoidView && cx < 1.2 && cy < 1.2) score -= 4 * (1.2 - Math.max(cx, cy)) + 1; // in (or near) the middle of the view
          else if (Math.abs(n.x) < 0.9 && Math.abs(n.y) < 0.8) score += 0.8; // in view (off to the side when busy): nice company
        } else score -= moveDir ? 1.5 : 0.3; // behind the camera: out of the way, but you lose track of it (worse on the move)
        const dc = world.distanceTo(camera.position);
        if (dc < 3) score -= 4 * (1 - dc / 3); // right by the camera: it would fill the screen
      }
      const head = world.clone().setY(world.y + HEAD_Y);
      if (!this.clear(eye, head)) continue; // a wall between them
      // Its own way there: something in the way means flying into it (it collides)
      if (this.physics && companionTuning.radius > 0) {
        const from = this.position.clone().setY(this.position.y + HEAD_Y);
        const ball: Capsule = { c1: { x: 0, y: 0, z: 0 }, c2: { x: 0, y: 0, z: 0 }, radius: companionTuning.radius * 0.9 };
        if (!this.portals?.cross(from, head) && this.physics.shapeCast(from, ball, head.clone().sub(from), this.mask)) score -= rerouting ? 6 : 1.5;
        // No room for it there
        if (this.physics.overlap(head, ball, this.mask).length) continue;
      }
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
    this.object.visible = !this.hidden && this.fade < 0.99;
  }
}
