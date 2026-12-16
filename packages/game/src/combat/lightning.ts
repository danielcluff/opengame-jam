// Procedural lightning bolt atlas for the Buffer Overflow particle effects (elate-particles names it
// "buffer-overflow-arcs" in content/effects/buffer-overflow-*.fx.json; see particles.ts).
//
// Eight frames (4 × 2 cells of 96 × 96 px), each one or two jagged bolts with branches growing from the cell's centre
// outward to near its edge. Sprites centre the texture on the particle position and pick a random rotation, so the
// bolts radiate from an orb or an impact point; flipbook fps playback makes them flicker and re-branch.

import * as THREE from 'three/webgpu';

const COLS = 4;
const ROWS = 2;
const CELL = 96;
const FRAMES = COLS * ROWS;
/** Half the cell: the bolt's root sits at the centre, the texture reaches this far from it in every direction. */
const HALF = CELL / 2;
/** A bolt stops this far short of the cell edge so its soft glow is not clipped. */
const LIMIT = HALF - 6;

interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 1 for the trunk, lower for branches. */
  weight: number;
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
 * A jagged bolt starting at (x, y) heading `heading` (radians, 0 = right), of roughly `total` length, in a few kinked
 * segments. `depth` lets the trunk fork off a thinner branch or two.
 */
function bolt(segs: Seg[], rng: () => number, x: number, y: number, heading: number, total: number, weight: number, depth: number) {
  const steps = Math.max(3, Math.round(total / 5.5));
  let px = x;
  let py = y;
  let h = heading;
  for (let i = 0; i < steps; i++) {
    const len = (total / steps) * (0.8 + rng() * 0.4);
    // Kink the path; keep it heading outward so the bolt never curls back into the orb
    h += (rng() - 0.5) * 1.5;
    const drift = Math.atan2(Math.sin(h - heading), Math.cos(h - heading));
    if (Math.abs(drift) > 1.1) h -= drift - Math.sign(drift) * 1.1;
    const nx = px + Math.cos(h) * len;
    const ny = py + Math.sin(h) * len;
    if (Math.hypot(nx - HALF, ny - HALF) > LIMIT) {
      // Stop at the edge instead of leaving the cell
      const dx = nx - px;
      const dy = ny - py;
      const len2 = Math.hypot(dx, dy) || 1;
      const t = Math.max(0, (LIMIT - Math.hypot(px - HALF, py - HALF)) / len2);
      if (t > 0.15) segs.push({ x0: px, y0: py, x1: px + dx * t, y1: py + dy * t, weight });
      break;
    }
    segs.push({ x0: px, y0: py, x1: nx, y1: ny, weight });
    if (depth > 0 && i >= Math.ceil(steps * 0.45) && i < steps && rng() < 0.45) {
      const side = rng() < 0.5 ? -1 : 1;
      bolt(segs, rng, nx, ny, h + side * (0.5 + rng() * 0.45), total * (0.2 + rng() * 0.14), weight * 0.58, depth - 1);
    }
    px = nx;
    py = ny;
  }
}

function frameSegments(frame: number): Seg[] {
  const rng = mulberry32(0x9e3779b1 ^ (frame * 0x85ebca6b + 17));
  const segs: Seg[] = [];
  // Root just off the cell's centre so the flickering arcs seem to spring from inside the orb
  const rootX = HALF + (rng() - 0.5) * 3;
  const rootY = HALF + (rng() - 0.5) * 3;
  const angle = -Math.PI / 2 + (rng() - 0.5) * 1.2;
  bolt(segs, rng, rootX, rootY, angle, LIMIT * (0.82 + rng() * 0.14), 1, 1);
  // A second, shorter arm usually heads off the other way, so each sprite reads as a spark with two or three forks
  const arm = angle + Math.PI + (rng() - 0.5) * 2.0;
  bolt(segs, rng, rootX, rootY, arm, LIMIT * (0.46 + rng() * 0.2), 0.64, 0);
  return segs;
}

function distToSegment(px: number, py: number, s: Seg) {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - s.x0) * dx + (py - s.y0) * dy) / l2));
  return Math.hypot(px - (s.x0 + dx * t), py - (s.y0 + dy * t));
}

const CORE = 1.15; // gaussian radii in texels: a crisp near-white filament
const HALO = 3.1; // and a soft violet sheath around it

/** RGBA DataTexture atlas of lightning bolts (white-hot core, lavender glow), transparent outside the bolts. */
export function bufferOverflowArcsTexture(): THREE.DataTexture {
  const W = COLS * CELL;
  const H = ROWS * CELL;
  const pixels = new Uint8Array(W * H * 4);
  const glow = [158, 132, 255];
  const white = [255, 251, 255];
  for (let f = 0; f < FRAMES; f++) {
    const segs = frameSegments(f);
    const ox = (f % COLS) * CELL;
    const oy = Math.floor(f / COLS) * CELL;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        // The cell's centre is the bolt's root; texture v is flipped relative to row order, so mirror y.
        const px = x + 0.5;
        const py = CELL - (y + 0.5);
        let core = 0;
        let halo = 0;
        for (const s of segs) {
          const d = distToSegment(px, py, s);
          if (d > 11) continue;
          const c = Math.exp(-(d * d) / (CORE * CORE)) * s.weight;
          const h = Math.exp(-(d * d) / (HALO * HALO)) * s.weight * 0.55;
          if (c > core) core = c;
          if (h > halo) halo = h;
        }
        const a = Math.min(1, core + halo);
        if (a <= 0.004) continue;
        const k = Math.min(1, core * 1.05);
        const i = ((oy + y) * W + ox + x) * 4;
        pixels[i] = Math.round(glow[0]! + (white[0]! - glow[0]!) * k);
        pixels[i + 1] = Math.round(glow[1]! + (white[1]! - glow[1]!) * k);
        pixels[i + 2] = Math.round(glow[2]! + (white[2]! - glow[2]!) * k);
        pixels[i + 3] = Math.round(Math.min(1, a * 1.12) * 255);
      }
    }
  }
  const tex = new THREE.DataTexture(pixels, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
