// Draws that can be left out without changing the picture. In three.js on WebGPU the main thread's cost per draw is
// what limits busy frames, so a draw that shows nothing is worth skipping before three does any work for it.

import * as THREE from 'three/webgpu';

/**
 * Skip draws with no instances (idle effect pools: blood, bolts, enemy kinds with nobody alive). three still ran their
 * node updates, bindings and an empty draw call in every view, and one that samples the depth buffer copied it too.
 * Shader warm-up is unaffected: `compileAsync` doesn't come through here, and `warmDraw` sets `pipelinePromises`.
 */
export function skipEmptyDraws(renderer: THREE.WebGPURenderer) {
  const r = renderer as unknown as {
    pipelinePromises: unknown[] | null;
    _renderObjectDirect(object: THREE.Object3D, ...rest: unknown[]): void;
  };
  const draw = r._renderObjectDirect;
  r._renderObjectDirect = function (this: typeof r, object, ...rest) {
    if (this.pipelinePromises === null) {
      const mesh = object as THREE.InstancedMesh;
      if (mesh.isInstancedMesh && mesh.count === 0) return;
      const owner = mesh.parent as THREE.InstancedMesh | null;
      if (mesh.name === 'hologram depth copy' && owner?.isInstancedMesh && owner.count === 0) return;
      if ((mesh.geometry as THREE.InstancedBufferGeometry | undefined)?.instanceCount === 0) return;
    }
    draw.call(this, object, ...rest);
  };
}

const toMesh = new THREE.Matrix4();

/**
 * Let an animated model be frustum culled by one fixed sphere (in `root`'s space, big enough for every pose) instead of
 * always being drawn: a skinned mesh's own bounds don't follow its animation. Meshes hanging off bones move with them
 * and keep their real bounds. The model must be posed at rest under `root`.
 */
export function cullBySphere(root: THREE.Object3D, center: THREE.Vector3, radius: number) {
  root.updateWorldMatrix(true, true);
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    for (let p = mesh.parent; p && p !== root; p = p.parent) if ((p as THREE.Bone).isBone) return;
    toMesh.copy(mesh.matrixWorld).invert().multiply(root.matrixWorld);
    mesh.boundingSphere = new THREE.Sphere(center.clone(), radius).applyMatrix4(toMesh);
    mesh.frustumCulled = true;
  });
}
