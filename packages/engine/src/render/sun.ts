// Sun disc (zone `sun` entity): a glowing disc with the synthwave look of the sky's sun (a vertical gradient,
// horizontal gaps across the lower half that widen toward the bottom), but a real object in the world. One shared
// material: each disc's colors, brightness and stripe count come from its mesh's userData (per-object uniforms).
// Unlit and unfogged: it stays as bright as the sky's sun at any distance.

import * as THREE from 'three/webgpu';
import { float, fract, mix, step, uniform, uv } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const perObject = <T>(initial: T, read: (ud: Record<string, unknown>) => T | undefined): N =>
  (uniform(initial as never) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object ? read(object.userData) : undefined) ?? initial);

// Colors are kept as hex numbers in userData (cloned objects copy userData through JSON)
const hexColor = (key: string) => {
  const c = new THREE.Color();
  return perObject(c, (ud) => (typeof ud[key] === 'number' ? c.setHex(ud[key] as number) : undefined));
};
const top: N = hexColor('sunTop');
const bottom: N = hexColor('sunBottom');
const glow: N = perObject(1, (ud) => ud.sunGlow as number | undefined);
const stripes: N = perObject(0, (ud) => ud.sunStripes as number | undefined);

/** Where the stripes start (fraction of the disc height from the bottom). */
const STRIPE_TOP = 0.5;

let material: THREE.MeshBasicNodeMaterial | null = null;

/** The shared sun material. Set the colors etc. on the mesh with `setSun`. */
export function sunMaterial() {
  if (material) return material;
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const y: N = (uv() as N).y; // 0 at the bottom of the disc, 1 at the top
  m.colorNode = mix(bottom, top, y).mul(glow);
  // Gaps: bands below STRIPE_TOP; within each band the gap grows from nothing (top) to most of it (bottom)
  const s: N = float(STRIPE_TOP).sub(y).div(STRIPE_TOP).clamp(0, 1); // 0 at the stripe top, 1 at the bottom
  const band: N = fract(s.mul(stripes));
  const gap: N = step(float(1).sub(s.mul(0.6)), band).mul(step(0.001, s)).mul(step(0.5, stripes));
  m.opacityNode = float(1).sub(gap);
  m.alphaTest = 0.5;
  m.fog = false;
  m.userData.shared = true;
  material = m;
  return m;
}

/** Give a sun mesh its look. */
export function setSun(mesh: THREE.Mesh, o: { top: number; bottom: number; glow: number; stripes: number }) {
  const ud = mesh.userData;
  ud.sunTop = o.top;
  ud.sunBottom = o.bottom;
  ud.sunGlow = o.glow;
  ud.sunStripes = o.stripes;
  return mesh;
}
