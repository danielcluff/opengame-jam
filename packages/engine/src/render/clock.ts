// Periodic TSL clocks. three's built-in `time` node grows without bound; after a long session
// the float uniform loses fraction precision and small oscillators/dash phases stall or jitter.
// These uniforms wrap `frame.time` in JS double precision before uploading, so the shader value
// always stays small and the motion repeats exactly.

import { renderGroup, uniform } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Time that wraps every `period` seconds (JS-side modulo, float32-safe). */
export function loopTime(period: number): N {
  const p = Math.max(1e-4, period);
  return uniform(0).setGroup(renderGroup).onRenderUpdate((frame: { time: number }) => frame.time % p);
}

/**
 * Wrapped phase (radians, 0..2π) for an oscillator at `radiansPerSecond`.
 * Use directly inside sin()/cos() in place of `time * radiansPerSecond`.
 */
export function oscTime(radiansPerSecond: number): N {
  const rate = Math.max(1e-6, Math.abs(radiansPerSecond));
  return uniform(0).setGroup(renderGroup).onRenderUpdate((frame: { time: number }) => (frame.time * rate) % (Math.PI * 2));
}

/** Wrapped phase (cycles, 0..1) for a linear cycle rate in cycles per second. */
export function cycleTime(cyclesPerSecond: number): N {
  const rate = Math.max(1e-6, Math.abs(cyclesPerSecond));
  return uniform(0).setGroup(renderGroup).onRenderUpdate((frame: { time: number }) => (frame.time * rate) % 1);
}
