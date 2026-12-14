// Editor debug view: color level surfaces by what the movement code will do on them.
//   green   = walkable ground (normal.y >= 0.7, under ~45.6°)
//   magenta = surfable (steeper than walkable, still facing up)
//   grey    = walls and ceilings
// Per pixel from the world normal, so curved ramps show exactly where the surf band starts.

import * as THREE from 'three/webgpu';
import { abs, color, float, mix, normalWorld, step } from 'three/tsl';
import type { ZoneRuntime } from '@game/engine';

/** Entity types whose meshes are collision surfaces. */
const SURFACE_TYPES = new Set(['box', 'cylinder', 'surfRamp', 'terrain', 'dynamicBox']);

export const SLOPE_LEGEND = 'Slopes: green = walkable (< 45.6°), magenta = surfable, grey = wall / ceiling';

export class SlopeView {
  enabled = false;
  private material: THREE.MeshBasicNodeMaterial;

  constructor(walkableNormalY = 0.7) {
    const m = new THREE.MeshBasicNodeMaterial();
    const ny = normalWorld.y;
    const wall = color(0x2a2d3a);
    const surf = color(0xff2bd6);
    const walk = color(0x2bff88);
    const c = mix(mix(wall, surf, step(0.05, ny)), walk, step(walkableNormalY, ny));
    // A little shading from the normal so shapes stay readable
    m.colorNode = c.mul(float(0.55).add(abs(ny).mul(0.45)));
    this.material = m;
  }

  /** (Re)apply to the zone; call after any zone change while enabled (rebuilt meshes get their own materials). */
  apply(zone: ZoneRuntime) {
    for (const { def, object } of zone.entities.values()) {
      if (!SURFACE_TYPES.has(def.type)) continue;
      object.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || o.userData.edgeLines) return; // edge lines are fat-line meshes: leave them
        if (this.enabled) {
          if (mesh.material !== this.material) {
            mesh.userData.slopeViewOriginal = mesh.material;
            mesh.material = this.material;
          }
        } else if (mesh.userData.slopeViewOriginal) {
          mesh.material = mesh.userData.slopeViewOriginal;
          delete mesh.userData.slopeViewOriginal;
        }
      });
    }
  }
}
