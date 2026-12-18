// The armory's 3D preview: a dark studio with the selected weapon floating over a lit pedestal. It is rendered
// by the game's renderer while the armory terminal UI is open (like the main menu's clinic scene), using clones
// of the held-gun models (shared geometry/materials, so no new pipelines).

import * as THREE from 'three/webgpu';
import type { HeldGun } from '../combat/held-gun';
import { WEAPONS, type WeaponId } from '../combat/weapons';
import { ARMORY_STOCK } from './catalog';

export class ArmoryScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 16 / 9, 0.05, 50);
  private models = new Map<WeaponId, THREE.Group>();
  private current: WeaponId | null = null;
  private time = 0;
  private ringMat: THREE.MeshBasicMaterial;
  private rim: THREE.PointLight;

  constructor(heldGun: HeldGun) {
    this.scene.name = 'armory-preview';
    this.scene.background = new THREE.Color(0x02050a);
    this.scene.fog = new THREE.FogExp2(0x02050a, 0.1);
    this.scene.add(new THREE.HemisphereLight(0xa8dcff, 0x0a1424, 1.35));
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(1.8, 3.2, 2.4);
    this.scene.add(key);
    // decay 2 = inverse-square falloff (the physically based default).
    this.rim = new THREE.PointLight(0x33ffcc, 34, 9, 2);
    this.rim.position.set(-1.5, 0.9, 1.1);
    this.scene.add(this.rim);
    const back = new THREE.PointLight(0x4f7cff, 22, 9, 2);
    back.position.set(1.3, 0.7, -1.4);
    this.scene.add(back);

    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.82, 0.94, 0.08, 48),
      new THREE.MeshStandardMaterial({ color: 0x08111b, metalness: 0.7, roughness: 0.35 }),
    );
    pedestal.position.set(0, -0.52, 0);
    this.scene.add(pedestal);
    const grid = new THREE.GridHelper(7, 28, 0x0f5a66, 0x082a33);
    grid.position.set(0, -0.565, 0);
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.35;
    this.scene.add(grid);
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x33ffcc, toneMapped: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.012, 8, 96).rotateX(Math.PI / 2), this.ringMat);
    ring.position.set(0, -0.47, 0);
    this.scene.add(ring);

    this.heldGun = heldGun;
    for (const id of ARMORY_STOCK) if (heldGun.loaded(id)) this.addModel(id); // others stream in when shown
  }

  private readonly heldGun: HeldGun;

  /** Build a stock weapon's preview once its gun model has streamed in (false while it's still loading). */
  private addModel(id: WeaponId): boolean {
    if (this.models.has(id)) return true;
    const preview = this.heldGun.preview(id);
    if (!preview) return false;
    const wrapper = new THREE.Group();
    const holder = new THREE.Group();
    holder.add(preview.object);
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(preview.object);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    preview.object.position.sub(center);
    holder.scale.setScalar(1.1 / Math.max(size.x, size.y, size.z, 0.001));
    wrapper.add(holder);
    wrapper.visible = id === this.current;
    wrapper.userData.holder = holder;
    this.scene.add(wrapper);
    this.models.set(id, wrapper);
    return true;
  }

  /** Show one weapon (null: the pedestal alone). */
  show(id: WeaponId | null) {
    this.current = id;
    if (id) this.addModel(id);
    for (const [key, model] of this.models) model.visible = key === id;
    if (id) {
      const color = WEAPONS[id].color;
      this.ringMat.color.setHex(color);
      this.rim.color.setHex(color);
    }
  }

  update(dt: number, aspect: number) {
    this.time = (this.time + dt) % 3600;
    if (this.current && !this.models.has(this.current)) this.addModel(this.current); // streamed in since show()
    this.camera.aspect = aspect > 0 ? aspect : 16 / 9;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(0, 0.46, 2.45);
    // Leave the left side clear for the DOM panel: look to the left so the weapon sits right of center.
    this.camera.lookAt(aspect > 1.15 ? -0.54 : 0, 0.01, 0);
    const current = this.current ? this.models.get(this.current) : null;
    if (current) {
      const holder = current.userData.holder as THREE.Group;
      // 3/4 side view, swaying gently, never edge-on to the camera
      holder.rotation.y = Math.PI / 2 - 0.5 + Math.sin(this.time * 0.55) * 0.45;
      holder.position.y = 0.02 + Math.sin(this.time * 1.4) * 0.025;
      current.rotation.x = 0.1;
      // Same core spin as HeldGun.update: roll around the barrel (file X), keeping the crystal's points in line
      // with the gun. Packet Burst's cube also tumbles around its vertical axis; Memory Leak's crystal must not.
      const roll = this.time * Math.PI / 4;
      holder.traverse((o) => {
        if (o.name === 'FloatingCore') o.rotation.set(roll, this.current === 'packetBurst' ? roll : 0, 0);
      });
    }
  }

  render(renderer: THREE.WebGPURenderer) {
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }
}
