// Quake / Source-style player movement on top of the Box3D capsule mover.
//
// Units are meters. Q3/Source values were converted at ~32 units per meter.
// Surfing falls out of the rules: a surface with normal.y < walkableNormalY is not ground, so on a
// steep ramp the player stays in air-move and the mover clips velocity along the ramp plane.

import type { Capsule, Physics, Vec3 } from '@game/box3d-wasm';

export const tuning = {
  gravity: 25, // 800 u/s²
  maxSpeed: 10, // 320 u/s
  groundAccel: 10,
  friction: 6,
  stopSpeed: 3.1, // 100 u/s
  jumpSpeed: 8.4, // 270 u/s
  airAccel: 100, // Source surf servers use 100–150
  airWishCap: 0.94, // 30 u/s, Source air speed cap: what makes surf and air-strafe work
  walkableNormalY: 0.7, // ~45.6°
  groundProbe: 0.08,
  stepSnap: 0.35, // stick to the ground walking down slopes/steps
};

export const capsule: Capsule = {
  c1: { x: 0, y: 0.4, z: 0 },
  c2: { x: 0, y: 1.4, z: 0 },
  radius: 0.4,
};

export interface Input {
  forward: number; // -1..1
  right: number; // -1..1
  jump: boolean;
  yaw: number; // radians, camera yaw
  /** Primary fire held (used by combat, ignored by movement). */
  fire?: boolean;
  /** Melee button pressed (used by combat). */
  melee?: boolean;
}

export type MoveState = 'ground' | 'air' | 'surf';

export class Player {
  position: Vec3 = { x: 0, y: 2, z: 0 };
  velocity: Vec3 = { x: 0, y: 0, z: 0 };
  state: MoveState = 'air';
  groundNormal: Vec3 | null = null;
  /** Shape handle of the current ground plane (-1 when not grounded). */
  groundShape = -1;
  /** Position before the last tick, for render interpolation. */
  prevPosition: Vec3 = { ...this.position };

  constructor(
    private physics: Physics,
    /** Friction multiplier for a ground shape (skate surfaces return 0). */
    private surfaceFriction: (shape: number) => number = () => 1,
    private mask = 0xffffffff,
  ) {}

  teleport(p: Vec3, v: Vec3 = { x: 0, y: 0, z: 0 }) {
    this.position = { ...p };
    this.prevPosition = { ...p };
    this.velocity = { ...v };
  }

  get horizontalSpeed() {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  tick(input: Input, dt: number) {
    this.prevPosition = { ...this.position };
    const t = tuning;
    const v = this.velocity;

    // Wish direction from input, relative to camera yaw. Camera looks down -Z at yaw 0.
    const sin = Math.sin(input.yaw),
      cos = Math.cos(input.yaw);
    let wx = -sin * input.forward + cos * input.right;
    let wz = -cos * input.forward - sin * input.right;
    const wl = Math.hypot(wx, wz);
    if (wl > 1e-4) {
      wx /= wl;
      wz /= wl;
    }
    const wishSpeed = wl > 1e-4 ? t.maxSpeed : 0;

    this.categorize();

    let jumped = false;
    if (this.state === 'ground' && input.jump) {
      v.y = t.jumpSpeed;
      this.state = 'air';
      this.groundNormal = null;
      jumped = true;
    }

    if (this.state === 'ground') {
      this.applyFriction(dt);
      accelerate(v, wx, 0, wz, wishSpeed, wishSpeed, t.groundAccel, dt);
      // Q3 PM_WalkMove: put velocity on the ground plane in both directions (uphill and downhill)
      // and keep its speed, so slopes and creases neither slow you down nor launch you.
      const speed = Math.hypot(v.x, v.y, v.z);
      projectOnPlane(v, this.groundNormal!);
      const len = Math.hypot(v.x, v.y, v.z);
      if (len > 1e-6) {
        v.x *= speed / len;
        v.y *= speed / len;
        v.z *= speed / len;
      }
    } else {
      accelerate(v, wx, 0, wz, Math.min(wishSpeed, t.airWishCap), wishSpeed, t.airAccel, dt);
      v.y -= t.gravity * dt;
    }

    const r = this.physics.moveCapsule(this.position, capsule, v, dt, this.mask);
    this.position = r.position;
    this.velocity = r.velocity;
    if (this.state === 'ground' && !jumped) {
      // Grounded: keep the mover's clipping against walls, but drop any kick off the ground plane
      // (mesh creases on curved ramps). Real slope changes are picked up by next tick's ground probe.
      projectOnPlane(this.velocity, this.groundNormal!);
    }

    // Ground snap: stay on the ground over crests and down slopes instead of making tiny hops.
    // Skipped when jumping or launched (pads, rockets) so those still leave the ground.
    if (this.state === 'ground' && !jumped && dot(this.velocity, this.groundNormal!) <= kickoff(this.velocity)) {
      const hit = this.castDown(t.stepSnap);
      if (hit && hit.normal.y >= t.walkableNormalY && hit.distance > 0) {
        this.position.y -= hit.distance;
      }
    }
  }

  /**
   * Downward capsule cast. The mover leaves the capsule touching (or a hair inside) the floor, and
   * a cast that starts in contact reports fraction 0 with no normal. So start a little above the
   * feet and subtract the lift. `distance` is how far below the current position the hit is.
   */
  private castDown(depth: number) {
    const lift = 0.1;
    const from = { x: this.position.x, y: this.position.y + lift, z: this.position.z };
    const hit = this.physics.shapeCast(from, capsule, { x: 0, y: -(depth + lift), z: 0 }, this.mask);
    if (!hit) return null;
    return { normal: hit.normal, distance: hit.fraction * (depth + lift) - lift };
  }

  /** Ground / air / surf, from a short downward capsule cast. */
  private categorize() {
    const t = tuning;
    // Contact planes with the capsule nudged down by the probe distance. Walls (normal.y ≈ 0) and
    // ceilings are ignored; the most upward-facing plane decides ground vs surf.
    const probe = { x: this.position.x, y: this.position.y - t.groundProbe, z: this.position.z };
    let best: Vec3 | null = null;
    this.groundShape = -1;
    for (const pl of this.physics.capsulePlanes(probe, capsule, this.mask)) {
      if (pl.normal.y > 0.05 && (!best || pl.normal.y > best.y)) {
        best = pl.normal;
        this.groundShape = pl.shape;
      }
    }
    // Prefer the face normal straight below the capsule's bottom sphere. Contact planes on curved
    // meshes include tilted edge contacts from neighbouring triangles; a ray hits the actual face.
    if (best) {
      const foot = { x: this.position.x, y: this.position.y + capsule.c1.y, z: this.position.z };
      const ray = this.physics.raycast(foot, { x: 0, y: -(capsule.radius + t.groundProbe + 0.1), z: 0 }, this.mask);
      if (ray && ray.normal.y > 0.05) {
        best = ray.normal;
        this.groundShape = ray.shape;
      }
    }
    if (!best || best.y < t.walkableNormalY) this.groundShape = -1;
    // Q3 PM_GroundTrace "kickoff": moving away from the ground plane (jump, pad, rocket) means
    // airborne, even if the probe still touches it. Walking up a slope moves along the plane, not away.
    if (best && this.velocity.y > 0 && dot(this.velocity, best) > kickoff(this.velocity)) {
      this.state = 'air';
      this.groundNormal = null;
      this.groundShape = -1;
      return;
    }
    if (!best) {
      this.state = 'air';
      this.groundNormal = null;
    } else if (best.y >= t.walkableNormalY) {
      this.state = 'ground';
      this.groundNormal = best;
      if (this.velocity.y < 0) this.velocity.y = 0;
    } else {
      this.state = 'surf';
      this.groundNormal = null;
    }
  }

  private applyFriction(dt: number) {
    const v = this.velocity;
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed < 1e-3) return;
    const control = Math.max(speed, tuning.stopSpeed);
    const drop = control * tuning.friction * this.surfaceFriction(this.groundShape) * dt;
    const scale = Math.max(speed - drop, 0) / speed;
    v.x *= scale;
    v.y *= scale;
    v.z *= scale;
  }
}

/**
 * Quake PM_Accelerate: only adds speed along wishdir, up to `capSpeed`.
 * Source air-accel caps the target (30 u/s) but scales the rate by the full wish speed, which is
 * why air-strafing gains speed so fast; on the ground both are the same.
 */
function accelerate(
  v: Vec3, wx: number, wy: number, wz: number,
  capSpeed: number, wishSpeed: number, accel: number, dt: number,
) {
  const current = v.x * wx + v.y * wy + v.z * wz;
  const add = capSpeed - current;
  if (add <= 0) return;
  const accelSpeed = Math.min(accel * wishSpeed * dt, add);
  v.x += accelSpeed * wx;
  v.y += accelSpeed * wy;
  v.z += accelSpeed * wz;
}

/**
 * Speed away from the ground plane that counts as leaving it. Q3 uses a flat 10 u/s, but Box3D's
 * mover picks up small contacts at the creases between triangles of curved meshes, which kick the
 * player up by 1-2 m/s at walking speed (more when faster). Jumps (8.4 m/s), pads and rockets are well
 * above this, so they still launch; mesh creases no longer flicker you into the air.
 */
function kickoff(v: Vec3) {
  return Math.max(2.0, 0.15 * Math.hypot(v.x, v.y, v.z));
}

function dot(a: Vec3, b: Vec3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function projectOnPlane(v: Vec3, n: Vec3) {
  const d = v.x * n.x + v.y * n.y + v.z * n.z;
  v.x -= d * n.x;
  v.y -= d * n.y;
  v.z -= d * n.z;
}
