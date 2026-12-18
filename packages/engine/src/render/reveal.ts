// Flag-gated cloak reveal shared by stream ramps and the things built on them (surfRamp `revealFlag`).
//
// A per-object reveal progress (0..1 in `object.userData.reveal`) drives a front that sweeps along the
// curve: pixels ahead of it are hidden, pixels behind it are normal, and a shimmering Fresnel band
// travels at the front so the player can watch the path appear up to its end. `userData.revealOn` switches
// the effect on for one mesh (unset = a normal always-visible ramp), `userData.revealLength` is the curve
// length in meters. Everything is per-object uniforms read on update, so the materials stay shared.

import type * as THREE from 'three/webgpu';
import { abs, exp, float, mix, sin, smoothstep, step, uniform } from 'three/tsl';
import { loopTime } from './clock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Live tuning for the reveal front (all uniforms: edit `.value`). */
export const rampRevealLook = {
  /** How far before the first point the front starts / past the last point it finishes, in meters (4 = hidden at 0). */
  lead: uniform(4),
  /** Softness of the reveal cutoff in meters. */
  edge: uniform(0.9),
  /** Width of the bright shimmer band around the front in meters. */
  band: uniform(12),
  /** Brightness of the reveal-front glow. */
  intensity: uniform(2.2),
  /** Shimmer streaks along the curve: frequency (1/m), drift speed (m/s) and phase change around the profile. */
  sparkFreq: uniform(0.22),
  sparkSpeed: uniform(16),
  sparkAcross: uniform(0.55),
};

const revealClock = loopTime(3600);

function objectNumber(key: string, fallback: number): N {
  const u: N = uniform(fallback);
  return u.onObjectUpdate(({ object }: { object?: THREE.Object3D }) => {
    const v = object?.userData[key];
    return typeof v === 'number' ? v : fallback;
  });
}

function objectFlag(key: string): N {
  const u: N = uniform(0);
  return u.onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData[key] ? 1 : 0));
}

export interface RevealNodes {
  /** 0..1 visibility multiplier for the normal surface (1 when no reveal is active). */
  mask: N;
  /** Additive color for the traveling shimmering Fresnel front. */
  glow: N;
  /** Extra opacity for the front glow (for normal-blended surfaces). */
  glowAlpha: N;
}

/**
 * Build the reveal nodes for a surface parameterized by `along` (meters from the ramp's first point) and
 * `across` (around the profile), with the surface's Fresnel term and light color.
 */
export function revealSurface(along: N, across: N, fres: N, light: N): RevealNodes {
  const on = objectFlag('revealOn');
  const progress = objectNumber('reveal', 1);
  const length = objectNumber('revealLength', 0);
  const front = progress.mul(length.add(rampRevealLook.lead.mul(2))).sub(rampRevealLook.lead);
  const d = along.sub(front);
  const shown = float(1).sub(smoothstep(rampRevealLook.edge.negate(), rampRevealLook.edge, d));
  const mask = mix(float(1), shown, on);
  // The band is only active while the front is sweeping (not before it starts or once it has finished).
  const active = step(float(0.0001), progress).mul(float(1).sub(step(float(0.9999), progress)));
  const band = exp(abs(d).div(rampRevealLook.band).negate());
  const wave = sin(along.mul(rampRevealLook.sparkFreq).add(across.mul(rampRevealLook.sparkAcross)).sub(revealClock.mul(rampRevealLook.sparkSpeed)));
  const sparkle = smoothstep(float(0.2), float(0.9), wave.mul(0.5).add(0.5)).mul(0.65).add(0.35);
  const rim = fres.mul(1.3).add(0.55);
  const glow = light.mul(band).mul(active).mul(on).mul(sparkle).mul(rim).mul(rampRevealLook.intensity);
  const glowAlpha = band.mul(active).mul(on).mul(sparkle).mul(0.85);
  return { mask, glow, glowAlpha };
}
