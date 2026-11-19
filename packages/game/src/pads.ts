// Jump pads and accel pads. Checked against the player's feet each tick.

import * as THREE from 'three/webgpu';
import { eulerQuat, jumpPadVelocity, type ZoneRuntime } from '@game/engine';
import type { Player } from './pmove';

const tmp = new THREE.Vector3();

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
      if (def.type !== 'jumpPad' && def.type !== 'accelPad') continue;
      const q = eulerQuat(def.rotation);
      // feet in pad-local space
      tmp.set(feet.x - def.position[0], feet.y - def.position[1], feet.z - def.position[2]).applyQuaternion(q.clone().invert());
      if (tmp.y < -0.3 || tmp.y > 1.0) continue;

      if (def.type === 'jumpPad') {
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
        const [w, l] = def.size;
        if (Math.abs(tmp.x) > w / 2 || Math.abs(tmp.z) > l / 2) continue;
        now.add(def.id);
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
        dir.y = 0;
        dir.normalize();
        const v = player.velocity;
        const along = v.x * dir.x + v.z * dir.z;
        if (along < def.speed) {
          v.x += dir.x * (def.speed - along);
          v.z += dir.z * (def.speed - along);
        }
      }
    }
    this.touching = now;
  }
}
