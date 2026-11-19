// Placeholder combat effects: emissive lines, spheres and discs that fade. Swapped for real VFX in
// the art pass; kept cheap (shared geometry, no lights).

import * as THREE from 'three/webgpu';

interface Effect {
  obj: THREE.Object3D;
  mat: THREE.Material & { opacity: number };
  life: number;
  max: number;
  grow?: number;
  baseScale?: number;
}

const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
const discGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);

export class Vfx {
  private effects: Effect[] = [];

  constructor(readonly scene: THREE.Scene) {}

  private add(obj: THREE.Object3D, mat: Effect['mat'], life: number, grow?: number) {
    this.scene.add(obj);
    this.effects.push({ obj, mat, life, max: life, grow, baseScale: obj.scale.x });
  }

  line(a: THREE.Vector3, b: THREE.Vector3, color: number, life = 0.08, opacity = 1) {
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity, toneMapped: false, depthWrite: false });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), mat);
    this.add(line, mat, life);
  }

  burst(p: THREE.Vector3, radius: number, color: number, life = 0.3) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false });
    const m = new THREE.Mesh(sphereGeo, mat);
    m.position.copy(p);
    m.scale.setScalar(radius * 0.3);
    this.add(m, mat, life, radius);
  }

  /** A mesh that follows a projectile; caller moves it and calls remove(). */
  projectile(size: number, color: number) {
    const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false });
    const m = new THREE.Mesh(sphereGeo, mat);
    m.scale.setScalar(size);
    this.scene.add(m);
    return m;
  }

  flame(size: number, color: number) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending });
    const m = new THREE.Mesh(sphereGeo, mat);
    m.scale.setScalar(size);
    this.scene.add(m);
    return m;
  }

  patch(p: THREE.Vector3, normal: THREE.Vector3, radius: number, color: number) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const m = new THREE.Mesh(discGeo, mat);
    m.position.copy(p).addScaledVector(normal, 0.05);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
    m.scale.setScalar(radius);
    this.scene.add(m);
    return m;
  }

  remove(obj: THREE.Object3D) {
    obj.removeFromParent();
    ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
    if ((obj as THREE.Line).isLine) (obj as THREE.Line).geometry.dispose();
  }

  update(dt: number) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const e = this.effects[i];
      e.life -= dt;
      const t = 1 - Math.max(e.life, 0) / e.max;
      e.mat.opacity = Math.max(0, 1 - t);
      if (e.grow) e.obj.scale.setScalar(e.baseScale! + (e.grow - e.baseScale!) * Math.min(1, t * 2));
      if (e.life <= 0) {
        this.remove(e.obj);
        this.effects.splice(i, 1);
      }
    }
  }
}
