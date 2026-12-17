// TSL half of the player teleport effect: five selectable arrival shaders, sampled in bind space
// (`deathPos`, baked for the death dissolve) so face, hair and body share one coordinate system.
// A debug panel (apps/sandbox/src/teleport-panel.ts) lets you preview each style live.
//
// Styles:
//   glitch-scan    horizontal strips / tearing scan bands, orange with cyan split accents
//   scan-sweep     a clean hot scan band sweeping feet → head with holo trail, scanlines and rim
//   ember-burn     white-hot ember edge burning upward through ragged noise, embers behind it
//   static-flux    noisy pixel-static blocks assembling and flickering across the silhouette
//   phase-ripple   concentric holographic ripples moving out from the torso with a fresnel rim

import {
  abs,
  attribute,
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  mix,
  normalViewGeometry,
  positionViewDirection,
  pow,
  sin,
  smoothstep,
  step,
  vec3,
} from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export interface TeleportStyle {
  id: string;
  name: string;
  blurb: string;
  /** Seconds the player effect lasts for this style. */
  duration: number;
}

export const TELEPORT_STYLES = [
  {
    id: 'glitch-scan',
    name: 'Glitch Scan',
    blurb: 'Horizontal scan bands tear and flicker (orange / cyan split) while the body assembles in strips.',
    duration: 0.62,
  },
  {
    id: 'scan-sweep',
    name: 'Scan Sweep',
    blurb: 'A clean hot light band sweeps from boots to head with a soft holo trail, scanlines and rim glow.',
    duration: 0.66,
  },
  {
    id: 'ember-burn',
    name: 'Ember Burn',
    blurb: 'A white-hot ember edge burns up from the boots through ragged fire noise, leaving glowing embers.',
    duration: 0.7,
  },
  {
    id: 'static-flux',
    name: 'Static Flux',
    blurb: 'The silhouette breaks into flickering static blocks and noisy pixels before fading out.',
    duration: 0.62,
  },
  {
    id: 'phase-ripple',
    name: 'Phase Ripple',
    blurb: 'Concentric holographic ripples travel out from the torso with shimmering bands and a bright rim.',
    duration: 0.72,
  },
] as const satisfies readonly TeleportStyle[];

export type TeleportStyleId = (typeof TELEPORT_STYLES)[number]['id'];
export const TELEPORT_STYLE_IDS: readonly TeleportStyleId[] = TELEPORT_STYLES.map((s) => s.id);

/** Default style until changed in the preview panel (saved in localStorage). */
export const DEFAULT_TELEPORT_STYLE: TeleportStyleId = 'phase-ripple';

export function getTeleportStyle(id: string | null | undefined): (typeof TELEPORT_STYLES)[number] | undefined {
  return TELEPORT_STYLES.find((s) => s.id === id);
}

export interface TeleportSkinUniforms {
  /** 0..1 progress since teleport; 1 = idle/inactive. */
  t: N;
  /** Style index into TELEPORT_STYLES (0..4). */
  mode: N;
  /** Teleporter color (linear THREE.Color uniform). */
  color: N;
}

const hash3 = (x: N, y: N, z: N): N =>
  fract(sin(x.mul(12.9898).add(y.mul(78.233)).add(z.mul(37.719))).mul(43758.5453));
const hash1 = (v: N): N => fract(sin(v.mul(127.1).add(311.7)).mul(43758.5453));

/** Per-fragment visibility (1 = solid) and additive shell glow for the active teleport style. */
export function teleportSkinSample(u: TeleportSkinUniforms) {
  const p: N = attribute('deathPos', 'vec3');
  const t: N = clamp(u.t, 0.0, 1.0);
  const mode: N = u.mode;
  const c: N = u.color;
  const hot: N = mix(c, vec3(1.0, 0.95, 0.85), 0.65);
  const cyan: N = vec3(0.3, 0.85, 1.0);
  const y: N = p.y.div(1.95);
  const fres: N = pow(float(1).sub(abs(dot(normalViewGeometry, positionViewDirection))).clamp(0.0, 1.0), 2.4);
  // Shared fade-in / hold / fade-out envelope (zero at t = 0 and t = 1).
  const env: N = smoothstep(0.0, 0.05, t).mul(float(1).sub(smoothstep(0.6, 1.0, t)));
  const done: N = step(0.995, t); // fully idle

  // --- 0: Glitch Scan -------------------------------------------------------
  const gRow: N = floor(y.mul(26));
  const gRowH: N = hash1(gRow);
  const gTick: N = floor(t.mul(24));
  const gScan: N = sin(p.y.mul(150).sub(t.mul(85))).mul(0.5).add(0.5);
  const gFlash: N = step(0.56, hash1(gRow.add(gTick.mul(3.7)))).mul(step(0.3, gRowH));
  const gFront: N = smoothstep(0.0, 0.62, t).mul(1.3).sub(0.15);
  const gSweep: N = float(1).sub(smoothstep(0.0, 0.055, y.sub(gFront).abs()));
  const gCol: N = mix(mix(c, cyan, step(0.84, gRowH)), hot, gSweep);
  const gGlow: N = gCol
    .mul(gFlash.mul(gScan.mul(0.6).add(0.5)).mul(1.15).add(gSweep.mul(2.3)).add(gScan.mul(0.18)).add(fres.mul(0.45)))
    .mul(env);
  const gVis: N = mix(step(gRowH, t.mul(3.6)), float(1), step(0.27, t));

  // --- 1: Scan Sweep --------------------------------------------------------
  const sFront: N = smoothstep(0.0, 0.72, t).mul(1.34).sub(0.17);
  const sDist: N = y.sub(sFront).abs();
  const sBand: N = float(1).sub(smoothstep(0.0, 0.095, sDist));
  const sCore: N = float(1).sub(smoothstep(0.0, 0.026, sDist));
  const sTrail: N = smoothstep(sFront.sub(0.5), sFront, y).mul(float(1).sub(smoothstep(sFront, sFront.add(0.06), y)));
  const sLines: N = sin(p.y.mul(95).add(t.mul(35))).mul(0.5).add(0.5);
  const sGlow: N = c
    .mul(sTrail.mul(0.38).add(sLines.mul(0.12)).add(fres.mul(0.85)))
    .add(hot.mul(sBand.mul(1.9)))
    .add(vec3(1.0, 1.0, 1.0).mul(sCore.mul(1.5)))
    .mul(env);
  const sVis: N = float(1);

  // --- 2: Ember Burn --------------------------------------------------------
  const eFine: N = hash3(floor(p.x.mul(42)), floor(p.y.mul(42)), floor(p.z.mul(42)));
  const eCoarse: N = hash3(floor(p.x.mul(13)), floor(p.y.mul(13)), floor(p.z.mul(13)));
  const eM: N = y.add(eCoarse.sub(0.5).mul(0.34)).add(eFine.sub(0.5).mul(0.12));
  const eFront: N = t.mul(1.38).sub(0.1);
  const eEdge: N = float(1).sub(smoothstep(0.0, 0.09, eM.sub(eFront).abs()));
  const eBehind: N = smoothstep(eFront.sub(0.5), eFront, eM).mul(float(1).sub(step(eFront, eM)));
  const eNoise: N = hash3(floor(p.x.mul(28)), floor(p.y.mul(28)), floor(p.z.mul(28)));
  const eFlick: N = sin(t.mul(115).add(eNoise.mul(20))).mul(0.25).add(0.85);
  const eCol: N = mix(c, vec3(1.0, 0.84, 0.32), eEdge.mul(0.72));
  const eGlow: N = eCol.mul(eEdge.mul(2.5).add(eBehind.mul(0.85)).add(eBehind.mul(eNoise).mul(0.35))).mul(eFlick).mul(env);
  const eVis: N = mix(step(eM, eFront), float(1), step(1.0, eFront));

  // --- 3: Static Flux -------------------------------------------------------
  const fFine: N = hash3(floor(p.x.mul(46)), floor(p.y.mul(46)), floor(p.z.mul(46)));
  const fTick: N = floor(t.mul(26));
  const fNoiseA: N = hash3(floor(p.x.mul(52)).add(fTick.mul(1.3)), floor(p.y.mul(52)), floor(p.z.mul(52)));
  const fNoiseB: N = hash3(floor(p.x.mul(19)), floor(p.y.mul(19)).add(fTick.mul(2.1)), floor(p.z.mul(19)));
  const fBlock: N = step(0.6, hash3(floor(p.x.mul(17)), floor(p.y.mul(24)), floor(p.z.mul(17)).add(fTick)));
  const fRow: N = step(0.78, hash1(floor(p.y.mul(30)).add(fTick.mul(5.3))));
  const fReveal: N = clamp(t.mul(2.4), 0.0, 1.0);
  const fVis: N = step(fFine, fReveal);
  const fGlow: N = mix(c, hot, fNoiseA)
    .mul(fBlock.mul(0.75).add(fRow.mul(1.35)).add(fNoiseB.mul(0.5)).add(fres.mul(0.35)))
    .mul(env);

  // --- 4: Phase Ripple ------------------------------------------------------
  const prR: N = length(vec3(p.x, p.y.sub(1.05), p.z));
  const prRing: N = sin(prR.mul(42).sub(t.mul(56))).mul(0.5).add(0.5);
  const prBand: N = prRing.pow(5);
  const prShimmer: N = sin(y.mul(9).sub(t.mul(26))).mul(0.5).add(0.5);
  const prGlow: N = mix(c, hot, prBand.mul(0.55)).mul(prBand.mul(2.1).add(prShimmer.mul(0.22)).add(fres.mul(1.25))).mul(env);
  const prVis: N = float(1);

  // Select the active style (uniform, so one shader covers them all).
  const visArr: N[] = [gVis, sVis, eVis, fVis, prVis];
  const glowArr: N[] = [gGlow, sGlow, eGlow, fGlow, prGlow];
  let visible: N = visArr[0];
  let glow: N = glowArr[0];
  for (let i = 1; i < visArr.length; i++) {
    const sel: N = step(mode.sub(i).abs(), 0.5);
    visible = mix(visible, visArr[i], sel);
    glow = mix(glow, glowArr[i], sel);
  }
  // Idle (t = 1): no glow, fully solid regardless of the style's materialize math.
  visible = mix(visible, float(1), done);
  glow = glow.mul(float(1).sub(done));
  return { visible, glow };
}
