// The equipped model follows the right palm in the animated player frame.
//
// The pose is one function of (body center, aim direction), used both for drawing (main.ts, in the player mesh's
// frame so it goes through portals with the body) and for firing (Combat.gunMuzzle: bolts leave the barrel tip).
//
// Models (barrel along -X in their files, glTF +Y up):
// - Disintegrator: art/weapons/amber-prism-game.glb, exported from "Amber Prism/Amber Prism - Compact.blend" by
//   art/weapons/export-amber-prism.py.
// - Brute Force, Memory Leak, Packet Burst, Kill Process, Buffer Overflow: art/weapons/<name>-game.glb, exported by
//   art/weapons/export-generated-guns.py from Tripo H3.5 generations (art/weapons/generated/) of the concept sheets in
//   art/weapons/concepts/; grip at the file origin.

import * as THREE from 'three/webgpu';
import { pbrCharacterMaterial } from '@game/engine';
import { assets } from '../assets';
import type { WeaponId } from './weapons';
import amberPrismUrl from '../../../../art/weapons/amber-prism-game.glb?url';
import bruteForceUrl from '../../../../art/weapons/brute-force-game.glb?url';
import memoryLeakUrl from '../../../../art/weapons/memory-leak-game.glb?url';
import packetBurstUrl from '../../../../art/weapons/packet-burst-game.glb?url';
import killProcessUrl from '../../../../art/weapons/kill-process-game.glb?url';
import bufferOverflowUrl from '../../../../art/weapons/buffer-overflow-game.glb?url';

export const heldGunTuning = {
  /** Original length used as a scale reference so the compact model keeps the same hand fit. */
  length: 1.05,
  /** Hand position from the body center: right, up, forward (m, in the facing frame). */
  offset: [0.42, 0.3, 0.12] as [number, number, number],
  /** Emissive multiplier for the glowing channel and prism (bloom). */
  glow: 1.4,
};

interface GunModel {
  url: string;
  /** Where the hand holds it, in the model file's coordinates. */
  grip: THREE.Vector3;
  /** Barrel tip, in the model file's coordinates. */
  tip: THREE.Vector3;
  /** Length of the model in its file (m). */
  fileLength: number;
  /** Length in the game (m); unset = heldGunTuning.length. */
  length?: number;
}

const GUN_MODELS: Partial<Record<WeaponId, GunModel>> = {
  // Grip under the prism
  disintegrator: { url: amberPrismUrl, grip: new THREE.Vector3(0.3, -0.06, 0), tip: new THREE.Vector3(-0.95, 0.122, 0), fileLength: 1.9 },
  // Tips and file lengths printed by export-generated-guns.py
  bruteForce: { url: bruteForceUrl, grip: new THREE.Vector3(0, 0, 0), tip: new THREE.Vector3(-0.8086, 0.1437, 0), fileLength: 0.981, length: 0.85 },
  memoryLeak: { url: memoryLeakUrl, grip: new THREE.Vector3(0, 0, 0), tip: new THREE.Vector3(-0.774, 0.1063, 0), fileLength: 0.9808, length: 0.95 },
  packetBurst: { url: packetBurstUrl, grip: new THREE.Vector3(0, 0, 0), tip: new THREE.Vector3(-0.8323, 0.138, 0), fileLength: 0.9805, length: 0.95 },
  killProcess: { url: killProcessUrl, grip: new THREE.Vector3(0, 0, 0), tip: new THREE.Vector3(-0.8607, 0.0726, 0), fileLength: 0.9817, length: 1.0 },
  bufferOverflow: { url: bufferOverflowUrl, grip: new THREE.Vector3(0, 0, 0), tip: new THREE.Vector3(-0.7738, 0.0911, 0), fileLength: 0.9813, length: 0.85 },
};

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();
const ORIGIN = new THREE.Vector3();

export class HeldGun {
  /** Add to the player mesh (its position = body center, no rotation). */
  readonly object = new THREE.Group();
  private models = new Map<WeaponId, { root: THREE.Object3D; tip: THREE.Vector3 }>();
  private readonly animatedHand = new THREE.Vector3();

  constructor() {
    this.object.name = 'held-gun';
    this.object.visible = false;
  }

  /** Load every gun model (await before the shader warm-up so their materials compile behind the loading screen). */
  async load() {
    await Promise.all(
      Object.entries(GUN_MODELS).map(async ([id, spec]) => {
        const gltf = await assets.keep(spec.url); // the player carries it everywhere
        const scale = (spec.length ?? heldGunTuning.length) / spec.fileLength;
        // Holder frame: hand at the origin, barrel along +Z
        const holder = new THREE.Group();
        holder.rotation.y = Math.PI / 2; // file -X -> +Z
        holder.scale.setScalar(scale);
        gltf.scene.position.copy(spec.grip).negate();
        holder.add(gltf.scene);
        const mats = new Map<THREE.Material, THREE.Material>();
        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          const src = mesh.material as THREE.MeshStandardMaterial;
          if (!mats.has(src)) mats.set(src, pbrCharacterMaterial(src, heldGunTuning.glow));
          mesh.material = mats.get(src)!;
        });
        holder.updateMatrixWorld(true);
        const tip = spec.tip.clone().applyMatrix4(gltf.scene.matrixWorld);
        holder.visible = false;
        this.object.add(holder);
        this.models.set(id as WeaponId, { root: holder, tip });
      }),
    );
  }

  hasModel(id: WeaponId | null) {
    return id !== null && this.models.has(id);
  }

  /** Use the latest animated offset in the same centered frame as the portal body. */
  private pose(center: THREE.Vector3, dir: THREE.Vector3, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    const f = new THREE.Vector3(dir.x, 0, dir.z);
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
    f.normalize();
    const right = new THREE.Vector3(-f.z, 0, f.x);
    const [r, u, fw] = heldGunTuning.offset;
    if (this.animatedHand.lengthSq()) outPos.copy(center).add(this.animatedHand);
    else outPos.copy(center).addScaledVector(right, r).addScaledVector(UP, u).addScaledVector(f, fw);
    // +Z along the aim (Matrix4.lookAt points +Z from target to eye)
    outQuat.setFromRotationMatrix(m4.lookAt(dir, ORIGIN, UP));
  }

  /** Barrel tip in world space for `weapon`, or null if it has no model (or it hasn't loaded). */
  muzzle(weapon: WeaponId, center: THREE.Vector3, dir: THREE.Vector3): THREE.Vector3 | null {
    const m = this.models.get(weapon);
    if (!m) return null;
    const pos = new THREE.Vector3();
    const q = new THREE.Quaternion();
    this.pose(center, dir, pos, q);
    return m.tip.clone().applyQuaternion(q).add(pos);
  }

  /** Per frame: show `weapon`'s model (null = none), held by a body at the player mesh's origin aiming along `dir`. */
  update(weapon: WeaponId | null, dir: THREE.Vector3, hand: THREE.Vector3) {
    this.animatedHand.copy(hand);
    let any = false;
    for (const [id, m] of this.models) {
      m.root.visible = id === weapon;
      any ||= m.root.visible;
    }
    this.object.visible = any;
    if (any) this.pose(ORIGIN, dir, this.object.position, this.object.quaternion);
  }
}
