// Shared TSL materials (see docs/design.md, Art direction):
//   neonSurface: the world. Dark base, world-space grid lines that glow in the surface's color (bloom does
//     the rest), a faint fresnel rim. Skate surfaces are glossier and carry a moving "data" pulse.
//   toonMaterial: characters. Unlit 2-band cel ramp from one key light, a soft highlight band, a rim light,
//     and a hit-flash uniform.
//   outlineMesh: inverted-hull outline for toon meshes.

import * as THREE from 'three/webgpu';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import {
  abs,
  attribute,
  cameraPosition,
  diffuseColor,
  dot,
  float,
  fract,
  exp,
  fwidth,
  materialEmissive,
  materialMetalness,
  materialRoughness,
  max,
  min,
  mix,
  modelWorldMatrixInverse,
  normalLocal,
  normalWorld,
  pow,
  positionLocal,
  positionWorld,
  screenCoordinate,
  floor,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  cameraFar,
  cameraNear,
  perspectiveDepthToViewZ,
  positionView,
  screenUV,
  viewportDepthTexture,
} from 'three/tsl';
import { cycleTime, oscTime } from './clock';
import { hashCell2 } from './hash';
import { safeNormalize } from './safe';
import { SKATE_PULSE } from './skatePulse';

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
export function objectTint(): N {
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
export function gridLines(c: N, px: number): N {
  // Floor fwidth: a constant coordinate has zero derivative, and dividing the fract by it NaNs.
  const fw: N = max(fwidth(c), vec2(1e-5, 1e-5));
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
  const sum: N = max(w.x.add(w.y).add(w.z), 1e-5);
  return gridLines(p.zy, px).mul(w.x).add(gridLines(p.xz, px).mul(w.y)).add(gridLines(p.xy, px).mul(w.z)).div(sum);
}

export function fresnel(power = 3) {
  const view = safeNormalize(cameraPosition.sub(positionWorld));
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
  /** Edge-glow surf ramps: brightness at the edges, and how far in the glow reaches (m, falls off exponentially). */
  edgeGlow: uniform(1.8),
  edgeReach: uniform(0.7),
  /**
   * Width of level geometry edge lines in rendered pixels (fat lines; 1 = the old plain GPU lines, which the post
   * anti-aliasing turned into broken, crawling dashes). Live: MCP tuning_set { look: { edgeWidth } }.
   */
  edgeWidth: {
    get value() {
      return edgeWidthPx;
    },
    set value(px: number) {
      edgeWidthPx = Math.max(0.5, px);
      if (sharedFatEdges) sharedFatEdges.linewidth = edgeWidthPx;
    },
  },
};
let edgeWidthPx = 2;
let sharedFatEdges: THREE.Line2NodeMaterial | null = null;

/**
 * Fat-line materials get a fixed program cache key. three's Line2NodeMaterial.setup() assigns new `vertexNode` /
 * `colorNode` nodes on every build, which changes the material's node hash (customProgramCacheKey), so the next
 * object drawn with the same shared material misses the node cache and builds the whole shader again: one build
 * per edge-line object (~3 ms each, hundreds per zone, all on the frame a zone first shows). Every object using one
 * of these materials gets the same shader (only the per-object tint uniform differs), so one key per material is
 * exact (one key per material instance, so its own uniforms are the ones bound). Geometry, clipping and render target stay in the render object's own key.
 */
function stableLineProgram(m: THREE.Line2NodeMaterial, key: string) {
  m.customProgramCacheKey = () => key;
  return m;
}

/** The one material for level geometry edges (fat lines `neonLook.edgeWidth` px wide, color per object via setTint). */
export function sharedFatEdgeMaterial() {
  if (!sharedFatEdges) {
    sharedFatEdges = stableLineProgram(new THREE.Line2NodeMaterial({ linewidth: edgeWidthPx }), 'fat-edges');
    sharedFatEdges.lineColorNode = objectTint();
    sharedFatEdges.userData.shared = true;
  }
  return sharedFatEdges;
}

export interface NeonSurfaceOptions {
  /** Frictionless surface: glossy, with a moving pulse. */
  skate?: boolean;
  /** Grid in the object's own space (props that move: crates, thrown boxes). Default: world space. */
  local?: boolean;
  /** Minor and major grid spacing in meters. Default [2, 10]. */
  grid?: [number, number];
  /** No grid lines and a neutral base: just the dark surface and the wall rim (edge lines still outline the shapes). */
  plain?: boolean;
  /** No grid: glow fading in from the face's edges. Needs the `edge` vertex attribute (buildSurfRamp). */
  edgeGlow?: boolean;
  /** Diffuse only (Lambert): no specular highlights (terrain: its faces should read flat, the lines carry the look). */
  matte?: boolean;
}

/** Skate surface pulses: one every `spacing` meters, moving at `speed` m/s along the surface's flow. */
export { SKATE_PULSE };
/** Wrapped 0..1 phase for the skate pulse (period spacing/speed, loops forever). */
export const skatePulseClock = cycleTime(SKATE_PULSE.speed / SKATE_PULSE.spacing);
/** Fixed oscillator/cycle clocks for the animated shared surfaces (wrapped in JS, no time drift). */
const holoCubeScanClock = oscTime(2.2);
const holoCubeSweepClock = oscTime(1.1);
const hologramScanClock = oscTime(3);
const hologramBandClock = cycleTime(0.18);
const hologramFlicker37 = oscTime(37);
const hologramFlicker73 = oscTime(7.3);
const corruptPulseClock = oscTime(26);

/**
 * One opaque-scene depth grab shared by every additive hologram material that draws after glass/stream surf ramps
 * (sharedHologramSurface, the hologram cube surfaces, jump-pad arrows). A `hologramDepthCopy()` mesh at renderOrder
 * -10 triggers the single framebuffer-to-texture copy per render target per render, before any transparent object
 * (glass, streams) draws or writes depth. Because these materials sample this same node, three's once-per-render
 * guard skips their own later copies, so their depth check sees only opaque geometry, never the glass/streams (which
 * replace pixels with a pre-drawn copy of the frame and write depth; the depth buffer would otherwise hide anything
 * behind them).
 */
const preGlassDepth = viewportDepthTexture(screenUV);

/** The shared opaque depth copy sampled at another screen position (glass refraction): no copy of its own. */
export function opaqueDepthAt(screen: N): N {
  return (preGlassDepth as N).sample(screen).x;
}

/**
 * True where this fragment is in front of opaque geometry (from the shared pre-transparent depth copy). Use it as a
 * material's `maskNode`: hidden fragments are discarded before the rest of the shader runs.
 */
export function opaqueVisible(): N {
  const sceneZ: N = perspectiveDepthToViewZ(preGlassDepth.x, cameraNear, cameraFar);
  return positionView.z.greaterThanEqual(sceneZ.sub(0.02));
}

/**
 * Level geometry material. `tint` is the entity's color. Skate surfaces need a `flow` vertex attribute
 * (distance along the surface in meters; see boxFlow / buildSurfRamp).
 */
export function neonSurface(tint: number | null, opts: NeonSurfaceOptions = {}) {
  const m = opts.matte ? new THREE.MeshLambertNodeMaterial() : new THREE.MeshStandardNodeMaterial();
  const c = tint === null ? objectTint() : tintNode(tint);
  // Plain surfaces: a neutral base (the grid look's base is a cool blue-black)
  m.colorNode = mix(opts.plain ? vec3(0.024, 0.024, 0.024) : vec3(0.018, 0.02, 0.032), c, 0.04);
  if (m instanceof THREE.MeshStandardNodeMaterial) {
    m.roughness = opts.skate ? 0.3 : 0.5;
    m.metalness = opts.skate ? 0.4 : 0.25;
  }
  const [minor, major] = opts.grid ?? [2, 10];
  const local = !!opts.local;
  // Rim on walls and slopes only: floors seen at a grazing angle would otherwise glow all over
  let glow: N = fresnel().mul(float(1).sub(abs(normalWorld.y))).mul(neonLook.rim).add(neonLook.base);
  if (opts.edgeGlow) {
    const edge: N = attribute('edge', 'vec2');
    glow = glow.add(exp(min(edge.x, edge.y).div(max(neonLook.edgeReach, 0.001)).negate()).mul(neonLook.edgeGlow));
  } else if (!opts.plain) glow = glow.add(surfaceGrid(minor, 1, local).mul(neonLook.minorGrid)).add(surfaceGrid(major, 1.5, local).mul(neonLook.majorGrid));
  if (opts.skate) {
    // Pulses travelling along the shape: the geometry's `flow` attribute is the distance along it (meters,
    // already reversed for reverse-flowing surfaces). Comet shape: sharp front, fading tail behind.
    const flow: N = attribute('flow', 'float');
    const s: N = fract(flow.div(SKATE_PULSE.spacing).sub(skatePulseClock));
    glow = glow.add(smoothstep(0.84, 0.97, s).mul(float(1).sub(smoothstep(0.97, 1.0, s))).mul(neonLook.pulse));
  }
  (m as THREE.MeshStandardNodeMaterial).emissiveNode = c.mul(glow); // NodeMaterial reads it for Lambert too (typings only declare it on Standard)
  return m;
}

const shared = new Map<string, THREE.Material>();

/** neonSurface shared by everything with the same color and options (one shader instead of one per object). */
/**
 * One neon material per variant (skate / local / grid), shared by every mesh using it. The color comes from
 * each mesh's `userData.tint`: call setTint(mesh, hex).
 */
export function sharedNeonSurface(opts: NeonSurfaceOptions = {}) {
  const key = `${!!opts.skate}:${!!opts.local}:${opts.grid?.join(',') ?? ''}:${!!opts.plain}:${!!opts.matte}:${!!opts.edgeGlow}`;
  let m = shared.get(key);
  if (!m) {
    m = neonSurface(null, opts);
    m.userData.shared = true;
    shared.set(key, m);
  }
  return m;
}

let sharedGlow: THREE.MeshBasicNodeMaterial | null = null;
let sharedHolo: THREE.MeshBasicNodeMaterial | null = null;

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

let sharedBeam: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Additive hollow light shell (cylinder `beam`): a soft glow that brightens toward grazing edges (fresnel),
 * writes no depth and leaves the middle clear so things inside (e.g. a weapon pickup) stay visible and
 * catch a rim of light. One material; color × brightness from objectTint (`setGlow`).
 */
export function sharedBeamShellSurface() {
  if (!sharedBeam) {
    sharedBeam = new THREE.MeshBasicNodeMaterial();
    sharedBeam.transparent = true;
    sharedBeam.blending = THREE.AdditiveBlending;
    sharedBeam.depthWrite = false;
    sharedBeam.fog = false;
    sharedBeam.colorNode = objectTint().mul(fresnel(3).mul(1.2).add(0.03));
    sharedBeam.userData.shared = true;
  }
  return sharedBeam;
}

/** Per-object opacity for cube meshes (`userData.cubeFade`, default 1): spawn fade-in for falling cubes. */
function cubeFade(): N {
  return (uniform(1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.cubeFade as number | undefined) ?? 1);
}

/** Per-instance opacity for cube InstancedMeshes (instanced attribute `aCubeFade`). */
function instancedCubeFade(): N {
  return attribute('aCubeFade', 'float');
}

function makePanelCubeMaterial(fade: N | null): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const c = objectTint();
  m.colorNode = mix(vec3(0.014, 0.016, 0.026), c, 0.05);
  m.roughness = 0.35;
  m.metalness = 0.4;
  const f = uv();
  const e = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y)));
  const frame = float(1).sub(smoothstep(0.0, 0.022, abs(e.sub(0.16))));
  const fill = smoothstep(0.15, 0.26, e).mul(0.1);
  const edge = float(1).sub(smoothstep(0.0, 0.07, e)).mul(0.55);
  (m as THREE.MeshStandardNodeMaterial).emissiveNode = c.mul(frame.mul(1.45).add(fill).add(edge));
  if (fade) {
    m.transparent = true;
    m.opacityNode = fade;
  }
  m.userData.shared = true;
  return m;
}

let sharedPanelCube: THREE.MeshStandardNodeMaterial | null = null;
let sharedPanelCubeFade: THREE.MeshStandardNodeMaterial | null = null;
let sharedPanelCubeInstanced: THREE.MeshStandardNodeMaterial | null = null;

/**
 * Garbage-overflow cube style "panels": dark tinted faces with a subtle glowing inset panel and bright
 * glowing edges. Pattern is in object UV space so it moves with a physics crate; color via `setTint`/`setGlow`.
 * `fade` = the transparent variant with per-object opacity (`userData.cubeFade`); the instanced variant reads
 * per-instance opacity from the `aCubeFade` InstancedBufferAttribute.
 */
export function sharedPanelCubeSurface(fade = false) {
  if (fade) return (sharedPanelCubeFade ??= makePanelCubeMaterial(cubeFade()));
  return (sharedPanelCube ??= makePanelCubeMaterial(null));
}

export function sharedPanelCubeSurfaceInstanced() {
  return (sharedPanelCubeInstanced ??= makePanelCubeMaterial(instancedCubeFade()));
}

function makeHoloCubeMaterial(fade: N): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  // Drawn after glass/stream surf ramps (callers set renderOrder = 1) and hidden only by opaque geometry, from the
  // shared pre-transparent depth copy. The depth buffer already has the glass/streams in it and they replace pixels
  // with a pre-drawn copy of the frame, so depth testing would make a cube behind a ramp vanish where the surface
  // covers it and pop in at its edge. Additive, so drawing over the glass reads the same.
  m.depthTest = false;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  m.toneMapped = false;
  const c = objectTint();
  const f = uv();
  const e = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y)));
  const border = float(1).sub(smoothstep(0.0, 0.075, e));
  const scan = sin(positionLocal.y.mul(24.0).add(positionLocal.x.mul(3.0)).sub(holoCubeScanClock)).mul(0.5).add(0.5);
  const sweep = sin(positionLocal.y.mul(4.0).sub(holoCubeSweepClock)).mul(0.5).add(0.5);
  const rim = fresnel(2).mul(0.65);
  m.colorNode = c
    .mul(border.mul(1.15).add(rim).add(scan.mul(0.14)).add(sweep.mul(0.05)).add(0.045))
    .mul(fade);
  m.maskNode = opaqueVisible();
  m.userData.shared = true;
  return m;
}

let sharedHoloCube: THREE.MeshBasicNodeMaterial | null = null;
let sharedHoloCubeInstanced: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Garbage-overflow cube style "hologram": additive, see-through scanlined glass with bright face borders and a
 * fresnel rim. Drawn double-sided so faces overlap translucently; color × brightness via `setGlow`. The instanced
 * variant reads per-instance fade from `aCubeFade`. Meshes using it draw after glass/stream surf ramps: set
 * `renderOrder = 1` and add a `hologramDepthCopy()` child so the pre-transparent opaque depth copy is available.
 */
export function sharedHoloCubeSurface() {
  return (sharedHoloCube ??= makeHoloCubeMaterial(cubeFade()));
}

export function sharedHoloCubeSurfaceInstanced() {
  return (sharedHoloCubeInstanced ??= makeHoloCubeMaterial(instancedCubeFade()));
}

let occluderDepth: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Invisible depth-only proxy material for transparent objects that occlude-only fog volumes should veil (hologram
 * cubes: sharedHoloCubeSurface writes no depth, so depth-masked fog would skip them). Drawn in the transparent list
 * at renderOrder 2 — after normal transparents, before occlude-only fog (renderOrder 3) copies viewport depth — with
 * color writes off so it only stamps the object's depth into the buffer the fog reads. The object itself keeps its
 * normal look outside the fog.
 */
export function sharedOccluderDepthMaterial() {
  if (!occluderDepth) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true; // transparent list: sorted by renderOrder 2, after streams/cubes
    m.colorWrite = false;
    m.depthWrite = true;
    m.depthTest = true;
    m.blending = THREE.NoBlending;
    m.side = THREE.FrontSide;
    m.fog = false;
    m.toneMapped = false;
    m.userData.shared = true;
    occluderDepth = m;
  }
  return occluderDepth;
}

/** Tuning for hologram windows (live: edit the uniforms' `.value`). */
export const hologramLook = {
  /** Overall brightness of the pattern behind the glass. */
  brightness: uniform(0.7),
  /** Scanline strength. */
  scan: uniform(0.35),
  /** Border glow strength. */
  border: uniform(0.8),
};

/** One parallax layer of the machinery behind the glass: stacked data cubes with outlines, and pipe runs with elbows. */
function holoLayer(p: N, seed: number): N {
  const cell: N = floor(p);
  const f: N = fract(p);
  const h = hashCell2(cell.x.add(seed), cell.y.add(seed * 1.7));
  // Cubes: column heights from the cell hash; a cell is filled below its column height (unit cubes in a stack).
  const colH = floor(hashCell2(cell.x, float(seed)).mul(3));
  const filled = step(0, cell.y).mul(step(cell.y, colH.sub(1)));
  const edge = float(1).sub(min(min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y))).mul(14), 1));
  const cubes = filled.mul(edge.mul(0.8).add(0.1));
  // Pipes: horizontal runs on a few rows, vertical drops in a few columns
  const rowOn = step(0.62, hashCell2(cell.y, float(seed + 3)));
  const pipeH = rowOn.mul(float(1).sub(min(abs(f.y.sub(0.5)).mul(18), 1)));
  const colOn = step(0.78, hashCell2(cell.x, float(seed + 7)));
  const pipeV = colOn.mul(float(1).sub(min(abs(f.x.sub(0.5)).mul(18), 1)));
  return cubes.add(pipeH.mul(0.9)).add(pipeV.mul(0.7)).add(h.mul(0.02));
}

/**
 * Hologram window: a pane of dark glass showing machinery (data cubes, pipes) behind it, with parallax, moving
 * scanlines, a light sweep, flicker and a glowing border. Additive, unlit. The pane is a box thin along local X
 * (its +X / -X faces are the glass); the color comes from the mesh's userData.tint (setGlow(mesh, hex, 1)).
 */
export function sharedHologramSurface() {
  if (!sharedHolo) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true;
    // Glass ramps replace the pixels under them with a copy of the frame drawn so far, so additive panes go after
    // them (renderOrder 1, runtime.ts) and can't use the depth buffer, which has the glass in it: a pane behind a
    // ramp would vanish, one in front of it would hide the glass behind it (depth write). Instead it is hidden
    // only by opaque geometry, from the shared pre-transparent depth copy, which hologramDepthCopy() makes before
    // any glass. A pane behind glass is then added over it unrefracted; additive, so it reads the same
    m.depthTest = false;
    m.depthWrite = false;
    m.blending = THREE.AdditiveBlending;
    m.toneMapped = false;
    const tint: N = objectTint();
    const p: N = vec2(positionLocal.z, positionLocal.y.add(2.5)); // y from the bottom of a 5 m pane
    // parallax: deeper layers shift against the view direction (tangent-space approximation in world X/Z/Y)
    const view: N = safeNormalize(cameraPosition.sub(positionWorld));
    const par: N = vec2(view.z, view.y).mul(0.5);
    const near: N = holoLayer(p.mul(0.9).add(par.mul(0.4)).add(vec2(3.1, 5)), 1);
    const far: N = holoLayer(p.mul(0.5).add(par.mul(1.0)).add(vec2(11, 9)), 2).mul(0.55);
    const scene: N = near.add(far);
    const scan: N = sin(p.y.mul(60).sub(hologramScanClock)).mul(0.5).add(0.5).mul(hologramLook.scan).add(float(1).sub(hologramLook.scan));
    const band: N = smoothstep(0.08, 0.0, abs(fract(hologramBandClock.add(p.y.mul(0.04))).sub(0.5)).sub(0.0)).mul(0.5);
    const flick: N = float(0.92).add(sin(hologramFlicker37).mul(0.04)).add(sin(hologramFlicker73).mul(0.04));
    const f: N = uv();
    const e: N = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y)));
    const border: N = float(1).sub(smoothstep(0.0, 0.035, e)).mul(hologramLook.border);
    const glass: N = float(0.015).add(float(1).sub(f.y).mul(0.03)); // faint tint, deeper at the bottom
    const v: N = scene.mul(scan).add(band.mul(0.35)).add(glass).mul(flick).mul(hologramLook.brightness).add(border);
    m.colorNode = tint.mul(v);
    m.maskNode = opaqueVisible();
    m.userData.shared = true;
    sharedHolo = m;
  }
  return sharedHolo;
}

let depthCopy: { geometry: THREE.BufferGeometry; material: THREE.MeshBasicNodeMaterial } | null = null;

/**
 * Draws nothing (one zero-area triangle) but samples the shared pre-transparent depth node before anything
 * transparent (renderOrder -10), so three copies the depth buffer there, once per render target per render, with
 * only opaque geometry in it. Additive hologram materials (hologram panes, hologram cubes, jump-pad arrows) rely
 * on that copy; add one to each hologram mesh (or group). With `owner` (the mesh it's added to, not instanced) it's
 * culled with it: a hologram out of view doesn't cost the view a depth copy.
 */
export function hologramDepthCopy(owner?: THREE.Mesh) {
  if (!depthCopy) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
    const material = new THREE.MeshBasicNodeMaterial();
    material.transparent = true;
    material.depthTest = material.depthWrite = false;
    material.colorWrite = false;
    material.colorNode = vec3(preGlassDepth.x);
    material.userData.shared = true;
    depthCopy = { geometry, material };
  }
  const mesh = new THREE.Mesh(depthCopy.geometry, depthCopy.material);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  if (owner) {
    if (!owner.geometry.boundingSphere) owner.geometry.computeBoundingSphere();
    // (an own boundingSphere takes precedence over the geometry's in three's frustum test)
    (mesh as unknown as { boundingSphere: THREE.Sphere }).boundingSphere = owner.geometry.boundingSphere!.clone();
    mesh.frustumCulled = true;
  }
  mesh.raycast = () => {};
  mesh.name = 'hologram depth copy';
  return mesh;
}

let sharedEdges: THREE.LineBasicNodeMaterial | null = null;
let sharedEdgesFade: THREE.LineBasicNodeMaterial | null = null;

/**
 * The one material for glowing edge lines: color per object from `userData.tint` (setTint).
 * `fade` = the transparent variant with per-object opacity (`userData.cubeFade`) for fading cubes.
 */
export function sharedEdgeMaterial(fade = false) {
  if (fade && sharedEdgesFade) return sharedEdgesFade;
  if (!fade && sharedEdges) return sharedEdges;
  const m = new THREE.LineBasicNodeMaterial();
  m.colorNode = objectTint();
  if (fade) {
    m.transparent = true;
    m.opacityNode = cubeFade();
    m.userData.shared = true;
    sharedEdgesFade = m;
    return m;
  }
  m.userData.shared = true;
  sharedEdges = m;
  return m;
}

let sharedEdgesDynamic: THREE.LineBasicNodeMaterial | null = null;

/**
 * Edge lines for a dynamic merged line buffer (the falling-cube rain draws all panel-cube edges as one
 * LineSegments): per-vertex color (`aColor`, vec3) and opacity (`aFade`, float).
 */
export function sharedDynamicEdgeMaterial() {
  if (!sharedEdgesDynamic) {
    const m = new THREE.LineBasicNodeMaterial();
    m.transparent = true;
    const c: N = attribute('aColor', 'vec3');
    const a: N = attribute('aFade', 'float');
    m.colorNode = c;
    m.opacityNode = a;
    m.userData.shared = true;
    sharedEdgesDynamic = m;
  }
  return sharedEdgesDynamic;
}

const fatLineMats = new Map<number, THREE.Line2NodeMaterial>();

/**
 * Lines with a width in pixels (terrain): three's fat lines (screen-space quads per segment). One material per
 * width (rounded to 0.25 px; same shader for every width), color per object via setTint like the edge lines.
 */
export function fatLineMaterial(widthPx: number) {
  const w = Math.max(0.25, Math.round(widthPx * 4) / 4);
  let m = fatLineMats.get(w);
  if (!m) {
    m = stableLineProgram(new THREE.Line2NodeMaterial({ linewidth: w }), `fat-lines:${w}`);
    m.lineColorNode = objectTint();
    m.userData.shared = true;
    fatLineMats.set(w, m);
  }
  return m;
}

/**
 * Edge lines for a mesh: fat lines `neonLook.edgeWidth` px wide (shared material, tinted). `userData.edgeLines`
 * marks them; `userData.baseEdges` keeps the segment positions (shape unions re-trim from them, union.ts).
 */
export function edgeLines(geometry: THREE.BufferGeometry, hex: number, thresholdAngle = 20) {
  const edges = new THREE.EdgesGeometry(geometry, thresholdAngle);
  const positions = (edges.getAttribute('position').array as Float32Array).slice();
  edges.dispose();
  const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(positions), sharedFatEdgeMaterial());
  lines.userData.edgeLines = true;
  lines.userData.baseEdges = positions;
  lines.raycast = () => {}; // picking goes through the mesh (fat-line raycasts need a camera)
  return setTint(lines, hex) as LineSegments2;
}

/** Look for crates and other loose boxes: object-space grid (it moves with them), quarter-meter cells, a cross through the middle. */
export const PROP_SURFACE: NeonSurfaceOptions = { local: true, grid: [0.25, 1] };

/** Key light direction for toon shading (world space, toward the light). */
export const toonLight = uniform(new THREE.Vector3(0.45, 0.8, 0.35).normalize());

/**
 * Tuning shared by the cel-shaded character materials (exposed live as `__sandbox.toonLook`).
 * Three diffuse steps (unlit shadow / partial / fully lit) plus one hard-edged specular step and a crisp rim.
 * Band tints are linear multipliers on the albedo.
 */
export const toonLook = {
  /** N·L where the unlit shadow band hands over to the partial band. */
  midStart: uniform(-0.02),
  /** N·L where the partial band becomes fully lit. */
  litStart: uniform(0.42),
  /** Unlit band multiplier (cool blue-violet so shadows keep hue). */
  shadowTint: uniform(new THREE.Color(0.24, 0.20, 0.34)),
  /** Partial-lit band multiplier. */
  midTint: uniform(new THREE.Color(0.34, 0.32, 0.40)),
  /** Fully lit band multiplier (kept under 0.6 so white textures stay below heavy bloom). */
  litTint: uniform(new THREE.Color(0.50, 0.49, 0.46)),
  /** Half-vector threshold of the crisp specular step (higher = smaller highlight). */
  specEdge: uniform(0.985),
  /** Edge softness of the specular step in half-vector units (anti-aliasing). */
  specSoft: uniform(0.012),
  /** Specular brightness before per-material roughness/metalness scaling. */
  specStrength: uniform(0.18),
  /** Specular tint. */
  specColor: uniform(new THREE.Color(1.0, 0.98, 0.92)),
  /** Grazing threshold of the rim light step (1 - N·V). */
  rimEdge: uniform(0.68),
  /** Rim light strength. */
  rimStrength: uniform(0.05),
  /** Rim light tint. */
  rimColor: uniform(new THREE.Color(0.86, 0.92, 1.0)),
  /** Face lightmap: band edge softness, painted highlight strength and overall face gain. */
  faceSoft: uniform(0.03),
  /** Painted face highlight gain (0 = keep the face a single clean lit tone; the nose accent still shapes it). */
  faceHighlight: uniform(0),
  /** Strength of the painted dark accent (nose-tip/nostril definition) in the face lightmap alpha channel. */
  faceAccent: uniform(0.45),
  faceGain: uniform(1.0),
  /** Face bands match the body's lit skin tone (the face texture is warmer, so its tint is cooler/brighter). */
  faceShadowTint: uniform(new THREE.Color(0.28, 0.28, 0.33)),
  faceMidTint: uniform(new THREE.Color(0.41, 0.43, 0.45)),
  faceLitTint: uniform(new THREE.Color(0.56, 0.61, 0.61)),
};

/**
 * Stepped character lighting: albedo × 3-band diffuse, plus a hard specular band and a crisp rim band.
 * Shared by toonMaterial and the imported-model cel material so every character reads the same way.
 */
function celShade(albedo: N, specAmount: N): N {
  const n: N = safeNormalize(normalWorld);
  const l: N = toonLight;
  const view: N = safeNormalize(cameraPosition.sub(positionWorld));
  const ndl: N = dot(n, l);
  const bandAA: N = max(fwidth(ndl).mul(0.6), 0.012);
  const mid: N = smoothstep(toonLook.midStart.sub(bandAA), toonLook.midStart.add(bandAA), ndl);
  const lit: N = smoothstep(toonLook.litStart.sub(bandAA), toonLook.litStart.add(bandAA), ndl);
  const bands: N = mix(mix(toonLook.shadowTint, toonLook.midTint, mid), toonLook.litTint, lit);
  // Specular: one crisp band at the Blinn half-vector, only on the lit side.
  // (safeNormalize: opposite light/view vectors make l + view = 0, whose normalize is NaN.)
  const half: N = safeNormalize(l.add(view));
  const ndh: N = dot(n, half);
  const specAA: N = max(fwidth(ndh).mul(0.75), toonLook.specSoft);
  const spec: N = smoothstep(toonLook.specEdge.sub(specAA), toonLook.specEdge.add(specAA), ndh).mul(lit);
  // The specular step is additive (not multiplied by albedo). On near-black cloth that makes a flat warm patch
  // read as a brown stain rather than a glint, so fade the step out on dark albedo; brighter surfaces keep it.
  const specMask: N = smoothstep(0.06, 0.3, max(max(albedo.r, albedo.g), albedo.b));
  // Rim: one crisp band along grazing normals.
  const rimF: N = float(1).sub(max(dot(n, view), 0));
  const rimAA: N = max(fwidth(rimF).mul(0.75), 0.008);
  const rim: N = smoothstep(toonLook.rimEdge.sub(rimAA), toonLook.rimEdge.add(rimAA), rimF);
  return albedo.mul(bands)
    .add(toonLook.specColor.mul(spec).mul(specAmount).mul(specMask))
    .add(toonLook.rimColor.mul(rim).mul(toonLook.rimStrength).mul(lit.mul(0.5).add(0.5)));
}

/**
 * Face lighting from an authored lightmap texture instead of the mesh normals (Meshy faces shade unevenly from
 * raw normals). The texture is sampled in face bind-space (`faceUV`): R/G = smooth stylized face normal x/y,
 * B = painted highlight mask, A = painted dark accent mask (nose-tip/nostril definition). The stylized normal
 * faces the key light in mesh-local space, so the face gets clean, controllable contours plus crisp highlights.
 */
function faceShade(albedo: N, lightMap: THREE.Texture): N {
  const uvF: N = attribute('faceUV', 'vec2');
  const data: N = texture(lightMap, uvF);
  const nx: N = data.r.mul(2).sub(1);
  const ny: N = data.g.mul(2).sub(1);
  const nz: N = max(float(1).sub(nx.mul(nx)).sub(ny.mul(ny)), 0.01).sqrt();
  const nLocal: N = safeNormalize(vec3(nx, ny, nz));
  const lightLocal: N = safeNormalize(modelWorldMatrixInverse.mul(vec4(toonLight, 0.0)).xyz);
  const ndl: N = dot(nLocal, lightLocal);
  const soft: N = toonLook.faceSoft;
  const mid: N = smoothstep(toonLook.midStart.sub(soft), toonLook.midStart.add(soft), ndl);
  const lit: N = smoothstep(toonLook.litStart.sub(soft), toonLook.litStart.add(soft), ndl);
  const bands: N = mix(mix(toonLook.faceShadowTint, toonLook.faceMidTint, mid), toonLook.faceLitTint, lit);
  const base: N = albedo.mul(bands).mul(toonLook.faceGain);
  // Painted highlights (nose bridge/tip, forehead, cheekbones) only on the fully lit side, and a small painted
  // dark accent by the nose tip so the nose reads straight on.
  const hl: N = data.b.mul(lit).mul(toonLook.faceHighlight);
  const shaded: N = base.mul(float(1).sub(data.a.mul(toonLook.faceAccent)));
  return shaded.add(toonLook.specColor.mul(albedo.mul(0.55).add(0.05)).mul(hl));
}

/**
 * MeshStandardNodeMaterial with its PBR lighting replaced by the stepped character shading above. It keeps all
 * standard material inputs (maps, normal/roughness/metalness maps, emissive, clone/copy, per-object flash/fade).
 */
export class CelCharacterMaterial extends THREE.MeshStandardNodeMaterial {
  /** Optional face lightmap (sampled with the geometry's `faceUV` attribute) replacing normal-based face shading. */
  faceLightMap: THREE.Texture | null = null;

  override copy(source: this): this {
    super.copy(source);
    this.faceLightMap = source.faceLightMap;
    return this;
  }

  override setupLighting(): THREE.Node {
    const albedo: N = diffuseColor.rgb;
    // Roughness/metalness scale the specular step: cloth gets a softer glint, glossy metal a stronger one.
    const rough: N = materialRoughness as N;
    const metal: N = materialMetalness as N;
    const gloss: N = max(min(float(1).sub(rough).mul(1.4).add(metal.mul(0.4)), float(1)), float(0));
    const specAmount: N = toonLook.specStrength.mul(mix(float(0.35), float(1.25), gloss));
    const shaded: N = this.faceLightMap ? faceShade(albedo, this.faceLightMap) : celShade(albedo, specAmount);
    const emissiveNode = this.emissiveNode as N;
    const emission: N = emissiveNode?.isNode ? emissiveNode : materialEmissive;
    return vec3(shaded).add(vec3(emission)) as unknown as THREE.Node;
  }
}

export interface ToonOptions {
  color: number;
  /** Shadow-side color (default: base darkened toward blue-violet). */
  shade?: number;
  rim?: number;
  /** Rim strength (0 = none). */
  rimStrength?: number;
  /** Extra self-illumination of the base color (neon characters). */
  glow?: number;
  /** Take the base color from this vertex attribute (linear rgb) instead of `color`: parts of many colors in one draw. */
  colorAttribute?: string;
}

export type ToonMaterial = THREE.MeshBasicNodeMaterial;

/**
 * Cel-shaded character material. Hit flash per object: set `mesh.userData.flash` (0..1), fade with
 * `mesh.userData.fade` (0..1, dithered), so meshes can share one material (no new shader generation per character when a zone streams in).
 */
export function toonMaterial(o: ToonOptions): ToonMaterial {
  const m = new THREE.MeshBasicNodeMaterial() as ToonMaterial;
  const base: N = o.colorAttribute ? attribute(o.colorAttribute, 'vec3') : tintNode(o.color);
  // Shade defaults to the base darkened toward blue-violet (same shader either way: always a uniform)
  const shade: N = o.colorAttribute ? base.mul(vec3(0.32, 0.3, 0.5)) : tintNode(o.shade ?? new THREE.Color(o.color).multiply(new THREE.Color(0.32, 0.3, 0.5)).getHex());
  const ndl = dot(normalWorld, toonLight);
  const lit = smoothstep(-0.02, 0.04, ndl);
  const highlight = smoothstep(0.82, 0.86, ndl).mul(0.18);
  const view = safeNormalize(cameraPosition.sub(positionWorld));
  const rimF = smoothstep(0.62, 0.68, float(1).sub(max(dot(normalWorld, view), 0))).mul(uniform(o.rimStrength ?? 0.8)); // uniforms, not constants: one shader for every toon
  const flash: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.flash as number | undefined) ?? 0);
  // Memory Leak corrosion: `mesh.userData.corrupt` (0..1) washes the character in flickering magenta
  const corrupt: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.corrupt as number | undefined) ?? 0);
  m.colorNode = mix(shade, base, lit)
    .add(base.mul(highlight))
    .add(tintNode(o.rim ?? 0xffffff).mul(rimF).mul(lit.mul(0.6).add(0.4)))
    .mul(uniform(1 + (o.glow ?? 0)))
    .add(vec3(flash, flash, flash).mul(2.5))
    .add(vec3(1.0, 0.1, 0.62).mul(corrupt).mul(sin(corruptPulseClock).mul(0.25).add(1.55)));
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

let sharedCore: THREE.MeshBasicNodeMaterial | null = null;

/**
 * Cut faces of fractured pieces (three-pinata's inner material): unlit glow, color × brightness per mesh in
 * `userData.core` (a THREE.Color; its own key, so the piece's outer material can still read `userData.tint`), with
 * the same dithered `userData.fade` as the character materials so pieces fizzle out together.
 */
export function sharedFractureCore() {
  if (!sharedCore) {
    sharedCore = new THREE.MeshBasicNodeMaterial();
    const core: N = uniform(new THREE.Color(1, 1, 1));
    sharedCore.colorNode = core.onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.core as THREE.Color | undefined) ?? WHITE);
    ditherFade(sharedCore);
    sharedCore.userData.shared = true;
  }
  return sharedCore;
}

/**
 * Cel-shaded material for imported (glTF) characters: keeps the model's own maps (albedo, normal, roughness/
 * metalness, emissive) and per-object dither fade (`userData.fade`) and hit/speech flash (`userData.flash`,
 * brightens the emissive), but replaces smooth PBR shading with stepped toon bands, a crisp specular band and
 * a rim band. Build it once per model and share it.
 */
export function pbrCharacterMaterial(
  src: THREE.MeshStandardMaterial,
  emissiveBoost = 1,
  /** Tint the emissive mask per object (`userData.emissiveTint`) or per instance (instanced `aEmissive` attribute). */
  emissiveTint?: 'object' | 'instance',
  /** Color used when the tint is absent (default white). */
  emissiveTintDefault?: number,
): CelCharacterMaterial {
  const m = new CelCharacterMaterial({
    map: src.map,
    normalMap: src.normalMap,
    normalScale: src.normalScale,
    metalnessMap: src.metalnessMap,
    roughnessMap: src.roughnessMap,
    metalness: src.metalness,
    roughness: src.roughness,
    emissive: src.emissive,
    emissiveMap: src.emissiveMap,
    emissiveIntensity: src.emissiveIntensity,
    color: src.color,
    side: src.side,
  });
  const flash: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.flash as number | undefined) ?? 0);
  const corrupt: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.corrupt as number | undefined) ?? 0);
  // Per-state emissive color (e.g. Sentinel eyes): the mask stays the texture, the color is not baked in red.
  let emission: N = (materialEmissive as N).mul(emissiveBoost);
  if (emissiveTint) {
    m.emissive.setHex(0xffffff); // white so the tint alone picks the hue (state may change at runtime)
    const fallback = new THREE.Color(emissiveTintDefault ?? 0xffffff);
    if (emissiveTint === 'instance') {
      emission = emission.mul(attribute('aEmissive', 'vec3'));
    } else {
      const tint: N = (uniform(fallback.clone()) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) =>
        (object?.userData.emissiveTint as THREE.Color | undefined) ?? fallback);
      emission = emission.mul(tint);
    }
  }
  // The default emissive (color * map * intensity) times a boost while flashing; corrosion adds a magenta glow
  m.emissiveNode = emission.mul(float(1).add(flash.mul(3)))
    .add(vec3(1.0, 0.1, 0.62).mul(corrupt).mul(sin(corruptPulseClock).mul(0.3).add(1.8)));
  ditherFade(m);
  return m;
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
