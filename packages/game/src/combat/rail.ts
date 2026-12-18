// Kill Process (railgun) VFX: the beam, the fizzle it breaks into, and where it stops.
//
// The beam is three quads crossed around its axis, so it reads as a solid needle from any angle (edge-on it is
// still one quad), drawn with four flat bands out from the middle: a white-hot core, two pale limes and the
// concept art's lime green at the rim. The same four steps are in the fizzle quads' texture, so the beam looks
// like it is made of the pixels it comes apart into.
//
// Timeline in seconds after the shot: a hairline at 0, out to fist width by `swell` (under two frames at 60 fps),
// held there until `hold`, then it simply shrinks back to nothing by `life` (no wobble: width and brightness both
// ease to zero). The fizzle starts at `fizzleAt` as the beam lets go, and the quads drift away, shrink to nothing
// and fade.
//
// The beam is a few meshes and its own uniforms (one material per pooled beam, so two shots can fade apart), so
// nothing here allocates per frame. All knobs are in railTuning.

import * as THREE from 'three/webgpu';
import { abs, mix, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import type { ParticleWorld } from 'elate-particles/three';
import { Decals, type ScorchOptions } from './decals';

/** Particle effects (content/effects) the rail uses: the quads the beam breaks into, and the impact burst. */
export const RAIL_FIZZLE = 'kill-process-fizzle';
export const RAIL_IMPACT = 'kill-process-impact';
/** The player's Kill Process color (the base particle effects are authored in it). */
export const RAIL_BASE_COLOR = 0x33ff99;
/** The spider's crimson rail; its fizzle and impact particles are generated in the same color. */
export const SPIDER_RAIL_COLOR = 0xff2233;
/** Every color a rail is fired in; particles.ts registers color-matched particle variants for each one. */
export const RAIL_FX_COLORS = [RAIL_BASE_COLOR, SPIDER_RAIL_COLOR] as const;

/** Particle effect ids for a rail shot `color` (colors without a registered variant use the base effects). */
export function railFxIds(color: number) {
  const variant = color !== RAIL_BASE_COLOR && (RAIL_FX_COLORS as readonly number[]).includes(color) ? `-${color.toString(16).padStart(6, '0')}` : '';
  return { fizzle: RAIL_FIZZLE + variant, impact: RAIL_IMPACT + variant };
}

/**
 * Re-tint an sRGB hex color to a rail's hue while preserving its brightness range (max and min channel):
 * near-white stops stay pale, bright stops stay bright, dark stops stay dark; grays stay gray.
 */
export function retintColor(hex: string, color: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  const p = [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
  const target = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
  const tMax = Math.max(...target), tMin = Math.min(...target), span = tMax - tMin || 1;
  const max = Math.max(...p), min = Math.min(...p);
  return '#' + target.map((v) => Math.round(min + ((v - tMin) / span) * (max - min)).toString(16).padStart(2, '0')).join('');
}

export const railTuning = {
  /** Half-width of the beam once swollen (m): about a fist across, glow included. */
  radius: 0.06,
  /** Half-width at the instant of the shot: a hairline. */
  thin: 0.007,
  /** Seconds for the hairline to swell to `radius`. */
  swell: 0.035,
  /** Seconds the beam holds its full width before it starts to go. */
  hold: 0.24,
  /** Seconds from the shot to the beam being gone. */
  life: 0.5,
  /** Seconds after the shot at which it starts coming apart into quads. */
  fizzleAt: 0.22,
  /** Fizzle quads per meter of beam, and the most one shot makes. */
  fizzlePerMeter: 0.55,
  fizzleMax: 36,
  /** Radius (m) and life (s) of the burn mark where the shot stops, and how long it glows before cooling. */
  markRadius: 0.55,
  markLife: 26,
  markHot: 1.1,
};

const FORWARD = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

/** Three quads crossed around the beam's axis: unit width (±0.5) across the local Z axis, 0..1 along it. */
function beamGeometry() {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3;
    const cx = Math.cos(a) * 0.5;
    const cy = Math.sin(a) * 0.5;
    const base = k * 4;
    positions.push(-cx, -cy, 0, cx, cy, 0, cx, cy, 1, -cx, -cy, 1);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(index);
  return geo;
}

const beamGeo = beamGeometry();

/**
 * One pooled beam: its mesh, the colour uniform and the brightness uniform. `heat` sits in the TSL graph, so
 * fading the beam costs one uniform write per frame and no new pipeline.
 */
function makeBeam() {
  const color = uniform(new THREE.Color(0x33ff99));
  const heat = uniform(1);
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending, // flat bands: the face-on quad on top decides the look; additive would sum them to white
    toneMapped: false,
    fog: false, // close-range effect: scene fog would only darken it (its sky-tinted color is wrong for a beam)
  });
  const across = abs(uv().x.sub(0.5)).mul(2); // 0 on the axis, 1 at the rim
  const along = uv().y;
  // Four flat steps out from the axis, in the concept art's lime: a narrow white-hot core, then pale lime, the
  // lime green, and a deeper green at the rim. Each edge is softened by about a texel so the bands don't crawl.
  const rim = color.mul(0.4);
  const mid = color.mul(0.74);
  const pale = mix(color, vec3(1, 1, 1), 0.45).mul(1.0);
  const core = vec3(1, 1, 1).mul(2.4);
  const inner = mix(core, mix(pale, mix(mid, rim, smoothstep(0.66, 0.71, across)), smoothstep(0.36, 0.41, across)), smoothstep(0.10, 0.15, across));
  // Fade only the outermost sliver and the far tip: the beam ends where the shot stopped, not in a haze
  const alpha = smoothstep(1, 0.88, across).mul(smoothstep(1, 0.95, along)).mul(heat);
  material.colorNode = inner;
  material.opacityNode = alpha;
  const mesh = new THREE.Mesh(beamGeo, material);
  mesh.frustumCulled = false; // long and thin: culling it would pop it in and out at the screen edge
  // Draw over refractive glass (renderOrder 0): the beam is in front of the glass surface when it stops on it,
  // so glass's frame copy must not contain it and bend it onto the glass behind.
  mesh.renderOrder = 3;
  mesh.visible = false;
  return { mesh, color, heat, length: 1 };
}

type Beam = ReturnType<typeof makeBeam>;

interface Shot {
  /** Where the shot travelled, for the fizzle (through portals: more than one piece). */
  segs: [THREE.Vector3, THREE.Vector3][];
  beams: Beam[];
  color: THREE.Color;
  /** Color-matched fizzle particle effect for this shot. */
  fizzleFx: string;
  age: number;
  fizzled: boolean;
}

export interface RailImpact {
  /** Where it stopped, and the surface's normal there. */
  at: THREE.Vector3;
  normal: THREE.Vector3;
  /** Leave a burn mark (no: it stopped on something that has no surface to burn, like an enemy). */
  mark?: boolean;
  /** Particle effects off (the warm-up has its own). */
  quiet?: boolean;
}

export class RailFx {
  readonly object = new THREE.Group();
  readonly decals = new Decals();
  private shots: Shot[] = [];
  private pool: Beam[] = [];

  /** `particles` is asked lazily (the sandbox sets `combat.particles` after combat exists); headless: none. */
  constructor(scene: THREE.Scene, private particles?: () => ParticleWorld | undefined) {
    this.object.name = 'rail';
    this.object.add(this.decals.object);
    scene.add(this.object);
  }

  /**
   * Draw a shot. `segs` is the path it travelled (one piece, or several through portals). `age` starts the beam
   * part-way through its life: the warm-up and screenshot tests use it to catch a frame of it.
   */
  fire(segs: [THREE.Vector3, THREE.Vector3][], color: number, age = 0) {
    const dir = new THREE.Vector3();
    const beams: Beam[] = [];
    for (const [a, b] of segs) {
      const beam = this.pool.pop() ?? makeBeam();
      beam.mesh.visible = true;
      if (beam.mesh.parent !== this.object) this.object.add(beam.mesh);
      dir.subVectors(b, a);
      const length = dir.length();
      beam.length = Math.max(length, 0.01);
      beam.mesh.position.copy(a);
      beam.mesh.quaternion.setFromUnitVectors(FORWARD, dir.divideScalar(length || 1));
      beam.color.value.setHex(color);
      beams.push(beam);
    }
    const shot: Shot = { segs: segs.map(([a, b]) => [a.clone(), b.clone()]), beams, color: new THREE.Color(color), fizzleFx: railFxIds(color).fizzle, age, fizzled: false };
    this.shots.push(shot);
    this.pose(shot);
  }

  /** Where the shot stopped: a burst of light and streams, and a burn mark that cools into a scar. */
  impact(color: number, i: RailImpact) {
    const normal = i.normal.clone().normalize();
    if (i.mark !== false) {
      // A hair off the surface so it never z-fights the wall it burned
      const opts: ScorchOptions = {
        radius: railTuning.markRadius * (0.85 + Math.random() * 0.3),
        life: railTuning.markLife,
        hot: railTuning.markHot,
      };
      this.decals.scorch(i.at.clone().addScaledVector(normal, 0.02), normal, color, opts);
    }
    if (i.quiet) return;
    const rotation = new THREE.Quaternion().setFromUnitVectors(UP, normal);
    this.particles?.()?.spawn(railFxIds(color).impact, { position: i.at.clone().addScaledVector(normal, 0.02), rotation });
  }

  /** Beam width and brightness at the shot's age. */
  private pose(shot: Shot) {
    const { age } = shot;
    const swell = Math.min(1, age / railTuning.swell);
    const eased = 1 - (1 - swell) ** 3; // fast out of the gate, then it sits at the fist width
    // After the hold it shrinks straight back to nothing: no flicker, width and brightness just ease to zero
    const go = Math.min(1, Math.max(0, (age - railTuning.hold) / Math.max(1e-4, railTuning.life - railTuning.hold)));
    const radius = age < railTuning.swell
      ? railTuning.thin + (railTuning.radius - railTuning.thin) * eased
      : railTuning.radius * (1 - go);
    const heat = age <= railTuning.hold ? 1 : (1 - go) ** 0.85;
    for (const beam of shot.beams) {
      beam.mesh.scale.set(radius * 2, radius * 2, beam.length);
      beam.heat.value = heat;
    }
  }

  /** Break the beam into quads along its length: they drift, spin, shrink to nothing and fade. */
  private fizzle(shot: Shot) {
    const particles = this.particles?.();
    if (!particles) return;
    const lengths = shot.segs.map(([a, b]) => a.distanceTo(b));
    const total = lengths.reduce((sum, l) => sum + l, 0);
    if (total < 0.2) return;
    const count = Math.max(1, Math.min(railTuning.fizzleMax, Math.round(total * railTuning.fizzlePerMeter)));
    const at = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      // A point along the whole path, each segment picked in proportion to its length
      let pick = Math.random() * total;
      let k = 0;
      while (k < lengths.length - 1 && pick > lengths[k]!) pick -= lengths[k++]!;
      const [a, b] = shot.segs[k]!;
      at.lerpVectors(a, b, Math.min(1, pick / (lengths[k] || 1)));
      particles.spawn(shot.fizzleFx, { position: at.clone() });
    }
  }

  update(dt: number) {
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const shot = this.shots[i]!;
      shot.age += dt;
      if (!shot.fizzled && shot.age >= railTuning.fizzleAt) {
        shot.fizzled = true;
        this.fizzle(shot);
      }
      if (shot.age >= railTuning.life) {
        for (const beam of shot.beams) {
          beam.mesh.visible = false;
          this.pool.push(beam);
        }
        this.shots.splice(i, 1);
        continue;
      }
      this.pose(shot);
    }
    this.decals.update(dt);
  }

  /** Drop every beam and mark (level reloads, the warm-up's cleanup). */
  clear() {
    for (const shot of this.shots) {
      for (const beam of shot.beams) {
        beam.mesh.visible = false;
        this.pool.push(beam);
      }
    }
    this.shots.length = 0;
    this.decals.clear();
  }
}

/**
 * The fizzle quad's texture (the effect's sprite names it as `kill-process-fizzle`, see particles.ts): a plain
 * square that steps from the shot's color at the edge in to white in the middle, four flat bands and no soft
 * falloff: the beam's pixels coming apart. The particle's own colour over life does the fading, so the texels
 * only carry the steps. The default is the player's lime Kill Process; energy colors get their own steps.
 */
export function railFizzleTexture(color = RAIL_BASE_COLOR) {
  const S = 32;
  const limeSteps = ['#ffffff', '#e2ffd0', '#b8ff8a', '#7cf64a'];
  const steps = (color === RAIL_BASE_COLOR ? limeSteps : limeSteps.map((s) => retintColor(s, color))).map((hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]);
  const pixels = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // Square distance from the middle (0 in the middle, 1 at the edge), in four flat steps
      const q = Math.max(Math.abs(x + 0.5 - S / 2), Math.abs(y + 0.5 - S / 2)) / (S / 2);
      const c = steps[Math.min(3, Math.floor(q * 4))]!;
      const i = (y * S + x) * 4;
      pixels[i] = c[0]!;
      pixels[i + 1] = c[1]!;
      pixels[i + 2] = c[2]!;
      pixels[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(pixels, S, S, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace; // written as sRGB values, like a PNG would be
  tex.magFilter = THREE.NearestFilter; // pixel squares, no blur: the stepped bands stay hard
  tex.minFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}
