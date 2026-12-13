// The gun the player holds: the Amber Prism (Disintegrator) model at the right shoulder, aimed where the camera
// looks. Only weapons with a model show one (GUN_MODELS); the others fire from the shoulder as before.
//
// The pose is one function of (body center, aim direction), used both for drawing (main.ts, in the player mesh's
// frame so it goes through portals with the body) and for firing (Combat.gunMuzzle: bolts leave the barrel tip).
//
// Model: art/weapons/amber-prism-game.glb, exported from "Amber Prism/Amber Prism - Faceted.blend" by
// art/weapons/export-amber-prism.py. In its file the barrel points along -X, tip at (-0.95, 0.122, 0).

import * as THREE from 'three/webgpu';
import { pbrCharacterMaterial } from '@game/engine';
import { assets } from '../assets';
import type { WeaponId } from './weapons';
import amberPrismUrl from '../../../../art/weapons/amber-prism-game.glb?url';

export const heldGunTuning = {
  /** Gun length in meters (stock to tip). */
  length: 1.05,
  /** Hand position from the body center: right, up, forward (m, in the facing frame). */
  offset: [0.42, 0.3, 0.12] as [number, number, number],
  /** Emissive multiplier for the glowing channel and prism (bloom). */
  glow: 1.4,
};

/** Where the hand holds it, in the model file's coordinates (the grip, under the prism). */
const GRIP = new THREE.Vector3(0.3, -0.06, 0);
const TIP = new THREE.Vector3(-0.95, 0.122, 0);
const FILE_LENGTH = 1.9;

const GUN_MODELS: Partial<Record<WeaponId, string>> = { disintegrator: amberPrismUrl };

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();
const ORIGIN = new THREE.Vector3();

export class HeldGun {
  /** Add to the player mesh (its position = body center, no rotation). */
  readonly object = new THREE.Group();
  private models = new Map<WeaponId, { root: THREE.Object3D; tip: THREE.Vector3 }>();

  constructor() {
    this.object.name = 'held-gun';
    this.object.visible = false;
  }

  /** Load every gun model (await before the shader warm-up so their materials compile behind the loading screen). */
  async load() {
    await Promise.all(
      Object.entries(GUN_MODELS).map(async ([id, url]) => {
        const gltf = await assets.keep(url); // the player carries it everywhere
        const scale = heldGunTuning.length / FILE_LENGTH;
        // Holder frame: hand at the origin, barrel along +Z
        const holder = new THREE.Group();
        holder.rotation.y = Math.PI / 2; // file -X -> +Z
        holder.scale.setScalar(scale);
        gltf.scene.position.copy(GRIP).negate();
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
        const tip = TIP.clone().applyMatrix4(gltf.scene.matrixWorld);
        holder.visible = false;
        this.object.add(holder);
        this.models.set(id as WeaponId, { root: holder, tip });
      }),
    );
  }

  /** Hand position and orientation for a body at `center` aiming along `dir` (world space). */
  private pose(center: THREE.Vector3, dir: THREE.Vector3, outPos: THREE.Vector3, outQuat: THREE.Quaternion) {
    const f = new THREE.Vector3(dir.x, 0, dir.z);
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
    f.normalize();
    const right = new THREE.Vector3(-f.z, 0, f.x);
    const [r, u, fw] = heldGunTuning.offset;
    outPos.copy(center).addScaledVector(right, r).addScaledVector(UP, u).addScaledVector(f, fw);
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
  update(weapon: WeaponId | null, dir: THREE.Vector3) {
    let any = false;
    for (const [id, m] of this.models) {
      m.root.visible = id === weapon;
      any ||= m.root.visible;
    }
    this.object.visible = any;
    if (any) this.pose(ORIGIN, dir, this.object.position, this.object.quaternion);
  }
}
