// Far suns: a `sun` entity with `farDistance` > 0, seen from farther than that, is drawn in the sky (atmosphere.ts
// `setFarSun`) as the same disc placed `farDistance` away in its direction, and its mesh is hidden. So from afar it
// keeps one apparent size (huge and distant, like a sky sun, behind every mountain), and within `farDistance` the
// real disc takes over at exactly that size and grows as you approach. Aim it before every view (main and portal),
// with that view's camera and the zones it shows.

import * as THREE from 'three/webgpu';
import type { ZoneRuntime } from '../zone/runtime';
import { colorNumber, type Entity } from '../zone/schema';
import { setFarSun, type FarSun } from './atmosphere';

const pos = new THREE.Vector3();
const out: FarSun = {
  center: new THREE.Vector3(),
  axisX: new THREE.Vector3(),
  axisY: new THREE.Vector3(),
  normal: new THREE.Vector3(),
  radius: 1,
  top: 0,
  bottom: 0,
  glow: 1,
  stripes: 0,
};

/**
 * Pick the far sun for a view: the nearest `sun` with `farDistance` in a shown zone, if the camera is beyond it.
 * Every far sun's mesh is shown again except that one. `camera` null = none (the editor sees real sizes).
 */
export function aimFarSuns(camera: THREE.Camera | null, zones: Iterable<ZoneRuntime>, shown: (zone: ZoneRuntime) => boolean = () => true) {
  let best: { obj: THREE.Object3D; def: Extract<Entity, { type: 'sun' }>; d: number } | null = null;
  const suns: { obj: THREE.Object3D; hidden: boolean }[] = [];
  for (const z of zones) {
    for (const inst of z.entities.values()) {
      const def = inst.def;
      if (def.type !== 'sun' || !def.farDistance) continue;
      suns.push({ obj: inst.object, hidden: !!inst.hidden || !!inst.disabled });
      if (!camera || inst.hidden || inst.disabled || !shown(z)) continue;
      inst.object.updateWorldMatrix(true, false);
      const d = pos.setFromMatrixPosition(inst.object.matrixWorld).distanceTo(camera.position);
      if (d > def.farDistance && (!best || d < best.d)) best = { obj: inst.object, def, d };
    }
  }
  for (const s of suns) s.obj.visible = !s.hidden && s.obj !== best?.obj;
  if (!best || !camera) return setFarSun(null);
  const { obj, def, d } = best;
  const m = obj.matrixWorld;
  const scale = new THREE.Vector3().setFromMatrixScale(m);
  m.extractBasis(out.axisX, out.axisY, out.normal);
  out.axisX.normalize();
  out.axisY.normalize();
  out.normal.normalize();
  // The disc (real size, same orientation) moved in to farDistance along the line from the camera
  out.center.setFromMatrixPosition(m).sub(camera.position).multiplyScalar(def.farDistance / d);
  out.radius = def.radius * scale.y;
  out.top = colorNumber(def.top);
  out.bottom = colorNumber(def.bottom);
  out.glow = def.glow;
  out.stripes = def.stripes;
  setFarSun(out);
}
