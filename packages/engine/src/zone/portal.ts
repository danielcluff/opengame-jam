// Portal links and crossings (see PortalEntity). A link maps portal A's local frame onto its target B's: a point
// at local (x, y, z) from A is at the same local (x, y, z) from B. So walking through A's front comes out of
// B's back facing the same way relative to B, and the region in front of A shows up in front of B (looking back).
//
// PortalIndex is rebuilt once per tick (refresh) from the loaded entities; the player, projectiles, enemies,
// the camera arm and the portal renderer all use it.

import * as THREE from 'three/webgpu';
import type { EntityInstance } from './runtime';
import { eulerQuat } from './runtime';

type PortalDef = Extract<EntityInstance['def'], { type: 'portal' }>;

export interface PortalLink {
  /** "<zone>/<id>" of this portal and of its target. */
  key: string;
  exitKey: string;
  zone: string;
  exitZone: string;
  def: PortalDef;
  exitDef: PortalDef;
  /** The view mesh of this portal (textured with the target's view). */
  mesh: THREE.Mesh;
  /** World matrix of this portal and its inverse. */
  matrix: THREE.Matrix4;
  inverse: THREE.Matrix4;
  /** Maps world points here to world points at the exit (exit.matrix · this.inverse), and just its rotation. */
  xf: THREE.Matrix4;
  turn: THREE.Quaternion;
}

export interface PortalCrossing {
  link: PortalLink;
  /** Fraction along the segment where it crosses. */
  t: number;
}

const a = new THREE.Vector3();
const b = new THREE.Vector3();

export class PortalIndex {
  links: PortalLink[] = [];

  constructor(private set: { entities(): Iterable<EntityInstance>; get(key: string): EntityInstance | undefined }) {}

  /** Re-read the loaded portals (cheap: a pass over the entities). Call once per tick. */
  refresh() {
    this.links.length = 0;
    for (const inst of this.set.entities()) {
      const def = inst.def;
      if (def.type !== 'portal' || !def.target || inst.disabled) continue;
      const zone = inst.key.slice(0, inst.key.indexOf('/'));
      const exitKey = def.target.includes('/') ? def.target : `${zone}/${def.target}`;
      const exit = this.set.get(exitKey);
      if (!exit || exit.def.type !== 'portal' || exitKey === inst.key) continue;
      const mesh = inst.object.getObjectByName('portal-view') as THREE.Mesh | undefined;
      if (!mesh) continue;
      const matrix = portalMatrix(def);
      const inverse = matrix.clone().invert();
      const exitMatrix = portalMatrix(exit.def);
      const xf = exitMatrix.clone().multiply(inverse);
      const turn = eulerQuat(exit.def.rotation).multiply(eulerQuat(def.rotation).invert());
      this.links.push({ key: inst.key, exitKey, zone, exitZone: exitKey.slice(0, exitKey.indexOf('/')), def, exitDef: exit.def, mesh, matrix, inverse, xf, turn });
    }
  }

  /** The first portal the segment from → to passes through (inside its rectangle), or null. */
  cross(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }): PortalCrossing | null {
    let best: PortalCrossing | null = null;
    for (const link of this.links) {
      if (link.def.oneWay) continue; // exit only
      a.set(from.x, from.y, from.z).applyMatrix4(link.inverse);
      b.set(to.x, to.y, to.z).applyMatrix4(link.inverse);
      if (a.z === b.z || (a.z > 0) === (b.z > 0)) continue;
      const t = a.z / (a.z - b.z);
      if (best && t >= best.t) continue;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      if (Math.abs(x) > link.def.size[0] / 2 || Math.abs(y) > link.def.size[1] / 2) continue;
      best = { link, t };
    }
    return best;
  }
}

export function portalMatrix(def: { position: [number, number, number]; rotation: [number, number, number] }) {
  return new THREE.Matrix4().compose(new THREE.Vector3(...def.position), eulerQuat(def.rotation), new THREE.Vector3(1, 1, 1));
}
