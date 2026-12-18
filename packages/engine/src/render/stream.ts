// Stream surface (surf ramp `shader: 'stream'`): a luminous, softly flowing data-stream body in the ramp's color.
// Unlike glass it does not refract the scene: two scrolling layers of the baked tileable noise make broad smoky
// violet ribbons travel along the curve, with a bright grazing-angle rim and a soft skate pulse. No painted line
// patterns and no separate edge lines / rail tubes, so a twisted star stream reads as one glowing volume instead
// of a cage of wires. Fog fades into alpha so distant streams melt into the sky.
//
// Needs the surf-ramp geometry attributes `uv` (meters: along the curve, around the profile) and `flow` (see
// buildSurfRamp); color per mesh via setTint() and flow speed via `userData.glassDrift` (surfRamp `drift`).

import * as THREE from 'three/webgpu';
import {
  attribute,
  clamp,
  float,
  fract,
  mix,
  smoothstep,
  texture as textureSample,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { fogAmount } from './atmosphere';
import { cycleTime, loopTime } from './clock';
import { glassWarpTexture } from './glass';
import { SKATE_PULSE, fresnel, objectTint } from './materials';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Tuning for the stream shader (live: edit values). */
export const streamLook = {
  /** Flow speed multiplier on top of the ramp's `drift` (1 = default; 0 = no motion). */
  speed: uniform(1),
  /** Brightness of the dark tinted body. */
  body: uniform(0.5),
  /** Brightness of the broad flowing ribbons. */
  ribbons: uniform(0.95),
  /** Brightness of the grazing-angle luminous rim. */
  rim: uniform(0.9),
  /** Skate pulse brightness. */
  pulse: uniform(0.32),
  /** Base opacity of the surface (0..1); ribbons and rim add a little. */
  opacity: uniform(0.86),
};

const streamMats = new Map<string, THREE.MeshBasicNodeMaterial>();
const driftClock = loopTime(3600);
const streamPulseClock = cycleTime(SKATE_PULSE.speed / (SKATE_PULSE.spacing * 2.0));

/**
 * Shared stream material, one per skate variant. Color per mesh from setTint; flow speed per mesh from
 * `userData.glassDrift` (0 = still, default 1).
 */
export function sharedStreamSurface(opts: { skate?: boolean } = {}) {
  const key = String(!!opts.skate);
  let m = streamMats.get(key);
  if (!m) {
    m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true;
    m.depthWrite = true;
    m.blending = THREE.NormalBlending;
    m.fog = false; // fades in alpha (see below), so it melts into the sky instead of glowing through the haze
    const tint: N = objectTint();
    const uvq: N = attribute('uv', 'vec2');
    const drift: N = (uniform(1) as N).onObjectUpdate(
      ({ object }: { object?: THREE.Object3D }) => object?.userData.glassDrift ?? 1,
    );
    const t: N = driftClock.mul(drift).mul(streamLook.speed);

    // uv.x = meters along the curve, uv.y = meters around the profile. Stretch the noise along the curve for
    // long soft ribbons; the second layer scrolls faster and is warped by the first.
    const q: N = vec2(uvq.x.div(30), uvq.y.div(17));
    const w1: N = textureSample(glassWarpTexture(), q.add(vec2(t.mul(-0.075), 0))).rg.sub(0.5).mul(2);
    const w2: N = textureSample(
      glassWarpTexture(),
      q.mul(vec2(2.1, 1.4)).add(vec2(w1.y.mul(0.08), t.mul(-0.14))),
    ).rg.sub(0.5).mul(2);

    // Broad smoky ribbons + faint haze, all smooth thresholds (no hard lines).
    const ribbon: N = smoothstep(0.16, 0.78, w2.r.mul(0.62).add(w1.r.mul(0.52)).add(0.06));
    const shimmer: N = smoothstep(0.4, 0.95, w2.g.mul(0.55).add(w1.g.mul(0.55)).add(0.05));
    const haze: N = smoothstep(-0.45, 0.62, w1.g.mul(0.62).add(w2.g.mul(0.32)));

    const deep: N = tint.mul(0.24).mul(streamLook.body);
    const mid: N = tint.mul(0.95).add(vec3(0.04, 0.012, 0.07));
    const light: N = tint.mul(1.05).add(vec3(0.42, 0.28, 0.55));
    const fres: N = fresnel(3.0);

    let col: N = mix(deep, mid, haze.mul(0.7));
    col = col.add(light.mul(ribbon.mul(streamLook.ribbons)));
    col = col.add(mid.mul(shimmer.mul(0.3)));
    col = col.add(mix(light, tint, 0.35).mul(fres.mul(streamLook.rim)));

    if (opts.skate) {
      const flow: N = attribute('flow', 'float');
      const spacing: N = float(SKATE_PULSE.spacing * 2.0);
      const s: N = fract(flow.div(spacing).sub(streamPulseClock));
      // Soft comet: a broad bright head with a long fade, not a thin stripe.
      const pulse: N = smoothstep(0.45, 0.9, s).mul(float(1).sub(smoothstep(0.9, 1.0, s)));
      col = col.add(light.mul(pulse.mul(streamLook.pulse)));
    }

    const fog: N = fogAmount;
    const alpha: N = clamp(
      streamLook.opacity.add(ribbon.mul(0.08)).add(fres.mul(0.12)).sub(fog.mul(0.85)),
      0.0,
      1.0,
    );
    m.colorNode = col;
    m.opacityNode = alpha;
    m.userData.shared = true;
    streamMats.set(key, m);
  }
  return m;
}
