// Jump pads (feet on the pad) and accel zones (capsule overlapping the volume). Checked each tick.

import * as THREE from 'three/webgpu';
import { eulerQuat, jumpPadVelocity, type ZoneRuntime } from '@game/engine';
import { capsule, type Player } from './pmove';

const tmp = new THREE.Vector3();
const seg = [new THREE.Vector3(), new THREE.Vector3()];

export class PadSystem {
  private touching = new Set<string>();

  constructor(
    private zone: () => ZoneRuntime,
    private gravity: () => number,
  ) {}

  tick(player: Player) {
    const feet = player.position;
    const now = new Set<string>();

    for (const { def } of this.zone().entities.values()) {
      if (def.type !== 'jumpPad' && def.type !== 'accelZone') continue;
      const q = eulerQuat(def.rotation);
      const qInv = q.clone().invert();

      if (def.type === 'jumpPad') {
        // feet in pad-local space
        tmp.set(feet.x - def.position[0], feet.y - def.position[1], feet.z - def.position[2]).applyQuaternion(qInv);
        if (tmp.y < -0.3 || tmp.y > 1.0) continue;
        if (Math.hypot(tmp.x, tmp.z) > def.radius) continue;
        now.add(def.id);
        if (!this.touching.has(def.id)) {
          const v = jumpPadVelocity(
            new THREE.Vector3(feet.x, feet.y, feet.z),
            new THREE.Vector3(...def.target),
            def.apex,
            this.gravity(),
          );
          player.velocity = { x: v.x, y: v.y, z: v.z };
        }
      } else {
        // Capsule vs oriented box: test the capsule's segment ends (and middle) against the box
        // grown by the capsule radius. Close enough for a trigger.
        const [w, h, l] = def.size;
        const r = capsule.radius;
        seg[0].set(feet.x, feet.y + capsule.c1.y, feet.z);
        seg[1].set(feet.x, feet.y + capsule.c2.y, feet.z);
        let inside = false;
        for (let k = 0; k <= 2 && !inside; k++) {
          tmp.lerpVectors(seg[0], seg[1], k / 2).sub(new THREE.Vector3(...def.position)).applyQuaternion(qInv);
          inside = Math.abs(tmp.x) <= w / 2 + r && Math.abs(tmp.y) <= h / 2 + r && Math.abs(tmp.z) <= l / 2 + r;
        }
        if (!inside) continue;
        now.add(def.id);
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q).normalize();
        const v = player.velocity;
        const along = v.x * dir.x + v.y * dir.y + v.z * dir.z;
        if (along < def.speed) {
          const add = def.speed - along;
          v.x += dir.x * add;
          v.y += dir.y * add;
          v.z += dir.z * add;
        }
      }
    }
    this.touching = now;
  }
}
