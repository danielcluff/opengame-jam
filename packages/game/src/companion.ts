// Companion: placeholder model + follow behaviour. A small floating digital being (cone body, faceted head with a
// glowing visor, spinning halo, two orbiting data bits) that floats ahead and to the left of the player, lagging a
// little so it trails behind at speed. Conversations park it facing the player (see dialogue/stage.ts).
// The real model replaces buildModel(); keep the head height (HEAD_Y) so conversation framing still works.

import * as THREE from 'three/webgpu';
import { outlineMesh, toonMaterial } from '@game/engine';
import type { Vec3 } from '@game/box3d-wasm';

export const companionTuning = {
  /** Follow spot relative to the player's view: meters to the left, behind (negative = ahead), and above the feet. */
  side: 2.6,
  behind: -1.2,
  height: 0.75,
  /** Follow responsiveness (1/s): higher = tighter. At speed it trails v / follow meters behind. */
  follow: 6,
  /** Turn rate toward its facing (1/s). */
  turn: 6,
  /** Further than this from its spot (m): teleport (respawn, travel). */
  teleport: 35,
  /** Hover bob amplitude (m). */
  hover: 0.06,
  /** Hidden when the game camera is closer than this (m), so it never fills the screen. */
  nearHide: 0.9,
};

/** Eye height of the model above its root (m). Conversations put this at the player's eye level. */
export const HEAD_Y = 1.62;

const tmp = new THREE.Vector3();

export class Companion {
  readonly object = new THREE.Group();
  /** Root position (the model's "feet": it floats, so nothing is actually there). */
  readonly position = new THREE.Vector3();
  yaw = 0;
  /** Name its lines use in the story (`Companion: ...`). */
  name = 'Companion';
  private model = new THREE.Group();
  private halo!: THREE.Mesh;
  private visor!: THREE.Mesh;
  private bits: THREE.Mesh[] = [];
  private hold: { pos: THREE.Vector3; yaw: number } | null = null;
  private placed = false;
  private talkLeft = 0;
  private t = 0;

  constructor() {
    this.object.name = 'companion';
    this.object.add(this.model);
    this.buildModel();
  }

  private buildModel() {
    const body = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.78, 10, 1).rotateX(Math.PI), toonMaterial({ color: 0x163a5c, shade: 0x0a0f2a, rim: 0x4ff4ff, rimStrength: 0.9 }));
    body.position.y = 1.1;
    body.add(outlineMesh(body.geometry, 0.025));
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.19, 0), toonMaterial({ color: 0x2a6f9a, shade: 0x101a3c, rim: 0x4ff4ff, rimStrength: 0.9 }));
    head.position.y = HEAD_Y;
    head.add(outlineMesh(head.geometry, 0.022));
    // Visor on the -Z side (the model's front, same convention as the camera's yaw)
    this.visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.05, 0.08), toonMaterial({ color: 0x4ff4ff, shade: 0x1a8fa8, rim: 0xffffff, rimStrength: 0, glow: 1.2 }));
    this.visor.position.set(0, 0.01, -0.15);
    head.add(this.visor);
    this.halo = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.022, 6, 32).rotateX(Math.PI / 2), toonMaterial({ color: 0x4ff4ff, shade: 0x1a8fa8, rimStrength: 0, glow: 1.2 }));
    this.halo.position.y = HEAD_Y + 0.3;
    const bitMat = toonMaterial({ color: 0xff6bf0, shade: 0x7a2a8a, rimStrength: 0, glow: 0.8 });
    const bitGeo = new THREE.OctahedronGeometry(0.05, 0);
    for (let i = 0; i < 2; i++) this.bits.push(new THREE.Mesh(bitGeo, bitMat));
    this.model.add(body, head, this.halo, ...this.bits);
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

  /** Back to following the player. */
  release() {
    this.hold = null;
  }

  get parked() {
    return this.hold !== null;
  }

  /** Visor pulses for `seconds` (speaking). */
  speak(seconds: number) {
    this.talkLeft = Math.max(this.talkLeft, seconds);
  }

  /** Jump straight to the follow spot (respawn, travel). */
  snap(feet: Vec3, viewYaw: number) {
    this.followSpot(feet, viewYaw, this.position);
    this.yaw = viewYaw;
    this.placed = true;
  }

  /** Per rendered frame (real time: it keeps floating while a conversation pauses the game). */
  update(dt: number, feet: Vec3, viewYaw: number, camera?: THREE.Camera) {
    const c = companionTuning;
    this.t += dt;
    let goal: THREE.Vector3;
    let face: number;
    if (this.hold) {
      goal = this.hold.pos;
      face = this.hold.yaw;
    } else {
      goal = this.followSpot(feet, viewYaw, tmp);
      face = viewYaw;
    }
    if (!this.placed || this.position.distanceTo(goal) > c.teleport) {
      this.position.copy(goal);
      this.yaw = face;
      this.placed = true;
    }
    this.position.lerp(goal, 1 - Math.exp(-c.follow * dt));
    let dy = face - this.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * (1 - Math.exp(-c.turn * dt));

    this.object.position.copy(this.position);
    this.object.rotation.set(0, this.yaw, 0);
    this.model.position.y = this.bob();
    this.halo.rotation.y = this.t * 1.3;
    for (let i = 0; i < this.bits.length; i++) {
      const a = this.t * 2.2 + i * Math.PI;
      this.bits[i].position.set(Math.cos(a) * 0.42, 1.15 + Math.sin(this.t * 3 + i) * 0.12, Math.sin(a) * 0.42);
      this.bits[i].rotation.set(this.t * 2, this.t * 3, 0);
    }
    this.talkLeft = Math.max(0, this.talkLeft - dt);
    this.visor.userData.flash = this.talkLeft > 0 ? 0.12 + 0.12 * Math.sin(this.t * 22) : 0;
    if (camera) this.object.visible = camera.position.distanceTo(this.head(tmp)) > c.nearHide;
  }

  private followSpot(feet: Vec3, yaw: number, out: THREE.Vector3) {
    const c = companionTuning;
    // forward = (-sin yaw, 0, -cos yaw), right = (cos yaw, 0, -sin yaw)
    const s = Math.sin(yaw),
      co = Math.cos(yaw);
    return out.set(feet.x - co * c.side + s * c.behind, feet.y + c.height, feet.z + s * c.side + co * c.behind);
  }
}
