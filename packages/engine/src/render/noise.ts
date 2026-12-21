// Baked 2D gradient noise: the same noise as three's mx_noise_float (quintic fade, eight gradients, same scale), made
// tileable and stored in a texture. A lookup costs a fraction of evaluating it per pixel, which dominated the hub's
// frame (its floor and concrete fill the screen and used up to eight evaluations each), and its mips keep the finest
// grain from aliasing far away.

import * as THREE from 'three/webgpu';
import { floor, fract, texture } from 'three/tsl';

// TSL swizzles on computed nodes exceed TypeScript's union size limit.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Noise cells per tile (the pattern repeats after this many units of the coordinate). */
const CELLS = 128;
const TEXELS_PER_CELL = 8;
const SIZE = CELLS * TEXELS_PER_CELL;

let noise: THREE.DataTexture | null = null;
function noiseTexture() {
  if (noise) return noise;
  // One of eight gradients per lattice point (wraps)
  const grads = new Uint8Array(CELLS * CELLS);
  let seed = 90127;
  for (let i = 0; i < grads.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    grads[i] = seed >>> 29;
  }
  const grad = (g: number, x: number, y: number) => {
    const u = g < 4 ? x : y, v = 2 * (g < 4 ? y : x);
    return (g & 1 ? -u : u) + (g & 2 ? -v : v);
  };
  const half = new Uint16Array(SIZE * SIZE);
  for (let cy = 0; cy < CELLS; cy++) {
    const row0 = cy * CELLS, row1 = ((cy + 1) % CELLS) * CELLS;
    for (let cx = 0; cx < CELLS; cx++) {
      const nx = (cx + 1) % CELLS;
      const g00 = grads[row0 + cx], g10 = grads[row0 + nx], g01 = grads[row1 + cx], g11 = grads[row1 + nx];
      for (let j = 0; j < TEXELS_PER_CELL; j++) {
        const y = (j + 0.5) / TEXELS_PER_CELL, v = y * y * y * (y * (y * 6 - 15) + 10);
        for (let i = 0; i < TEXELS_PER_CELL; i++) {
          const x = (i + 0.5) / TEXELS_PER_CELL, u = x * x * x * (x * (x * 6 - 15) + 10);
          const a = grad(g00, x, y) + (grad(g10, x - 1, y) - grad(g00, x, y)) * u;
          const b = grad(g01, x, y - 1) + (grad(g11, x - 1, y - 1) - grad(g01, x, y - 1)) * u;
          half[(cy * TEXELS_PER_CELL + j) * SIZE + cx * TEXELS_PER_CELL + i] = THREE.DataUtils.toHalfFloat((a + (b - a) * v) * 0.6616);
        }
      }
    }
  }
  noise = new THREE.DataTexture(half, SIZE, SIZE, THREE.RedFormat, THREE.HalfFloatType);
  noise.name = 'baked-noise';
  noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
  noise.magFilter = THREE.LinearFilter;
  noise.minFilter = THREE.LinearMipmapLinearFilter;
  noise.generateMipmaps = true;
  noise.anisotropy = 4;
  noise.needsUpdate = true;
  return noise;
}

/** Drop-in for `mx_noise_float(p)` with a vec2 (about -1..1). */
export const bakedNoise = (p: N): N => (texture as N)(noiseTexture(), p.div(CELLS)).x;

/**
 * The same for noise magnified on screen (cells of a meter and more), where plain bilinear filtering would show its
 * creases: eases between texels, so the result is smooth.
 */
export const smoothBakedNoise = (p: N): N => {
  const at: N = p.mul(TEXELS_PER_CELL).add(0.5);
  const f: N = fract(at);
  const eased: N = floor(at).add(f.mul(f).mul(f.mul(-2).add(3))).sub(0.5);
  return (texture as N)(noiseTexture(), eased.div(SIZE)).level(0).x;
};
