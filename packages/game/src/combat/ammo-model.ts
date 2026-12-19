// Generic ammo pickup model: the charge canister (art/props/ammo-drop/, same finish as the guns: cel material +
// ink outlines). Loaded once and kept (ammo drops can appear anywhere), warmed before it shows; every pickup and
// drop gets a clone that shares geometry, materials and outlines, so it costs no new pipelines.

import * as THREE from 'three/webgpu';
import { PLAYER_OUTLINE_COLOR, addCharacterOutlines, pbrCharacterMaterial } from '@game/engine';
import { assets, warmModel } from '../assets';
import ammoCanisterUrl from '../../../../art/optimized/props/ammo-canister-game.glb?url';

export const ammoModelTuning = {
  /**
   * Canister height (m) for a placed level pickup; enemy drops use the 0.8× base drop scale (~0.5 m tall,
   * between a small and a medium health drop).
   */
  height: 0.62,
  /** Emissive gain of the glowing core and seams. */
  glow: 1.6,
};

export class AmmoModel {
  private root: THREE.Object3D | null = null;
  private loading: Promise<void> | null = null;

  ensure() {
    return (this.loading ??= this.load().catch((e) => {
      this.loading = null; // retry on the next pickup/drop instead of leaving the placeholder cube forever
      console.warn('ammo canister failed to load', e);
    }));
  }

  private async load() {
    const gltf = await assets.keep(ammoCanisterUrl);
    const scene = gltf.scene;
    const mats = new Map<THREE.Material, THREE.Material>();
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      if (!mats.has(src)) mats.set(src, pbrCharacterMaterial(src, ammoModelTuning.glow));
      mesh.material = mats.get(src)!;
    });
    // Centered on its bounds, `height` tall
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    scene.position.sub(box.getCenter(new THREE.Vector3()));
    const root = new THREE.Group();
    root.add(scene);
    root.scale.setScalar(ammoModelTuning.height / Math.max(size.y, 1e-3));
    addCharacterOutlines(scene, { color: PLAYER_OUTLINE_COLOR, widthScale: 0.8 });
    root.updateMatrixWorld(true);
    await warmModel(root);
    this.root = root;
  }

  /** A fresh copy for one pickup, or null (and starts loading) until the model is ready. */
  clone(): THREE.Object3D | null {
    if (!this.root) {
      void this.ensure();
      return null;
    }
    return this.root.clone(true);
  }
}
