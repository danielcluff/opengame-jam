// Placeholder combat effects: emissive lines, spheres and discs that fade. Swapped for real VFX in
// the art pass; kept cheap (shared geometry, no lights).
//
// Effects are pooled per kind and reused instead of disposed: disposing the last object that uses a
// render pipeline releases it in three's WebGPU backend, so the next shot would compile it again (a frame
// hitch). Pooled objects keep their pipelines alive (and the loading warm-up primes each pool).

import * as THREE from 'three/webgpu';

type Kind = 'line' | 'burst' | 'projectile' | 'flame' | 'patch';
type FadeMat = THREE.Material & { opacity: number; color: THREE.Color };

interface Effect {
  obj: THREE.Object3D;
  mat: FadeMat;
  life: number;
  max: number;
  grow?: number;
  baseScale?: number;
  startOpacity: number;
}

const sphereGeo = new THREE.SphereGeometry(1, 16, 12);
const discGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
const UP = new THREE.Vector3(0, 1, 0);
/** Objects kept per kind; beyond this, finished effects are disposed (others of the kind keep the pipeline). */
const POOL_MAX = 200;

export class Vfx {
  private effects: Effect[] = [];
  private pools: Record<Kind, THREE.Object3D[]> = { line: [], burst: [], projectile: [], flame: [], patch: [] };

  constructor(readonly scene: THREE.Scene) {}

  private take<T extends THREE.Object3D>(kind: Kind, make: () => T): T {
    const o = (this.pools[kind].pop() as T | undefined) ?? make();
    o.userData.vfxKind = kind;
    o.position.set(0, 0, 0);
    o.quaternion.identity();
    o.scale.setScalar(1);
    o.visible = true;
    this.scene.add(o);
    return o;
  }

  private fade(obj: THREE.Object3D, mat: FadeMat, life: number, grow?: number) {
    this.effects.push({ obj, mat, life, max: life, grow, baseScale: obj.scale.x, startOpacity: mat.opacity });
  }

  line(a: THREE.Vector3, b: THREE.Vector3, color: number, life = 0.08, opacity = 1) {
    const line = this.take(
      'line',
      () =>
        new THREE.Line(
          new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3)),
          new THREE.LineBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false }),
        ),
    );
    const pos = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, a.x, a.y, a.z);
    pos.setXYZ(1, b.x, b.y, b.z);
    pos.needsUpdate = true;
    line.geometry.computeBoundingSphere();
    const mat = line.material as THREE.LineBasicMaterial;
    mat.color.set(color);
    mat.opacity = opacity;
    this.fade(line, mat, life);
  }

  burst(p: THREE.Vector3, radius: number, color: number, life = 0.3) {
    const m = this.take('burst', () => new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false })));
    const mat = m.material as THREE.MeshBasicMaterial;
    mat.color.set(color);
    mat.opacity = 0.9;
    m.position.copy(p);
    m.scale.setScalar(radius * 0.3);
    this.fade(m, mat, life, radius);
  }

  /** A mesh that follows a projectile; caller moves it and calls remove(). */
  projectile(size: number, color: number) {
    const m = this.take('projectile', () => new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ toneMapped: false })));
    (m.material as THREE.MeshBasicMaterial).color.set(color);
    m.scale.setScalar(size);
    return m;
  }

  flame(size: number, color: number) {
    const m = this.take(
      'flame',
      () => new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending })),
    );
    const mat = m.material as THREE.MeshBasicMaterial;
    mat.color.set(color);
    mat.opacity = 0.55;
    m.scale.setScalar(size);
    return m;
  }

  patch(p: THREE.Vector3, normal: THREE.Vector3, radius: number, color: number) {
    const m = this.take(
      'patch',
      () =>
        new THREE.Mesh(
          discGeo,
          new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        ),
    );
    const mat = m.material as THREE.MeshBasicMaterial;
    mat.color.set(color);
    mat.opacity = 0.5;
    m.position.copy(p).addScaledVector(normal, 0.05);
    m.quaternion.setFromUnitVectors(UP, normal);
    m.scale.setScalar(radius);
    return m;
  }

  /** Done with an effect object: back to its pool. */
  remove(obj: THREE.Object3D) {
    obj.removeFromParent();
    const kind = obj.userData.vfxKind as Kind | undefined;
    if (kind && this.pools[kind].length < POOL_MAX) {
      this.pools[kind].push(obj);
      return;
    }
    ((obj as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
    if ((obj as THREE.Line).isLine) (obj as THREE.Line).geometry.dispose();
  }

  update(dt: number) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const e = this.effects[i];
      e.life -= dt;
      const t = 1 - Math.max(e.life, 0) / e.max;
      e.mat.opacity = Math.max(0, 1 - t); // (as before pooling: fades from full, whatever it started at)
      if (e.grow) e.obj.scale.setScalar(e.baseScale! + (e.grow - e.baseScale!) * Math.min(1, t * 2));
      if (e.life <= 0) {
        this.remove(e.obj);
        this.effects.splice(i, 1);
      }
    }
  }
}
