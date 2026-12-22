// Triggers checked each tick: jump pads (feet on the pad), accel zones and ramp boosts (capsule overlapping the
// volume), teleporters (capsule entering the cube), kill planes (feet passing down through the plane) and deadly
// terrain (any contact).

import * as THREE from 'three/webgpu';
import { eulerQuat, jumpPadLaunch, type Entity, type PortalIndex, type PortalLink, type ZoneSet } from '@game/engine';
import type { Player } from './pmove';

const tmp = new THREE.Vector3();
const seg = [new THREE.Vector3(), new THREE.Vector3()];

/** Teleporter trigger footprint as a fraction of the pad `size` (the ring is drawn at the full size). */
const TELEPORT_TRIGGER_SCALE = 0.5;

export class PadSystem {
  private touching = new Set<string>();
  /** Accel zone boosts in progress, by entity key (one per pass: touching the zone again after leaving restarts it). */
  private boosts = new Map<string, { dir: THREE.Vector3; left: number; rate: number; cap: number; time: number }>();
  /** Called after a teleport with the yaw change (radians): the view turns with the player. */
  onTeleport?: (yawDelta: number, from: string, to: string) => void;
  /** Called after a teleporter (not a see-through portal) delivers the player to `exitKey`. */
  onTeleporter?: (exitKey: string, exitDef: TeleporterDef) => void;
  /** Called when a jump pad actually launches the player (key and def of the pad). */
  onJumpPad?: (key: string, def: Extract<Entity, { type: 'jumpPad' }>) => void;
  /** Called on the first boost of a pass (contiguous accel-zone strips are grouped). */
  onBoost?: () => void;
  /** Seconds before another boost sound may start (groups contiguous strips into one cue). */
  private boostSoundCooldown = 0;
  private warned = new Set<string>();
  /** Teleporters whose requirement isn't met don't work (progress). */
  canUse?: (key: string, def: Entity) => boolean;
  /** A teleporter's target is in a zone that isn't loaded: the game travels there (then calls arrive()). */
  onTravel?: (from: TeleporterDef, targetKey: string) => void;

  /** See-through portals the player can walk through (onTeleport reports the turn, keys are the two portals). */
  portals?: PortalIndex;

  constructor(
    private world: ZoneSet,
    private gravity: () => number,
  ) {}

  /** Standing on or brushing a `deadly` terrain (ground contact or any contact plane from the last move). */
  private touchesDeadly(player: Player) {
    const deadly = (shape: number) => {
      if (shape < 0) return false;
      const key = this.world.entityOfShape(shape);
      const def = key ? this.world.get(key)?.def : undefined;
      return def?.type === 'terrain' && def.deadly;
    };
    return deadly(player.groundShape) || player.touches.some((pl) => deadly(pl.shape));
  }

  /**
   * Returns 'killPlane' when the player fell through a kill plane, 'sun' for flying through a burning sun disc,
   * 'killed' for deadly terrain, or null. The distinction lets the death beat pick its style (and keep the body
   * falling for kill-plane falls).
   */
  tick(player: Player, dt: number): 'killed' | 'sun' | 'killPlane' | null {
    this.boostSoundCooldown = Math.max(0, this.boostSoundCooldown - dt);
    // Portals first: the rest of this tick happens on the far side
    const lift = (player.capsule.c1.y + player.capsule.c2.y) / 2;
    const crossing = this.portals?.cross(
      { x: player.prevPosition.x, y: player.prevPosition.y + lift, z: player.prevPosition.z },
      { x: player.position.x, y: player.position.y + lift, z: player.position.z },
    );
    if (crossing) {
      const yaw = portalMove(player, crossing.link, lift);
      this.onTeleport?.(yaw, crossing.link.key, crossing.link.exitKey);
    }
    if (this.touchesDeadly(player)) return 'killed';
    const feet = player.position;
    const now = new Set<string>();
    /** Teleporter arrived at this tick (it mustn't fire back in the same pass). */
    let arrived = '';

    for (const { key, def, rampBoost } of this.world.entities()) {
      if (def.type === 'rampBoost') {
        // Capsule points against the volume on the ramp's surface; the direction follows the ramp while inside
        if (!rampBoost) continue;
        const cap = player.capsule;
        let dir: THREE.Vector3 | null = null;
        for (let k = 0; k <= 2 && !dir; k++) {
          const y = cap.c1.y + ((cap.c2.y - cap.c1.y) * k) / 2;
          dir = rampBoost.test({ x: feet.x, y: feet.y + y, z: feet.z }, cap.radius);
        }
        if (!dir) continue;
        now.add(key);
        // One boost per pass (entering starts it); while still inside it keeps pointing along the ramp
        if (!this.touching.has(key)) {
          const wasBoosting = this.boosts.size > 0;
          this.boosts.set(key, { dir, left: def.speed, rate: def.speed / def.duration, cap: def.speed * 2, time: def.duration });
          if (!wasBoosting && this.boostSoundCooldown <= 0) {
            this.onBoost?.();
            this.boostSoundCooldown = .75;
          }
        } else this.boosts.get(key)?.dir.copy(dir);
        continue;
      }
      if (def.type === 'killPlane') {
        const qInv = eulerQuat(def.rotation).invert();
        const origin = new THREE.Vector3(...def.position);
        const a = new THREE.Vector3(player.prevPosition.x, player.prevPosition.y, player.prevPosition.z).sub(origin).applyQuaternion(qInv);
        const b = new THREE.Vector3(feet.x, feet.y, feet.z).sub(origin).applyQuaternion(qInv);
        const halfW = def.size[0] / 2, halfL = def.size[1] / 2;
        if (a.y >= 0 && b.y < 0) {
          // where the feet crossed the plane
          const t = a.y / (a.y - b.y);
          const x = a.x + (b.x - a.x) * t,
            z = a.z + (b.z - a.z) * t;
          if (Math.abs(x) <= halfW && Math.abs(z) <= halfL) return 'killPlane';
        } else if (def.below && b.y < 0 && Math.abs(b.x) <= halfW && Math.abs(b.z) <= halfL) {
          // Already below the plane (e.g. placed there or missed the crossing): still dies inside its footprint.
          return 'killPlane';
        }
        continue;
      }
      if (def.type === 'sun') {
        // Burning up: the body's center passed through the disc (crossing a portal in it happened first, above)
        if (!def.burn) continue;
        const qInv = eulerQuat(def.rotation).invert();
        const origin = new THREE.Vector3(...def.position);
        const a = new THREE.Vector3(player.prevPosition.x, player.prevPosition.y + lift, player.prevPosition.z).sub(origin).applyQuaternion(qInv);
        const b = new THREE.Vector3(feet.x, feet.y + lift, feet.z).sub(origin).applyQuaternion(qInv);
        if (a.z !== b.z && a.z > 0 !== b.z > 0) {
          const t = a.z / (a.z - b.z);
          if (Math.hypot(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) <= def.radius) return 'sun';
        }
        continue;
      }
      if (def.type === 'teleporter') {
        if (def.oneWay) continue; // exit only
        // Central column only: the player has to walk well inside the ring/hologram before it fires.
        const trigger = def.size * TELEPORT_TRIGGER_SCALE;
        if (!capsuleInBox(player, def.position, eulerQuat(def.rotation).invert(), trigger, def.size, trigger, def.size / 2)) continue;
        now.add(key);
        if (this.touching.has(key) || key === arrived || !def.target) continue; // fires on entering only
        if (this.canUse && !this.canUse(key, def)) continue;
        const exitKey = def.target.includes('/') ? def.target : `${key.slice(0, key.indexOf('/'))}/${def.target}`;
        const exit = this.world.get(exitKey);
        if (!exit && def.target.includes('/') && this.onTravel) {
          this.onTravel(def, exitKey);
          continue;
        }
        if (!exit || exit.def.type !== 'teleporter') {
          if (!this.warned.has(key)) console.warn(`[teleporter] ${key}: target "${def.target}" isn't a loaded teleporter`);
          this.warned.add(key);
          continue;
        }
        const yaw = teleport(player, def, exit.def);
        now.add(exitKey); // standing in the exit doesn't send you back until you leave it
        arrived = exitKey;
        this.onTeleport?.(yaw, key, exitKey);
        this.onTeleporter?.(exitKey, exit.def);
        continue;
      }
      if (def.type !== 'jumpPad' && def.type !== 'accelZone') continue;
      const q = eulerQuat(def.rotation);
      const qInv = q.clone().invert();

      if (def.type === 'jumpPad') {
        // feet in pad-local space
        tmp.set(feet.x - def.position[0], feet.y - def.position[1], feet.z - def.position[2]).applyQuaternion(qInv);
        if (tmp.y < -0.3 || tmp.y > 1.0) continue;
        if (Math.hypot(tmp.x, tmp.z) > def.radius) continue;
        now.add(key);
        if (!this.touching.has(key)) {
          const v = jumpPadLaunch(def, new THREE.Vector3(feet.x, feet.y, feet.z), this.gravity());
          player.velocity = { x: v.x, y: v.y, z: v.z };
          player.guidedJump = def.mode === 'target' && def.guided;
          this.onJumpPad?.(key, def);
        }
      } else {
        // Capsule vs oriented box: test the capsule's segment ends (and middle) against the box
        // grown by the capsule radius. Close enough for a trigger.
        const [w, h, l] = def.size;
        const cap = player.capsule;
        const r = cap.radius;
        seg[0].set(feet.x, feet.y + cap.c1.y, feet.z);
        seg[1].set(feet.x, feet.y + cap.c2.y, feet.z);
        let inside = false;
        for (let k = 0; k <= 2 && !inside; k++) {
          tmp.lerpVectors(seg[0], seg[1], k / 2).sub(new THREE.Vector3(...def.position)).applyQuaternion(qInv);
          inside = Math.abs(tmp.x) <= w / 2 + r && Math.abs(tmp.y) <= h / 2 + r && Math.abs(tmp.z) <= l / 2 + r;
        }
        if (!inside) continue;
        now.add(key);
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q).normalize();
        // Touching the zone starts one boost (once per pass); it keeps adding after you leave (see below)
        if (!this.touching.has(key)) {
          const wasBoosting = this.boosts.size > 0;
          this.boosts.set(key, { dir, left: def.speed, rate: def.speed / def.duration, cap: def.speed * 2, time: def.duration });
          if (!wasBoosting && this.boostSoundCooldown <= 0) {
            this.onBoost?.();
            this.boostSoundCooldown = .75;
          }
        }
      }
    }
    // Accel zone boosts: the zone's speed is added over its `duration` on top of your current speed, even if you've
    // left the volume, but never past twice the zone's speed along its direction (no stacking to ludicrous speeds)
    for (const [key, b] of this.boosts) {
      const v = player.velocity;
      const along = v.x * b.dir.x + v.y * b.dir.y + v.z * b.dir.z;
      const add = Math.max(0, Math.min(b.left, b.rate * dt, b.cap - along));
      v.x += b.dir.x * add;
      v.y += b.dir.y * add;
      v.z += b.dir.z * add;
      b.left -= add;
      b.time -= dt;
      if (b.left <= 1e-6 || b.time <= 0) this.boosts.delete(key);
    }
    this.touching = now;
    return null;
  }

  /** The player was just placed in this teleporter (cross-zone travel): it doesn't fire until they leave it. */
  arrive(key: string) {
    this.touching.add(key);
  }
}

/**
 * Carry the player through a portal link: the capsule center maps through the link (the capsule stays upright),
 * velocity turns with it, movement state carries over. Returns the yaw change.
 */
export function portalMove(player: Player, link: PortalLink, lift: number) {
  player.guidedJump = false;
  const p = player.position;
  const c = new THREE.Vector3(p.x, p.y + lift, p.z).applyMatrix4(link.xf);
  const v = new THREE.Vector3(player.velocity.x, player.velocity.y, player.velocity.z).applyQuaternion(link.turn);
  player.position = { x: c.x, y: c.y - lift, z: c.z };
  player.prevPosition = { ...player.position }; // no interpolation smear across the jump
  player.velocity = { x: v.x, y: v.y, z: v.z };
  player.groundShape = -1;
  player.groundNormal = null;
  return yawOf(link.turn);
}

/** How a rotation turns the horizontal forward direction (radians). */
export function yawOf(turn: THREE.Quaternion) {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(turn);
  return Math.atan2(-f.x, -f.z);
}

export type TeleporterDef = { position: [number, number, number]; rotation: [number, number, number]; size: number; color?: number | string };

/** Does the player's capsule overlap an oriented box (center = position + up·lift in local space)? */
function capsuleInBox(player: Player, position: [number, number, number], qInv: THREE.Quaternion, w: number, h: number, l: number, lift = 0) {
  const feet = player.position;
  const cap = player.capsule;
  const r = cap.radius;
  seg[0].set(feet.x, feet.y + cap.c1.y, feet.z);
  seg[1].set(feet.x, feet.y + cap.c2.y, feet.z);
  for (let k = 0; k <= 2; k++) {
    tmp.lerpVectors(seg[0], seg[1], k / 2).sub(new THREE.Vector3(...position)).applyQuaternion(qInv);
    tmp.y -= lift;
    if (Math.abs(tmp.x) <= w / 2 + r && Math.abs(tmp.y) <= h / 2 + r && Math.abs(tmp.z) <= l / 2 + r) return true;
  }
  return false;
}

/**
 * Move the player from teleporter `a` to `b`: same place in the cube (scaled to b's size), velocity turned by
 * the rotation between the two. Movement state (surfing, crouch) carries over. Returns the yaw change.
 */
export function teleport(player: Player, a: TeleporterDef, b: TeleporterDef) {
  player.guidedJump = false;
  const qa = eulerQuat(a.rotation);
  const qb = eulerQuat(b.rotation);
  const turn = qb.clone().multiply(qa.clone().invert());
  const p = player.position;
  const rel = new THREE.Vector3(p.x - a.position[0], p.y - a.position[1], p.z - a.position[2]).applyQuaternion(qa.clone().invert());
  // Keep the feet off the exit's floor plate edges: clamp inside the cube, scaled to the exit's size
  rel.multiplyScalar(b.size / a.size);
  const lim = b.size / 2 - player.capsule.radius;
  rel.x = THREE.MathUtils.clamp(rel.x, -lim, lim);
  rel.z = THREE.MathUtils.clamp(rel.z, -lim, lim);
  rel.y = THREE.MathUtils.clamp(rel.y, 0.05, Math.max(0.05, b.size - (player.capsule.c2.y + player.capsule.radius)));
  const out = rel.applyQuaternion(qb).add(new THREE.Vector3(...b.position));
  const v = new THREE.Vector3(player.velocity.x, player.velocity.y, player.velocity.z).applyQuaternion(turn);
  player.position = { x: out.x, y: out.y, z: out.z };
  player.prevPosition = { ...player.position }; // no interpolation smear across the jump
  player.velocity = { x: v.x, y: v.y, z: v.z };
  player.groundShape = -1;
  player.groundNormal = null;
  // Yaw change: how the forward direction turns
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(turn);
  return Math.atan2(-f.x, -f.z);
}
