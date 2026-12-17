// The spider's rail telegraph: a laser from its eye tracks the player, then glowing orbs are pulled into the eye
// to charge the shot (the laser keeps tracking halfway through the charge-up, then holds the locked point), and the
// rail beam replaces the laser. Two instanced meshes for all spiders, refilled every frame.

import * as THREE from 'three/webgpu';
import { abs, dot, normalView, positionViewDirection, pow, uniform, vec3 } from 'three/tsl';

export const telegraphTuning = {
  /** Laser thickness (m, radius). */
  laserRadius: 0.012,
  /** Orbs per spider, how far out they start (m) and their size (m, radius). */
  orbs: 14,
  orbDistance: [1.1, 2.4] as [number, number],
  orbSize: [0.045, 0.1] as [number, number],
};

const MAX = 24;
const FORWARD = new THREE.Vector3(0, 0, 1);
const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export class RailTelegraph {
  private lasers: THREE.InstancedMesh;
  private orbs: THREE.InstancedMesh;
  private color = uniform(new THREE.Color(0xff2233));
  private dummy = new THREE.Object3D();
  private nLasers = 0;
  private nOrbs = 0;

  constructor(scene: THREE.Scene) {
    const make = (geo: THREE.BufferGeometry, count: number, fresnel: boolean) => {
      const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      if (fresnel) {
        // Dim in the middle, hot at the silhouette
        const rim = abs(dot(normalView, positionViewDirection)).oneMinus();
        material.colorNode = this.color.mul(pow(rim, 2).mul(6).add(0.6)).add(vec3(1, 0.55, 0.5).mul(pow(rim, 5).mul(3)));
      } else material.colorNode = this.color.mul(4);
      const m = new THREE.InstancedMesh(geo, material, count);
      m.frustumCulled = false;
      m.count = 0;
      scene.add(m);
      return m;
    };
    this.lasers = make(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5), MAX, false);
    this.orbs = make(new THREE.SphereGeometry(1, 16, 12), MAX * telegraphTuning.orbs, true);
  }

  begin() {
    this.nLasers = this.nOrbs = 0;
  }

  laser(from: THREE.Vector3, to: THREE.Vector3) {
    if (this.nLasers >= MAX) return;
    const dir = to.clone().sub(from);
    const len = dir.length();
    if (len < 1e-4) return;
    this.dummy.position.copy(from);
    this.dummy.quaternion.setFromUnitVectors(FORWARD, dir.divideScalar(len));
    this.dummy.scale.set(telegraphTuning.laserRadius, telegraphTuning.laserRadius, len);
    this.dummy.updateMatrix();
    this.lasers.setMatrixAt(this.nLasers++, this.dummy.matrix);
  }

  /** Orbs falling into `eye`, `t` = 0..1 through the charge. They arrive at staggered times, all in by 1. */
  charge(eye: THREE.Vector3, t: number, seed: number) {
    const T = telegraphTuning;
    const put = (x: number, y: number, z: number, size: number) => {
      if (this.nOrbs >= this.orbs.instanceMatrix.count || size <= 0) return;
      this.dummy.position.set(x, y, z);
      this.dummy.quaternion.identity();
      this.dummy.scale.setScalar(size);
      this.dummy.updateMatrix();
      this.orbs.setMatrixAt(this.nOrbs++, this.dummy.matrix);
    };
    for (let i = 0; i < T.orbs - 1; i++) {
      const k = seed * 31 + i * 7;
      const start = hash(k) * 0.45;
      const u = (t - start) / (1 - start);
      if (u <= 0 || u >= 1) continue;
      const y = hash(k + 1) * 2 - 1;
      const a = hash(k + 2) * Math.PI * 2 + u * u * 2.5; // they curl in as they speed up
      const r = Math.sqrt(1 - y * y);
      const d = (T.orbDistance[0] + (T.orbDistance[1] - T.orbDistance[0]) * hash(k + 3)) * (1 - u ** 2.2);
      const size = (T.orbSize[0] + (T.orbSize[1] - T.orbSize[0]) * hash(k + 4)) * Math.min(1, u * 6) * (1 - u ** 6);
      put(eye.x + Math.cos(a) * r * d, eye.y + y * d, eye.z + Math.sin(a) * r * d, size);
    }
    put(eye.x, eye.y, eye.z, 0.06 + 0.2 * t * t); // the charge itself, growing in the eye
  }

  end() {
    this.lasers.count = this.nLasers;
    this.orbs.count = this.nOrbs;
    if (this.nLasers) this.lasers.instanceMatrix.needsUpdate = true;
    if (this.nOrbs) this.orbs.instanceMatrix.needsUpdate = true;
  }
}
