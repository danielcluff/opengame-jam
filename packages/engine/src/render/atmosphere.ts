// Sky and fog. One TSL sky (gradient, horizon glow, sun disc with optional synthwave stripes) as the scene
// background, and one fog node on every material:
//   distance fog: fades to the sky's own color in that view direction (without the sun disc), so far terrain
//     dissolves into the horizon and glows near the sun
//   low haze: below `lowTop`, surfaces fade toward `lowColor` (glowing chasm depths), strongest at `lowBottom`
// Everything is uniforms: zones switch skies (zone.json `sky`) by blending values, never by recompiling shaders.

import * as THREE from 'three/webgpu';
import { Fn, abs, cos, screenUV, texture, cameraPosition, clamp, dot, exp, float, fract, fwidth, max, min, mix, normalWorldGeometry, output, positionView, positionWorld, smoothstep, step, uniform, vec3, vec4 } from 'three/tsl';
import { colorNumber, type ZoneSky } from '../zone/schema';
import { safeNormalize } from './safe';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Resolved sky settings (zone.json `sky` over these defaults). Angles in degrees, distances in meters. */
export interface SkySettings {
  zenith: number;
  horizon: number;
  ground: number;
  /** Extra glow in the `horizon` color right at the horizon. */
  horizonGlow: number;
  /** Height of the gradient (0..1 of straight up) where the sky reaches `zenith`. */
  zenithHeight: number;
  sunTop: number;
  sunBottom: number;
  /** Sun direction: compass yaw (0 = toward -Z, like entity yaw) and elevation above the horizon. */
  sunYaw: number;
  sunElevation: number;
  /** Angular radius; 0 = no sun. */
  sunSize: number;
  /** Brightness of the sun disc (> 1 blooms). */
  sunBrightness: number;
  /** Halo around the sun (also tints the fog in its direction). */
  sunGlow: number;
  /** Horizontal gaps cut into the lower half of the sun (0 = a plain disc). */
  sunStripes: number;
  voidGrid: number;
  fogNear: number;
  fogFar: number;
  /** Exponential fog e-folds over a third of fogNear..fogFar and reaches full at fogFar; max opacity (0..1). */
  fogStrength: number;
  lowColor: number;
  lowTop: number;
  lowBottom: number;
  lowStrength: number;
}

/** The look before zones had skies: near-black background, black fog from 60 to 220 m, no sun, no haze. */
export const DEFAULT_SKY: SkySettings = {
  zenith: 0x05060a,
  horizon: 0x05060a,
  ground: 0x05060a,
  horizonGlow: 0,
  zenithHeight: 0.5,
  sunTop: 0xffd36b,
  sunBottom: 0xff2d7a,
  sunYaw: 0,
  sunElevation: 10,
  sunSize: 0,
  sunBrightness: 1.5,
  sunGlow: 0,
  sunStripes: 0,
  voidGrid: 0,
  fogNear: 60,
  fogFar: 220,
  fogStrength: 1,
  lowColor: 0xff2d7a,
  lowTop: -10,
  lowBottom: -60,
  lowStrength: 0,
};

export function resolveSky(sky: ZoneSky | undefined): SkySettings {
  const out = { ...DEFAULT_SKY };
  if (!sky) return out;
  for (const [k, v] of Object.entries(sky)) {
    if (v === undefined) continue;
    (out as unknown as Record<string, number>)[k] = typeof v === 'string' ? colorNumber(v) : v;
  }
  return out;
}

const COLOR_KEYS = ['zenith', 'horizon', 'ground', 'sunTop', 'sunBottom', 'lowColor'] as const;
/** Sky settings that are colors (the rest are numbers). */
export const SKY_COLOR_KEYS: readonly string[] = COLOR_KEYS;
type ColorKey = (typeof COLOR_KEYS)[number];
type NumberKey = Exclude<keyof SkySettings, ColorKey>;
const NUMBER_KEYS = (Object.keys(DEFAULT_SKY) as (keyof SkySettings)[]).filter((k): k is NumberKey => !(COLOR_KEYS as readonly string[]).includes(k));

const u = {
  colors: Object.fromEntries(COLOR_KEYS.map((k) => [k, uniform(new THREE.Color(DEFAULT_SKY[k]))])) as Record<ColorKey, N>,
  numbers: Object.fromEntries(NUMBER_KEYS.map((k) => [k, uniform(DEFAULT_SKY[k])])) as Record<NumberKey, N>,
  sunDir: uniform(new THREE.Vector3(0, 0, -1)),
  /** Multiplies the fog distances (the editor looks further). */
  viewScale: uniform(1),
};

/** Sky gradient + horizon glow + sun halo for a view direction (no disc). */
const skyBase = (dir: N): N => {
  const c = u.colors;
  const n = u.numbers;
  const y: N = dir.y;
  const up: N = mix(c.horizon, c.zenith, smoothstep(0, max(n.zenithHeight, 0.001), y));
  const down: N = mix(c.horizon, c.ground, smoothstep(0, -0.25, y));
  let col: N = mix(down, up, step(0, y));
  col = col.add(c.horizon.mul(exp(abs(y).mul(-14))).mul(n.horizonGlow));
  const r: N = max(n.sunSize.mul(Math.PI / 180), 0.0001);
  // Small-angle distance to the sun without an inverse cosine: 2*sin(angle/2) from the dot
  // product (accurate over the halo's few-degree falloff and stays defined everywhere).
  const ang: N = max(float(1).sub(clamp(dot(dir, u.sunDir), -1, 1)), 0).mul(2).sqrt();
  const halo: N = exp(max(ang.sub(r), 0).mul(-5)).mul(n.sunGlow).mul(step(0.0001, n.sunSize));
  return col.add(mix(c.sunBottom, c.sunTop, 0.35).mul(halo));
};

/** Full sky: base plus the sun disc (vertical gradient, stripes in its lower half). */
const skyColor = (dir: N): N => {
  const c = u.colors;
  const n = u.numbers;
  const r: N = max(n.sunSize.mul(Math.PI / 180), 0.0001);
  const sunDot: N = clamp(dot(dir, u.sunDir), -1, 1);
  // Disc edge in dot-product space (cos r): no acos, and the soft edge is smoothstep in cos.
  const disc: N = smoothstep(cos(r), cos(r.mul(0.985)), sunDot).mul(step(0.0001, n.sunSize));
  // -1 at the bottom of the disc, 1 at the top (small-angle approximation)
  const v: N = clamp(dir.y.sub(u.sunDir.y).div(r), -1, 1);
  const sun: N = mix(c.sunBottom, c.sunTop, v.mul(0.5).add(0.5)).mul(n.sunBrightness);
  // Stripes: gaps that thicken toward the bottom, only below the middle
  const bands: N = fract(v.mul(n.sunStripes).mul(0.5));
  const gap: N = step(bands, v.negate().mul(0.45)).mul(step(v, 0)).mul(step(0.5, n.sunStripes));
  // Center the 1,950 m gap on the hub's vertical midpoint (y=75).
  const height: N = mix(cameraPosition.y.add(900), float(1050).sub(cameraPosition.y), step(0, dir.y));
  const t: N = height.div(max(abs(dir.y), 0.0001));
  const plane: N = cameraPosition.xz.add(dir.xz.mul(t));
  const cells: N = plane.div(900);
  // Evaluate the Gaussian blur directly on the projected lines in pixel space.
  // A wider, dimmer Gaussian keeps the halo independent of scene bloom.
  const width: N = fwidth(cells);
  const pixels: N = abs(fract(cells.add(0.5)).sub(0.5)).div(max(width, 0.00001));
  const nearest: N = min(pixels.x, pixels.y);
  const gaussian = (sigma: number) => exp(nearest.mul(nearest).mul(-0.5 / (sigma * sigma)));
  const lines: N = gaussian(1.1).mul(0.72).add(gaussian(3.8).mul(0.15));
  // Interpolate the fade in projected distance (1/t) to split the visual gap.
  const fade: N = smoothstep(1 / 7520, 1 / 2085, float(1).div(max(t, 1)));
  return mix(skyBase(dir), sun, disc.mul(float(1).sub(gap)))
    .add(vec3(0.002, 0.077, 0.088).mul(lines).mul(fade).mul(n.voidGrid));
};

let installed = false;

/**
 * 3D skybox: render/backdrop.ts draws the backdrop scene into this each frame (before each view that has one) and
 * switches it on; the sky background then shows it instead of the gradient.
 */
export const backdropTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType });
backdropTarget.depthTexture = new THREE.DepthTexture(1, 1);
backdropTarget.depthTexture.type = THREE.FloatType; // (see PortalRenderer: 24-bit depth isn't enough at these ranges)
const backdropOn = uniform(0);
/** Bound instead of the backdrop while it's off: a pass can't sample the target it's drawing into. */
const noBackdrop = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
noBackdrop.needsUpdate = true;
const backdropTex: N = texture(noBackdrop, screenUV);
export function setBackdropOn(on: boolean) {
  backdropOn.value = on ? 1 : 0;
  backdropTex.value = on ? backdropTarget.texture : noBackdrop;
}

let haze: THREE.MeshBasicNodeMaterial | null = null;
/**
 * Unlit surface in the current low-haze color (the sky's `lowColor` uniform: follows sky blends and portal views):
 * closes a hazed space (a ravine under a terrain lake) so it matches the fully hazed walls at any height. Shared.
 */
export function hazeSurface() {
  if (!haze) {
    haze = new THREE.MeshBasicNodeMaterial();
    haze.colorNode = u.colors.lowColor;
    haze.userData.shared = true;
  }
  return haze;
}

/**
 * Exponential distance fog factor: 0 at fogNear, saturating exponentially toward 1 at fogFar
 * (e-folding over a third of the range, normalized so it reaches full at fogFar).
 * `fogStrength` scales the maximum opacity. Shared by the scene fog node and self-fogging materials.
 */
const FOG_STEEPNESS = 3;
const FOG_NORM = 1 / (1 - Math.exp(-FOG_STEEPNESS));
/** Distance fog factor (0..1) at a view-space depth (positive meters along the camera's forward axis). */
export const fogFactorAtDepth = (depth: N): N => {
  const n = u.numbers;
  const near: N = n.fogNear.mul(u.viewScale);
  const far: N = n.fogFar.mul(u.viewScale);
  const t: N = clamp(depth.sub(near).div(max(far.sub(near), 0.001)), 0, 1);
  return float(1).sub(exp(t.mul(-FOG_STEEPNESS))).mul(FOG_NORM).mul(n.fogStrength);
};
const distanceFogFactor = (): N => fogFactorAtDepth(positionView.z.negate());

/**
 * How much fog (distance fog and low haze combined, 0..1) covers the current fragment: for materials that do
 * their own fogging (fog: false), e.g. glass, whose see-through part is already fogged in the scene behind it.
 */
export const fogAmount: N = Fn(() => {
  const n = u.numbers;
  const fd: N = distanceFogFactor();
  const fh: N = smoothstep(n.lowTop, n.lowBottom, positionWorld.y).mul(n.lowStrength);
  return float(1).sub(float(1).sub(fd).mul(float(1).sub(fh)));
})();


/** Put the sky and fog on the scene (once, before shader warm-up). */
export function installAtmosphere(scene: THREE.Scene) {
  installed = true;
  scene.background = null;
  scene.fog = null;
  scene.backgroundNode = mix(skyColor(safeNormalize(normalWorldGeometry)), backdropTex.rgb, backdropOn);
  const fogNode = Fn(() => {
    const n = u.numbers;
    const dir: N = safeNormalize(positionWorld.sub(cameraPosition));
    const fd: N = distanceFogFactor();
    const fh: N = smoothstep(n.lowTop, n.lowBottom, positionWorld.y).mul(n.lowStrength);
    const hazed: N = mix(output.rgb, u.colors.lowColor, fh);
    return (vec4 as N)(mix(hazed, skyBase(dir), fd), output.a);
  })();
  scene.fogNode = fogNode;
}

let target: SkySettings = { ...DEFAULT_SKY };
const current: SkySettings = { ...DEFAULT_SKY };
const ca = new THREE.Color();
const cb = new THREE.Color();

/** Change sky (blends over `seconds`, 0 = at once). */
export function setSky(sky: SkySettings, seconds = 1.5) {
  target = { ...sky };
  blendLeft = seconds;
  if (seconds <= 0) {
    Object.assign(current, target);
    push();
  }
}
let blendLeft = 0;

/** Advance the blend; call once per frame. */
export function updateSky(dt: number) {
  if (!installed || blendLeft <= 0) return;
  const k = Math.min(1, dt / blendLeft);
  blendLeft -= dt;
  for (const key of COLOR_KEYS) {
    ca.setHex(current[key]).lerp(cb.setHex(target[key]), k);
    current[key] = ca.getHex();
  }
  for (const key of NUMBER_KEYS) current[key] += (target[key] - current[key]) * k;
  if (blendLeft <= 0) Object.assign(current, target);
  push();
}

function push() {
  for (const k of COLOR_KEYS) u.colors[k].value.setHex(current[k]);
  for (const k of NUMBER_KEYS) u.numbers[k].value = current[k];
  const yaw = THREE.MathUtils.degToRad(current.sunYaw);
  const el = THREE.MathUtils.degToRad(current.sunElevation);
  u.sunDir.value.set(-Math.sin(yaw) * Math.cos(el), Math.sin(el), -Math.cos(yaw) * Math.cos(el));
}

/** Render something under another sky (portal views): its values without blending, then back. */
export function withSky(sky: SkySettings, fn: () => void) {
  const saved = { ...current };
  Object.assign(current, sky);
  push();
  try {
    fn();
  } finally {
    Object.assign(current, saved);
    push();
  }
}

/** Fog distance multiplier (the editor sees further). */
export function setSkyViewScale(s: number) {
  u.viewScale.value = s;
}

/**
 * Camera far plane for a sky (m). Opaque fog hides everything past fogFar, so the far plane sits just beyond it. Fog
 * that stays see-through (fogStrength < 1) never hides the distance: then nothing in the world is cut off. Portal views
 * use the same distance; their tilted near plane moves the far plane, so a cut there wouldn't match the direct view.
 */
export function viewFar(sky: Pick<SkySettings, 'fogFar' | 'fogStrength'>) {
  return sky.fogStrength >= 0.999 ? Math.max(500, sky.fogFar * 1.1) : Math.max(VIEW_FAR_OPEN, sky.fogFar * 4);
}
/** Far plane while the fog is see-through: farther than anything in a zone group (reversed float depth keeps precision). */
const VIEW_FAR_OPEN = 6000;

/** Current (blended) settings, e.g. for the camera's far plane. */
export function currentSky(): Readonly<SkySettings> {
  return current;
}
