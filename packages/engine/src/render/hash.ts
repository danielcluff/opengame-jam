// Integer cell hashes shared by TSL shaders and CPU-side mirrors.
//
// The old `fract(sin(dot(cell, k)) * 43758.5453)` trick is not a hash: on many GPUs sin() is
// approximated with low precision, so neighbouring cells correlate or repeat. These use an
// explicit PCG-style integer mix on 32-bit integer cell coordinates instead. The same math is
// exported for JS (cpuHash*) so CPU-side masks (death debris scheduling) stay pixel-compatible.

import { float, uint } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Offsets floored coordinates so negative cells convert cleanly to uint. */
const CELL_OFFSET = 65536;
const MIX_A = 374761393;
const MIX_B = 668265263;
const MIX_C = 1442695041;

const cell = (v: N): N => float(v).floor().add(CELL_OFFSET).toUint();

/** PCG-style 32-bit integer hash in [0, 1) from a uint node. */
export function pcgHash(seed: N): N {
  const state = seed.mul(uint(747796405)).add(uint(2891336453));
  const word = state.shiftRight(state.shiftRight(28).add(4)).bitXor(state).mul(uint(277803737));
  const result = word.shiftRight(22).bitXor(word);
  return result.toFloat().mul(1 / 4294967296);
}

/** Integer hash of one grid cell (floored coordinate) to 0..1. */
export const hashCell1 = (x: N): N => pcgHash(cell(x));

/** Integer hash of a 2D grid cell (floored coordinates) to 0..1. */
export const hashCell2 = (x: N, y: N): N =>
  pcgHash(cell(x).mul(uint(MIX_A)).add(cell(y).mul(uint(MIX_B))));

/** Integer hash of a 3D grid cell (floored coordinates) to 0..1. */
export const hashCell3 = (x: N, y: N, z: N): N =>
  pcgHash(cell(x).mul(uint(MIX_A)).add(cell(y).mul(uint(MIX_B))).add(cell(z).mul(uint(MIX_C))));

/** Integer PCG mix (JS mirror of `pcgHash`). Keeps float32 rounding of the final uint-to-float. */
export function cpuPcgHash(seed: number): number {
  const state = (Math.imul(seed >>> 0, 747796405) + 2891336453) >>> 0;
  const shifted = (state >>> ((state >>> 28) + 4)) ^ state;
  const word = Math.imul(shifted >>> 0, 277803737) >>> 0;
  const result = ((word >>> 22) ^ word) >>> 0;
  return Math.fround(result) / 4294967296;
}

const cellCpu = (v: number) => (Math.floor(v) + CELL_OFFSET) >>> 0;

export function cpuHashCell1(x: number): number {
  return cpuPcgHash(cellCpu(x));
}

export function cpuHashCell2(x: number, y: number): number {
  return cpuPcgHash((Math.imul(cellCpu(x), MIX_A) + Math.imul(cellCpu(y), MIX_B)) >>> 0);
}

export function cpuHashCell3(x: number, y: number, z: number): number {
  return cpuPcgHash(
    (Math.imul(cellCpu(x), MIX_A) + Math.imul(cellCpu(y), MIX_B) + Math.imul(cellCpu(z), MIX_C)) >>> 0,
  );
}

/** Hash of an arbitrary scalar seed (keeps fractional bits; for CPU-side effect randomness). */
export function cpuHashSeed(v: number): number {
  // Quantize to 1/65536 so fractional seeds (ticks + random phase) stay distinct, then mix.
  const q = Math.floor(v * 65536) | 0;
  return cpuPcgHash(Math.imul(q, 2654435761) >>> 0);
}
