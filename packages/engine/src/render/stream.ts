// Stream surface (surf ramp `shader: 'stream'`): a frozen data stream (garbage collection concept art). A dark,
// see-through tinted body with faint flowing haze, a crisp glowing line along every ridge (the profile's sharp
// corners: the tips of a star stream) and a soft fresnel glow hugging each ridge, stronger at grazing angles. The
// faces themselves stay dim, so the stream reads as a translucent volume outlined by its spiralling ridges, with the
// cubes inside (render/streamCubes.ts) showing through. Streams do not self-fade with distance fog: in-level streams
// and the 3D skybox streams stay the same material at any range.
//
// Needs the surf-ramp geometry attributes `uv` (meters: along the curve, around the profile), `edge` (meters to the
// face's two bounding corners), `flow` (distance along the curve) and `tip` (meters to its end; see buildSurfRamp);
// color per mesh via setTint(), flow speed via `userData.glassDrift` (surfRamp `drift`) and the end fade length via
// `userData.glassTip` (surfRamp `tipFade`).

import * as THREE from 'three/webgpu';
import {
  attribute,
  clamp,
  exp,
  float,
  fract,
  fwidth,
  max,
  min,
  mix,
  smoothstep,
  step,
  texture as textureSample,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { cycleTime, loopTime } from './clock';
import { glassWarpTexture } from './glass';
import { SKATE_PULSE, fresnel, objectTint } from './materials';
import { revealSurface } from './reveal';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Tuning for the stream shader (live: edit values). */
export const streamLook = {
  /** Flow speed multiplier on top of the ramp's `drift` (1 = default; 0 = no motion). */
  speed: uniform(1),
  /** Tint saturation (1 = full colour, 0 = grey): the streams are deliberately muted, not neon. */
  saturation: uniform(0.82),
  /** Brightness of the dark tinted body. */
  body: uniform(0.26),
  /** Brightness of the faint flowing haze in the body. */
  ribbons: uniform(0.15),
  /** Brightness of the grazing-angle rim on the faces (silhouette). */
  rim: uniform(0.32),
  /** Ridge line: half width (m) and brightness. */
  lineWidth: uniform(0.11),
  line: uniform(1.8),
  /** Glow around each ridge: falloff distance (m) and brightness (× (0.35 + fresnel)). */
  glowWidth: uniform(1.6),
  glow: uniform(0.75),
  /** Skate pulse brightness (travels along the ridges). */
  pulse: uniform(0.4),
  /** Opacity of the body (0..1); ridge lines and glow are opaque-ish on top. */
  opacity: uniform(0.22),
};

const streamMats = new Map<string, THREE.MeshBasicNodeMaterial>();
const driftClock = loopTime(3600);
const streamPulseClock = cycleTime(SKATE_PULSE.speed / (SKATE_PULSE.spacing * 2.0));

/**
 * Stream tips fade out over the last `tipFade` metres (`tip` attribute = metres to the curve end): a stream dumping
 * into the bowl melts away instead of ending in a flat cut.
 */
function tipFade(): N {
  const length: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => object?.userData.glassTip ?? 0);
  return mix(float(1), clamp((attribute('tip', 'float') as N).div(max(length, 0.0001)), 0, 1), step(0.0001, length));
}

let streamDepth: THREE.MeshBasicNodeMaterial | null = null;

/** Depth of a stream's visible part, no color (see addStreamDepth). */
export function sharedStreamDepth() {
  if (!streamDepth) {
    const m = (streamDepth = new THREE.MeshBasicNodeMaterial());
    m.transparent = true; // drawn in the transparent list, after the bodies
    m.colorWrite = false;
    m.depthWrite = true;
    m.blending = THREE.NoBlending;
    m.side = THREE.DoubleSide;
    m.forceSinglePass = true;
    m.fog = false;
    const cloak = revealSurface(attribute('flow', 'float'), float(0), float(0), vec3(0));
    m.opacityNode = cloak.mask.add(cloak.glowAlpha).mul(tipFade());
    m.alphaTest = 0.002; // nothing behind the cloaked part or the melted tip is hidden
    m.userData.shared = true;
  }
  return streamDepth;
}

/**
 * Writes a stream's depth once every stream body is drawn (renderOrder 0), for what comes after: occlude-only fog stops
 * at the streams, and holograms, beams and effects behind one stay behind it.
 */
export function addStreamDepth(stream: THREE.Mesh) {
  const proxy = new THREE.Mesh(stream.geometry, sharedStreamDepth());
  proxy.name = 'stream-depth';
  proxy.renderOrder = 0.5;
  proxy.raycast = () => {};
  proxy.userData = stream.userData; // the same tip fade and reveal, live
  stream.add(proxy);
}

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
    // Streams are long curves, sorted by their centers: writing depth here cut a stream out wherever another one drew
    // in front of it first. The depth goes in afterwards, all streams at once (addStreamDepth).
    m.depthWrite = false;
    m.side = THREE.DoubleSide; // either face reads the same: no invisible far side / underside on a stream
    m.blending = THREE.NormalBlending;
    m.fog = false; // unfogged, matching the 3D skybox streams
    const rawTint: N = objectTint();
    const luma: N = rawTint.r.mul(0.299).add(rawTint.g.mul(0.587)).add(rawTint.b.mul(0.114));
    const tint: N = mix(vec3(luma, luma, luma), rawTint, streamLook.saturation);
    const uvq: N = attribute('uv', 'vec2');
    // Distance along the curve in meters (also used for the skate pulse and the reveal front). Unlike uv.x it
    // covers the end caps (profile-plane UVs).
    const along: N = attribute('flow', 'float');
    const drift: N = (uniform(1) as N).onObjectUpdate(
      ({ object }: { object?: THREE.Object3D }) => object?.userData.glassDrift ?? 1,
    );
    const t: N = driftClock.mul(drift).mul(streamLook.speed);
    const tipMask: N = tipFade();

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

    // Distance to the nearest ridge (the profile corners bounding this face, m); caps carry a huge value.
    const e2: N = attribute('edge', 'vec2');
    const ridgeDist: N = min(e2.x, e2.y);
    const aa: N = max(fwidth(ridgeDist), 1e-4);
    const line: N = float(1).sub(smoothstep(streamLook.lineWidth.sub(aa), streamLook.lineWidth.add(aa), ridgeDist));
    const fres: N = fresnel(2.5);
    const halo: N = exp(ridgeDist.div(streamLook.glowWidth).negate()).mul(fres.mul(1.3).add(0.35));

    const deep: N = tint.mul(0.16).mul(streamLook.body);
    const light: N = tint.mul(1.1).add(vec3(0.45, 0.3, 0.6));

    let col: N = deep.add(tint.mul(haze.mul(0.12).add(ribbon.mul(streamLook.ribbons))));
    col = col.add(tint.mul(shimmer.mul(0.06)));
    col = col.add(mix(tint, light, 0.35).mul(fres.mul(streamLook.rim)));
    col = col.add(mix(tint, light, 0.25).mul(halo.mul(streamLook.glow)));
    col = col.add(light.mul(line.mul(streamLook.line)));

    let glowA: N = line.add(halo.mul(0.55)).add(fres.mul(0.25));
    if (opts.skate) {
      const spacing: N = float(SKATE_PULSE.spacing * 2.0);
      const s: N = fract(along.div(spacing).sub(streamPulseClock));
      // Soft comet running along the ridges: a broad bright head with a long fade.
      const pulse: N = smoothstep(0.45, 0.9, s).mul(float(1).sub(smoothstep(0.9, 1.0, s))).mul(halo.add(line));
      col = col.add(light.mul(pulse.mul(streamLook.pulse)));
      glowA = glowA.add(pulse.mul(0.2));
    }

    const baseAlpha: N = clamp(streamLook.opacity.add(ribbon.mul(0.05)).add(glowA), 0.0, 1.0);
    // Flag-gated cloak reveal (surfRamp `revealFlag`): a shimmering Fresnel front sweeps along the curve.
    const cloak = revealSurface(along, uvq.y, fres, light);
    col = col.add(cloak.glow);
    const alpha: N = clamp(baseAlpha.mul(cloak.mask).add(cloak.glowAlpha), 0.0, 1.0).mul(tipMask);
    m.colorNode = col;
    m.opacityNode = alpha;
    m.alphaTest = 0.002; // fully cloaked (alpha 0) pixels cost no blending
    m.userData.shared = true;
    streamMats.set(key, m);
  }
  return m;
}
