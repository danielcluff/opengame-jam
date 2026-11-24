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
  screenCoordinate,
  smoothstep,
  step,
  time,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';

/**
 * A color input as a uniform, not a constant: constants are compiled into the shader, so every distinct
 * color would be its own shader (compile hitch when a new color first appears). Uniforms share one.
 */
function tintNode(hex: number): N {
  return uniform(new THREE.Color(hex));
}

const WHITE = new THREE.Color(1, 1, 1);

/**
 * Per-object color: read from `object.userData.tint` (a THREE.Color) each time the object is drawn. Lets one
 * material serve every color, so a zone with new colors builds no new materials (shader generation per new
 * material is a few ms of CPU on the frame it first appears). Set it with setTint().
 */
function objectTint(): N {
  // (typings say the callback returns void; UniformNode assigns its return value)
  const u: N = uniform(new THREE.Color(1, 1, 1));
  return u.onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.tint as THREE.Color | undefined) ?? WHITE);
}

/** Color for meshes using sharedNeonSurface / sharedWaterMaterial. */
export function setTint(object: THREE.Object3D, hex: number) {
  object.userData.tint = new THREE.Color(hex);
  return object;
}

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
  /** No grid lines and a neutral base: just the dark surface and the wall rim (edge lines still outline the shapes). */
  plain?: boolean;
}

/** Skate surface pulses: one every `spacing` meters, moving at `speed` m/s along the surface's flow. */
export const SKATE_PULSE = { spacing: 14, speed: 8.4 };

/**
 * Level geometry material. `tint` is the entity's color. Skate surfaces need a `flow` vertex attribute
 * (distance along the surface in meters; see boxFlow / buildCurveRamp).
 */
export function neonSurface(tint: number | null, opts: NeonSurfaceOptions = {}) {
  const m = new THREE.MeshStandardNodeMaterial();
  const c = tint === null ? objectTint() : tintNode(tint);
  // Plain surfaces: a neutral base (the grid look's base is a cool blue-black)
  m.colorNode = mix(opts.plain ? vec3(0.024, 0.024, 0.024) : vec3(0.018, 0.02, 0.032), c, 0.04);
  m.roughness = opts.skate ? 0.3 : 0.5;
  m.metalness = opts.skate ? 0.4 : 0.25;
  const [minor, major] = opts.grid ?? [2, 10];
  const local = !!opts.local;
  // Rim on walls and slopes only: floors seen at a grazing angle would otherwise glow all over
  let glow: N = fresnel().mul(float(1).sub(abs(normalWorld.y))).mul(neonLook.rim).add(neonLook.base);
  if (!opts.plain) glow = glow.add(surfaceGrid(minor, 1, local).mul(neonLook.minorGrid)).add(surfaceGrid(major, 1.5, local).mul(neonLook.majorGrid));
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
/**
 * One neon material per variant (skate / local / grid), shared by every mesh using it. The color comes from
 * each mesh's `userData.tint`: call setTint(mesh, hex).
 */
export function sharedNeonSurface(opts: NeonSurfaceOptions = {}) {
  const key = `${!!opts.skate}:${!!opts.local}:${opts.grid?.join(',') ?? ''}:${!!opts.plain}`;
  let m = shared.get(key);
  if (!m) {
    m = neonSurface(null, opts);
    m.userData.shared = true;
    shared.set(key, m);
  }
  return m;
}

let sharedGlow: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Solid light (floor strips, light panels, glowing rings): unlit flat color, bright enough to bloom. One material
 * for every color and brightness: set them per mesh with setGlow().
 */
export function sharedGlowSurface() {
  if (!sharedGlow) {
    sharedGlow = new THREE.MeshBasicNodeMaterial();
    sharedGlow.colorNode = objectTint();
    sharedGlow.userData.shared = true;
  }
  return sharedGlow;
}

/** Color × brightness for meshes using sharedGlowSurface (values above 1 bloom). */
export function setGlow(object: THREE.Object3D, hex: number, brightness: number) {
  object.userData.tint = new THREE.Color(hex).multiplyScalar(brightness);
  return object;
}

let sharedEdges: THREE.LineBasicNodeMaterial | null = null;

/** The one material for glowing edge lines: color per object from `userData.tint` (setTint). */
export function sharedEdgeMaterial() {
  if (!sharedEdges) {
    sharedEdges = new THREE.LineBasicNodeMaterial();
    sharedEdges.colorNode = objectTint();
    sharedEdges.userData.shared = true;
  }
  return sharedEdges;
}

/** Edge lines for a mesh (shared material, tinted). */
export function edgeLines(geometry: THREE.BufferGeometry, hex: number, thresholdAngle = 20) {
  return setTint(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, thresholdAngle), sharedEdgeMaterial()), hex) as THREE.LineSegments;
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

export type ToonMaterial = THREE.MeshBasicNodeMaterial;

/**
 * Cel-shaded character material. Hit flash per object: set `mesh.userData.flash` (0..1), fade with
 * `mesh.userData.fade` (0..1, dithered), so meshes can share one material (no new shader generation per character when a zone streams in).
 */
export function toonMaterial(o: ToonOptions): ToonMaterial {
  const m = new THREE.MeshBasicNodeMaterial() as ToonMaterial;
  const base: N = tintNode(o.color);
  // Shade defaults to the base darkened toward blue-violet (same shader either way: always a uniform)
  const shade: N = tintNode(o.shade ?? new THREE.Color(o.color).multiply(new THREE.Color(0.32, 0.3, 0.5)).getHex());
  const ndl = dot(normalWorld, toonLight);
  const lit = smoothstep(-0.02, 0.04, ndl);
  const highlight = smoothstep(0.82, 0.86, ndl).mul(0.18);
  const view = cameraPosition.sub(positionWorld).normalize();
  const rimF = smoothstep(0.62, 0.68, float(1).sub(max(dot(normalWorld, view), 0))).mul(uniform(o.rimStrength ?? 0.8)); // uniforms, not constants: one shader for every toon
  const flash: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.flash as number | undefined) ?? 0);
  m.colorNode = mix(shade, base, lit)
    .add(base.mul(highlight))
    .add(tintNode(o.rim ?? 0xffffff).mul(rimF).mul(lit.mul(0.6).add(0.4)))
    .mul(uniform(1 + (o.glow ?? 0)))
    .add(vec3(flash, flash, flash).mul(2.5));
  ditherFade(m);
  return m;
}

/**
 * Per-object screen-door fade (`object.userData.fade`, 0 = solid .. 1 = gone): pixels are dropped in a
 * fine noise pattern, so the material stays opaque (no sorting, same pipeline whether faded or not).
 */
function ditherFade(m: THREE.NodeMaterial) {
  const fade: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.fade as number | undefined) ?? 0);
  // Interleaved gradient noise per pixel
  const ign: N = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189));
  m.opacityNode = step(fade, ign);
  m.alphaTest = 0.5;
}

const outlineMats = new Map<string, THREE.MeshBasicNodeMaterial>();

/** Inverted-hull outline: a back-face copy of `geometry` pushed out along its normals. Add it as a child of the mesh. */
export function outlineMesh(geometry: THREE.BufferGeometry, thickness = 0.03, tint = 0x07040f) {
  // Shared per (thickness, tint): no new material per character
  const key = `${thickness}:${tint}`;
  let m = outlineMats.get(key);
  if (!m) {
    m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
    m.colorNode = tintNode(tint);
    m.positionNode = positionLocal.add(normalLocal.mul(uniform(thickness)));
    ditherFade(m);
    outlineMats.set(key, m);
  }
  const mesh = new THREE.Mesh(geometry, m);
  mesh.name = 'outline';
  mesh.raycast = () => {};
  return mesh;
}
