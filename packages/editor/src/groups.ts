// Entity groups: an optional `group` name on entities. Groups are an editor convenience — the
// outliner nests them, and selecting a group there moves/rotates/duplicates/deletes all members.

import * as THREE from 'three/webgpu';
import { eulerQuat, parseEntity, type Entity, type EntityInstance, type ZoneRuntime } from '@game/engine';

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;
type Vec3 = [number, number, number];

export function groupMembers(zone: ZoneRuntime, name: string): EntityInstance[] {
  return [...zone.entities.values()].filter((e) => e.def.group === name);
}

export function groupNames(zone: ZoneRuntime): string[] {
  const names: string[] = [];
  for (const { def } of zone.entities.values()) if (def.group && !names.includes(def.group)) names.push(def.group);
  return names;
}

export function groupBounds(members: EntityInstance[]) {
  const box = new THREE.Box3();
  for (const m of members) box.expandByObject(m.object);
  return box;
}

/** Apply a rigid transform (rotate by dq around pivot0, then move pivot0 -> pivot1) to an entity definition. */
export function transformDef(def: Entity, pivot0: THREE.Vector3, pivot1: THREE.Vector3, dq: THREE.Quaternion): Entity {
  const move = (p: Vec3): Vec3 => {
    const v = new THREE.Vector3(...p).sub(pivot0).applyQuaternion(dq).add(pivot1);
    return [r3(v.x), r3(v.y), r3(v.z)];
  };
  const q = dq.clone().multiply(eulerQuat(def.rotation));
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  const next: Record<string, unknown> = {
    ...structuredClone(def),
    position: move(def.position),
    rotation: [e.x, e.y, e.z].map((a) => r2(THREE.MathUtils.radToDeg(a))),
  };
  // World-space points that belong to the entity move with it (jump pad landing spot)
  if (def.type === 'jumpPad') next.target = move(def.target);
  return parseEntity(next);
}

/** `base`, `base-2`, ... not used by any group in the zone. */
export function uniqueGroupName(zone: ZoneRuntime, base: string) {
  const names = new Set(groupNames(zone));
  if (!names.has(base)) return base;
  const stem = base.replace(/-\d+$/, '');
  for (let i = 2; ; i++) if (!names.has(`${stem}-${i}`)) return `${stem}-${i}`;
}

/** Entity id not in the zone and not in `reserved` (for building several copies before applying them). */
export function uniqueIdAgainst(zone: ZoneRuntime, base: string, reserved: Set<string>) {
  let id = `${base}-copy`;
  for (let i = 2; zone.entities.has(id) || reserved.has(id); i++) id = `${base}-copy${i}`;
  reserved.add(id);
  return id;
}
