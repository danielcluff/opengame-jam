// Small TSL math guards.

import { length, max } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/**
 * Normalize with a floor on the length: normalizing a zero vector (opposite light/view vectors
 * for a half-vector, a degenerate normal, a ray that lands on the camera) produces NaN and
 * smears through bloom/blur. Returns zero for a zero input rather than NaN.
 */
export const safeNormalize = (v: N): N => v.div(max(length(v), 1e-6));
