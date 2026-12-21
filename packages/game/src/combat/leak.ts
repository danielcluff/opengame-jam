// Memory Leak area denial: the corrupted patch of surface left where the stream hits.
//
// The look is the concept sheet's leak decal: a black jagged tear with a spidering network of dark cracks and glowing
// pink edges/veins, throwing little glitch pixels (magenta, violet, a few cyan/white). Inside the black portions the
// surface is gone, and we see through into another dimension: a procedural equirectangular nebula + starfield sampled
// by the camera's reflected view direction (so it shifts like a window/reflection as the camera moves and turns, the
// Twilight-like "portal behind the tear" effect). Two instanced layers share one pool of slots (two draw calls):
//   mark: alpha blended: the full decal art (tear, cracks, pink edges/veins, pixels) with the void composited into the
//         black areas from the view-dependent sky texture and a mask texture;
//   glow: additive: a subtle neon highlight (white-hot cores, bright pixels) that fades with the mark.
// Procedural DataTextures are built in code from one shared field, so the void mask sits exactly on the tear/cracks.
// The patch is a depth-projected, wrapping decal: instanced proxy spheres cover the decal's world volume, and the
// shader reconstructs the opaque scene point + normal behind each pixel from the viewport depth. Points on the hit
// surface use the planar projection; faces bending around a corner continue the texture in arc length (unfolded by
// dominant local normal axis), so the art wraps over edges instead of floating in the air, and anything outside the
// volume is simply not shaded. The patch grows (spreads) when it lands, pulses while active, and fades out in place
// at the end of its life (a per-instance `aFade` attribute drives both layers' opacity, so the scar lingers at full
// size while fading).

import * as THREE from 'three/webgpu';
import {
  abs,
  atan,
  attribute,
  cameraFar,
  cameraNear,
  cameraPosition,
  cameraWorldMatrix,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  fract,
  length as tslLength,
  max,
  min,
  mix as tslMix,
  perspectiveDepthToViewZ,
  positionView,
  reflect as tslReflect,
  screenUV,
  select,
  sign,
  sin,
  step,
  texture as tslTexture,
  vec2 as tslVec2,
  vec4,
  viewportDepthTexture,
} from 'three/tsl';
import { cycleTime, oscTime, safeNormalize } from '@game/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Patches kept at once (matches the weapon's patch cap with a little headroom). */
const SLOTS = 36;
/** Seconds for a fresh patch to spread to full size. */
const GROW = 0.28;
/** Seconds the decal spends fading out at the end of its life (never shrinks). */
const FADE = 2.6;
/** Decal texture resolution: 512 keeps cracks and glitch pixels crisp at range. */
const SIZE = 512;
/** Equirectangular void texture size (2:1 sky map). */
const VOID_W = 512;
const VOID_H = 256;
const FORWARD = new THREE.Vector3(0, 0, 1);
const WHITE = new THREE.Color(1, 1, 1);
const TAU = Math.PI * 2;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Smoothstep that accepts a descending edge pair too (mix(a,b,t) with t clamped). */
function smoothstep(edge0: number, edge1: number, x: number) {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1e-9));
  return t * t * (3 - 2 * t);
}

/** Deterministic hash of a grid cell to 0..1. */
function hash2(x: number, y: number, seed: number) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Distance from a point to a segment. */
function distToSeg(px: number, py: number, x0: number, y0: number, x1: number, y1: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l2 = dx * dx + dy * dy || 1e-9;
  const t = clamp01(((px - x0) * dx + (py - y0) * dy) / l2);
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

interface CrackSeg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w0: number;
  w1: number;
  /** Glowing energy veins are bright strokes; structural cracks are dark strokes with a pink edge. */
  vein: boolean;
}

/** Build the crack network once: structural cracks with two branches each, plus thinner bright veins. */
const CRACKS: CrackSeg[] = (() => {
  const segs: CrackSeg[] = [];
  const N = 9;
  for (let k = 0; k < N; k++) {
    const base = (k / N) * TAU + 0.35 + 0.42 * Math.sin(k * 2.3 + 1);
    const reach = 0.58 + 0.26 * Math.abs(Math.sin(k * 1.7 + 0.4));
    // Main wobbly spoke from the rim of the tear outward: sampled in pieces so the angle drift shows as bends
    const steps = 7;
    let px = Math.cos(base) * 0.26;
    let py = Math.sin(base) * 0.26;
    for (let s = 1; s <= steps; s++) {
      const r = 0.26 + (s / steps) * (reach - 0.26);
      const ang = base + 0.20 * Math.sin(r * 5.2 + k * 1.9) + 0.07 * Math.sin(r * 13.0 + k * 2.7);
      const nx = Math.cos(ang) * r;
      const ny = Math.sin(ang) * r;
      const t0 = (s - 1) / steps;
      const t1 = s / steps;
      segs.push({ x0: px, y0: py, x1: nx, y1: ny, w0: 0.052 * (1 - t0) ** 1.35 + 0.006, w1: 0.052 * (1 - t1) ** 1.35 + 0.006, vein: false });
      // Branches fork off around the middle of the spoke
      if (s === 3 || s === 5) {
        const sign = (k + s) % 2 ? 1 : -1;
        const bAng = ang + sign * (0.55 + 0.18 * Math.sin(k * 1.3 + s));
        const bLen = reach * (s === 3 ? 0.34 : 0.24) * (0.8 + 0.35 * Math.abs(Math.sin(k * 2.7 + s)));
        const ex = nx + Math.cos(bAng) * bLen;
        const ey = ny + Math.sin(bAng) * bLen;
        // Keep branches inside the decal
        const lim = Math.min(1, 0.86 / Math.max(1e-6, Math.hypot(ex, ey)));
        segs.push({ x0: nx, y0: ny, x1: nx + (ex - nx) * lim, y1: ny + (ey - ny) * lim, w0: Math.max(0.012, 0.030 * (1 - t1) ** 0.8 + 0.004), w1: 0.004, vein: false });
      }
      px = nx;
      py = ny;
    }
  }
  // Bright energy veins between the cracks
  const V = 6;
  for (let k = 0; k < V; k++) {
    const base = (k / V) * TAU + 1.05 + 0.55 * Math.sin(k * 1.9 + 0.3);
    const reach = 0.62 + 0.3 * Math.abs(Math.cos(k * 1.3 + 0.7));
    const steps = 6;
    let px = Math.cos(base) * 0.29;
    let py = Math.sin(base) * 0.29;
    for (let s = 1; s <= steps; s++) {
      const r = 0.29 + ((s - 1) / (steps - 1)) * (reach - 0.29);
      const ang = base + 0.24 * Math.sin(r * 6.0 + k * 2.2) + 0.08 * Math.sin(r * 15 + k);
      const nx = Math.cos(ang) * r;
      const ny = Math.sin(ang) * r;
      const t0 = (s - 1) / steps;
      const t1 = s / steps;
      segs.push({ x0: px, y0: py, x1: nx, y1: ny, w0: 0.018 * (1 - t0) ** 1.1 + 0.003, w1: 0.018 * (1 - t1) ** 1.1 + 0.003, vein: true });
      px = nx;
      py = ny;
    }
  }
  return segs;
})();

const PIXEL_CELLS = 76;

/** Smooth periodic 2D value noise (period `px` in x, `py` in y), used by the void nebula. */
function periodicNoise(x: number, y: number, px: number, py: number, seed: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const wx = (ix: number) => ((ix % px) + px) % px;
  const wy = (iy: number) => ((iy % py) + py) % py;
  const a = hash2(wx(xi), wy(yi), seed);
  const b = hash2(wx(xi + 1), wy(yi), seed);
  const c = hash2(wx(xi), wy(yi + 1), seed);
  const d = hash2(wx(xi + 1), wy(yi + 1), seed);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}

/** Seamless-in-longitude fbm over (u 0..1, v 0..1). */
function fbmVoid(u: number, v: number, seed: number, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const freq = 4 << i;
    sum += amp * periodicNoise(u * freq, v * freq * 0.5, freq, Math.max(1, Math.round(freq * 0.5)), seed + i * 37);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The dimension behind the tear: a 2:1 equirectangular digital void — dark indigo space with faint violet/magenta/teal
 * haze, sparse pixel specks, and a sparse neon cyber grid (12 × 6 cells of cyan lines with magenta-white nodes at the
 * intersections). Periodic in both axes so it can be sampled by view direction and zoomed without seams.
 */
function buildVoidTexture() {
  const rgb = new Float32Array(VOID_W * VOID_H * 3);
  for (let y = 0; y < VOID_H; y++) {
    const v = (y + 0.5) / VOID_H;
    for (let x = 0; x < VOID_W; x++) {
      const u = (x + 0.5) / VOID_W;
      // Swirling haze, periodic in u: a dark digital void with faint violet/magenta/teal clouds
      const swirl = Math.sin(u * TAU * 2 + Math.sin(v * 5.5) * 1.4 + 0.7) * 0.035;
      const n1 = fbmVoid(u + swirl, v, 11);
      const n2 = fbmVoid(u * 1.5 + 0.23, v + Math.sin(u * TAU) * 0.08, 53);
      const n3 = fbmVoid(u * 0.75 + 0.61, v * 1.2 + 0.17, 97);
      const band = Math.exp(-((v - 0.58 - 0.05 * Math.sin(u * TAU * 2 + 1.0)) ** 2) / 0.02);
      const cloudA = Math.max(0, n1 * 1.9 - 0.95);
      const cloudB = Math.max(0, n2 * 2.0 - 1.05);
      const cloudC = Math.max(0, n3 * 2.0 - 1.1);
      const wisps = Math.max(0, n1 * 1.7 - 0.6);
      const i = (y * VOID_W + x) * 3;
      let r = 0.006 + 0.012 * n1;
      let g = 0.007 + 0.014 * n1;
      let b = 0.03 + 0.05 * n1;
      // Faint magenta / violet haze
      r += cloudA * 0.2 + cloudB * 0.13 + band * wisps * 0.05;
      g += cloudA * 0.022 + cloudB * 0.02 + band * wisps * 0.022;
      b += cloudA * 0.19 + cloudB * 0.25 + band * wisps * 0.13;
      // Faint teal wisps
      r += cloudC * 0.012 + band * wisps * 0.004;
      g += cloudC * 0.1 + band * wisps * 0.05;
      b += cloudC * 0.16 + band * wisps * 0.09;
      rgb[i] = r;
      rgb[i + 1] = g;
      rgb[i + 2] = b;
    }
  }
  // Sparse digital specks instead of a dense starfield: mostly cool cyan/blue, a few magenta/white
  const rng = mulberry32(0x51a7f1e1);
  const palette: [number, number, number][] = [
    [0.55, 0.85, 1.0], [0.35, 0.95, 1.0], [0.62, 0.55, 1.0], [1.0, 0.45, 0.85], [1.0, 0.92, 1.0],
  ];
  for (let s = 0; s < 150; s++) {
    const px = Math.floor(rng() * VOID_W);
    const py = Math.floor(rng() * VOID_H);
    const col = palette[Math.floor(rng() * palette.length)]!;
    const k = (0.25 + rng() * rng() * 0.75) * 0.55;
    const j = (py * VOID_W + px) * 3;
    rgb[j] += col[0] * k;
    rgb[j + 1] += col[1] * k;
    rgb[j + 2] += col[2] * k;
  }
  // A handful of tiny soft glints
  for (let s = 0; s < 5; s++) {
    const sx = rng() * VOID_W;
    const sy = (0.45 + rng() * 0.3) * VOID_H;
    const col = palette[Math.floor(rng() * 3)]!;
    for (let dy = -4; dy <= 4; dy++) {
      const yy = Math.round(sy + dy);
      if (yy < 0 || yy >= VOID_H) continue;
      for (let dx = -4; dx <= 4; dx++) {
        const px = ((Math.round(sx + dx) % VOID_W) + VOID_W) % VOID_W;
        const k = Math.exp(-(dx * dx + dy * dy) / 2.2) * 0.45;
        const j = (yy * VOID_W + px) * 3;
        rgb[j] += col[0] * k;
        rgb[j + 1] += col[1] * k;
        rgb[j + 2] += col[2] * k;
      }
    }
  }
  // Sparse neon cyber grid (12 × 6 cells = square 30° cells): cyan lines with magenta-white intersection nodes.
  // The shader zooms the map ×5, so the tear shows roughly two cells across — a computer-space lattice, not a dense mesh.
  const COLS = 12;
  const ROWS = 6;
  for (let y = 0; y < VOID_H; y++) {
    const gy = ((y + 0.5) / VOID_H) * ROWS;
    const dypix = Math.abs(gy - Math.round(gy)) * (VOID_H / ROWS);
    for (let x = 0; x < VOID_W; x++) {
      const gx = ((x + 0.5) / VOID_W) * COLS;
      const dxpix = Math.abs(gx - Math.round(gx)) * (VOID_W / COLS);
      // Glowing line profile: crisp core + soft halo
      const lx = 0.78 * Math.exp(-((dxpix / 0.95) ** 2)) + 0.22 * Math.exp(-((dxpix / 2.8) ** 2));
      const ly = 0.78 * Math.exp(-((dypix / 0.95) ** 2)) + 0.22 * Math.exp(-((dypix / 2.8) ** 2));
      const line = Math.max(lx, ly);
      const node = Math.exp(-(dxpix * dxpix + dypix * dypix) / (2.2 * 2.2));
      const j = (y * VOID_W + x) * 3;
      rgb[j] += line * 0.11 + node * 0.6;
      rgb[j + 1] += line * 0.55 + node * 0.14;
      rgb[j + 2] += line * 0.72 + node * 0.5;
    }
  }
  // Convert linear-ish accumulations to sRGB bytes
  const data = new Uint8Array(VOID_W * VOID_H * 4);
  const toSrgb = (c: number) => Math.round(Math.pow(Math.min(1, Math.max(0, c)), 1 / 2.2) * 255);
  for (let i = 0, j = 0; i < VOID_W * VOID_H; i++, j += 4) {
    data[j] = toSrgb(rgb[i * 3]!);
    data[j + 1] = toSrgb(rgb[i * 3 + 1]!);
    data[j + 2] = toSrgb(rgb[i * 3 + 2]!);
    data[j + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, VOID_W, VOID_H, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Periodic in both axes so the zoomed view into the void map wraps cleanly
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function buildLeakTextures() {
  const mark = new Uint8Array(SIZE * SIZE * 4);
  const glow = new Uint8Array(SIZE * SIZE * 4);
  // Mask channels: R = tear (hole), G = dark crack strokes. Sample-driven void compositing uses them.
  const mask = new Uint8Array(SIZE * SIZE * 4);
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      const x = ((px + 0.5) / SIZE) * 2 - 1;
      const y = ((py + 0.5) / SIZE) * 2 - 1;
      const r = Math.hypot(x, y);
      const a = Math.atan2(y, x);

      // Jagged tear in the middle
      const rim = 0.31 + 0.08 * Math.sin(3 * a + 0.7) + 0.05 * Math.sin(5 * a - 1.2) + 0.032 * Math.sin(8 * a + 2.1) + 0.02 * Math.sin(13 * a - 0.5);
      const hole = smoothstep(rim + 0.018, rim - 0.016, r);
      const sheen = 0.5 + 0.5 * Math.sin(x * 6.3 + y * 5.1 + Math.sin(r * 12) * 0.9);
      const rimGlow = smoothstep(rim + 0.055, rim + 0.005, r) * (1 - smoothstep(rim - 0.004, rim - 0.07, r));
      const rimHot = smoothstep(rim + 0.012, rim - 0.004, r) * (1 - smoothstep(rim - 0.01, rim - 0.045, r));

      // Crack network
      let crackDark = 0;
      let crackEdge = 0;
      let veinCore = 0;
      let veinHalo = 0;
      for (const s of CRACKS) {
        // Bounding check
        if (x < Math.min(s.x0, s.x1) - 0.09 || x > Math.max(s.x0, s.x1) + 0.09) continue;
        if (y < Math.min(s.y0, s.y1) - 0.09 || y > Math.max(s.y0, s.y1) + 0.09) continue;
        const d = distToSeg(x, y, s.x0, s.y0, s.x1, s.y1);
        const dx = s.x1 - s.x0;
        const dy = s.y1 - s.y0;
        const l2 = dx * dx + dy * dy || 1e-9;
        const t = clamp01(((x - s.x0) * dx + (y - s.y0) * dy) / l2);
        const w = s.w0 + (s.w1 - s.w0) * t;
        if (s.vein) {
          const core = smoothstep(w, w * 0.3, d);
          const halo = smoothstep(w * 4.5, w * 0.8, d) * 0.55;
          if (core > veinCore) veinCore = core;
          if (halo > veinHalo) veinHalo = halo;
        } else {
          const dark = smoothstep(w * 1.15, w * 0.45, d);
          const edge = smoothstep(w * 2.4, w * 1.0, d) * (1 - smoothstep(w * 0.95, w * 0.35, d));
          if (dark > crackDark) crackDark = dark;
          if (edge > crackEdge) crackEdge = edge;
        }
      }
      // Fade the crack network out before the quad edge
      const edgeFade = smoothstep(1.0, 0.84, r);
      crackDark *= edgeFade;
      crackEdge *= edgeFade;
      veinCore *= edgeFade;
      veinHalo *= edgeFade;

      // Glitch pixel blocks, clustered outside the tear
      const cx = Math.floor(((x + 1) * 0.5) * PIXEL_CELLS);
      const cy = Math.floor(((y + 1) * 0.5) * PIXEL_CELLS);
      const pcx = ((cx + 0.5) / PIXEL_CELLS) * 2 - 1;
      const pcy = ((cy + 0.5) / PIXEL_CELLS) * 2 - 1;
      const pr = Math.hypot(pcx, pcy);
      const h = hash2(cx, cy, 7);
      const h2 = hash2(cx, cy, 23);
      // Denser in a band around the tear and along its cracks
      const chance = pr > 0.2 && pr < 0.92 ? 0.028 + 0.05 * smoothstep(0.55, 0.25, pr) : 0;
      let pixR = 0, pixG = 0, pixB = 0, pixA = 0, pixDark = 0;
      if (h < chance * (1 - hole)) {
        if (h2 < 0.12) {
          pixDark = 1;
        } else {
          pixA = 0.82 + 0.18 * hash2(cx, cy, 41);
          if (h2 < 0.58) { pixR = 255; pixG = 64; pixB = 214; }
          else if (h2 < 0.8) { pixR = 176; pixG = 86; pixB = 255; }
          else if (h2 < 0.92) { pixR = 88; pixG = 242; pixB = 255; }
          else { pixR = 255; pixG = 235; pixB = 255; }
        }
      }

      // ---- mark layer (alpha blended) ----
      let mr = 0, mg = 0, mb = 0, ma = 0;
      const over = (cr: number, cg: number, cb: number, ca: number) => {
        if (ca <= 0) return;
        const na = ca + ma * (1 - ca);
        if (na > 0) {
          mr = (cr * ca + mr * ma * (1 - ca)) / na;
          mg = (cg * ca + mg * ma * (1 - ca)) / na;
          mb = (cb * ca + mb * ma * (1 - ca)) / na;
        }
        ma = na;
      };
      // The mark layer carries the full saturated artwork (so it stays readable on bright floors and through mip
      // reduction); the additive glow layer only adds neon highlights on top and never turns into a pink haze.
      if (pixA > 0) over(pixR, pixG, pixB, pixA * 0.95);
      if (pixDark > 0) over(4, 1, 8, 0.94);
      // Bright veins and crack edges around the dark strokes
      over(255, 58, 206, veinHalo * 0.36);
      over(255, 150, 236, veinCore * 0.95);
      const edgeHot = clamp01(crackEdge);
      over(255, 62 + 134 * edgeHot, 212 + 36 * edgeHot, crackEdge * 0.92);
      over(255, 66, 216, rimGlow * 0.76);
      over(255, 198, 246, rimHot * 0.72);
      // Dark tear and crack strokes sit on top, so the cracks read as dark cuts with pink edges
      const tearR = 4 + sheen * 7;
      const tearG = 1 + sheen * 2;
      const tearB = 8 + sheen * 12;
      over(tearR, tearG, tearB, Math.max(hole * 0.99, crackDark * 0.97));
      if (crackDark > 0 && hole < 0.5) over(2, 0, 6, 0.96 * crackDark * (1 - hole));

      // ---- glow layer (additive neon accent) ----
      let gr = 0, gg = 0, gb = 0;
      const add = (cr: number, cg: number, cb: number, k: number) => {
        gr += cr * k;
        gg += cg * k;
        gb += cb * k;
      };
      add(255, 46, 202, crackEdge * 0.48);
      add(255, 196, 246, crackEdge * crackEdge * 0.13);
      add(255, 44, 196, veinHalo * 0.26);
      add(255, 110, 230, veinHalo * veinHalo * 0.1);
      add(255, 172, 240, veinCore * 0.55);
      add(255, 228, 252, veinCore * veinCore * 0.17);
      add(255, 46, 212, rimGlow * 0.29);
      add(255, 186, 244, rimHot * 0.2);
      if (pixA > 0) add(pixR, pixG, pixB, pixA * 0.45);

      const i = (py * SIZE + px) * 4;
      mark[i] = Math.round(clamp01(mr / 255) * 255);
      mark[i + 1] = Math.round(clamp01(mg / 255) * 255);
      mark[i + 2] = Math.round(clamp01(mb / 255) * 255);
      mark[i + 3] = Math.round(clamp01(ma) * 255);
      glow[i] = Math.round(clamp01(gr / 255) * 255);
      glow[i + 1] = Math.round(clamp01(gg / 255) * 255);
      glow[i + 2] = Math.round(clamp01(gb / 255) * 255);
      glow[i + 3] = 255;
      // Void mask: tear (R), dark crack strokes (G), deleted glitch pixels (B)
      mask[i] = Math.round(clamp01(hole) * 255);
      mask[i + 1] = Math.round(clamp01(crackDark) * 255);
      mask[i + 2] = Math.round(clamp01(pixDark) * 255);
      mask[i + 3] = 255;
    }
  }
  const make = (pixels: Uint8Array, srgb = true) => {
    const tex = new THREE.DataTexture(pixels, SIZE, SIZE, THREE.RGBAFormat);
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    // Surface decals are seen at grazing angles: anisotropic filtering keeps the crack detail sharp at range.
    tex.anisotropy = 16;
    tex.needsUpdate = true;
    return tex;
  };
  return { mark: make(mark), glow: make(glow), mask: make(mask, false), void: buildVoidTexture() };
}

let textures: { mark: THREE.DataTexture; glow: THREE.DataTexture; mask: THREE.DataTexture; void: THREE.DataTexture } | null = null;

const scrollClock = cycleTime(0.003);
const rippleClock = oscTime(0.35);
const driftClock = oscTime(0.25);

export interface LeakHandle {
  readonly slot: number;
  readonly id: number;
}

/** How much larger the proxy spheres are than the decals, so every surface point in the decal volume is covered. */
const PROXY_SCALE = 1.65;
const IDENTITY_Q = new THREE.Quaternion();

/** Everything the decal shader needs from the instance attributes and the opaque scene depth at this pixel. */
function projectDecal() {
  const center: N = attribute('aCenter', 'vec3');
  const axisX: N = attribute('aAxisX', 'vec3');
  const axisY: N = attribute('aAxisY', 'vec3');
  const radius: N = attribute('aRadius', 'float');
  const axisZ: N = cross(axisX, axisY);

  // Reconstruct the opaque surface point behind this pixel from the copied viewport depth
  const depth: N = viewportDepthTexture(screenUV).x;
  const sceneZ: N = perspectiveDepthToViewZ(depth, cameraNear, cameraFar);
  const ray: N = safeNormalize(positionView);
  const sceneView: N = ray.mul(sceneZ.div(min(ray.z, float(-1e-4))));
  const sceneWorld: N = cameraWorldMatrix.mul(vec4(sceneView, 1)).xyz;

  // Surface normal from screen-space derivatives of the reconstructed point, turned to face the camera
  const rawN: N = cross((dFdx as N)(sceneWorld), (dFdy as N)(sceneWorld));
  const faceN: N = rawN.div(max(tslLength(rawN), float(1e-8)));
  const towardCam: N = cameraPosition.sub(sceneWorld);
  const normal: N = faceN.mul(select(dot(faceN, towardCam).lessThan(0), float(-1), float(1)));

  // Decal-local coordinates of the surface point and its normal
  const rel: N = sceneWorld.sub(center);
  const x: N = dot(rel, axisX);
  const y: N = dot(rel, axisY);
  const z: N = dot(rel, axisZ);
  const nx: N = dot(normal, axisX);
  const ny: N = dot(normal, axisY);
  const nz: N = dot(normal, axisZ);
  const ax: N = abs(nx);
  const ay: N = abs(ny);
  const az: N = abs(nz);

  // Project along the axis the surface least faces (planar on the decal's own face), and unfold around corners:
  // a face wrapping off an edge continues its arc length into the decal coordinate instead of stretching.
  const useY: N = step(az, ay).mul(step(ax, ay)); // |ny| >= |nx| and |ny| >= |nz|
  const useX: N = step(az, ax).mul(step(ay, ax)).mul(float(1).sub(useY));
  const useZ: N = float(1).sub(useY).sub(useX);
  const invR: N = float(1).div(max(radius, float(1e-4)));
  const u: N = invR.mul(x.sub(useX.mul(sign(nx)).mul(z)));
  const v: N = invR.mul(y.sub(useY.mul(sign(ny)).mul(z)));

  // Only shade real surfaces inside the decal volume: inside its square, near the hit point, not facing away from
  // the decal, and (for a flat front-facing surface) within a thin slab so it cannot stamp through walls.
  const square: N = float(1).sub(step(1.0, abs(u))).mul(float(1).sub(step(1.0, abs(v))));
  const nearOK: N = float(1).sub(step(radius.mul(1.45), tslLength(rel)));
  const sideOK: N = step(-0.25, nz);
  const slabOK: N = float(1).sub(useZ.mul(step(radius.mul(0.35), abs(z))));
  const valid: N = square.mul(nearOK).mul(sideOK).mul(slabOK);
  return { u, v, valid, sceneWorld, normal };
}

interface LeakDecal {
  handle: LeakHandle;
  position: THREE.Vector3;
  axisX: THREE.Vector3;
  axisY: THREE.Vector3;
  radius: number;
  age: number;
  life: number;
}

/** The corrupted surface patches (visual side): depth-projected, wrapping decal layers on the camera-facing scene. */
export class LeakFx {
  readonly object = new THREE.Group();
  private markMesh: THREE.InstancedMesh;
  private glowMesh: THREE.InstancedMesh;
  private centerAttr: THREE.InstancedBufferAttribute;
  private axisXAttr: THREE.InstancedBufferAttribute;
  private axisYAttr: THREE.InstancedBufferAttribute;
  private radiusAttr: THREE.InstancedBufferAttribute;
  private fadeAttr: THREE.InstancedBufferAttribute;
  private decals: (LeakDecal | null)[] = new Array(SLOTS).fill(null);
  private next = 0;
  private nextId = 1;
  private dirty = false;
  private matrix = new THREE.Matrix4();
  private scale = new THREE.Vector3();
  private tint = new THREE.Color();

  constructor(scene: THREE.Scene) {
    if (!textures) textures = buildLeakTextures();
    this.object.name = 'memory-leak-ground';
    // Both layers draw the same proxy spheres; per-instance decal data lives in attributes shared by both meshes.
    const proxyGeo = new THREE.SphereGeometry(1, 20, 14);
    this.centerAttr = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS * 3), 3);
    this.axisXAttr = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS * 3), 3);
    this.axisYAttr = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS * 3), 3);
    this.radiusAttr = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS), 1);
    this.fadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS), 1);
    proxyGeo.setAttribute('aCenter', this.centerAttr);
    proxyGeo.setAttribute('aAxisX', this.axisXAttr);
    proxyGeo.setAttribute('aAxisY', this.axisYAttr);
    proxyGeo.setAttribute('aRadius', this.radiusAttr);
    proxyGeo.setAttribute('aFade', this.fadeAttr);

    // Back faces of the proxy sphere cover its whole silhouette exactly once (even with the camera inside it).
    const markMaterial = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, depthTest: false, fog: false, toneMapped: false, side: THREE.BackSide,
    });
    const fadeAttr: N = attribute('aFade', 'float');
    const proj = projectDecal();
    const uvDecal: N = tslVec2(proj.u.mul(0.5).add(0.5), proj.v.mul(0.5).add(0.5));
    const art: N = tslTexture(textures.mark, uvDecal);
    const voidMask: N = tslTexture(textures.mask, uvDecal);
    // The dimension behind the tear: sample the equirect sky along the camera's reflected view direction, so it
    // slides around like a window/reflection as the camera turns and moves. A slow drift + ripple keeps it alive.
    const viewDir: N = safeNormalize(proj.sceneWorld.sub(cameraPosition));
    const refl: N = tslReflect(viewDir, proj.normal);
    const reflXZ: N = tslLength(refl.xz);
    // atan(0, 0) is undefined at the poles; nudge the z argument to a valid meridian.
    const lonRaw: N = atan(refl.x, refl.z.add(1e-6));
    const lon: N = lonRaw.div(Math.PI * 2).add(0.5);
    const polar: N = atan(refl.y, max(reflXZ, 1e-5));
    const lat: N = polar.div(Math.PI).add(0.5);
    // The tear spans a few degrees of view direction: ×5 maps a rich window of sky into it while keeping texels crisp
    const SKY_ZOOM = 5.0;
    const skyU: N = fract(lon.mul(SKY_ZOOM).add(scrollClock).add(sin(lat.mul(10).add(rippleClock)).mul(0.004)));
    const skyV: N = fract(lat.mul(SKY_ZOOM).add(sin(lon.mul(7).sub(driftClock)).mul(0.003)));
    const skyUv: N = tslVec2(skyU, skyV);
    const sky: N = tslTexture(textures.void, skyUv);
    const voidAmount: N = voidMask.r.max(voidMask.g.mul(0.86)).max(voidMask.b.mul(0.85));
    markMaterial.colorNode = tslMix(art.rgb, art.rgb.mul(0.08).add(sky.rgb.mul(1.45)), voidAmount);
    markMaterial.opacityNode = art.a.mul(fadeAttr).mul(proj.valid);

    const glowMaterial = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
      side: THREE.BackSide,
    });
    const projGlow = projectDecal();
    const uvGlow: N = tslVec2(projGlow.u.mul(0.5).add(0.5), projGlow.v.mul(0.5).add(0.5));
    const glowTex: N = tslTexture(textures.glow, uvGlow);
    glowMaterial.colorNode = glowTex.rgb;
    const glowFade: N = attribute('aFade', 'float');
    glowMaterial.opacityNode = glowFade.mul(projGlow.valid);

    this.markMesh = new THREE.InstancedMesh(proxyGeo, markMaterial, SLOTS);
    this.glowMesh = new THREE.InstancedMesh(proxyGeo, glowMaterial, SLOTS);
    this.markMesh.name = 'memory-leak-mark';
    this.glowMesh.name = 'memory-leak-glow';
    this.glowMesh.renderOrder = 1;
    for (const mesh of [this.markMesh, this.glowMesh]) {
      mesh.count = SLOTS;
      mesh.frustumCulled = false; // instances are scattered over the level
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.object.add(mesh);
    }
    this.matrix.makeScale(0, 0, 0);
    for (let i = 0; i < SLOTS; i++) {
      this.markMesh.setMatrixAt(i, this.matrix);
      this.glowMesh.setMatrixAt(i, this.matrix);
      this.markMesh.setColorAt(i, WHITE);
      this.glowMesh.setColorAt(i, WHITE);
    }
    this.object.visible = false; // until there's a patch: each decal material copies the depth buffer just by drawing
    scene.add(this.object);
  }

  private hideSlot(slot: number) {
    this.matrix.makeScale(0, 0, 0);
    this.markMesh.setMatrixAt(slot, this.matrix);
    this.glowMesh.setMatrixAt(slot, this.matrix);
    this.fadeAttr.setX(slot, 0);
    this.radiusAttr.setX(slot, 0);
    this.dirty = true;
  }

  /** Pin a fresh patch at `point` on a surface with `normal`. `radius` is its half-size in metres. */
  add(point: THREE.Vector3, normal: THREE.Vector3, radius: number, duration: number): LeakHandle {
    this.object.visible = true;
    const slot = this.next;
    this.next = (this.next + 1) % SLOTS;
    const n = normal.clone().normalize();
    // Quarter-turn rolls vary the crack pattern per patch
    const roll = new THREE.Quaternion().setFromAxisAngle(FORWARD, Math.floor(Math.random() * 4) * (Math.PI / 2));
    const quaternion = new THREE.Quaternion().setFromUnitVectors(FORWARD, n).multiply(roll);
    const axisX = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
    const axisY = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);
    const handle: LeakHandle = { slot, id: this.nextId++ };
    this.decals[slot] = {
      handle,
      // A hair off the surface so the projection plane sits cleanly on it
      position: point.clone().addScaledVector(n, 0.02),
      axisX,
      axisY,
      radius,
      age: 0,
      life: duration,
    };
    this.dirty = true;
    this.update(0, 0); // write its first transform now, so it is visible even before the next render frame
    return handle;
  }

  /** The stream hit an existing patch: extend the decal's life (it keeps its size and settled brightness). */
  refresh(handle: LeakHandle, duration: number) {
    const d = this.decals[handle.slot];
    if (!d || d.handle.id !== handle.id) return;
    d.life = Math.max(d.life, duration);
    this.dirty = true;
  }

  /** Drop a decal early (a patch pushed out by the weapon's cap). */
  remove(handle: LeakHandle) {
    const d = this.decals[handle.slot];
    if (!d || d.handle.id !== handle.id) return;
    this.decals[handle.slot] = null;
    this.hideSlot(handle.slot);
  }

  update(dt: number, time: number) {
    let touched = this.dirty;
    this.dirty = false;
    for (const d of this.decals) {
      if (!d) continue;
      d.age += dt;
      touched = true;
      if (d.age >= d.life) {
        this.decals[d.handle.slot] = null;
        this.hideSlot(d.handle.slot);
        continue;
      }
      const growT = Math.min(1, d.age / GROW);
      const grow = 1 - (1 - growT) ** 3;
      const left = d.life - d.age;
      const fade = smoothstep(0, FADE, left);
      // It never shrinks: only the fade attribute lowers its opacity at the end of its life.
      const effR = d.radius * (0.62 + 0.38 * grow);
      const s = effR * PROXY_SCALE;
      this.scale.setScalar(s);
      this.matrix.compose(d.position, IDENTITY_Q, this.scale);
      this.markMesh.setMatrixAt(d.handle.slot, this.matrix);
      this.glowMesh.setMatrixAt(d.handle.slot, this.matrix);
      this.centerAttr.setXYZ(d.handle.slot, d.position.x, d.position.y, d.position.z);
      this.axisXAttr.setXYZ(d.handle.slot, d.axisX.x, d.axisX.y, d.axisX.z);
      this.axisYAttr.setXYZ(d.handle.slot, d.axisY.x, d.axisY.y, d.axisY.z);
      this.radiusAttr.setX(d.handle.slot, effR);
      this.fadeAttr.setX(d.handle.slot, fade);
      // Slow breathing + fast digital flicker; fresh patches burn a little hotter
      const pulse = 0.8 + 0.16 * Math.sin(time * 5.2 + d.handle.slot * 1.9) + 0.08 * Math.sin(time * 19 + d.handle.slot * 4.3);
      const fresh = 0.55 + 0.45 * grow + 0.45 * Math.exp(-d.age * 2.2);
      const hdr = pulse * fresh * 1.35;
      this.tint.setRGB(hdr, hdr, hdr);
      this.glowMesh.setColorAt(d.handle.slot, this.tint);
    }
    if (!touched) return;
    this.object.visible = this.decals.some((d) => d !== null);
    this.markMesh.instanceMatrix.needsUpdate = true;
    this.glowMesh.instanceMatrix.needsUpdate = true;
    this.centerAttr.needsUpdate = true;
    this.axisXAttr.needsUpdate = true;
    this.axisYAttr.needsUpdate = true;
    this.radiusAttr.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
    if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
  }

  /** Forget every patch (zone loads, warm-up cleanup). */
  clear() {
    this.decals.fill(null);
    this.object.visible = false;
    this.next = 0;
    this.matrix.makeScale(0, 0, 0);
    for (let i = 0; i < SLOTS; i++) {
      this.markMesh.setMatrixAt(i, this.matrix);
      this.glowMesh.setMatrixAt(i, this.matrix);
    }
    this.fadeAttr.array.fill(0);
    this.radiusAttr.array.fill(0);
    this.markMesh.instanceMatrix.needsUpdate = true;
    this.glowMesh.instanceMatrix.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
    this.radiusAttr.needsUpdate = true;
  }
}
