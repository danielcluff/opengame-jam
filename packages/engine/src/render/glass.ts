// Glass (surf ramps): see-through panels of hexagonal tiles, like a glass race track. The world behind shows
// through, shifted a little per tile (each tile bends it like a weak lens) and by the face's angle, with a faint
// tint, hex seams and a fresnel sheen in the ramp's color. The edges are separate glowing rails (sharedGlowSurface).
//
// How: the material is transparent, so it draws after every opaque thing; its first draw in a render copies the
// color buffer drawn so far (three's viewportTexture: one copy per render target per render, shared by every
// glass mesh because they all use this one node), and each glass pixel samples that copy at an offset. No extra
// scene render. Works the same in portal views (their own target, their own copy) and with post off.
// Limits of a single copy: glass seen through glass shows only what's behind both (its rails stay visible), and
// other transparent effects drawn later aren't refracted.
//
// Fog: the copy behind the glass is already fogged, so the material fogs itself (fog: false): its own tint and
// lines fade out with the fog amount at the glass, the see-through part is left alone.

import * as THREE from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  dot,
  float,
  fract,
  fwidth,
  max,
  mix,
  mod,
  normalView,
  positionView,
  screenUV,
  select,
  smoothstep,
  time,
  uniform,
  vec2,
  vec3,
  viewportTexture,
} from 'three/tsl';
import { fogAmount } from './atmosphere';
import { SKATE_PULSE, fresnel, neonLook, objectTint } from './materials';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** Glass look (live: MCP tuning_set { glass: {...} } or edit `.value`). */
export const glassLook = {
  /** How far the scene behind is shifted (meters at the glass; shrinks with distance on screen). */
  refraction: uniform(0.35),
  /** Share of the shift that comes from the tile lens (the rest from the face's angle to the view). */
  lens: uniform(0.7),
  /** Fraction of the light behind that gets through (the rest is the tinted body). */
  transmit: uniform(0.82),
  /** How strongly the light through it takes the ramp's color (0 = clear). */
  tint: uniform(0.3),
  /** Hex tile size (m, flat to flat). */
  cell: uniform(2),
  /** Hex seam brightness. */
  seams: uniform(0.4),
  /** Fresnel sheen brightness (grazing angles). */
  sheen: uniform(0.45),
  /** Base glow of the body. */
  base: uniform(0.03),
};

const SQRT3 = Math.sqrt(3);

/**
 * Hex tiling of 2D coordinates (in cells): offset from the nearest tile center (cells; corners at 0.577, flat
 * sides at 0.5) and the hex distance to that center (0 at the center, 0.5 on the seam).
 */
function hexCell(p: N): { gv: N; d: N } {
  const r: N = vec2(1, SQRT3);
  const h: N = r.mul(0.5);
  const a: N = mod(p, r).sub(h);
  const b: N = mod(p.sub(h), r).sub(h);
  const gv: N = select(dot(a, a).lessThan(dot(b, b)), a, b);
  const g: N = abs(gv);
  const d: N = max(dot(g, vec2(0.5, SQRT3 / 2)), g.x);
  return { gv, d };
}

/**
 * The scene behind, sampled at the refracted screen position. One node for every glass material, so a render
 * copies the color buffer once however many glass meshes and variants it draws.
 */
let behind: N = null;
function sceneBehind(): N {
  if (!behind) {
    const uvq: N = attribute('uv', 'vec2');
    const { gv } = hexCell(uvq.div(glassLook.cell));
    // Lens: tiles push the view outward from their centers (a convex tile), plus the face's tilt to the view.
    const dir: N = mix(normalView.xy.mul(0.5), gv.mul(2), glassLook.lens);
    const depth: N = max(positionView.z.negate(), 1);
    const offset: N = clamp(dir.mul(glassLook.refraction).div(depth), vec2(-0.06, -0.06), vec2(0.06, 0.06));
    behind = viewportTexture(clamp(screenUV.add(offset), vec2(0.001, 0.001), vec2(0.999, 0.999)));
  }
  return behind;
}

const glassMats = new Map<string, THREE.MeshBasicNodeMaterial>();

/**
 * Glass for surf ramps. Needs `uv` (meters: along the ramp, around the profile) and, for skate, `flow` (see
 * buildSurfRamp). Color per mesh: setTint(mesh, hex). One material per variant (skate or not), shared.
 */
export function sharedGlassSurface(opts: { skate?: boolean } = {}) {
  const key = opts.skate ? 'skate' : 'default';
  let m = glassMats.get(key);
  if (!m) {
    m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true; // drawn after the opaque scene, which it samples
    m.blending = THREE.NoBlending; // writes the refracted scene + its own look (no alpha mix)
    m.depthWrite = true;
    m.fog = false; // fogs itself (see top)
    const tint: N = objectTint();
    const uvq: N = attribute('uv', 'vec2');
    const { d } = hexCell(uvq.div(glassLook.cell));
    const fw: N = max(fwidth(d), 1e-4);
    // Seam line ~1.5 px wide, fading where tiles get too small on screen to read
    const seam: N = float(1).sub(smoothstep(fw.mul(0.5), fw.mul(2), float(0.5).sub(d)));
    const seamFade: N = float(1).sub(smoothstep(0.08, 0.25, fw));
    // A soft bevel toward each seam (reads as tiles even far away, where seams fade)
    const bevel: N = smoothstep(0.36, 0.5, d).mul(0.15);
    const fres: N = fresnel(4);
    let glow: N = seam.mul(seamFade).add(bevel).mul(glassLook.seams).add(fres.mul(glassLook.sheen)).add(glassLook.base);
    if (opts.skate) {
      const flow: N = attribute('flow', 'float');
      const s: N = fract(flow.div(SKATE_PULSE.spacing).sub(time.mul(SKATE_PULSE.speed / SKATE_PULSE.spacing)));
      glow = glow.add(smoothstep(0.84, 0.97, s).mul(float(1).sub(smoothstep(0.97, 1.0, s))).mul(neonLook.pulse).mul(2));
    }
    const fog: N = fogAmount;
    const filter: N = mix(vec3(1, 1, 1), tint, glassLook.tint).mul(glassLook.transmit);
    // Less shows through at grazing angles (reflection takes over), so the surface reads as a surface
    const through: N = filter.mul(float(1).sub(fres.mul(0.5)));
    const seen: N = sceneBehind().rgb.mul(mix(through, vec3(1, 1, 1), fog));
    m.colorNode = seen.add(tint.mul(glow).mul(float(1).sub(fog)));
    m.userData.shared = true;
    glassMats.set(key, m);
  }
  return m;
}

/** Glow brightness of surf ramp edge rails (setGlow multiplier; > 1 blooms). */
export const RAIL_GLOW = 2.2;
