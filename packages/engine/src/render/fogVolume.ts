// Volumetric fog (`fogVolume` entity): a glowing cloud filling an SDF shape (rounded box, ellipsoid or upright
// cylinder) inside the entity's box. Emissive only: it adds its own light and hides what's behind it, like the
// distance fog's edge, but up close.
//
// How: the box is drawn by its back faces (so it works with the camera inside it), with no depth test. Each pixel
// marches the camera ray through the box in the object's frame from where it enters (or the camera) to where it
// leaves, cut short at the scene depth behind (the shared viewport depth texture; reversed depth handled by
// perspectiveDepthToViewZ), so geometry in or in front of the fog hides it correctly. Each step: the shape's SDF,
// pushed in and out by noise (billows), gives the density; emission and absorption add up front to back.
//
// Noise: one baked 3D texture (64³, R8, 256 KB) of periodic fbm (one texture period = 2 × `noiseScale`), sampled twice
// per step with independent drift, a non-repeating sinusoidal domain warp and a rotated, incommensurately scaled
// second tap (the slow churn); built once on the CPU, never per frame. The warp and rotated tap keep the tiling from
// lining up into a visible repeating pattern.
//
// One shared material per occludeOnly variant (at most two pipelines): every per-entity value is a uniform read from
// `userData.fogVolume` and the color × glow from `userData.tint` (setFogVolume). Steps are a live uniform
// (fogVolumeLook.steps); a per-pixel screen-space offset of the start (interleaved gradient noise) turns step
// banding into fine grain.

import * as THREE from 'three/webgpu';
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  cameraFar,
  cameraNear,
  cameraPosition,
  clamp,
  exp,
  float,
  int,
  interleavedGradientNoise,
  length,
  max,
  min,
  mix,
  modelWorldMatrixInverse,
  perspectiveDepthToViewZ,
  positionLocal,
  positionView,
  screenCoordinate,
  screenUV,
  select,
  sin,
  smoothstep,
  step,
  texture3D,
  uniform,
  vec2,
  vec3,
  vec4,
  viewportDepthTexture,
} from 'three/tsl';
import { fogFactorAtDepth } from './atmosphere';
import { loopTime } from './clock';
import { objectTint } from './materials';
import { safeNormalize } from './safe';
import { colorNumber, type Entity } from '../zone/schema';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export type FogShape = 'box' | 'ellipsoid' | 'cylinder';
const SHAPE_INDEX: Record<FogShape, number> = { box: 0, ellipsoid: 1, cylinder: 2 };

/** Per-entity values (userData.fogVolume), read by the shared material's uniforms each draw. */
export interface FogVolumeParams {
  halfSize: THREE.Vector3;
  shape: number;
  rounding: number;
  softness: number;
  density: number;
  noise: number;
  noiseScale: number;
  drift: number;
  gradient: number;
  occludeOnly: number;
  /** Optional per-mesh march step override (backdrop skybox volumes use fewer steps). */
  steps?: number;
}

/** Global look (live: edit the uniforms' `.value`). */
export const fogVolumeLook = {
  /** March steps per pixel (cost scales with it; the jitter hides banding). */
  steps: uniform(24) as N,
  /** How much brighter the denser parts glow (0 = flat color). */
  contrast: uniform(0.9),
};

const NOISE_SIZE = 64;
/** Orthonormal rotation for the second noise tap (rows), so its texture lattice never lines up with the first. */
const NOISE_ROT = [0.8044, 0.0435, 0.5925, 0.2599, 0.871, -0.4169, -0.5342, 0.4893, 0.6893] as const;
const rotateNoise = (v: N): N => vec3(
  v.x.mul(NOISE_ROT[0]).add(v.y.mul(NOISE_ROT[1])).add(v.z.mul(NOISE_ROT[2])),
  v.x.mul(NOISE_ROT[3]).add(v.y.mul(NOISE_ROT[4])).add(v.z.mul(NOISE_ROT[5])),
  v.x.mul(NOISE_ROT[6]).add(v.y.mul(NOISE_ROT[7])).add(v.z.mul(NOISE_ROT[8])),
);
let noiseTex: THREE.Data3DTexture | null = null;

/** Periodic 3D value noise fbm baked into a tiling 64³ texture (once). */
function fogNoiseTexture() {
  if (noiseTex) return noiseTex;
  const n = NOISE_SIZE;
  // Seeded lattice hash so the bake is the same every load
  const hash = (x: number, y: number, z: number, p: number, seed: number) => {
    x = ((x % p) + p) % p;
    y = ((y % p) + p) % p;
    z = ((z % p) + p) % p;
    let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 144269504) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  // Value noise with lattice period p cells over the whole texture (so every octave tiles)
  const octave = (x: number, y: number, z: number, p: number, seed: number) => {
    const fx = (x / n) * p,
      fy = (y / n) * p,
      fz = (z / n) * p;
    const ix = Math.floor(fx),
      iy = Math.floor(fy),
      iz = Math.floor(fz);
    const tx = fade(fx - ix),
      ty = fade(fy - iy),
      tz = fade(fz - iz);
    const c = (dx: number, dy: number, dz: number) => hash(ix + dx, iy + dy, iz + dz, p, seed);
    return lerp(
      lerp(lerp(c(0, 0, 0), c(1, 0, 0), tx), lerp(c(0, 1, 0), c(1, 1, 0), tx), ty),
      lerp(lerp(c(0, 0, 1), c(1, 0, 1), tx), lerp(c(0, 1, 1), c(1, 1, 1), tx), ty),
      tz,
    );
  };
  const data = new Uint8Array(n * n * n);
  const raw = new Float32Array(n * n * n);
  // The shader samples this at half rate (period 2 × noiseScale), so 8 base cells per tile keep the old lump size.
  const baseCells = n / 8;
  let lo = Infinity,
    hi = -Infinity;
  for (let z = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        // Billowy: 1 - |2v - 1| on the base octave rounds the lumps, finer octaves add wisps
        const base = 1 - Math.abs(octave(x, y, z, baseCells, 1) * 2 - 1);
        const v =
          base * 0.55 +
          octave(x, y, z, baseCells * 2, 2) * 0.27 +
          octave(x, y, z, baseCells * 4, 3) * 0.13 +
          octave(x, y, z, baseCells * 8, 4) * 0.05;
        const i = x + y * n + z * n * n;
        raw[i] = v;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
  for (let i = 0; i < raw.length; i++) data[i] = Math.round(((raw[i] - lo) / (hi - lo)) * 255);
  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RedFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  noiseTex = tex;
  return tex;
}

const WHITE = new THREE.Color(1, 1, 1);
const DEFAULTS: FogVolumeParams = { halfSize: new THREE.Vector3(5, 2, 5), shape: 0, rounding: 1, softness: 2, density: 0.25, noise: 1.5, noiseScale: 8, drift: 0.4, gradient: 6, occludeOnly: 0 };

function param<K extends keyof FogVolumeParams>(key: K): N {
  const init = DEFAULTS[key];
  const u: N = uniform(init as N);
  return u.onObjectUpdate(({ object }: { object?: THREE.Object3D }) => ((object?.userData.fogVolume as FogVolumeParams | undefined) ?? DEFAULTS)[key]);
}

const flowClock = loopTime(3600);

const sharedMats = new Map<boolean, THREE.MeshBasicNodeMaterial>();

/**
 * Fog volume material (one per occludeOnly mode: the mode also controls when its viewport depth copy is taken, so
 * normal and occlude-only volumes need separate materials). Per mesh: setFogVolume(mesh, def). Geometry: a box of
 * the entity's size.
 */
export function sharedFogVolumeMaterial(occludeOnly = false) {
  const cached = sharedMats.get(occludeOnly);
  if (cached) return cached;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.side = THREE.BackSide;
  m.depthTest = false; // occlusion comes from the scene depth inside the march
  m.depthWrite = false;
  m.fog = false; // fogs itself (below)

  const half: N = param('halfSize');
  const shape: N = param('shape');
  const rounding: N = param('rounding');
  const softness: N = param('softness');
  const density: N = param('density');
  const erode: N = param('noise');
  const noiseScale: N = param('noiseScale');
  const drift: N = param('drift');
  const tint: N = objectTint();
  const deepTint: N = (uniform(new THREE.Color(1, 1, 1)) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.fogDeep as THREE.Color | undefined) ?? WHITE);
  const gradient: N = param('gradient');
  const occlude: N = param('occludeOnly');
  const noise = fogNoiseTexture();

  /** Signed distance (m, < 0 inside) to the shape, local frame. */
  const sdf = (p: N): N => {
    const r: N = min(rounding, min(half.x, min(half.y, half.z)));
    const safeHalf: N = max(half, vec3(0.001));
    // Rounded box
    const q: N = abs(p).sub(half.sub(r));
    const dBox: N = length(max(q, vec3(0))).add(min(max(q.x, max(q.y, q.z)), 0)).sub(r);
    // Ellipsoid (approximate distance)
    const k0: N = length(p.div(safeHalf));
    const k1: N = max(length(p.div(safeHalf.mul(safeHalf))), 1e-4);
    const dEll: N = k0.mul(k0.sub(1)).div(k1);
    // Upright rounded cylinder (radius = the smaller horizontal half extent)
    const rad: N = min(half.x, half.z);
    const rc: N = min(r, min(rad, half.y));
    const d2: N = vec2(length(vec2(p.x, p.z)).sub(rad.sub(rc)), abs(p.y).sub(half.y.sub(rc)));
    const dCyl: N = min(max(d2.x, d2.y), 0).add(length(max(d2, vec2(0)))).sub(rc);
    return select(shape.lessThan(0.5), dBox, select(shape.lessThan(1.5), dEll, dCyl));
  };

  const march = Fn(() => {
    const camL: N = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const dir: N = safeNormalize(positionLocal.sub(camL));
    // Ray vs the box (slab test), in meters along the ray (the object isn't scaled).
    // Guard near-zero direction components: 1/0 * 0 in the slab bounds would be NaN.
    const tiny: N = float(1).sub(step(float(1e-6), abs(dir)));
    const inv: N = vec3(1).div(dir.add(tiny.mul(1e-6)));
    const ta: N = half.negate().sub(camL).mul(inv);
    const tb: N = half.sub(camL).mul(inv);
    const tmin: N = min(ta, tb);
    const tmax: N = max(ta, tb);
    const tEnter: N = max(max(tmin.x, max(tmin.y, tmin.z)), 0);
    const tExit: N = min(tmax.x, min(tmax.y, tmax.z));
    // Scene depth behind this pixel, as distance along the ray
    const sceneZ: N = perspectiveDepthToViewZ(viewportDepthTexture(screenUV).x, cameraNear, cameraFar);
    const viewDir: N = safeNormalize(positionView);
    const tScene: N = sceneZ.div(min(viewDir.z, -1e-4));
    const t1: N = min(tExit, tScene);
    const span: N = max(t1.sub(tEnter), 0);

    const stepCount: N = (uniform(fogVolumeLook.steps.value) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => {
      const fv = object?.userData.fogVolume as FogVolumeParams | undefined;
      return fv?.steps ?? fogVolumeLook.steps.value;
    });
    const steps: N = max(stepCount, 1);
    const dt: N = span.div(float(steps));
    const t: N = tEnter.add(dt.mul(interleavedGradientNoise(screenCoordinate.xy))).toVar();
    const trans: N = float(1).toVar();
    const light: N = vec3(0).toVar();
    // Opacity-weighted depth of the fog seen along the ray, for distance fog even on huge/infinite layers whose box
    // back faces sit far beyond fogFar.
    const absorb: N = float(0).toVar();
    const absorbT: N = float(0).toVar();
    // Wrapped slow clock: noise is tiling, and wrapping keeps the float uniform small.
    const flow: N = flowClock.mul(drift);
    const invScale: N = float(1).div(max(noiseScale, 0.0001));

    // occludeOnly: never paint over empty sky/background (the cleared far depth); only veil geometry in the scene.
    // Decided before the march: those pixels would all be thrown away.
    const geometryMask: N = step(cameraFar.mul(-0.999), sceneZ);
    // Likewise a ray that enters past the distance fog's far end: all it could gather is faded out below
    const inReach: N = fogFactorAtDepth(tEnter.mul(viewDir.z.negate())).lessThan(0.9999);
    If(span.greaterThan(0).and(inReach).and(occlude.lessThan(0.5).or(geometryMask.greaterThan(0.5))), () => {
      (Loop as N)({ start: int(0), end: int(steps), type: 'int', condition: '<' }, () => {
        const p: N = camL.add(dir.mul(t));
        // The noise moves the surface by at most `noise` m: farther outside than that there's no fog, so no taps
        const solid: N = sdf(p).toVar();
        If(solid.lessThan(erode), () => {
          // Two drifting, warped, relatively rotated taps of the baked noise: the sinusoidal domain warp (periods
          // incommensurate with the tile) and rotated/irrational-scale second tap keep the tiling from repeating.
          const q: N = p.mul(invScale).mul(0.5); // texture period = 2 * noiseScale
          const warp: N = vec3(
            sin(q.y.mul(4.3).add(q.z.mul(1.7))),
            sin(q.z.mul(5.1).add(q.x.mul(1.9))),
            sin(q.x.mul(3.7).add(q.y.mul(2.3))),
          ).mul(0.22);
          const wq: N = q.add(warp);
          const n1: N = texture3D(noise, wq.add(vec3(flow.mul(0.055), flow.mul(0.025), flow.mul(0.035)))).x;
          const c2: N = rotateNoise(wq.mul(1.87)).add(vec3(0.37, 0.61, 0.23)).sub(vec3(flow.mul(0.016), flow.mul(-0.024), flow.mul(0.035)));
          const n2: N = texture3D(noise, c2).x;
          const nv: N = n1.mul(0.6).add(n2.mul(0.4));
          const d: N = solid.sub(nv.sub(0.5).mul(2).mul(erode));
          const cover: N = smoothstep(0, softness, d.negate());
          const rho: N = cover.mul(density).mul(nv.mul(0.8).add(0.6));
          const a: N = float(1).sub(exp(rho.mul(dt).negate()));
          // Surface color blends to the deep color by how far inside the (billowing) surface this sample is
          const emit: N = mix(tint, deepTint, smoothstep(0, gradient, d.negate())).mul(float(1).add(nv.sub(0.5).mul(2).mul(fogVolumeLook.contrast)).max(0.1));
          const w: N = a.mul(trans);
          absorb.addAssign(w);
          absorbT.addAssign(w.mul(t));
          light.addAssign(emit.mul(w));
          trans.mulAssign(float(1).sub(a));
        });
        t.addAssign(dt);
        If(trans.lessThan(0.01), () => {
          Break();
        });
      });
    });
    // Fades out with the zone's own distance fog where the fog actually sits along the ray
    const effDepth: N = absorbT.div(max(absorb, 1e-5)).mul(max(viewDir.z.negate(), 1e-4));
    const keep: N = float(1).sub(fogFactorAtDepth(effDepth));
    const densityAlpha: N = float(1).sub(trans).mul(keep);
    const alpha: N = densityAlpha.mul(mix(float(1), geometryMask, occlude));
    return vec4(light.mul(keep).div(max(densityAlpha, 1e-4)), clamp(alpha, 0, 1));
  });

  const out: N = march();
  m.colorNode = out.xyz;
  m.opacityNode = out.w;
  m.userData.shared = true;
  sharedMats.set(occludeOnly, m);
  return m;
}

/** Point a fog volume mesh at its entity's values (shape, density, noise...) and color × glow. */
export function setFogVolume(mesh: THREE.Object3D, def: Extract<Entity, { type: 'fogVolume' }>) {
  mesh.userData.fogVolume = {
    halfSize: new THREE.Vector3(def.size[0] / 2, def.size[1] / 2, def.size[2] / 2),
    shape: SHAPE_INDEX[def.shape],
    rounding: def.rounding,
    softness: def.softness,
    density: def.density,
    noise: def.noise,
    noiseScale: def.noiseScale,
    drift: def.drift,
    gradient: def.gradient,
    occludeOnly: def.occludeOnly ? 1 : 0,
  } satisfies FogVolumeParams;
  mesh.userData.tint = new THREE.Color(colorNumber(def.color)).multiplyScalar(def.glow);
  mesh.userData.fogDeep = new THREE.Color(colorNumber(def.deepColor ?? def.color)).multiplyScalar(def.glow);
  return mesh;
}
