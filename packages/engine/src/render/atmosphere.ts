// Sky and fog. One TSL sky (gradient, horizon glow, sun disc with optional synthwave stripes) as the scene
// background, and one fog node on every material:
//   distance fog: fades to the sky's own color in that view direction (without the sun disc), so far terrain
//     dissolves into the horizon and glows near the sun
//   low haze: below `lowTop`, surfaces fade toward `lowColor` (glowing chasm depths), strongest at `lowBottom`
// Everything is uniforms: zones switch skies (zone.json `sky`) by blending values, never by recompiling shaders.

import * as THREE from 'three/webgpu';
import { Fn, abs, acos, screenUV, texture, cameraPosition, clamp, dot, exp, float, fract, max, mix, normalWorldGeometry, output, positionWorld, smoothstep, step, uniform, vec3, vec4 } from 'three/tsl';
import { rangeFogFactor } from 'three/tsl';
import { colorNumber, type ZoneSky } from '../zone/schema';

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
  fogNear: number;
  fogFar: number;
  /** How opaque the fog gets at `fogFar` (0..1). */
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
  const ang: N = acos(clamp(dot(dir, u.sunDir), -1, 1));
  const halo: N = exp(max(ang.sub(n.sunSize.mul(Math.PI / 180)), 0).mul(-5)).mul(n.sunGlow).mul(step(0.0001, n.sunSize));
  return col.add(mix(c.sunBottom, c.sunTop, 0.35).mul(halo));
};

/** Full sky: base plus the sun disc (vertical gradient, stripes in its lower half). */
const skyColor = (dir: N): N => {
  const c = u.colors;
  const n = u.numbers;
  const r: N = max(n.sunSize.mul(Math.PI / 180), 0.0001);
  const ang: N = acos(clamp(dot(dir, u.sunDir), -1, 1));
  const disc: N = smoothstep(r, r.mul(0.985), ang).mul(step(0.0001, n.sunSize));
  // -1 at the bottom of the disc, 1 at the top (small-angle approximation)
  const v: N = clamp(dir.y.sub(u.sunDir.y).div(r), -1, 1);
  const sun: N = mix(c.sunBottom, c.sunTop, v.mul(0.5).add(0.5)).mul(n.sunBrightness);
  // Stripes: gaps that thicken toward the bottom, only below the middle
  const bands: N = fract(v.mul(n.sunStripes).mul(0.5));
  const gap: N = step(bands, v.negate().mul(0.45)).mul(step(v, 0)).mul(step(0.5, n.sunStripes));
  return mix(skyBase(dir), sun, disc.mul(float(1).sub(gap)));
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
 * How much fog (distance fog and low haze combined, 0..1) covers the current fragment: for materials that do
 * their own fogging (fog: false), e.g. glass, whose see-through part is already fogged in the scene behind it.
 */
export const fogAmount: N = Fn(() => {
  const n = u.numbers;
  const fd: N = (rangeFogFactor as N)(n.fogNear.mul(u.viewScale), n.fogFar.mul(u.viewScale)).mul(n.fogStrength);
  const fh: N = smoothstep(n.lowTop, n.lowBottom, positionWorld.y).mul(n.lowStrength);
  return float(1).sub(float(1).sub(fd).mul(float(1).sub(fh)));
})();


/**
 * Far sun: a `sun` entity seen from farther than its `farDistance` is drawn in the sky instead (render/farSun.ts aims
 * it per view), as the same disc placed `farDistance` away in its direction: it keeps that apparent size however far
 * off it is, and matches the real disc exactly where the two hand over. Drawn behind everything, like a sky sun.
 */
const far = {
  on: uniform(0),
  /** Disc center relative to the camera, and its plane's axes (world). */
  center: uniform(new THREE.Vector3(0, 0, -1)),
  axisX: uniform(new THREE.Vector3(1, 0, 0)),
  axisY: uniform(new THREE.Vector3(0, 1, 0)),
  normal: uniform(new THREE.Vector3(0, 0, 1)),
  radius: uniform(1),
  top: uniform(new THREE.Color()),
  bottom: uniform(new THREE.Color()),
  glow: uniform(1),
  stripes: uniform(0),
};
/** Where the sun's stripes start (fraction of the disc height from the bottom; as in sun.ts). */
const FAR_STRIPE_TOP = 0.5;

export interface FarSun {
  center: THREE.Vector3;
  axisX: THREE.Vector3;
  axisY: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  top: number;
  bottom: number;
  glow: number;
  stripes: number;
}

/** Show a far sun in the sky (null = none). Its values are relative to the camera of the next render. */
export function setFarSun(s: FarSun | null) {
  far.on.value = s ? 1 : 0;
  if (!s) return;
  far.center.value.copy(s.center);
  far.axisX.value.copy(s.axisX);
  far.axisY.value.copy(s.axisY);
  far.normal.value.copy(s.normal);
  far.radius.value = s.radius;
  far.top.value.setHex(s.top);
  far.bottom.value.setHex(s.bottom);
  far.glow.value = s.glow;
  far.stripes.value = s.stripes;
}

/** The far sun over a background color for a view direction (the sun mesh's look: sun.ts). */
const withFarSun = (dir: N, col: N): N => {
  const denom: N = dot(dir, far.normal);
  const t: N = dot(far.center, far.normal).div(denom);
  const hit: N = dir.mul(t).sub(far.center);
  const lx: N = dot(hit, far.axisX);
  const ly: N = dot(hit, far.axisY);
  const inDisc: N = step(lx.mul(lx).add(ly.mul(ly)), far.radius.mul(far.radius)).mul(step(0, t)).mul(step(1e-5, abs(denom)));
  const y: N = clamp(ly.div(far.radius.mul(2)).add(0.5), 0, 1);
  const s: N = float(FAR_STRIPE_TOP).sub(y).div(FAR_STRIPE_TOP).clamp(0, 1);
  const gap: N = step(float(1).sub(s.mul(0.6)), fract(s.mul(far.stripes))).mul(step(0.001, s)).mul(step(0.5, far.stripes));
  const sun: N = mix(far.bottom, far.top, y).mul(far.glow);
  return mix(col, sun, inDisc.mul(float(1).sub(gap)).mul(far.on));
};

/** Put the sky and fog on the scene (once, before shader warm-up). */
export function installAtmosphere(scene: THREE.Scene) {
  installed = true;
  scene.background = null;
  scene.fog = null;
  const dir: N = normalWorldGeometry.normalize();
  scene.backgroundNode = withFarSun(dir, mix(skyColor(dir), backdropTex.rgb, backdropOn));
  const fogNode = Fn(() => {
    const n = u.numbers;
    const dir: N = positionWorld.sub(cameraPosition).normalize();
    const fd: N = (rangeFogFactor as N)(n.fogNear.mul(u.viewScale), n.fogFar.mul(u.viewScale)).mul(n.fogStrength);
    const fh: N = smoothstep(n.lowTop, n.lowBottom, positionWorld.y).mul(n.lowStrength);
    const hazed: N = mix(output.rgb, u.colors.lowColor, fh);
    // (a far sun shows through it: distant fogged terrain in front of it would hide it otherwise)
    return (vec4 as N)(mix(hazed, withFarSun(dir, skyBase(dir)), fd), output.a);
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
