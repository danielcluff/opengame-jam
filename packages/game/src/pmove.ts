// Quake / Source-style player movement on top of the Box3D capsule mover.
//
// Units are meters. Q3/Source values were converted at ~32 units per meter.
// Surfing falls out of the rules: a surface with normal.y < walkableNormalY is not ground, so on a
// steep ramp the player stays in air-move and the mover clips velocity along the ramp plane.

import type { Capsule, MoverPlane, Physics, Vec3 } from '@game/box3d-wasm';

export const tuning = {
  gravity: 25, // 800 u/s²
  maxSpeed: 10, // 320 u/s
  groundAccel: 10,
  friction: 6,
  stopSpeed: 3.1, // 100 u/s
  jumpSpeed: 8.4, // 270 u/s
  /** Air acceleration for regular movement: walking, bhopping, pads, rocket jumps (CS default sv_airaccelerate 10). */
  airAccel: 10,
  /**
   * Air acceleration in surf mode (CS surf servers use 150): strong strafe control that keeps speed
   * through turns. Surf mode starts when you touch a surfable slope. On ramps and in the air it never
   * changes, whatever your speed. It ends when you touch the ground slower than surfKeepSpeed, or after
   * surfTimeout seconds without touching a ramp, so surf -> bhop -> surf sections keep their control.
   */
  surfAirAccel: 150,
  /**
   * Forward surfing (Options, on by default): in surf mode, holding forward with no strafe key does the
   * strafing for you. On a ramp it pushes into the ramp (whichever side it's on, so a ramp that switches
   * sides needs nothing new); in the air it air-strafes the velocity toward where the camera looks.
   * Strafe keys still work the classic way. Off = classic surf only.
   */
  forwardSurf: true,
  /** Forward surfing: looking this far (degrees) away from the ramp's line, off its face, steers off it. */
  forwardSurfLeaveAngle: 45,
  /** Forward surfing: the ramp counts as touched for this long after contact (contacts flicker). */
  forwardSurfRampMemory: 0.15,
  /** Touching the ground slower than this (horizontal m/s) ends surf mode. */
  surfKeepSpeed: 20,
  /** Seconds without touching a surf ramp before surf mode ends anyway. */
  surfTimeout: 5,
  /** Seconds to ease from surf air control back to the regular value. */
  surfBlendOut: 0.5,
  airWishCap: 0.94, // 30 u/s, Source air speed cap: what makes surf and air-strafe work
  walkableNormalY: 0.7, // ~45.6°
  groundProbe: 0.08,
  stepSnap: 0.35, // stick to the ground walking down slopes/steps
  /**
   * Flat feet: the collider is a capsule, but standing works like a flat-bottomed cylinder. Ground under any point
   * within this fraction of the radius holds you up (on a ledge's edge instead of rolling off it). 0 = off.
   */
  footRing: 0.9,
  /** Coyote time: a jump pressed this long (s) after walking or sliding off an edge still jumps. 0 = off. */
  coyoteTime: 0.15,

  /** Walk button: max speed as a fraction of run speed. */
  walkSpeedScale: 0.33,
  /** Holding walk on the ground never steps off an edge (drop deeper than stepSnap), like sneaking in Minecraft. */
  walkEdgeGuard: true,
  /** Crouched (not sliding): max speed as a fraction of run speed. */
  crouchSpeedScale: 0.25,
  /** Pressing crouch on the ground at this speed or faster starts a slide (m/s). */
  slideMinSpeed: 6,
  /**
   * Slide drag (m/s²) = slideDecel * (slideDecelRef / speed)^slideDecelExp, capped at slideDecelMax:
   * strong when slow, slight when fast. 10 m/s -> 8, 25 -> 2.4, 50 -> 1.0 m/s².
   */
  slideDecel: 8,
  slideDecelRef: 10,
  slideDecelExp: 1.3,
  slideDecelMax: 25,
  /** Fraction of downhill gravity applied while sliding (slides speed up on slopes). */
  slideSlopeGravity: 1,
  /**
   * Jumping out of a slide: horizontal speed becomes max(min(speed, maxSpeed), speed * this).
   * 50 -> 25, 15 -> 10, 8 -> 8.
   */
  slideJumpKeep: 0.5,

  /** Speed cap anywhere in water deeper than wadeDepth (walk/crouch modifiers don't apply). */
  swimSpeed: 5,
  swimAccel: 5,
  /** Water drag: fraction of speed lost per second (Q3 waterfriction). */
  waterFriction: 1.5,
  /** Sinking speed with no input (m/s). */
  sinkSpeed: 1.2,
  /** Water this deep at the feet (m) = swimming. Chest height. */
  swimDepth: 1.0,
  /** Water this deep slows walking to swimSpeed. */
  wadeDepth: 0.4,
  /** Holding jump near the surface pops you up this fast, to climb out onto a ledge. */
  waterJumpSpeed: 7,
};

/** Standing collision capsule (1.8 m). */
export const capsule: Capsule = {
  c1: { x: 0, y: 0.4, z: 0 },
  c2: { x: 0, y: 1.4, z: 0 },
  radius: 0.4,
};

/** Crouched capsule: half height (0.9 m), close to a sphere. */
export const crouchCapsule: Capsule = {
  c1: { x: 0, y: 0.4, z: 0 },
  c2: { x: 0, y: 0.5, z: 0 },
  radius: 0.4,
};

/**
 * The player as attacks see it: an upright cylinder from the feet to the top of the capsule, the capsule's radius
 * wide (flat top and bottom, no rounded ends). Distance from a point to its surface (0 inside).
 */
export function playerCylinderDistance(p: Vec3, feet: Vec3, cap: Capsule = capsule) {
  const top = feet.y + cap.c2.y + cap.radius;
  const dy = p.y < feet.y ? feet.y - p.y : p.y > top ? p.y - top : 0;
  const dr = Math.max(0, Math.hypot(p.x - feet.x, p.z - feet.z) - cap.radius);
  return Math.hypot(dr, dy);
}

/** How much shorter crouching makes you (and how far the feet pull up when crouching in the air). */
export const CROUCH_DROP = capsule.c2.y - crouchCapsule.c2.y;

/** Slightly shrunk standing capsule for the stand-up headroom test (ignores the floor contact). */
const headroomCapsule: Capsule = {
  c1: { x: 0, y: capsule.c1.y + 0.05, z: 0 },
  c2: { ...capsule.c2 },
  radius: capsule.radius - 0.03,
};

export interface Input {
  forward: number; // -1..1
  right: number; // -1..1
  jump: boolean;
  yaw: number; // radians, camera yaw
  /** Camera pitch in radians (up positive). Swimming moves along the view, so looking up swims up. */
  pitch?: number;
  /** Primary fire held (used by combat, ignored by movement). */
  fire?: boolean;
  /** Melee button pressed (used by combat). */
  melee?: boolean;
  /** Walk button held: 33% speed. */
  walk?: boolean;
  /** Crouch held. On the ground at speed it starts a slide; in the air it pulls the legs up. */
  crouch?: boolean;
}

export type MoveState = 'ground' | 'air' | 'surf' | 'swim';

export class Player {
  position: Vec3 = { x: 0, y: 2, z: 0 };
  velocity: Vec3 = { x: 0, y: 0, z: 0 };
  state: MoveState = 'air';
  groundNormal: Vec3 | null = null;
  /** Shape handle of the current ground plane (-1 when not grounded). */
  groundShape = -1;
  /** Position before the last tick, for render interpolation. */
  prevPosition: Vec3 = { ...this.position };
  crouched = false;
  sliding = false;
  /** A target jump pad can hold the launch heading until landing or a teleport. */
  guidedJump = false;
  /** Coyote time left (s): set while on the ground, runs out in the air, 0 after a jump. */
  private coyote = 0;
  /** Where the mover rests relative to a flat face it stands on (m, feet - face); ledges hold this same height. */
  private restOffset = -0.01;
  /** Normal of the surface we moved along last tick (ground or skate contact), for parallel transport. */
  private lastSurfaceNormal: Vec3 | null = null;
  /**
   * Set when the crouch state changed in the air (feet moved by CROUCH_DROP, head stayed put).
   * Cameras should snap their crouch offset instead of easing. Cleared by the reader.
   */
  crouchSnap = false;
  /** Water surface height at a point if it's in water, else null (set by the game from the World). */
  waterLevel: ((p: Vec3) => number | null) | null = null;
  /** How deep the feet are under water (0 = dry). */
  waterDepth = 0;
  /** Contact planes from the last move (props use them to get pushed). */
  touches: MoverPlane[] = [];
  /** Velocity the player is trying to move at (input), for pushing props. */
  wishVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  /** Surf air control: 1 = surfAirAccel, 0 = airAccel (eases out when surf mode ends). */
  surfBlend = 0;
  /** Seconds since the last surf ramp contact. */
  private sinceSurf = Infinity;
  /** Surf mode is ending (easing back to airAccel). */
  private surfEnding = false;
  /** Normal of the last surf ramp touched (forward surfing pushes into it). */
  private surfNormal: Vec3 | null = null;
  private rampShape = -1;
  /** This surf mode started on a surf ramp (not a steep box edge or wall): see surfEffect. */
  private rampSurf = false;
  /** Touching an always-surf ramp face this tick (star streams, flat profiles): keeps surf mode on at any face angle. */
  private alwaysSurfContact = false;
  /** Total speed and downward speed just before the last airborne tick (for landings). */
  private airSpeed = 0;
  private airFall = 0;
  /** Pre-impact speed and descent of the last landing from the air, and a counter the avatar watches. */
  landSpeed = 0;
  landDescent = 0;
  landEvents = 0;
  forwardInput = 0;
  sideInput = 0;

  /** Collision shape of the surf ramp last touched (-1: none). */
  get surfShape() {
    return this.rampShape;
  }

  /** In surf mode (high air control). */
  get surfMode() {
    return this.surfBlend > 0;
  }

  /**
   * Surf visuals (the avatar's boot glow): on for surf mode entered from a surf ramp, through the air and bhops
   * between ramps, by the same rules as the air control (updateSurfMode); off once it starts to end. Surf mode a
   * steep box edge or wall started doesn't count.
   */
  get surfEffect() {
    return this.rampSurf && this.surfBlend > 0 && !this.surfEnding;
  }

  /** Air acceleration right now (between airAccel and surfAirAccel). */
  get airAccelNow() {
    return tuning.airAccel + (tuning.surfAirAccel - tuning.airAccel) * this.surfBlend;
  }

  private baseMask = 0xffffffff;
  /** A guided launch temporarily widened/cleared collision bits (`mask` is restored when it ends). */
  private maskOverride = false;

  constructor(
    private physics: Physics,
    /** Friction multiplier for a ground shape (skate surfaces return 0). */
    private surfaceFriction: (shape: number) => number = () => 1,
    private mask = 0xffffffff,
    private isRamp: (shape: number) => boolean = () => false,
    /** True for ramp shapes whose every face counts as surf contact regardless of angle (star streams, flat profiles). */
    private isAlwaysSurf: (shape: number) => boolean = () => false,
  ) {
    this.baseMask = mask;
  }

  /** Restore the normal collision mask once a guided launch ends (landing, teleport, water). */
  private restoreMask() {
    if (!this.maskOverride) return;
    this.mask = this.baseMask;
    this.maskOverride = false;
  }

  teleport(p: Vec3, v: Vec3 = { x: 0, y: 0, z: 0 }) {
    this.surfBlend = 0;
    this.surfEnding = false;
    this.sinceSurf = Infinity;
    this.alwaysSurfContact = false;
    this.position = { ...p };
    this.prevPosition = { ...p };
    this.velocity = { ...v };
    // Drop stale contact state/shape handles (don't treat the old surface as landed until the next tick recategorizes)
    this.state = 'air';
    this.groundShape = -1;
    this.groundNormal = null;
    this.rampShape = -1;
    this.airSpeed = this.airFall = 0;
    this.sliding = false;
    this.guidedJump = false;
    this.restoreMask();
    this.coyote = 0;
    this.lastSurfaceNormal = null;
  }

  /**
   * Kick the player off the ground/ramp with a fixed velocity. With `guided`, air steering is held until the arc
   * lands or touches a surface (jump pads, boss launches, deck collapse). `passMask` clears extra collision bits
   * while guided (e.g. the boss whose slam is launching the player); the base mask returns when the arc ends.
   */
  launch(v: Vec3, guided = true, passMask?: number) {
    this.restoreMask();
    this.velocity = { ...v };
    this.state = 'air';
    this.groundShape = -1;
    this.groundNormal = null;
    this.lastSurfaceNormal = null;
    this.sliding = false;
    this.coyote = 0;
    this.guidedJump = guided;
    if (guided && passMask !== undefined) {
      this.mask = (this.baseMask & passMask) >>> 0;
      this.maskOverride = true;
    }
  }

  /** Leave surf mode at once (death): no surf air control and no boot-glow state. */
  endSurf() {
    this.surfBlend = 0;
    this.surfEnding = false;
    this.sinceSurf = Infinity;
    this.rampSurf = false;
  }

  /** Current collision capsule (standing or crouched). */
  get capsule() {
    return this.crouched ? crouchCapsule : capsule;
  }

  get horizontalSpeed() {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  tick(input: Input, dt: number) {
    this.forwardInput = input.forward;
    this.sideInput = input.right;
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
    const surface = this.waterLevel?.(this.position) ?? null;
    this.waterDepth = surface === null ? 0 : Math.max(0, surface - this.position.y);
    if (this.waterDepth >= t.swimDepth) {
      this.guidedJump = false;
      this.restoreMask();
      this.swimMove(input, dt);
      return false;
    }
    this.categorize();
    this.coyote = this.state === 'ground' ? t.coyoteTime : Math.max(0, this.coyote - dt);
    if (this.guidedJump && this.state !== 'air') {
      this.guidedJump = false;
      this.restoreMask();
      if (this.state === 'ground' && this.horizontalSpeed > t.maxSpeed) {
        const retain = t.maxSpeed / this.horizontalSpeed;
        v.x *= retain;
        v.z *= retain;
      }
    }
    this.updateCrouch(!!input.crouch);
    this.updateSurfMode(dt);

    const crouchSpeed = t.maxSpeed * t.crouchSpeedScale;
    let maxWish = this.crouched ? crouchSpeed : input.walk ? t.maxSpeed * t.walkSpeedScale : t.maxSpeed;
    if (this.waterDepth >= t.wadeDepth) maxWish = t.swimSpeed; // wading: one speed, no walk/crouch modifiers
    const wishSpeed = wl > 1e-4 ? maxWish : 0;
    this.wishVelocity = { x: wx * wishSpeed, y: 0, z: wz * wishSpeed };

    let jumped = false;
    // Coyote time: just walked off an edge (falling, not launched by a pad or rocket) still counts as the ground
    const coyote = this.state === 'air' && this.coyote > 0 && v.y <= 0 && !this.guidedJump;
    if ((this.state === 'ground' || coyote) && input.jump) {
      this.coyote = 0;
      if (this.sliding) {
        // Jumping out of a slide costs speed: keep half, but never drop below run speed
        const h = this.horizontalSpeed;
        const keep = Math.max(Math.min(h, t.maxSpeed), h * t.slideJumpKeep);
        if (h > 1e-6) {
          v.x *= keep / h;
          v.z *= keep / h;
        }
        this.sliding = false;
      }
      v.y = t.jumpSpeed;
      this.state = 'air';
      this.groundNormal = null;
      jumped = true;
    }

    if (this.state === 'ground') {
      if (this.sliding) this.slideMove(wx, wz, crouchSpeed, dt);
      else {
        this.applyFriction(dt);
        accelerate(v, wx, 0, wz, wishSpeed, wishSpeed, t.groundAccel, dt);
        // Skate surfaces are frictionless and gravity pulls you downhill: halfpipes swing like a pendulum
        if (this.surfaceFriction(this.groundShape) === 0) addSlopeGravity(v, this.groundNormal!, t.gravity, dt);
      }
      // Carry the velocity over a change of surface by rotating it about the seam (along-seam speed
      // and total speed both kept), then Q3 PM_WalkMove: put it on the ground plane keeping speed.
      if (this.lastSurfaceNormal) rotateBetween(v, this.lastSurfaceNormal, this.groundNormal!);
      projectKeepSpeed(v, this.groundNormal!);
      // Slide is over once it's down to crouch-walk speed (steering alone holds it right at that speed)
      if (this.sliding && this.horizontalSpeed <= crouchSpeed * 1.05) this.sliding = false;
      if (input.walk && t.walkEdgeGuard && !this.sliding) this.holdEdge(dt);
    } else {
      if (!this.guidedJump) {
        const auto = this.forwardSurfWish(input);
        if (auto) accelerate(v, auto.x, 0, auto.z, Math.min(wishSpeed, auto.cap), wishSpeed, this.airAccelNow, dt);
        else accelerate(v, wx, 0, wz, Math.min(wishSpeed, t.airWishCap), wishSpeed, this.airAccelNow, dt);
      }
      v.y -= t.gravity * dt;
    }

    const speedBefore = Math.hypot(v.x, v.y, v.z);
    if (this.state === 'air') {
      this.airSpeed = speedBefore;
      this.airFall = Math.max(0, -v.y);
    }
    const r = this.physics.moveCapsule(this.position, this.capsule, v, dt, this.mask);
    this.position = r.position;
    this.velocity = r.velocity;
    this.touches = r.planes;
    if (this.guidedJump && r.planes.some((plane) => plane.normal.y < t.walkableNormalY)) {
      this.guidedJump = false;
      this.restoreMask();
    }
    // Skate surfaces: curved meshes are flat facets, and the mover clips a little speed at every
    // concave seam. Give small losses back so halfpipes don't bleed speed; big losses (hitting a
    // wall) stay.
    const onSkate =
      (this.state === 'ground' && this.surfaceFriction(this.groundShape) === 0) ||
      r.planes.some((pl) => pl.shape >= 0 && pl.normal.y > 0.05 && this.surfaceFriction(pl.shape) === 0);
    // Surface we're moving along now: the ground, or the most upward contact (surf / skate walls)
    let contact: Vec3 | null = this.state === 'ground' ? this.groundNormal : null;
    for (const pl of r.planes) if (pl.normal.y > 0.05 && (!contact || pl.normal.y > contact.y)) contact = pl.normal;
    if (onSkate && !jumped && speedBefore > 1e-3 && contact) {
      const after = Math.hypot(this.velocity.x, this.velocity.y, this.velocity.z);
      if (after > 0.7 * speedBefore) {
        // Lossless over facet seams: take the pre-move velocity and rotate it onto the new surface
        const nv = { ...v };
        if (this.lastSurfaceNormal) rotateBetween(nv, this.lastSurfaceNormal, contact);
        projectKeepSpeed(nv, contact);
        this.velocity = nv;
      }
    }
    this.lastSurfaceNormal = jumped ? null : contact;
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
      // Over a ledge's edge the snap (and the move) follow the round bottom down the corner: back up level
      if (this.surfBlend === 0) {
        const ray = this.centerGround();
        if (!ray || ray.normal.y < t.walkableNormalY) {
          const ledge = this.footSupport();
          if (ledge) this.holdLevel(ledge.y);
        }
      }
    }
    return jumped;
  }

  /** The face straight below the bottom sphere's center (within the ground probe), if any. */
  private centerGround() {
    const foot = { x: this.position.x, y: this.position.y + capsule.c1.y, z: this.position.z };
    return this.physics.raycast(foot, { x: 0, y: -(capsule.radius + tuning.groundProbe + 0.1), z: 0 }, this.mask);
  }

  /**
   * Stand at the resting height on a face at `faceY`, as on flat ground. Over an edge the round bottom would sit
   * lower (sliding down the corner) or higher (resting on it); at this height it clears the corner.
   */
  private holdLevel(faceY: number) {
    this.position.y = faceY + this.restOffset;
  }

  /**
   * Surf mode: on (fully) whenever we touch a surfable slope. On ramps and in the air nothing changes it.
   * It starts to end (easing out over surfBlendOut) when we touch the ground slower than surfKeepSpeed,
   * or surfTimeout seconds after the last ramp contact. Touching a ramp again brings it straight back.
   */
  private updateSurfMode(dt: number) {
    const t = tuning;
    if (this.alwaysSurfContact) {
      // Star streams twist through every face angle and flat ramps stay level: staying in contact keeps surf on.
      this.surfBlend = 1;
      this.sinceSurf = 0;
      this.surfEnding = false;
      this.rampSurf = true;
      return;
    }
    if (this.state === 'surf') {
      this.surfBlend = 1;
      this.sinceSurf = 0;
      this.surfEnding = false;
      return;
    }
    this.sinceSurf += dt;
    if (this.surfBlend <= 0) return;
    if (!this.surfEnding) {
      const slowLanding = this.state === 'ground' && this.horizontalSpeed < t.surfKeepSpeed;
      if (slowLanding || this.sinceSurf >= t.surfTimeout) this.surfEnding = true;
    }
    if (this.surfEnding) this.surfBlend = Math.max(0, this.surfBlend - dt / Math.max(t.surfBlendOut, 1e-3));
  }

  /**
   * Forward surfing: the wish direction (and air speed cap) for holding forward alone in surf mode, or
   * null for the regular input. On a ramp (touched in the last forwardSurfRampMemory s): the strafe key
   * (A or D) that points into the ramp face, so W does exactly what that key would. Looking
   * forwardSurfLeaveAngle or more away from the ramp, or in the air: sideways toward the look direction,
   * capped so one tick never turns past it (looking along the velocity changes nothing, like classic W).
   */
  private forwardSurfWish(input: Input): { x: number; z: number; cap: number } | null {
    const t = tuning;
    if (!t.forwardSurf || this.surfBlend <= 0 || this.state === 'ground') return null;
    if (!(input.forward > 0) || input.right !== 0) return null;
    const v = this.velocity;
    const hs = Math.hypot(v.x, v.z);
    if (hs < 1) return null;
    const hx = v.x / hs,
      hz = v.z / hs;
    const fx = -Math.sin(input.yaw),
      fz = -Math.cos(input.yaw);
    // Signed angle from the velocity to the look; (px, pz) = velocity turned 90° toward the look
    const cross = hx * fz - hz * fx;
    const angle = Math.atan2(cross, hx * fx + hz * fz);
    const side = cross >= 0 ? 1 : -1;
    const px = -hz * side,
      pz = hx * side;
    const n = this.surfNormal;
    const nl = n ? Math.hypot(n.x, n.z) : 0;
    if (n && nl > 1e-3 && this.sinceSurf <= t.forwardSurfRampMemory) {
      const ix = -n.x / nl,
        iz = -n.z / nl; // into the ramp, level
      // Measured from the ramp's own line (not the velocity, which turns as we peel off)
      const lookingAway = -(fx * ix + fz * iz) >= Math.sin((t.forwardSurfLeaveAngle * Math.PI) / 180);
      // Exactly the strafe key (A or D) that points into the ramp, from the current look. Not the face
      // normal: on ramps that drop or bend along their length it leans against the travel, and Source
      // air accel then pushes far harder than a strafe key would (climbs and bleeds speed).
      const rx = -fz,
        rz = fx; // camera right
      const s = rx * ix + rz * iz >= 0 ? 1 : -1;
      if (!lookingAway) return { x: rx * s, z: rz * s, cap: t.airWishCap };
    }
    return { x: px, z: pz, cap: Math.min(t.airWishCap, Math.abs(angle) * hs) };
  }

  /** Seconds since the last surf ramp contact (Infinity if never). */
  get timeSinceSurf() {
    return this.sinceSurf;
  }

  /** Visual contact only. A fast traverse can skip collision ticks on a curved ramp.
   * Probe towards the last face from the lower sphere, independent of the longer
   * surf air-control timer. A launch away from the face releases immediately. */
  get rampContact(): Readonly<Vec3> | null {
    const n = this.surfNormal;
    if (!n || this.sinceSurf === Infinity || this.rampShape < 0 || !this.isRamp(this.rampShape)) return null;
    const riding = this.state === 'surf';
    if (!riding && (this.state !== 'air' || this.guidedJump || this.sinceSurf > tuning.surfTimeout)) return null;
    // Even on contact, prefer the triangle face over the capsule's edge normal.
    // A diagonal between coplanar triangles can momentarily tilt that normal.
    const centre = { ...this.position, y: this.position.y + this.capsule.c1.y };
    const d = this.capsule.radius + 0.18;
    const hit = this.physics.raycast(centre, { x: -n.x * d, y: -n.y * d, z: -n.z * d }, this.mask);
    if (hit && !this.isRamp(hit.shape)) return null;
    if (hit && hit.normal.y > 0.05 && hit.normal.y < tuning.walkableNormalY && dot(n, hit.normal) > 0.7) {
      return riding || dot(this.velocity, hit.normal) <= 2 ? hit.normal : null;
    }
    return riding || (this.sinceSurf < 0.09 && dot(n, this.velocity) <= 2) ? n : null;
  }

  /** Look one landing pose ahead so the boots can clear the uphill edge before impact. */
  get approachingRamp() {
    const v = this.velocity;
    if (this.state !== 'air' || v.y > 0) return null;
    const t = 0.18;
    const hit = this.physics.shapeCast(this.position, this.capsule, {
      x: v.x * t, y: (v.y - 0.5 * tuning.gravity * t) * t, z: v.z * t,
    }, this.mask);
    return hit && this.isRamp(hit.shape) && hit.normal.y > 0.05 && hit.normal.y < tuning.walkableNormalY &&
      dot(v, hit.normal) < -0.5 ? hit : null;
  }

  /**
   * Swimming (Quake-style): the view direction steers in 3D (look up + forward swims up), jump swims
   * straight up, no input sinks slowly. Water drag, no gravity, one speed cap. Holding jump near the
   * surface pops you up so you can climb out onto a ledge.
   */
  private swimMove(input: Input, dt: number) {
    const t = tuning;
    const v = this.velocity;
    this.state = 'swim';
    this.surfBlend = 0; // water kills the run
    this.surfEnding = false;
    this.groundNormal = null;
    this.groundShape = -1;
    this.sliding = false;
    this.lastSurfaceNormal = null;
    if (this.crouched && this.hasHeadroom(this.position.y)) this.crouched = false; // swim standing

    const sy = Math.sin(input.yaw),
      cy = Math.cos(input.yaw);
    const pitch = input.pitch ?? 0;
    const sp = Math.sin(pitch),
      cp = Math.cos(pitch);
    // Forward follows the view (pitch included); strafe stays level; jump adds straight up
    let wx = -sy * cp * input.forward + cy * input.right;
    let wy = sp * input.forward + (input.jump ? 1 : 0);
    let wz = -cy * cp * input.forward - sy * input.right;
    let len = Math.hypot(wx, wy, wz);
    let speed = t.swimSpeed;
    if (len < 1e-4) {
      // No input: sink slowly
      wx = wz = 0;
      wy = -1;
      len = 1;
      speed = t.sinkSpeed;
    }
    wx /= len;
    wy /= len;
    wz /= len;
    this.wishVelocity = { x: wx * speed, y: wy * speed, z: wz * speed };

    const cur = Math.hypot(v.x, v.y, v.z);
    if (cur > 1e-4) {
      const scale = Math.max(0, cur - cur * t.waterFriction * dt) / cur;
      v.x *= scale;
      v.y *= scale;
      v.z *= scale;
    }
    accelerate(v, wx, wy, wz, speed, speed, t.swimAccel, dt);
    // Q3 water jump: near the surface, swimming up into a wall or ledge pops you up so you can climb out
    // (only against a wall, so holding jump in open water doesn't bounce you out)
    const hl = Math.hypot(wx, wz);
    const intoWall =
      hl > 0.1 &&
      this.touches.some((pl) => Math.abs(pl.normal.y) < 0.3 && (pl.normal.x * wx + pl.normal.z * wz) / hl < -0.5);
    if ((input.jump || wy > 0.2) && intoWall && this.waterDepth < t.swimDepth + 0.6 && v.y < t.waterJumpSpeed) v.y = t.waterJumpSpeed;

    const r = this.physics.moveCapsule(this.position, this.capsule, v, dt, this.mask);
    this.position = r.position;
    this.velocity = r.velocity;
    this.touches = r.planes;
  }

  /** Clearance for the visual tuck. The mover itself keeps its full crouch-jump clearance. */
  landingClearance(depth: number) {
    return Math.max(0, this.castDown(depth)?.distance ?? depth);
  }

  /**
   * Downward capsule cast. The mover leaves the capsule touching (or a hair inside) the floor, and
   * a cast that starts in contact reports fraction 0 with no normal. So start a little above the
   * feet and subtract the lift. `distance` is how far below the current position the hit is.
   */
  private castDown(depth: number) {
    const lift = 0.1;
    const from = { x: this.position.x, y: this.position.y + lift, z: this.position.z };
    const hit = this.physics.shapeCast(from, this.capsule, { x: 0, y: -(depth + lift), z: 0 }, this.mask);
    if (!hit) return null;
    return { normal: hit.normal, distance: hit.fraction * (depth + lift) - lift };
  }

  private recordLanding() {
    this.landSpeed = this.airSpeed;
    this.landDescent = this.airFall;
    this.landEvents++;
  }

  /** Ground / air / surf, from a short downward capsule cast. */
  private categorize() {
    const t = tuning;
    const wasGrounded = this.state === 'ground';
    const wasAirborne = this.state === 'air';
    // Contact planes with the capsule nudged down by the probe distance. Walls (normal.y ≈ 0) and
    // ceilings are ignored; the most upward-facing plane decides ground vs surf.
    const probe = { x: this.position.x, y: this.position.y - t.groundProbe, z: this.position.z };
    let best: Vec3 | null = null;
    this.groundShape = -1;
    this.alwaysSurfContact = false;
    for (const pl of this.physics.capsulePlanes(probe, this.capsule, this.mask)) {
      if (pl.shape >= 0 && this.isAlwaysSurf(pl.shape)) this.alwaysSurfContact = true;
      if (pl.normal.y > 0.05 && (!best || pl.normal.y > best.y)) {
        best = pl.normal;
        this.groundShape = pl.shape;
      }
    }
    // Prefer the face normal straight below the capsule's bottom sphere. Contact planes on curved
    // meshes include tilted edge contacts from neighbouring triangles; a ray hits the actual face.
    const ray = this.centerGround();
    if (ray && ray.shape >= 0 && this.isAlwaysSurf(ray.shape)) this.alwaysSurfContact = true;
    const centered = !!ray && ray.normal.y >= t.walkableNormalY;
    if (best && ray && ray.normal.y > 0.05) {
      best = ray.normal;
      this.groundShape = ray.shape;
      // Learn the resting height on flat ground, so ledges hold the very same height
      const off = this.position.y - ray.point.y;
      if (wasGrounded && ray.normal.y > 0.99 && Math.abs(off) < 0.05) this.restOffset = off;
    }
    const bestAlwaysSurf = this.groundShape >= 0 && this.isAlwaysSurf(this.groundShape);
    // Flat feet: the rounded bottom rolls off ledges and slides up box edges. A walkable top within the foot
    // circle holds us up like a cylinder would: stand on it, level (the capsule clears the edge there). Also when
    // the center is already past the edge but the round bottom still touches the corner: no dipping down it.
    // Not while surfing (a ramp's flat top or the floor beside it would end the run) or rising fast (jumps).
    if (!bestAlwaysSurf && (!best || best.y < t.walkableNormalY || !centered) && this.surfBlend === 0 && this.velocity.y <= 1) {
      const ledge = this.footSupport();
      if (ledge) {
        best = ledge.normal;
        this.groundShape = ledge.shape;
        this.holdLevel(ledge.y);
      }
    }
    const contactShape = this.groundShape;
    const alwaysSurf = contactShape >= 0 && this.isAlwaysSurf(contactShape);
    if (!best || best.y < t.walkableNormalY || alwaysSurf) this.groundShape = -1;
    // Q3 PM_GroundTrace "kickoff": moving away from the ground plane (jump, pad, rocket) means
    // airborne, even if the probe still touches it. Walking up a slope moves along the plane, not away;
    // cresting from a slope onto a flatter surface keeps that slope-tangent velocity until the ground branch
    // rotates it onto the new normal, so don't mistake the old upward component for a launch.
    const followingSlope = wasGrounded && this.lastSurfaceNormal !== null && dot(this.velocity, this.lastSurfaceNormal) <= kickoff(this.velocity);
    if (best && this.velocity.y > 0 && dot(this.velocity, best) > kickoff(this.velocity) && !followingSlope) {
      this.state = 'air';
      this.groundNormal = null;
      this.groundShape = -1;
      return;
    }
    if (!best) {
      this.state = 'air';
      this.groundNormal = null;
    } else if (best.y >= t.walkableNormalY && !alwaysSurf) {
      this.state = 'ground';
      this.groundNormal = best;
      // Landing: drop the part of the velocity going into the ground (no speed added). While
      // already grounded, velocity follows the plane (downhill vy is fine and must be kept).
      if (!wasGrounded) {
        if (wasAirborne) this.recordLanding();
        clipInto(this.velocity, best);
      }
    } else {
      this.state = 'surf';
      this.rampShape = contactShape;
      if (wasAirborne && this.isRamp(contactShape)) this.recordLanding();
      // A ramp starts (or keeps) the surf visuals; other steep contacts only start surf mode without them
      if (this.isRamp(contactShape)) this.rampSurf = true;
      else if (this.surfBlend <= 0) this.rampSurf = false;
      this.groundNormal = null;
      this.surfNormal = best;
    }
  }

  /**
   * Walkable ground under the foot circle (rays down from a ring at `footRing` × radius): the highest top face at
   * most the capsule's sag above the feet (how far its round bottom sinks beside an edge) and at most the ground
   * probe below them. Null if none.
   */
  /**
   * Walk edge guard: drop the part of this tick's move that would leave the ground (Minecraft sneaking). Tries the
   * whole move, then each horizontal axis alone, so you slide along an edge instead of sticking to it.
   */
  private holdEdge(dt: number) {
    const v = this.velocity;
    const { x, z } = this.position;
    const dx = v.x * dt,
      dz = v.z * dt;
    if (Math.abs(dx) + Math.abs(dz) < 1e-6 || this.supportedAt(x + dx, z + dz)) return;
    const keepX = this.supportedAt(x + dx, z);
    const keepZ = !keepX && this.supportedAt(x, z + dz);
    if (!keepX) v.x = 0;
    if (!keepZ) v.z = 0;
  }

  /** Is there walkable ground within stepSnap below the feet if they stood at (x, z)? Center and foot ring. */
  private supportedAt(x: number, z: number) {
    const t = tuning;
    const r = capsule.radius * t.footRing;
    const top = this.position.y + capsule.c1.y;
    const floor = this.position.y - t.stepSnap - 0.05;
    for (let i = -1; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const from = i < 0 ? { x, y: top, z } : { x: x + Math.cos(a) * r, y: top, z: z + Math.sin(a) * r };
      const hit = this.physics.raycast(from, { x: 0, y: -(top - floor), z: 0 }, this.mask);
      if (hit && hit.normal.y >= t.walkableNormalY) return true;
    }
    return false;
  }

  private footSupport(): { normal: Vec3; shape: number; y: number } | null {
    const t = tuning;
    const r = capsule.radius * t.footRing;
    if (r <= 0) return null;
    const sag = capsule.radius - Math.sqrt(Math.max(0, capsule.radius ** 2 - r * r)) + 0.02;
    const top = this.position.y + capsule.c1.y; // ray start: the bottom sphere's center height, above any face it rests on
    let best: { normal: Vec3; shape: number; y: number } | null = null;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const from = { x: this.position.x + Math.cos(a) * r, y: top, z: this.position.z + Math.sin(a) * r };
      const hit = this.physics.raycast(from, { x: 0, y: -(capsule.c1.y + t.groundProbe), z: 0 }, this.mask);
      if (!hit || hit.normal.y < t.walkableNormalY) continue;
      const y = hit.point.y;
      if (y > this.position.y + sag || y < this.position.y - t.groundProbe) continue;
      if (!best || y > best.y) best = { normal: hit.normal, shape: hit.shape, y };
    }
    return best;
  }

  /**
   * Crouch / stand. On the ground the capsule shrinks from the top. In the air the legs pull up
   * (feet rise by CROUCH_DROP, head stays put: more clearance, more hang time), Half-Life style.
   * Slides only start from a crouch *press* on the ground, so landing while crouch-hopping
   * never turns into a slide.
   */
  private updateCrouch(want: boolean) {
    const t = tuning;
    if (want && !this.crouched) {
      this.crouched = true;
      if (this.state === 'ground') {
        if (this.horizontalSpeed >= t.slideMinSpeed) this.sliding = true;
      } else {
        this.position.y += CROUCH_DROP;
        this.prevPosition.y += CROUCH_DROP;
        this.crouchSnap = true;
      }
    } else if (!want && this.crouched) {
      if (this.state === 'ground') {
        if (this.hasHeadroom(this.position.y)) {
          this.crouched = false;
          this.sliding = false;
        }
      } else if (this.hasHeadroom(this.position.y - CROUCH_DROP)) {
        // Legs back down in the air (only if there's room below; otherwise stand up after landing)
        this.position.y -= CROUCH_DROP;
        this.prevPosition.y -= CROUCH_DROP;
        this.crouched = false;
        this.crouchSnap = true;
      }
    }
  }

  private hasHeadroom(feetY: number) {
    const at = { x: this.position.x, y: feetY, z: this.position.z };
    return this.physics.overlap(at, headroomCapsule, this.mask).length === 0;
  }

  /** Crouch slide: no run acceleration, speed-dependent drag, downhill gravity, light steering. */
  private slideMove(wx: number, wz: number, steerSpeed: number, dt: number) {
    const t = tuning;
    const v = this.velocity;
    const n = this.groundNormal!;
    // Gravity along the slope: downhill speeds you up, uphill slows you down
    addSlopeGravity(v, n, t.gravity * t.slideSlopeGravity, dt);
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed > 1e-6) {
      const drag =
        Math.min(t.slideDecelMax, t.slideDecel * Math.pow(t.slideDecelRef / Math.max(speed, 0.01), t.slideDecelExp)) *
        this.surfaceFriction(this.groundShape);
      const scale = Math.max(0, speed - drag * dt) / speed;
      v.x *= scale;
      v.y *= scale;
      v.z *= scale;
    }
    // Steering only: can add sideways speed up to crouch speed, can't push the slide faster
    accelerate(v, wx, 0, wz, steerSpeed, steerSpeed, t.groundAccel, dt);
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

/**
 * Rotate v about the seam between two surfaces (axis n0 x n1) by the angle between them: the
 * discrete version of sliding over a curved surface. Speed and the along-seam component are kept.
 */
function rotateBetween(v: Vec3, n0: Vec3, n1: Vec3) {
  const ax = n0.y * n1.z - n0.z * n1.y;
  const ay = n0.z * n1.x - n0.x * n1.z;
  const az = n0.x * n1.y - n0.y * n1.x;
  const sin = Math.hypot(ax, ay, az);
  if (sin < 1e-5) return;
  const cos = n0.x * n1.x + n0.y * n1.y + n0.z * n1.z;
  const kx = ax / sin,
    ky = ay / sin,
    kz = az / sin;
  // Rodrigues' rotation
  const d = kx * v.x + ky * v.y + kz * v.z;
  const cx = ky * v.z - kz * v.y,
    cy = kz * v.x - kx * v.z,
    cz = kx * v.y - ky * v.x;
  const x = v.x * cos + cx * sin + kx * d * (1 - cos);
  const y = v.y * cos + cy * sin + ky * d * (1 - cos);
  const z = v.z * cos + cz * sin + kz * d * (1 - cos);
  v.x = x;
  v.y = y;
  v.z = z;
}

/** Add the part of gravity that runs along the ground plane. */
function addSlopeGravity(v: Vec3, n: Vec3, gravity: number, dt: number) {
  const g = { x: 0, y: -gravity, z: 0 };
  projectOnPlane(g, n);
  v.x += g.x * dt;
  v.y += g.y * dt;
  v.z += g.z * dt;
}

/** Remove the component of v pointing into the plane (Q3 PM_ClipVelocity, overbounce 1). */
function clipInto(v: Vec3, n: Vec3) {
  const d = v.x * n.x + v.y * n.y + v.z * n.z;
  if (d < 0) {
    v.x -= d * n.x;
    v.y -= d * n.y;
    v.z -= d * n.z;
  }
}

/** Put v on the plane, keeping its length. */
function projectKeepSpeed(v: Vec3, n: Vec3) {
  const speed = Math.hypot(v.x, v.y, v.z);
  projectOnPlane(v, n);
  const len = Math.hypot(v.x, v.y, v.z);
  if (len > 1e-6) {
    v.x *= speed / len;
    v.y *= speed / len;
    v.z *= speed / len;
  }
}

function projectOnPlane(v: Vec3, n: Vec3) {
  const d = v.x * n.x + v.y * n.y + v.z * n.z;
  v.x -= d * n.x;
  v.y -= d * n.y;
  v.z -= d * n.z;
}
