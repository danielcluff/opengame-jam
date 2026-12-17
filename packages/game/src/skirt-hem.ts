import * as THREE from 'three/webgpu';
import { attribute, cos, float, Fn, instanceIndex, instancedArray, mix, positionLocal,
  sin, storage, uint, uniform, vec2, vec3 } from 'three/tsl';

// A fine spring ring between the ten panels. Only its radial displacement
// reaches the lower hem. The waist and the gameplay collision stay on the rig.
const COUNT = 64;

// TSL vector math exceeds TypeScript's union-size limit; keep the displacement node loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export interface SoftHem {
  (dt: number, inertia: THREE.Vector3, wind: THREE.Vector3, weight: number): void;
  /** The TSL position correction applied to the skirt material (mirrored by its outline hull). */
  displace: (position: N) => N;
}

export function createHem(renderer: THREE.WebGPURenderer | undefined, mesh: THREE.SkinnedMesh): SoftHem | undefined {
  const backend = renderer?.backend as { isWebGPUBackend?: boolean; device?: GPUDevice } | undefined;
  if (!renderer || !backend?.isWebGPUBackend || !backend.device ||
      backend.device.limits.maxStorageBuffersPerShaderStage < 2) return;

  const p = mesh.geometry.getAttribute('position');
  const coords = new THREE.BufferAttribute(new Float32Array(2 * p.count), 2);
  for (let i = 0; i < p.count; i++) {
    // Index by bind position so UV splits sample the same particles.
    const angle = Math.atan2(p.getX(i), p.getZ(i));
    coords.setXY(i, COUNT * (1 + angle / (2 * Math.PI)) % COUNT,
      1 - THREE.MathUtils.smoothstep(p.getY(i), 0.805, 0.925));
  }
  mesh.geometry.setAttribute('hemCoord', coords);
  const a = instancedArray(COUNT, 'vec2'), b = instancedArray(COUNT, 'vec2');
  const h = uniform(0), amount = uniform(0), force = uniform(new THREE.Vector3());
  const pass = (src: typeof a, dst: typeof a) => Fn(() => {
    const i = instanceIndex;
    const angle = float(i).mul(2 * Math.PI / COUNT);
    const state = src.element(i);
    const left = src.element(i.add(uint(COUNT - 1)).mod(uint(COUNT))).x;
    const right = src.element(i.add(uint(1)).mod(uint(COUNT))).x;
    const tension = left.add(right).sub(state.x.mul(2)).mul(460);
    const impulse = force.x.mul(sin(angle)).add(force.z.mul(cos(angle))).add(force.y);
    const acceleration = tension.add(impulse).sub(state.x.mul(310)).sub(state.y.mul(16));
    const speed = state.y.add(acceleration.mul(h));
    dst.element(i).assign(vec2(state.x.add(speed.mul(h)).clamp(-0.007, 0.014), speed));
  })().compute(COUNT);
  // Separate input/output for each half step keeps neighbours consistent.
  const solver = [pass(a, b), pass(b, a)];
  const ring = storage(a.value, 'vec2', COUNT).toReadOnly();
  const displace = (position: N): N => {
    const uv: N = attribute('hemCoord', 'vec2');
    const index = uint(uv.x);
    const wave = mix(ring.element(index).x, ring.element(index.add(uint(1)).mod(uint(COUNT))).x, uv.x.fract());
    const angle = uv.x.mul(2 * Math.PI / COUNT);
    const radial = vec3(sin(angle), 0, cos(angle));
    return position.add(radial.mul(wave.mul(uv.y).mul(amount)));
  };
  const material = mesh.material as THREE.MeshStandardNodeMaterial;
  material.positionNode = Fn(() => displace(positionLocal))();

  const update = ((dt: number, inertia: THREE.Vector3, wind: THREE.Vector3, weight: number) => {
    amount.value = weight;
    if (dt <= 0 || weight === 0) return;
    h.value = Math.min(dt * 0.5, 1 / 60);
    force.value.copy(inertia).multiplyScalar(0.36).addScaledVector(wind, 0.8);
    renderer.compute(solver);
  }) as SoftHem;
  update.displace = displace;
  return update;
}
