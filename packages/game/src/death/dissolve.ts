// TSL half of the player derez shader. See styles.ts for the seven masks and their plain-JS twins.
// `deathPos` is a static per-vertex attribute in bind/figure space (metres, feet at y = 0, head ~1.9), baked in
// PlayerAvatar.load(). Using it instead of the skinned position means face, hair and body all dissolve in one
// shared coordinate system even though their own geometry lives in different bone-local spaces.

import { attribute, clamp, float, mix, sin, smoothstep, step, vec3 } from 'three/tsl';
import { hashCell1, hashCell3 } from '@game/engine';

// three's TSL typings struggle with deep vector chains.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

// Integer cell hashes (mirrored by cpuHashCell* in styles.ts: keep the two in sync).
const hash3 = (x: N, y: N, z: N): N => hashCell3(x, y, z);
const hash1 = (v: N): N => hashCell1(v);

/** Dissolve mask 0..1 for every style at bind-space point `p`, selected by `mode` (0..6). */
export function deathMask(mode: N, p: N): N {
  const x: N = p.x, y: N = p.y, z: N = p.z;
  const h: N = clamp(y.div(1.9), 0, 1);
  const fine: N = hash3(
    x.mul(46).floor(), y.mul(46).floor(), z.mul(46).floor(),
  );
  const coarse: N = hash3(
    x.mul(11).floor(), y.mul(11).floor(), z.mul(11).floor(),
  );
  const rowHash: N = hash1(h.mul(22).floor());
  const col: N = hash3(x.mul(18).floor(), float(0), z.mul(18).floor());
  const chunk: N = hash3(x.mul(10).floor(), y.mul(10).floor(), z.mul(10).floor());
  const d: N = clamp(p.sub(vec3(0, 1.08, 0.03)).length().div(0.95), 0, 1);

  const m0: N = clamp(h.add(fine.sub(0.5).mul(0.28)).add(coarse.sub(0.5).mul(0.08)), 0, 1); // cube-collapse
  const m1: N = clamp(h.mul(0.7).add(col.mul(0.3)).add(fine.sub(0.5).mul(0.06)), 0, 1); // void-uplift
  const m2: N = clamp(h.oneMinus().mul(0.55).add(rowHash.mul(0.45)).add(fine.sub(0.5).mul(0.03)), 0, 1); // glitch-tear
  const m3: N = clamp(d.mul(0.78).add(coarse.sub(0.5).mul(0.55)).add(fine.sub(0.5).mul(0.12)).add(0.1), 0, 1); // bit-burn
  const m4: N = clamp(fine.mul(0.68).add(rowHash.mul(0.2)).add(h.mul(0.12)), 0, 1); // signal-static
  const m5: N = clamp(h.oneMinus().mul(0.72).add(col.mul(0.28)).add(fine.sub(0.5).mul(0.05)), 0, 1); // stack-overflow
  const m6: N = clamp(chunk.mul(0.7).add(d.mul(0.3)), 0, 1); // memory-shard
  const masks: N[] = [m0, m1, m2, m3, m4, m5, m6];
  let m: N = masks[0];
  for (let i = 1; i < masks.length; i++) m = mix(m, masks[i], step(mode.sub(i).abs(), 0.5));
  return m;
}

export interface DeathUniforms {
  /** 0..1 dissolve progress. */
  t: N;
  /** Mask id 0..6. */
  mode: N;
  glowA: N;
  glowB: N;
  power: N;
  edge: N;
  bias: N;
}

/** Per-fragment visibility (0/1) and edge glow for the current dissolve. */
export function deathSample(u: DeathUniforms) {
  const p: N = attribute('deathPos', 'vec3');
  const m: N = deathMask(u.mode, p);
  const threshold: N = u.t.mul(u.bias.mul(2).add(1)).sub(u.bias);
  const visible: N = step(threshold, m);
  const edge: N = visible.mul(smoothstep(threshold, threshold.add(u.edge), m).oneMinus());
  // Two-tone edge: glowA low on the body, glowB high, with a little ripple so the rim isn't a flat contour.
  const band: N = clamp(p.y.div(1.9).sub(0.3).add(sin(p.x.mul(31).add(p.z.mul(17))).mul(0.06)), 0, 1);
  const glow: N = mix(u.glowA, u.glowB, band).mul(u.power);
  return { visible, edge, glow };
}
