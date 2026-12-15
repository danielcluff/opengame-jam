// Speed overlays in the post pass (sense of speed). Each effect has its own weight uniform (0 = off), so they can be
// layered and switched live without new shader variants; `speedPost.amount` (0..1, from the player's speed) scales
// all of them. The game side (packages/game/src/speedfx.ts) drives the uniforms and owns the 3D/camera effects.
//
//   lines    anime speed lines: thin radial streaks near the screen edges, flowing out from the focus
//   blur     zoom blur toward the focus (the point on screen the player is moving toward)
//   chroma   chromatic aberration: color channels pulled apart radially, more toward the edges
//   vignette screen edges darken (tunnel vision)
//   glow     neon glow creeping in from the screen edges, cyan to magenta
//   scan     digital glitch: scanlines and torn rows near the edges (the mind-world's data stream)

import { Fn, If, Loop, atan, cos, float, fract, hash, length, max, mix, screenSize, screenUV, sin, smoothstep, step, uniform, vec2, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export const speedPost = {
  /** Overall intensity 0..1 (the game sets it from speed). */
  amount: uniform(0),
  /** Where on screen (screen UV, y down) the player is heading: blur and lines flow out from here. */
  focus: uniform(new THREE.Vector2(0.5, 0.5)),
  time: uniform(0),
  lines: uniform(0),
  blur: uniform(0),
  chroma: uniform(0),
  vignette: uniform(0),
  glow: uniform(0),
  scan: uniform(0),
};

const BLUR_TAPS = 8;

/**
 * The speed overlays over the scene color. `color` is the scene pass texture (sampled at other UVs for blur,
 * aberration and torn rows); `add` is light added after (bloom), blurred with nothing.
 */
export function speedOverlay(color: N, add: N): N {
  const u = speedPost;
  return Fn(() => {
    const amt: N = u.amount;
    const uv: N = screenUV;
    const aspect: N = screenSize.x.div(screenSize.y);
    const centered: N = uv.sub(0.5).mul(vec2(aspect, 1));
    const rc: N = length(centered).mul(1.6); // ~1 at the left/right edge midpoints, more in the corners

    // Torn rows (scan): a few row bands slide sideways, only near the edges
    const band: N = hash(float(uv.y.mul(48).floor()).add(fract(u.time.mul(13).floor().mul(0.137)).mul(997)));
    const tear: N = step(0.88, band).mul(smoothstep(0.35, 0.95, rc)).mul(u.scan).mul(amt);
    const base: N = uv.add(vec2(band.sub(0.5).mul(0.05).mul(tear), 0));

    // Zoom blur + chromatic aberration: taps toward the focus, channels at different radial scales
    const toF: N = base.sub(u.focus);
    const blurK: N = amt.mul(u.blur).mul(0.12);
    const chromaK: N = amt.mul(u.chroma).mul(0.025).mul(smoothstep(0.15, 1.1, rc));
    const sum: N = vec3(0).toVar();
    // Uniform branch: off (or standing still) costs one sample
    If(blurK.add(chromaK).greaterThan(0), () => {
      Loop(BLUR_TAPS, ({ i }: { i: N }) => {
        const t: N = float(i).div(BLUR_TAPS - 1);
        const s: N = float(1).sub(blurK.mul(t));
        const r: N = color.sample(u.focus.add(toF.mul(s.add(chromaK)))).r;
        const g: N = color.sample(u.focus.add(toF.mul(s))).g;
        const b: N = color.sample(u.focus.add(toF.mul(s.sub(chromaK)))).b;
        sum.addAssign(vec3(r, g, b));
      });
      sum.divAssign(BLUR_TAPS);
    }).Else(() => {
      sum.assign(color.sample(base).rgb);
    });
    const c: N = sum.add(add.rgb).toVar();

    // Scanlines + cyan tint on torn rows
    const lineDark: N = sin(uv.y.mul(screenSize.y).mul(1.6)).mul(0.5).add(0.5);
    c.mulAssign(float(1).sub(lineDark.mul(0.3).mul(u.scan).mul(amt).mul(smoothstep(0.2, 0.9, rc))));
    c.addAssign(vec3(0.0, 0.6, 0.8).mul(tear).mul(0.9));

    // Speed lines: random spokes around the focus, dashes flowing outward, only toward the edges
    const d: N = uv.sub(u.focus).mul(vec2(aspect, 1));
    const rf: N = length(d);
    const ang: N = atan(d.y, d.x).div(Math.PI * 2).add(0.5).mul(220);
    const spoke: N = ang.floor();
    const h: N = hash(spoke.add(17.3));
    const across: N = fract(ang).sub(0.5).abs(); // 0 at the spoke's middle
    const thin: N = smoothstep(0.32, 0.0, across);
    const dash: N = smoothstep(0.55, 0.0, fract(rf.mul(1.4).sub(u.time.mul(h.mul(2.5).add(2.5))).add(h.mul(9.1))).sub(0.5).abs().mul(2));
    const live: N = step(0.72, hash(spoke.add(u.time.mul(3).floor().mul(0.31))));
    const edge: N = smoothstep(0.35, 0.95, rf);
    const linesA: N = thin.mul(dash).mul(live).mul(edge).mul(u.lines).mul(amt).mul(1.4);
    c.assign(mix(c, vec3(0.9, 1.0, 1.0).mul(1.6), linesA.clamp(0, 0.85)));

    // Neon edge glow (rounded square falloff), hue drifting cyan → magenta, a quick shimmer
    const sq: N = max(uv.x.sub(0.5).abs(), uv.y.sub(0.5).abs()).mul(2);
    const glowA: N = smoothstep(0.72, 1.05, max(sq, rc.mul(0.8))).mul(u.glow).mul(amt);
    const hue: N = sin(u.time.mul(1.3).add(uv.y.mul(3))).mul(0.5).add(0.5);
    const shimmer: N = cos(u.time.mul(23)).mul(0.1).add(0.9);
    c.addAssign(mix(vec3(0.0, 0.7, 1.0), vec3(1.0, 0.05, 0.75), hue).mul(glowA).mul(shimmer).mul(0.45));

    // Vignette
    c.mulAssign(float(1).sub(smoothstep(0.45, 1.25, rc).mul(0.75).mul(u.vignette).mul(amt)));
    return vec4(c, 1);
  })();
}
