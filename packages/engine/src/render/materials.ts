// Shared TSL materials (see docs/design.md, Art direction):
//   neonSurface: the world. Dark base, world-space grid lines that glow in the surface's color (bloom does
//     the rest), a faint fresnel rim. Skate surfaces are glossier and carry a moving "data" pulse.
//   toonMaterial: characters. Unlit 2-band cel ramp from one key light, a soft highlight band, a rim light,
//     and a hit-flash uniform.
//   outlineMesh: inverted-hull outline for toon meshes.

import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  color,
  dot,
  float,
  fract,
  fwidth,
  max,
  min,
  mix,
  normalLocal,
  normalWorld,
  pow,
  positionLocal,
  positionWorld,
  smoothstep,
  time,
  uniform,
  vec3,
} from 'three/tsl';

// three's TSL typings can't follow swizzles through vector math well (and some chains hit TS's union-size
// limit), so node values inside these helpers are loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Anti-aliased grid lines ~`px` pixels wide in 2D coordinates `c` (in cells). Fades out where cells get too small to read. */
function gridLines(c: N, px: number): N {
  const fw: N = fwidth(c);
  const g: N = abs(fract(c.sub(0.5)).sub(0.5)).div(fw);
  const line: N = float(1).sub(min(min(g.x, g.y).div(px), 1));
  const fade: N = float(1).sub(smoothstep(0.12, 0.35, max(fw.x, fw.y)));
  return line.mul(fade);
}

/**
 * Grid with `spacing` meters per cell, projected along whichever axis the surface faces most. World space for
 * static geometry (lines continue across pieces); object space for things that move, so the pattern stays put on them.
 */
function surfaceGrid(spacing: number, px: number, local: boolean): N {
  const p: N = (local ? positionLocal : positionWorld).div(spacing);
  const n: N = abs(local ? normalLocal : normalWorld);
  const w: N = pow(n, vec3(8, 8, 8) as N);
  const sum: N = w.x.add(w.y).add(w.z);
  return gridLines(p.zy, px).mul(w.x).add(gridLines(p.xz, px).mul(w.y)).add(gridLines(p.xy, px).mul(w.z)).div(sum);
}

function fresnel(power = 3) {
  const view = cameraPosition.sub(positionWorld).normalize();
  return pow(float(1).sub(abs(dot(normalWorld, view))), power);
}

/** Tuning shared by every neon surface (live: MCP tuning_set { look: {...} }). */
export const neonLook = {
  minorGrid: uniform(0.35),
  majorGrid: uniform(1.6),
  rim: uniform(0.25),
  base: uniform(0.03),
  /** Skate surface pulse brightness. */
  pulse: uniform(0.45),
};

export interface NeonSurfaceOptions {
  /** Frictionless surface: glossy, with a moving pulse. */
  skate?: boolean;
  /** Grid in the object's own space (props that move: crates, thrown boxes). Default: world space. */
  local?: boolean;
  /** Minor and major grid spacing in meters. Default [2, 10]. */
  grid?: [number, number];
}

/** Skate surface pulses: one every `spacing` meters, moving at `speed` m/s along the surface's flow. */
export const SKATE_PULSE = { spacing: 14, speed: 8.4 };

/**
 * Level geometry material. `tint` is the entity's color. Skate surfaces need a `flow` vertex attribute
 * (distance along the surface in meters; see boxFlow / buildCurveRamp).
 */
export function neonSurface(tint: number, opts: NeonSurfaceOptions = {}) {
  const m = new THREE.MeshStandardNodeMaterial();
  const c = color(tint);
  m.colorNode = mix(vec3(0.018, 0.02, 0.032), c, 0.04);
  m.roughness = opts.skate ? 0.3 : 0.5;
  m.metalness = opts.skate ? 0.4 : 0.25;
  const [minor, major] = opts.grid ?? [2, 10];
  const local = !!opts.local;
  let glow: N = surfaceGrid(minor, 1, local)
    .mul(neonLook.minorGrid)
    .add(surfaceGrid(major, 1.5, local).mul(neonLook.majorGrid))
    // Rim on walls and slopes only: floors seen at a grazing angle would otherwise glow all over
    .add(fresnel().mul(float(1).sub(abs(normalWorld.y))).mul(neonLook.rim))
    .add(neonLook.base);
  if (opts.skate) {
    // Pulses travelling along the shape: the geometry's `flow` attribute is the distance along it (meters,
    // already reversed for reverse-flowing surfaces). Comet shape: sharp front, fading tail behind.
    const flow: N = attribute('flow', 'float');
    const s: N = fract(flow.div(SKATE_PULSE.spacing).sub(time.mul(SKATE_PULSE.speed / SKATE_PULSE.spacing)));
    glow = glow.add(smoothstep(0.84, 0.97, s).mul(float(1).sub(smoothstep(0.97, 1.0, s))).mul(neonLook.pulse));
  }
  m.emissiveNode = c.mul(glow);
  return m;
}

const shared = new Map<string, THREE.Material>();

/** neonSurface shared by everything with the same color and options (one shader instead of one per object). */
export function sharedNeonSurface(tint: number, opts: NeonSurfaceOptions = {}) {
  const key = `${tint}:${!!opts.skate}:${!!opts.local}:${opts.grid?.join(',') ?? ''}`;
  let m = shared.get(key);
  if (!m) {
    m = neonSurface(tint, opts);
    shared.set(key, m);
  }
  return m;
}

/** Look for crates and other loose boxes: object-space grid (it moves with them), quarter-meter cells, a cross through the middle. */
export const PROP_SURFACE: NeonSurfaceOptions = { local: true, grid: [0.25, 1] };

/** Key light direction for toon shading (world space, toward the light). */
export const toonLight = uniform(new THREE.Vector3(0.45, 0.8, 0.35).normalize());

export interface ToonOptions {
  color: number;
  /** Shadow-side color (default: base darkened toward blue-violet). */
  shade?: number;
  rim?: number;
  /** Rim strength (0 = none). */
  rimStrength?: number;
  /** Extra self-illumination of the base color (neon characters). */
  glow?: number;
}

export type ToonMaterial = THREE.MeshBasicNodeMaterial & { userData: { flash: { value: number } } };

/** Cel-shaded character material. Set `material.userData.flash.value` (0..1) for hit flashes. */
export function toonMaterial(o: ToonOptions): ToonMaterial {
  const m = new THREE.MeshBasicNodeMaterial() as ToonMaterial;
  const base: N = color(o.color);
  const shade: N = o.shade !== undefined ? color(o.shade) : base.mul(vec3(0.32, 0.3, 0.5));
  const ndl = dot(normalWorld, toonLight);
  const lit = smoothstep(-0.02, 0.04, ndl);
  const highlight = smoothstep(0.82, 0.86, ndl).mul(0.18);
  const view = cameraPosition.sub(positionWorld).normalize();
  const rimF = smoothstep(0.62, 0.68, float(1).sub(max(dot(normalWorld, view), 0))).mul(o.rimStrength ?? 0.8);
  const flash: N = uniform(0);
  m.userData.flash = flash;
  m.colorNode = mix(shade, base, lit)
    .add(base.mul(highlight))
    .add(color(o.rim ?? 0xffffff).mul(rimF).mul(lit.mul(0.6).add(0.4)))
    .mul(1 + (o.glow ?? 0))
    .add(vec3(flash, flash, flash).mul(2.5));
  return m;
}

/** Inverted-hull outline: a back-face copy of `geometry` pushed out along its normals. Add it as a child of the mesh. */
export function outlineMesh(geometry: THREE.BufferGeometry, thickness = 0.03, tint = 0x07040f) {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
  m.colorNode = color(tint);
  m.positionNode = positionLocal.add(normalLocal.mul(thickness));
  const mesh = new THREE.Mesh(geometry, m);
  mesh.name = 'outline';
  mesh.raycast = () => {};
  return mesh;
}
