import * as THREE from 'three/webgpu';
import { uv, vec3, float, uniform } from 'three/tsl';
import type { ParticleEffect, ParticleWorld } from 'elate-particles/three';
import type { Player } from './pmove';
import { TwoBoneIK } from './two-bone-ik';
import { surfFootBoost } from './particles';

const V = THREE.Vector3;
const Q = THREE.Quaternion;
const up = new V(0, 1, 0);
const { clamp, damp } = THREE.MathUtils;

/** Below this horizontal speed (m/s, slower than running) the surf wake trails turn off instead of dragging through the body. */
const SURF_TRAIL_MIN_SPEED = 5;
// Foot aura ellipse (half extents along the board's local X and Y; matches the plane geometry below).
const AURA_HALF_ACROSS = 0.115;
const AURA_HALF_ALONG = 0.215;
// Hard landing: a brief bright pulse of the boot glow after slamming into the ground.
const IMPACT_MIN_SPEED = 25;
const IMPACT_MIN_DESCENT = 12;
const IMPACT_PULSE_TIME = 0.3;
const IMPACT_AURA_BOOST = 1.6;
const IMPACT_WAKE_BOOST = 2.5;

function hoverAura() {
  const mat = new THREE.MeshBasicNodeMaterial({
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  mat.forceSinglePass = true;
  // Sits on the ramp surface: pulled toward the camera so a glass ramp's depth never hides it (see renderOrder)
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -2;
  mat.polygonOffsetUnits = -4;
  const strength = uniform(0);
  const x = uv().x.mul(2).sub(1).abs();
  const y = uv().y;
  mat.colorNode = vec3(1.34, 1.38, 1.43);
  // A soft oval under the entire sole with a thin, luminous outer rim.
  const r = x.mul(x).add(y.mul(2).sub(1).pow2()).sqrt();
  const rim = float(1).sub(r.sub(0.77).abs().mul(29)).saturate();
  const glow = r.oneMinus().saturate().pow(1.75);
  mat.opacityNode = rim.mul(0.49).add(glow.mul(0.58)).mul(strength);
  return { mat, strength };
}

/** One hover ring for the shader warm-up: the real ones stay hidden until she first surfs or lands hard. */
export function warmupHoverRing() {
  return new THREE.Mesh(new THREE.PlaneGeometry(1, 1), hoverAura().mat);
}

class Leg {
  readonly thigh: THREE.Object3D;
  readonly shin: THREE.Object3D;
  readonly foot: THREE.Object3D;
  private readonly rest: THREE.Quaternion;
  private readonly ik: TwoBoneIK;
  private readonly aura = hoverAura();
  private readonly board = new THREE.Mesh(
    new THREE.PlaneGeometry(AURA_HALF_ACROSS * 2, AURA_HALF_ALONG * 2, 12, 16), this.aura.mat);
  // The same glow again, drawn after a glass ramp (see the constructor)
  private readonly auraOver = hoverAura();
  private readonly boardOver = new THREE.Mesh(this.board.geometry, this.auraOver.mat);
  /** Particle stream following this foot's trajectory (world-space emitter ribbon). */
  private readonly stream: ParticleEffect | null;
  private streamActive = false;
  private readonly streamLast = new V();
  readonly yaw: THREE.Quaternion;
  readonly toe: THREE.Vector3;

  constructor(figure: THREE.Group, readonly side: number, particles?: ParticleWorld | null) {
    const name = side > 0 ? 'Left' : 'Right';
    this.thigh = figure.getObjectByName(name + 'UpperLeg')!;
    this.shin = figure.getObjectByName(name + 'LowerLeg')!;
    this.foot = figure.getObjectByName(name + 'Foot')!;
    this.rest = this.foot.getWorldQuaternion(new Q());
    this.ik = new TwoBoneIK(this.thigh, this.shin, this.foot);
    this.yaw = new Q().setFromAxisAngle(up, -Math.PI / 2 + side * 0.28);
    this.toe = new V(0, 0, 1).applyQuaternion(this.yaw);
    this.board.name = name + ' hover ring';
    // A shallow dish keeps the glow visible edge-on, just below the boot piping.
    const p = this.board.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const r = Math.hypot(p.getX(i) / AURA_HALF_ACROSS, p.getY(i) / AURA_HALF_ALONG);
      p.setZ(i, -0.036 * Math.min(1, r * r * 1.8));
    }
    // A glass ramp (transparent, renderOrder 0) copies the frame drawn so far and replaces the pixels under it with
    // that copy, refracted. The glow is drawn before it (so it shows in the glass) and, while on a glass ramp, again
    // after it (the ramp covers the feet otherwise). Off glass only the first draws: no double brightness.
    this.board.renderOrder = -1;
    this.boardOver.renderOrder = 2;
    this.boardOver.name = this.board.name + ' (over glass)';
    this.clearTrail();
    figure.add(this.board, this.boardOver);
    this.stream = particles?.spawn('surf-foot-stream', {
      autoRelease: false,
      params: { emit: 0, life: 0.1 },
    }) ?? null;
  }

  plant(figure: THREE.Group, goal: THREE.Vector3, hint: THREE.Vector3, rotation: THREE.Quaternion, w: number) {
    const footRotation = figure.getWorldQuaternion(new Q()).multiply(rotation).multiply(this.rest);
    this.ik.place(figure, goal, hint, footRotation, w);
  }

  clearTrail() {
    this.board.visible = this.boardOver.visible = false;
    this.stream?.setParam('emit', 0);
    this.streamActive = false;
  }

  // The boot extends 52 mm behind the ankle and 176 mm ahead. Support its rounded
  // footprint on the near edge, whether the ramp meets the toe, heel or side.
  clearance(n: THREE.Vector3) {
    const along = this.toe.dot(n);
    const across = this.toe.z * n.x - this.toe.x * n.z;
    return 0.096 * n.y + 0.042 * Math.hypot(n.x, n.z) + 0.073 * Math.abs(along)
      - 0.062 * along - 0.006 * this.side * across + 0.018;
  }

  trail(figure: THREE.Group, flow: THREE.Vector3, speed: number, w: number, overGlass: boolean, pulse: number, trailOn: boolean) {
    this.place(figure, flow, speed, w, pulse, trailOn);
    this.boardOver.visible = overGlass && this.board.visible;
    this.boardOver.position.copy(this.board.position);
    this.boardOver.quaternion.copy(this.board.quaternion);
    this.auraOver.strength.value = this.aura.strength.value;
  }

  private place(figure: THREE.Group, flow: THREE.Vector3, speed: number, w: number, pulse: number, trailOn: boolean) {
    this.board.visible = w > 0.02 || pulse > 0.02;
    if (!this.board.visible) {
      this.updateStream(figure, flow, false, 0, 0.1);
      return;
    }
    // Follow the actual blended ankle during a landing, including its yaw.
    const q = figure.getWorldQuaternion(new Q()).invert()
      .multiply(this.foot.getWorldQuaternion(new Q())).multiply(this.rest.clone().invert());
    const ankle = figure.worldToLocal(this.foot.getWorldPosition(new V()));
    this.board.position.copy(ankle).add(new V(0.006 * this.side, -0.062, 0.062).applyQuaternion(q));
    this.board.quaternion.copy(q).multiply(new Q().setFromAxisAngle(new V(1, 0, 0), -Math.PI / 2));
    this.aura.strength.value = w * w + pulse * IMPACT_AURA_BOOST;
    if (!trailOn || w <= 0.02 || speed <= 0.2) {
      this.updateStream(figure, flow, false, 0, 0.1);
      return;
    }
    const across = new V().crossVectors(flow, up).normalize();
    // Project the foot aura ellipse onto the stream's cross direction: its width spans the outermost edge of the
    // aura whatever way the foot points relative to movement.
    const boardX = new V(1, 0, 0).applyQuaternion(this.board.quaternion);
    const boardY = new V(0, 1, 0).applyQuaternion(this.board.quaternion);
    const halfWidth = Math.hypot(AURA_HALF_ACROSS * boardX.dot(across), AURA_HALF_ALONG * boardY.dot(across));
    const width = halfWidth * 2;
    const length = clamp(0.22 + speed * 0.049, 0.24, 1.45);
    const life = clamp(length / Math.max(speed, 0.001), 0.045, 0.8);
    this.updateStream(figure, flow, true, width, life);
  }

  /** Move the attached particle emitter to the foot and run its world-space ribbon trail. */
  private updateStream(figure: THREE.Group, flow: THREE.Vector3, active: boolean, width: number, life: number) {
    const stream = this.stream;
    if (!stream) return;
    if (!active) {
      stream.setParam('emit', 0);
      this.streamActive = false;
      return;
    }
    const anchor = this.board.position.clone().addScaledVector(flow, -0.03);
    anchor.y -= 0.016;
    figure.localToWorld(anchor);
    const figQ = figure.getWorldQuaternion(new Q());
    const flowWorld = flow.clone().applyQuaternion(figQ);
    const across = new V().crossVectors(flowWorld, up);
    if (across.lengthSq() < 1e-6) across.set(1, 0, 0);
    else across.normalize();
    // Local X of the effect lies across the stream, so the two rail emitters sit on the aura's edges as it curves.
    const frame = new THREE.Matrix4().makeBasis(across, up, new V().crossVectors(across, up));
    stream.setTransform(anchor, new Q().setFromRotationMatrix(frame), width);
    stream.setParam('emit', 1);
    stream.setParam('life', life);
    if (!this.streamActive || this.streamLast.distanceToSquared(anchor) > 64) stream.teleport();
    this.streamLast.copy(anchor);
    this.streamActive = true;
  }
}

export class SurfPose {
  readonly normal = new V(0, 1, 0);
  private readonly velocity = new V();
  readonly legs: Leg[];
  weight = 0;
  glow = 0;
  /** Brief bright foot-aura flash after a hard landing (1 at impact, fades to 0). */
  pulse = 0;
  /** Touching a glass surf ramp (held briefly: contacts flicker): the glow also draws over it. */
  private overGlass = false;
  private glassHold = 0;

  constructor(private readonly figure: THREE.Group, particles?: ParticleWorld | null) {
    this.legs = [new Leg(figure, 1, particles), new Leg(figure, -1, particles)];
  }

  /** Hard landing (fast enough and falling): flash the foot aura and boot glow. */
  impact(speed: number, descent: number) {
    if (speed >= IMPACT_MIN_SPEED && descent >= IMPACT_MIN_DESCENT) this.pulse = 1;
  }

  /** Turn the surf stance and boot glow off at once (death): hide both ankle plates and stop their wake streams. */
  clear() {
    this.weight = 0;
    this.glow = 0;
    this.pulse = 0;
    this.overGlass = false;
    this.glassHold = 0;
    surfFootBoost.value = 1;
    for (const leg of this.legs) leg.clearTrail();
  }

  update(player: Player, dt: number, stopped: boolean, glassUnder: (shape: number) => boolean = () => false) {
    this.pulse = Math.max(0, this.pulse - dt / IMPACT_PULSE_TIME);
    const contact = stopped ? null : player.rampContact;
    this.glassHold = contact && glassUnder(player.surfShape) ? 0.15 : Math.max(0, this.glassHold - dt);
    this.overGlass = !stopped && this.glassHold > 0;
    const approach = !stopped && !contact ? player.approachingRamp : null;
    const surface = contact ?? approach?.normal;
    if (surface) {
      const target = new V(surface.x, surface.y, surface.z).normalize();
      if (this.weight < 0.01) this.normal.copy(target);
      else this.normal.lerp(target, 1 - Math.exp(-19 * dt)).normalize();
      this.velocity.copy(player.velocity).projectOnPlane(this.normal);
    } else {
      // Between ramps the wake follows the horizontal velocity, so a launch never swings it into a vertical streak.
      this.velocity.set(player.velocity.x, 0, player.velocity.z);
    }
    // Set the stance before impact. Landing compression waits for contact. The light follows surf mode (from a ramp,
    // through the air and bhops between ramps: Player.surfEffect), not just the contact.
    const lit = !stopped && (!!contact || player.surfEffect);
    this.glow = damp(this.glow, lit ? 1 : 0, lit ? 17 : 12, dt);
    const prepare = approach ? THREE.MathUtils.smoothstep(1 - approach.fraction, 0, 0.95) : 0;
    this.weight = contact ? damp(this.weight, 1, 17, dt)
      : clamp(prepare, this.weight * Math.exp(-12 * dt), this.weight + 9 * dt);
    if (this.weight < 0.001) this.weight = 0;
    return !!contact;
  }

  apply(hips: THREE.Object3D, player: Player, sway: number, compression: number) {
    const w = this.weight;
    const figure = this.figure;
    const inverse = figure.getWorldQuaternion(new Q()).invert();
    const n = this.normal.clone().applyQuaternion(inverse);
    // Only the line between the boots inclines. Both soles stay horizontal.
    const board = new V(0, -n.z, n.y).normalize();
    // The lower sphere of the mover touches the plane at centre - radius * normal.
    const centre = new V(0, player.capsule.c1.y, 0).addScaledVector(n, -player.capsule.radius);
    const offset = (this.legs[0].clearance(n) + this.legs[1].clearance(n)) / 2;
    const pelvis = centre.clone().addScaledVector(n, offset + 0.065);
    pelvis.y = centre.y + offset * n.y + 0.708 - 0.192 * Math.abs(board.y) + 0.01 * sway - compression;
    hips.position.lerp(hips.parent!.worldToLocal(figure.localToWorld(pelvis)), w);
    for (const leg of this.legs) {
      const ankle = centre.clone().addScaledVector(n, leg.clearance(n)).addScaledVector(board, leg.side * 0.225);
      leg.plant(figure, ankle, new V(-1, 0, leg.side * 0.32 + 0.28), leg.yaw, w);
    }
    return board.y;
  }

  /** The boots' glow ring and stream, after the legs are posed: on whenever the light is, in the surf stance or not. */
  trails(player: Pick<Player, 'horizontalSpeed'>) {
    surfFootBoost.value = 1 + this.pulse * IMPACT_WAKE_BOOST;
    const flow = this.velocity.clone().applyQuaternion(this.figure.getWorldQuaternion(new Q()).invert());
    const speed = flow.length();
    if (speed < 0.001) flow.set(0, 0, 1);
    else flow.normalize();
    // Lost forward momentum (hit a wall, fell off): no wake ribbon through the body; the boot glow stays.
    const trailOn = player.horizontalSpeed >= SURF_TRAIL_MIN_SPEED;
    for (const leg of this.legs) leg.trail(this.figure, flow, speed, this.glow, this.overGlass, this.pulse, trailOn);
  }
}
