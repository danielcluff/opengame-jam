// Glass (surf ramps): a see-through track surface like a glass race track. The world behind shows through,
// slightly distorted, with a faint tint in the ramp's color, a pattern on the glass (the `texture`) and a fresnel
// sheen. The edges are separate glowing rails (sharedGlowSurface).
//
// Distortion: by default the glass is one sheet: the view behind shifts with the face's tilt plus a smooth,
// low-frequency warp (baked tiling noise texture over the surface: one fetch instead of two 3D Perlin calls, which
// were the main cost of the shader), fixed to the glass so it wobbles as you move past, the same everywhere on the
// sheet (a ramp's `drift` > 0 also scrolls it). The pattern is painted on and doesn't bend the view. `hexLens` instead makes every hex tile its own lens.
//
// How: the material is transparent, so it draws after every opaque thing; its first draw in a render copies the
// color buffer drawn so far (three's viewportTexture: one copy per render target per render; every variant samples
// the same base node, so they all share that one copy), and each glass pixel samples that copy at an offset. No
// extra scene render. Works the same in portal views (their own target, their own copy) and with post off.
// Limits of a single copy: glass seen through glass shows only what's behind both (its rails stay visible), and
// other transparent effects drawn later aren't refracted. The offset sample is depth-checked: if it lands on an
// opaque object in front of the glass (the player, held weapon, close geometry), the unshifted view at this pixel
// is used instead, so foreground objects never ripple onto neighboring glass pixels. Rail beams draw after glass.
//
// Fog: the copy behind the glass is already fogged, so the material fogs itself (fog: false): its own tint and
// pattern fade out with the fog amount at the glass, the see-through part is left alone.

import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  cameraFar,
  cameraNear,
  clamp,
  dot,
  float,
  fract,
  fwidth,
  length,
  max,
  mix,
  mod,
  normalView,
  perspectiveDepthToViewZ,
  positionView,
  screenUV,
  select,
  sin,
  smoothstep,
  texture as textureSample,
  uniform,
  vec2,
  vec3,
  viewportDepthTexture,
  viewportTexture,
} from 'three/tsl';
import { fogAmount } from './atmosphere';
import { loopTime } from './clock';
import { SKATE_PULSE, fresnel, neonLook, objectTint, skatePulseClock } from './materials';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export type GlassTexture = 'hex' | 'hexLens' | 'lines' | 'crisscross' | 'waves' | 'triangles' | 'dots' | 'clear';
export const GLASS_TEXTURES: readonly GlassTexture[] = ['hex', 'hexLens', 'lines', 'crisscross', 'waves', 'triangles', 'dots', 'clear'];

/** Glass look (live: edit the uniforms' `.value`). */
export const glassLook = {
  /** How far the scene behind is shifted (meters at the glass; shrinks with distance on screen). */
  refraction: uniform(0.35),
  /** Sheet glass: strength of the smooth warp (the rest of the shift comes from the face's tilt). */
  warp: uniform(0.8),
  /** Sheet glass: size of the warp's ripples (m). */
  warpSize: uniform(5),
  /** hexLens: how strongly each tile bends the view. */
  lens: uniform(0.7),
  /** Fraction of the light behind that gets through (the rest is the tinted body). */
  transmit: uniform(0.82),
  /** How strongly the light through it takes the ramp's color (0 = clear). */
  tint: uniform(0.3),
  /** Hex tile size (m, flat to flat). */
  cell: uniform(4),
  /** Stripe spacing for `lines` (m). */
  lineSpacing: uniform(3),
  /** Pattern brightness (hex seams, stripes). */
  seams: uniform(0.4),
  /** Fresnel sheen brightness (grazing angles). */
  sheen: uniform(0.45),
  /** Base glow of the body. */
  base: uniform(0.03),
};

const SQRT3 = Math.sqrt(3);

/**
 * Sheet-glass warp noise baked once into a tiling 2D texture (R: x offset, G: y offset, centered on 0.5).
 * One texture fetch replaces two MaterialX 3D Perlin calls per fragment, which were the main cost of the
 * glass shader on large ramps. Periodic lattice value noise, two octaves per channel like the old FBM.
 */
const WARP_TEX_SIZE = 128;
/** Tile spans this many `warpSize` units (default 5 m: a 20 m tile), large enough that repeats aren't obvious. */
const WARP_TILE = 4;
let warpTexture: THREE.DataTexture | null = null;

export function glassWarpTexture() {
  if (warpTexture) return warpTexture;
  const n = WARP_TEX_SIZE;
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const hash = (x: number, y: number, seed: number) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 144269504)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  /** Periodic value noise over cells x cells, sampled at u,v in [0,1). Returns -1..1. */
  const noise = (u: number, v: number, cells: number, seed: number) => {
    const fx = u * cells,
      fy = v * cells;
    const ix = Math.floor(fx),
      iy = Math.floor(fy);
    const tx = fade(fx - ix),
      ty = fade(fy - iy);
    const p = (k: number) => ((k % cells) + cells) % cells;
    const x0 = p(ix),
      x1 = p(ix + 1),
      y0 = p(iy),
      y1 = p(iy + 1);
    const a = hash(x0, y0, seed),
      b = hash(x1, y0, seed),
      c = hash(x0, y1, seed),
      d = hash(x1, y1, seed);
    const top = a + (b - a) * tx,
      bot = c + (d - c) * tx;
    return (top + (bot - top) * ty) * 2 - 1;
  };
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n,
        v = (y + 0.5) / n;
      // Same frequency relationship as the old two octaves (1 : 2.3) at an amplitude ratio of 0.4
      const wx = (noise(u, v, 4, 11) + noise(u, v, 9, 23) * 0.4) / 1.4;
      const wy = (noise(u, v, 4, 37) + noise(u, v, 9, 53) * 0.4) / 1.4;
      const i = (y * n + x) * 4;
      data[i] = Math.round((0.5 + 0.5 * wx) * 255);
      data[i + 1] = Math.round((0.5 + 0.5 * wy) * 255);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  warpTexture = tex;
  return tex;
}

/**
 * Hex tiling of 2D coordinates (in cells): offset from the nearest tile center (cells; corners at 0.577, flat
 * sides at 0.5) and the hex distance to that center (0 at the center, 0.5 on the seam).
 */
function hexCell(p: N): { gv: N; d: N } {
  const r: N = vec2(1, SQRT3);
  const h: N = r.mul(0.5);
  const a: N = mod(p, r).sub(h);
  const b: N = mod(p.sub(h), r).sub(h);
  const gv: N = select(dot(a, a).lessThan(dot(b, b)), a, b);
  const g: N = abs(gv);
  const d: N = max(dot(g, vec2(0.5, SQRT3 / 2)), g.x);
  return { gv, d };
}

/** Anti-aliased line ~1.5 px wide where `d` reaches `at`, fading where the pattern gets too fine to read. */
function aaLine(dist: N): N {
  const fw: N = max(fwidth(dist), 1e-4);
  const line: N = float(1).sub(smoothstep(fw.mul(0.5), fw.mul(2), dist));
  return line.mul(float(1).sub(smoothstep(0.08, 0.25, fw)));
}

/** Distance to the nearest of a family of parallel lines, `x` in spacings. */
function lineDist(x: N): N {
  return abs(fract(x.add(0.5)).sub(0.5));
}

/** Painted-on patterns of the sheet-glass textures (0..1), over uv in meters (along the ramp, around the profile). */
function sheetPattern(texture: GlassTexture, uv: N): N {
  const s: N = max(glassLook.lineSpacing, 0.001);
  const cellSize: N = max(glassLook.cell, 0.001);
  switch (texture) {
    case 'hex': {
      const { d } = hexCell(uv.div(cellSize));
      return aaLine(float(0.5).sub(d)).add(smoothstep(0.36, 0.5, d).mul(0.12));
    }
    case 'lines':
      // Stripes along the ramp (constant distance around the profile): reads speed, like lane markings
      return aaLine(lineDist(uv.y.div(s)));
    case 'crisscross': {
      // Two families of diagonals: a diamond lattice
      const k: N = s.mul(2);
      return max(aaLine(lineDist(uv.x.add(uv.y).div(k))), aaLine(lineDist(uv.x.sub(uv.y).div(k))));
    }
    case 'waves':
      // The `lines` stripes, swaying as they run down the ramp
      return aaLine(lineDist(uv.y.add(sin(uv.x.mul((2 * Math.PI) / 24)).mul(1.2)).div(s)));
    case 'triangles': {
      // Three families of lines 60° apart
      const k: N = s.mul(1.4);
      const line = (x: N) => aaLine(lineDist(x.div(k)));
      const a: N = uv.x.mul(SQRT3 / 2);
      const b: N = uv.y.mul(0.5);
      return max(line(uv.y), max(line(a.add(b)), line(a.sub(b))));
    }
    case 'dots': {
      // Staggered dots, fading out where they get too small to read
      const dotCell: N = cellSize.mul(1.2);
      const { gv } = hexCell(uv.div(dotCell));
      const r: N = length(gv);
      const fw: N = max(fwidth(uv.x.div(dotCell)), 1e-4);
      return float(1).sub(smoothstep(float(0.05).sub(fw), float(0.05).add(fw), r)).mul(float(1).sub(smoothstep(0.08, 0.25, fw)));
    }
    default:
      return float(0);
  }
}

/** The one copy of the frame behind the glass; variants sample it at their own uv (still one copy per render). */
const driftClock = loopTime(3600);

let grab: N = null;
let grabDepth: N = null;
function sceneAt(screen: N): N {
  if (!grab) grab = viewportTexture();
  return grab.sample(clamp(screen, vec2(0.001, 0.001), vec2(0.999, 0.999)));
}
function depthAt(screen: N): N {
  if (!grabDepth) grabDepth = viewportDepthTexture();
  return grabDepth.sample(clamp(screen, vec2(0.001, 0.001), vec2(0.999, 0.999))).x;
}

const glassMats = new Map<string, THREE.MeshBasicNodeMaterial>();

/**
 * Glass for surf ramps. Needs `uv` (meters: along the ramp, around the profile) and, for skate, `flow` (see
 * buildSurfRamp). Color per mesh: setTint(mesh, hex). One material per variant (texture × skate), shared.
 */
export function sharedGlassSurface(opts: { skate?: boolean; texture?: GlassTexture } = {}) {
  const texture = opts.texture ?? 'hex';
  const key = `${texture}:${!!opts.skate}`;
  let m = glassMats.get(key);
  if (!m) {
    m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true; // drawn after the opaque scene, which it samples
    m.blending = THREE.NoBlending; // writes the refracted scene + its own look (no alpha mix)
    m.depthWrite = true;
    m.fog = false; // fogs itself (see top)
    const tint: N = objectTint();
    const uvq: N = attribute('uv', 'vec2');

    // Direction to shift the view (screen space, before scaling by distance)
    let dir: N;
    let pattern: N = float(0);
    if (texture === 'hexLens') {
      const { gv, d } = hexCell(uvq.div(max(glassLook.cell, 0.001)));
      // Tiles push the view outward from their centers (a convex tile), plus the face's tilt to the view
      dir = mix(normalView.xy.mul(0.5), gv.mul(2), glassLook.lens);
      pattern = aaLine(float(0.5).sub(d)).add(smoothstep(0.36, 0.5, d).mul(0.15));
    } else {
      // One sheet: tilt plus a smooth two-octave warp over the surface (baked noise texture, one fetch)
      const q: N = uvq.div(max(glassLook.warpSize, 0.001));
      // Drift per ramp (surfRamp `drift`, userData.glassDrift; 0 = fixed to the glass, it only shifts as you move)
      const drift: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.glassDrift as number | undefined) ?? 0);
      // Wrapped clock: keeps the drift phase small (float32 precision) and periodic.
      const t: N = driftClock.mul(drift);
      const w: N = textureSample(glassWarpTexture(), q.div(WARP_TILE).add(vec2(t.mul(0.045), t.mul(-0.032)))).rg.sub(0.5).mul(2);
      dir = normalView.xy.mul(0.4).add(w.mul(glassLook.warp));
      pattern = sheetPattern(texture, uvq);
    }
    const depth: N = max(positionView.z.negate(), 1);
    const offset: N = clamp(dir.mul(glassLook.refraction).div(depth), vec2(-0.06, -0.06), vec2(0.06, 0.06));
    const sampleUV: N = clamp(screenUV.add(offset), vec2(0.001, 0.001), vec2(0.999, 0.999));
    // Only refract what is behind the glass. If the offset sample lands on an opaque object closer to the camera
    // than this glass fragment (player, held weapon, nearby geometry), use the unshifted view at this pixel (which
    // passed the depth test, so it is behind the glass) instead of dragging foreground ripples across the glass.
    const sampleZ: N = perspectiveDepthToViewZ(depthAt(sampleUV), cameraNear, cameraFar);
    const foreground: N = sampleZ.greaterThan(positionView.z.add(0.05));

    const fres: N = fresnel(4);
    let glow: N = pattern.mul(glassLook.seams).add(fres.mul(glassLook.sheen)).add(glassLook.base);
    if (opts.skate) {
      const flow: N = attribute('flow', 'float');
      const s: N = fract(flow.div(SKATE_PULSE.spacing).sub(skatePulseClock));
      glow = glow.add(smoothstep(0.84, 0.97, s).mul(float(1).sub(smoothstep(0.97, 1.0, s))).mul(neonLook.pulse).mul(2));
    }
    const fog: N = fogAmount;
    const filter: N = mix(vec3(1, 1, 1), tint, glassLook.tint).mul(glassLook.transmit);
    // Less shows through at grazing angles (reflection takes over), so the surface reads as a surface
    const through: N = filter.mul(float(1).sub(fres.mul(0.5)));
    const refracted: N = sceneAt(sampleUV);
    const behind: N = select(foreground, sceneAt(screenUV), refracted);
    const seen: N = behind.rgb.mul(mix(through, vec3(1, 1, 1), fog));
    m.colorNode = seen.add(tint.mul(glow).mul(float(1).sub(fog)));
    m.userData.shared = true;
    glassMats.set(key, m);
  }
  return m;
}

/** Glow brightness of surf ramp edge rails (setGlow multiplier; > 1 blooms). */
export const RAIL_GLOW = 2.2;
