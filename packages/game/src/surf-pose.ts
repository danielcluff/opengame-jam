import * as THREE from 'three/webgpu';
import { uv, vec3, float, uniform } from 'three/tsl';
import type { Player } from './pmove';

const V = THREE.Vector3;
const Q = THREE.Quaternion;
const up = new V(0, 1, 0);
const { clamp, damp } = THREE.MathUtils;

// Work in the visual model's frame (Y up, +Z forward). Convert a joint's target
// orientation to parent space only after its ancestors are in their final pose.
function orient(bone: THREE.Object3D, target: THREE.Quaternion, weight: number) {
  const local = bone.parent!.getWorldQuaternion(new Q()).invert().multiply(target);
  bone.quaternion.slerp(local, weight);
}

function aim(bone: THREE.Object3D, child: THREE.Object3D, to: THREE.Vector3, weight: number) {
  const start = bone.getWorldPosition(new V());
  const axis = child.getWorldPosition(new V()).sub(start).normalize();
  const delta = new Q().setFromUnitVectors(axis, to.clone().sub(start).normalize());
  orient(bone, delta.multiply(bone.getWorldQuaternion(new Q())), weight);
}

function hoverLight(ring: boolean) {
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
  if (ring) {
    // A soft oval under the entire sole with a thin, luminous outer rim.
    const r = x.mul(x).add(y.mul(2).sub(1).pow2()).sqrt();
    const rim = float(1).sub(r.sub(0.77).abs().mul(29)).saturate();
    const glow = r.oneMinus().saturate().pow(1.75);
    mat.opacityNode = rim.mul(0.49).add(glow.mul(0.58)).mul(strength);
  } else {
    // Broad, feathered wake. The two narrow rails trace the edges of the board.
    const s = x.div(y.mul(0.42).add(0.58));
    const core = s.oneMinus().saturate().pow(1.7);
    const rails = float(1).sub(s.sub(0.75).abs().mul(13)).saturate();
    const fade = y.pow(1.55).mul(y.oneMinus().mul(9).saturate());
    mat.opacityNode = core.mul(0.41).add(rails.mul(0.52)).mul(fade).mul(strength);
  }
  return { mat, strength };
}

class Leg {
  readonly thigh: THREE.Object3D;
  readonly shin: THREE.Object3D;
  readonly foot: THREE.Object3D;
  private readonly rest: THREE.Quaternion;
  private readonly a: number;
  private readonly b: number;
  private readonly wake = hoverLight(false);
  private readonly aura = hoverLight(true);
  private readonly board = new THREE.Mesh(new THREE.PlaneGeometry(0.23, 0.43, 12, 16), this.aura.mat);
  private readonly streak = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.wake.mat);
  // The same glow again, drawn after a glass ramp (see the constructor)
  private readonly wakeOver = hoverLight(false);
  private readonly auraOver = hoverLight(true);
  private readonly boardOver = new THREE.Mesh(this.board.geometry, this.auraOver.mat);
  private readonly streakOver = new THREE.Mesh(this.streak.geometry, this.wakeOver.mat);
  readonly yaw: THREE.Quaternion;
  readonly toe: THREE.Vector3;

  constructor(figure: THREE.Group, readonly side: number) {
    const name = side > 0 ? 'Left' : 'Right';
    this.thigh = figure.getObjectByName(name + 'UpperLeg')!;
    this.shin = figure.getObjectByName(name + 'LowerLeg')!;
    this.foot = figure.getObjectByName(name + 'Foot')!;
    this.rest = this.foot.getWorldQuaternion(new Q());
    const knee = this.shin.getWorldPosition(new V());
    this.a = knee.distanceTo(this.thigh.getWorldPosition(new V()));
    this.b = knee.distanceTo(this.foot.getWorldPosition(new V()));
    this.yaw = new Q().setFromAxisAngle(up, -Math.PI / 2 + side * 0.28);
    this.toe = new V(0, 0, 1).applyQuaternion(this.yaw);
    this.board.name = name + ' hover ring';
    // A shallow dish keeps the glow visible edge-on, just below the boot piping.
    const p = this.board.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const r = Math.hypot(p.getX(i) / 0.115, p.getY(i) / 0.215);
      p.setZ(i, -0.036 * Math.min(1, r * r * 1.8));
    }
    this.streak.name = name + ' boot wake';
    // A glass ramp (transparent, renderOrder 0) copies the frame drawn so far and replaces the pixels under it with
    // that copy, refracted. The glow is drawn before it (so it shows in the glass) and, while on a glass ramp, again
    // after it (the ramp covers the feet otherwise). Off glass only the first draws: no double brightness.
    this.board.renderOrder = this.streak.renderOrder = -1;
    this.boardOver.renderOrder = this.streakOver.renderOrder = 2;
    this.boardOver.name = this.board.name + ' (over glass)';
    this.streakOver.name = this.streak.name + ' (over glass)';
    this.clearTrail();
    figure.add(this.board, this.streak, this.boardOver, this.streakOver);
  }

  // Two-link IK. The hint controls the knee plane, never the lengths of the bones.
  plant(figure: THREE.Group, goal: THREE.Vector3, hint: THREE.Vector3, rotation: THREE.Quaternion, w: number) {
    const hip = figure.worldToLocal(this.thigh.getWorldPosition(new V()));
    const axis = goal.clone().sub(hip);
    const reach = clamp(axis.length(), Math.abs(this.a - this.b) + 0.001, this.a + this.b - 0.001);
    axis.normalize();
    const along = (this.a ** 2 - this.b ** 2 + reach ** 2) / (2 * reach);
    const bend = Math.sqrt(Math.max(0, this.a ** 2 - along ** 2));
    const pole = hint.addScaledVector(axis, -axis.dot(hint)).normalize();
    const knee = hip.addScaledVector(axis, along).addScaledVector(pole, bend);
    aim(this.thigh, this.shin, figure.localToWorld(knee), w);
    aim(this.shin, this.foot, figure.localToWorld(goal.clone()), w);
    const footRotation = figure.getWorldQuaternion(new Q()).multiply(rotation).multiply(this.rest);
    orient(this.foot, footRotation, w);
  }

  clearTrail() {
    this.board.visible = this.streak.visible = this.boardOver.visible = this.streakOver.visible = false;
  }

  // The boot extends 52 mm behind the ankle and 176 mm ahead. Support its rounded
  // footprint on the near edge, whether the ramp meets the toe, heel or side.
  clearance(n: THREE.Vector3) {
    const along = this.toe.dot(n);
    const across = this.toe.z * n.x - this.toe.x * n.z;
    return 0.096 * n.y + 0.042 * Math.hypot(n.x, n.z) + 0.073 * Math.abs(along)
      - 0.062 * along - 0.006 * this.side * across + 0.018;
  }

  trail(figure: THREE.Group, flow: THREE.Vector3, speed: number, w: number, overGlass: boolean) {
    this.place(figure, flow, speed, w);
    this.boardOver.visible = overGlass && this.board.visible;
    this.streakOver.visible = overGlass && this.streak.visible;
    this.boardOver.position.copy(this.board.position);
    this.boardOver.quaternion.copy(this.board.quaternion);
    this.streakOver.position.copy(this.streak.position);
    this.streakOver.quaternion.copy(this.streak.quaternion);
    this.streakOver.scale.copy(this.streak.scale);
    this.auraOver.strength.value = this.aura.strength.value;
    this.wakeOver.strength.value = this.wake.strength.value;
  }

  private place(figure: THREE.Group, flow: THREE.Vector3, speed: number, w: number) {
    this.board.visible = w > 0.02;
    this.streak.visible = this.board.visible && speed > 0.2;
    if (!this.board.visible) return;
    // Follow the actual blended ankle during a landing, including its yaw.
    const q = figure.getWorldQuaternion(new Q()).invert()
      .multiply(this.foot.getWorldQuaternion(new Q())).multiply(this.rest.clone().invert());
    const ankle = figure.worldToLocal(this.foot.getWorldPosition(new V()));
    this.board.position.copy(ankle).add(new V(0.006 * this.side, -0.062, 0.062).applyQuaternion(q));
    this.board.quaternion.copy(q).multiply(new Q().setFromAxisAngle(new V(1, 0, 0), -Math.PI / 2));
    this.aura.strength.value = w * w;
    if (!this.streak.visible) return;
    const across = new V().crossVectors(flow, up).normalize();
    const width = 0.15 + 0.165 * Math.abs(across.dot(this.toe));
    const length = clamp(0.22 + speed * 0.049, 0.24, 1.45);
    this.streak.position.copy(this.board.position).addScaledVector(flow, 0.06 - length / 2);
    this.streak.position.y -= 0.016;
    this.streak.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, flow, new V().crossVectors(across, flow)));
    this.streak.scale.set(width, length, 1);
    this.wake.strength.value = w * w * clamp(speed / 3, 0, 1);
  }
}

export class SurfPose {
  readonly normal = new V(0, 1, 0);
  private readonly velocity = new V();
  readonly legs: Leg[];
  weight = 0;
  glow = 0;
  /** Touching a glass surf ramp (held briefly: contacts flicker): the glow also draws over it. */
  private overGlass = false;
  private glassHold = 0;

  constructor(private readonly figure: THREE.Group) {
    this.legs = [new Leg(figure, 1), new Leg(figure, -1)];
  }

  update(player: Player, dt: number, stopped: boolean, glassUnder: (shape: number) => boolean = () => false) {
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

  /** The boots' glow ring and wake, after the legs are posed: on whenever the light is, in the surf stance or not. */
  trails() {
    if (this.glow < 0.02) {
      for (const leg of this.legs) leg.clearTrail();
      return;
    }
    const flow = this.velocity.clone().applyQuaternion(this.figure.getWorldQuaternion(new Q()).invert());
    const speed = flow.length();
    if (speed < 0.001) flow.set(0, 0, 1);
    else flow.normalize();
    for (const leg of this.legs) leg.trail(this.figure, flow, speed, this.glow, this.overGlass);
  }
}
