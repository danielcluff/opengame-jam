// Far suns: a `sun` entity with `farDistance` > 0, seen from farther than that, is scaled up about its center by
// distance / farDistance, so it keeps the apparent size it has from farDistance however far off it is (huge and
// distant), and within farDistance it's its real size and grows as you approach. It stays at its real depth the whole
// time: the mountains in front of it hide it and the ones behind it don't, the same before and after the handoff.
// Scale it before every view (main and portal), with that view's camera.

import * as THREE from 'three/webgpu';
import type { ZoneRuntime } from '../zone/runtime';

const pos = new THREE.Vector3();

/** Scale every far sun for a view from `camera` (null = real size: the editor). */
export function aimFarSuns(camera: THREE.Camera | null, zones: Iterable<ZoneRuntime>) {
  for (const z of zones)
    for (const inst of z.entities.values()) {
      const def = inst.def;
      if (def.type !== 'sun' || !def.farDistance) continue;
      const obj = inst.object;
      let s = 1;
      if (camera) {
        obj.parent?.updateWorldMatrix(true, false);
        pos.copy(obj.position);
        if (obj.parent) pos.applyMatrix4(obj.parent.matrixWorld);
        s = Math.max(1, pos.distanceTo(camera.position) / def.farDistance);
      }
      if (obj.scale.x !== s) {
        obj.scale.setScalar(s);
        obj.updateMatrixWorld();
      }
    }
}
