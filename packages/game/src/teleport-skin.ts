// TSL half of the player teleport effect: an orange voxel-pixel shell that covers the player's skin,
// assembles the body bottom-to-top out of blocks for a moment, sweeps a hot scan band up and fades.
// Sampled in bind-space (`deathPos`, baked for the death dissolve) so face, hair and body share one
// coordinate system.

import { attribute, clamp, float, floor, fract, max, mix, sin, smoothstep, step } from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Seconds the player teleport shell lasts. */
export const TELEPORT_SKIN_DURATION = 0.55;

export interface TeleportSkinUniforms {
  /** Seconds since the last teleport (>= TELEPORT_SKIN_DURATION = inactive). */
  t: N;
  /** Teleporter color (linear THREE.Color uniform). */
  color: N;
}

const hash3 = (x: N, y: N, z: N): N =>
  fract(sin(x.mul(12.9898).add(y.mul(78.233)).add(z.mul(37.719))).mul(43758.5453));

/** Per-fragment visibility (pixel-block materialize at the start) and orange shell glow. */
export function teleportSkinSample(u: TeleportSkinUniforms) {
  const p: N = attribute('deathPos', 'vec3');
  const dur = float(TELEPORT_SKIN_DURATION);
  const active: N = float(1).sub(step(dur, u.t)); // 1 while t < duration (initial t = duration = inactive)
  const prog: N = clamp(u.t.div(dur), 0.0, 1.0);
  // Fast fade-in, hold, slower fade-out (0 after the duration).
  const env: N = smoothstep(0.0, 0.05, prog).mul(float(1).sub(smoothstep(0.6, 1.0, prog))).mul(active);

  // Pixel blocks in bind space: cube-cell hash + glowing cell seams.
  const vox: N = float(0.085);
  const q: N = p.div(vox);
  const cell: N = floor(q);
  const f: N = fract(q);
  const h: N = hash3(cell.x, cell.y, cell.z);
  const gx: N = smoothstep(0.34, 0.5, f.x.sub(0.5).abs());
  const gy: N = smoothstep(0.34, 0.5, f.y.sub(0.5).abs());
  const gz: N = smoothstep(0.34, 0.5, f.z.sub(0.5).abs());
  const lines: N = max(gx, max(gy, gz));

  // Hot scan band sweeping up the body, plus a brief full-body flash on arrival.
  const hf: N = p.y.div(1.95);
  const scanPos: N = prog.mul(1.35).sub(0.1);
  const scan: N = float(1).sub(smoothstep(0.0, 0.14, hf.sub(scanPos).abs()));
  const flash: N = float(1).sub(smoothstep(0.0, 0.14, prog)).mul(0.6);
  const flick: N = float(0.8).add(sin(u.t.mul(95.0).add(h.mul(18.0))).mul(0.2));

  const shell: N = float(0.55).add(h.mul(0.75)).add(lines.mul(1.15)).add(scan.mul(1.5)).add(flash);
  const glow: N = u.color.mul(shell.mul(env).mul(flick).mul(0.82));

  // Materialize: block cells pop in bottom-to-top over the first 30% of the effect.
  const front: N = smoothstep(0.0, 0.3, prog).mul(1.2);
  const yv: N = hf.add(h.sub(0.5).mul(0.18));
  const assembling: N = step(yv, front); // 1 once the front has passed this cell
  const done: N = step(0.3, prog);
  const visible: N = mix(assembling, float(1), done.add(float(1).sub(active)).clamp(0.0, 1.0));

  return { visible, glow };
}
