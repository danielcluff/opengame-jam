// Far suns: a `sun` entity with `farDistance` > 0, seen from farther than that, is scaled up about its center by
// distance / farDistance, so it keeps the apparent size it has from farDistance however far off it is (huge and
// distant), and within farDistance it's its real size and grows as you approach. It stays at its real depth the whole
// time: the mountains in front of it hide it and the ones behind it don't, the same before and after the handoff.
// Past the camera's far plane (a short draw distance) it's drawn just inside it instead, along the same line and scaled
// to the same apparent size: everything that far out is fogged away, so nothing there could be in front of it anyway.
// Scale it before every view (main and portal), with that view's camera.

import * as THREE from 'three/webgpu';
import type { ZoneRuntime } from '../zone/runtime';

const pos = new THREE.Vector3();
const drawn = new THREE.Vector3();

/** Scale every far sun for a view from `camera` (null = real size and place: the editor). */
export function aimFarSuns(camera: THREE.Camera | null, zones: Iterable<ZoneRuntime>) {
  for (const z of zones)
    for (const inst of z.entities.ofType('sun')) {
      const def = inst.def;
      if (def.type !== 'sun' || !def.farDistance) continue;
      const obj = inst.object;
      let s = 1;
      drawn.fromArray(def.position); // its place in the zone (the object is placed there, in the zone root)
      if (camera) {
        obj.parent?.updateWorldMatrix(true, false);
        pos.fromArray(def.position);
        if (obj.parent) pos.applyMatrix4(obj.parent.matrixWorld);
        const d = pos.distanceTo(camera.position);
        const limit = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? (camera as THREE.PerspectiveCamera).far * 0.9 : Infinity;
        if (d > limit) {
          drawn.copy(pos).sub(camera.position).multiplyScalar(limit / d).add(camera.position);
          if (obj.parent) obj.parent.worldToLocal(drawn);
        }
        s = Math.max(1, Math.min(d, limit) / def.farDistance);
      }
      if (!camera && obj.scale.x === 1 && !obj.userData.farMoved) continue; // editor: leave the gizmo's object alone
      obj.userData.farMoved = !!camera;
      if (obj.scale.x !== s || !obj.position.equals(drawn)) {
        obj.scale.setScalar(s);
        obj.position.copy(drawn);
        obj.updateMatrixWorld();
      }
    }
}
