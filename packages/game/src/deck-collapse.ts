// Disintegrator deck collapse: after the giant cannon's shot, its floating deck pads and the cannon itself shake,
// lose their colliders and tumble down into the void, while the player is kicked on a high arc into the arena to a
// landing marker (`disintegrator-landing`, a checkpointSpawn in the arena zone, movable in the editor).
//
// What falls: every entity in the arena zone whose editor group starts with `deck-` or `disintegrator-` (the
// `deck-pad-N` groups, the `disintegrator-cannon` group). Each group falls as one rigid piece around its centre,
// outer pads first, the cannon last. When everything is out of sight `disintegrator-collapsed` is set (saved) and
// Flags hides those groups for good (Flags.shown), so a reload or respawn never brings the deck back.

import * as THREE from 'three/webgpu';
import type { Physics } from '@game/box3d-wasm';
import type { World } from '@game/engine';
import { jumpPadVelocity } from '@game/engine';
import type { Player } from './pmove';

export const DECK_COLLAPSE_ZONE = 'garbage-collector-arena';
/** Set (saved) once the deck has fallen away; hides every deck group from then on. */
export const DECK_COLLAPSED_FLAG = 'disintegrator-collapsed';
/** checkpointSpawn in the arena where the player's launch arc lands. */
export const DECK_LANDING_ID = 'disintegrator-landing';
/** Editor groups that make up the deck and cannon. */
export const isDeckGroup = (group: string | undefined) => !!group && /^(deck-|disintegrator-)/.test(group);

export const deckCollapseTuning = {
  /** Seconds of shaking before the first pad drops. */
  shudder: 0.8,
  /** Shake amplitude (m) while shuddering. */
  shake: 0.12,
  /** Seconds after the start when the player is kicked into the arena. */
  launchAt: 0.6,
  /** Launch arc apex (m above the higher of start and landing). */
  apex: 24,
  /** Drop delay range (s, after the shudder): the farthest pads go first, the centre pad last. */
  dropDelay: [0, 1.4] as [number, number],
  /** Extra delay (s) for the cannon after the centre pad. */
  cannonDelay: 0.5,
  /** Fall acceleration (m/s²): a little under real gravity reads as huge and heavy. */
  gravity: 16,
  /** Outward drift (m/s) away from the deck centre while falling. */
  drift: 2.5,
  /** Tumble rate range (deg/s) for pads; the cannon turns slower. */
  spin: [12, 40] as [number, number],
  cannonSpin: 7,
  /** Metres fallen before a piece is gone. */
  depth: 320,
  /** Landing when the marker is missing (the basin floor on the deck side). */
  fallbackLanding: [-4628.6, 1, 27.9] as [number, number, number],
};

interface Part {
  object: THREE.Object3D;
  /** Position relative to the piece pivot and the placed rotation, at the start. */
  offset: THREE.Vector3;
  quat: THREE.Quaternion;
}

interface Piece {
  group: string;
  parts: Part[];
  bodies: number[];
  pivot: THREE.Vector3;
  delay: number;
  fall: THREE.Vector3; // displacement so far
  vel: THREE.Vector3;
  axis: THREE.Vector3;
  spin: number; // rad/s
  angle: number;
  cannon: boolean;
  dropped: boolean;
}

const FAR = { x: 0, y: -100000, z: 0 };
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

export class DeckCollapse {
  private pieces: Piece[] = [];
  private t = 0;
  private launched = true;
  active = false;
  /** Shaking starts (rumble), the player is launched, a piece drops, everything is gone. */
  onRumble?: (at: THREE.Vector3) => void;
  onLaunch?: (from: THREE.Vector3, to: THREE.Vector3) => void;
  onDrop?: (at: THREE.Vector3, cannon: boolean) => void;
  onGone?: () => void;

  constructor(
    private world: World,
    private physics: Physics,
    private player: Player,
    private gravity: () => number,
  ) {}

  /** Start the collapse and the player's launch. False if the arena isn't loaded (nothing to animate). */
  start() {
    const zone = this.world.zones.get(DECK_COLLAPSE_ZONE);
    if (!zone) return false;
    const groups = new Map<string, { object: THREE.Object3D; body?: number }[]>();
    for (const inst of this.world.entities()) {
      if (!inst.key.startsWith(`${DECK_COLLAPSE_ZONE}/`) || !isDeckGroup(inst.def.group)) continue;
      const list = groups.get(inst.def.group!) ?? [];
      list.push({ object: inst.object, body: inst.body });
      groups.set(inst.def.group!, list);
    }
    const T = deckCollapseTuning;
    const rand = mulberry(7);
    const all = new THREE.Vector3();
    let n = 0;
    this.pieces = [];
    for (const [group, list] of groups) {
      const cannon = group === 'disintegrator-cannon';
      const pivot = new THREE.Vector3();
      for (const { object } of list) pivot.add(object.position);
      pivot.divideScalar(list.length);
      if (!cannon) {
        all.add(pivot);
        n++;
      }
      const bodies = list.flatMap(({ body }) => (body === undefined ? [] : [body]));
      // Pads stay solid until the kick (the player stands on one); the cannon gets out of the arc's way now
      if (cannon) this.clear(bodies);
      this.pieces.push({
        group,
        cannon,
        pivot,
        bodies,
        parts: list.map(({ object }) => ({ object, offset: object.position.clone().sub(pivot), quat: object.quaternion.clone() })),
        delay: 0,
        fall: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        axis: new THREE.Vector3(rand() - 0.5, rand() * 0.3, rand() - 0.5).normalize(),
        spin: THREE.MathUtils.degToRad(cannon ? T.cannonSpin : T.spin[0] + rand() * (T.spin[1] - T.spin[0])) * (rand() < 0.5 ? -1 : 1),
        angle: 0,
        dropped: false,
      });
    }
    const centre = n ? all.divideScalar(n) : new THREE.Vector3();
    const far = Math.max(1, ...this.pieces.map((p) => horizontal(p.pivot, centre)));
    for (const p of this.pieces) {
      const k = 1 - horizontal(p.pivot, centre) / far; // 0 outermost .. 1 centre
      p.delay = T.shudder + (p.cannon ? T.dropDelay[1] + T.cannonDelay : T.dropDelay[0] + k * (T.dropDelay[1] - T.dropDelay[0]) + rand() * 0.25);
      const out = new THREE.Vector3(p.pivot.x - centre.x, 0, p.pivot.z - centre.z);
      if (out.lengthSq() > 1e-6) out.normalize().multiplyScalar(T.drift * (p.cannon ? 0.4 : 1));
      p.vel.copy(out);
    }
    this.t = 0;
    this.launched = false;
    this.active = true;
    this.onRumble?.(centre);
    return true;
  }

  /** Kick the player on an arc to the landing marker (also used on its own when the deck is gone). */
  launch() {
    const T = deckCollapseTuning;
    const mark = this.world.get(`${DECK_COLLAPSE_ZONE}/${DECK_LANDING_ID}`)?.def.position ?? T.fallbackLanding;
    const p = this.player.position;
    const from = new THREE.Vector3(p.x, p.y, p.z);
    const to = new THREE.Vector3(...mark);
    const v = jumpPadVelocity(from, to, T.apex, this.gravity());
    this.player.velocity = { x: v.x, y: v.y, z: v.z };
    this.player.guidedJump = true; // no air steering: it lands on the marker
    this.onLaunch?.(from, to);
  }

  /** Per frame (dt 0 while paused). */
  update(dt: number) {
    if (!this.active || dt <= 0) return;
    const T = deckCollapseTuning;
    this.t += dt;
    if (!this.launched && this.t >= T.launchAt) {
      this.launched = true;
      // Nothing of the deck may stand in the arc: from in front of the console it points straight through it, and
      // she slid off the pad into the void instead
      for (const p of this.pieces) this.clear(p.bodies);
      this.launch();
    }
    let falling = 0;
    const q = new THREE.Quaternion();
    for (const p of this.pieces) {
      const shake = this.t < p.delay ? T.shake * Math.min(1, this.t / 0.3) : 0;
      if (this.t >= p.delay) {
        if (!p.dropped) {
          p.dropped = true;
          this.clear(p.bodies); // no collisions while falling
          this.onDrop?.(p.pivot.clone(), p.cannon);
        }
        p.vel.y -= T.gravity * dt;
        p.fall.addScaledVector(p.vel, dt);
        p.angle += p.spin * dt * Math.min(1, (this.t - p.delay) / 0.8);
      }
      if (-p.fall.y < T.depth) falling++;
      q.setFromAxisAngle(p.axis, p.angle);
      const jx = shake ? (Math.random() - 0.5) * shake : 0;
      const jy = shake ? (Math.random() - 0.5) * shake * 0.5 : 0;
      const jz = shake ? (Math.random() - 0.5) * shake : 0;
      for (const part of p.parts) {
        part.object.position.copy(part.offset).applyQuaternion(q).add(p.pivot).add(p.fall);
        part.object.position.x += jx;
        part.object.position.y += jy;
        part.object.position.z += jz;
        part.object.quaternion.copy(q).multiply(part.quat);
        part.object.visible = -p.fall.y < T.depth;
      }
    }
    if (falling === 0) {
      this.active = false;
      this.pieces = [];
      this.onGone?.();
    }
  }

  private clear(bodies: number[]) {
    for (const body of bodies) this.physics.setTransform(body, FAR, IDENTITY);
    bodies.length = 0;
  }

  /** New game / zone rebuilt: drop any running collapse (the flag decides what exists). */
  reset() {
    this.active = false;
    this.launched = true;
    this.pieces = [];
  }

  state() {
    return { active: this.active, t: +this.t.toFixed(2), pieces: this.pieces.length, launched: this.launched };
  }
}

function horizontal(a: THREE.Vector3, b: THREE.Vector3) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function mulberry(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
