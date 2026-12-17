// Seven ways for a model to come apart (the original ten were pruned to these; Glitch Tear stays in the code for
// future use / debug previews but is not assigned to any weapon — see kill-map.ts for weapon → style).
// Each style pairs:
//   - a mask (where the shader dissolves the skinned mesh, 0..1 per fragment, matched on the CPU for debris timing)
//   - an edge glow (two colours mixed by height, premultiplied for bloom)
//   - a debris primitive and motion (voxel/shard instances or fizzle squares in DeathFx)
//   - optional soft light layers (rings, flash, scan bars)
//
// The mask functions exist twice: TSL in dissolve.ts (used by player-avatar.ts) and plain JS below (for debris
// delays). Keep the two in step. Coordinates are figure bind space (metres, feet at y = 0, head ~1.9, forward +Z).

export type DeathGeometry = 'cube' | 'shard' | 'fizzle';

export interface DeathStyle {
  id: string;
  name: string;
  blurb: string;
  /** Index of the mask used by the shader and the CPU debris scheduler (0..6). */
  mask: number;
  /** Seconds for the mesh to disappear once the derez starts. */
  dissolve: number;
  /** Extra seconds after the mesh is gone for debris and light layers to finish. */
  tail: number;
  /** Edge-glow colours (sRGB hex); premultiplied by `power` for bloom. */
  glowA: number;
  glowB: number;
  power: number;
  /** Width of the glowing dissolve edge in mask units, and the threshold bias at each end (0.14 = teeth 12% of the way in). */
  edge: number;
  bias: number;
  /** Debris primitive. */
  geometry: DeathGeometry;
  /** Accent colours for debris (sRGB hex). */
  palette: number[];
  /** Debris colour description for docs/debugging. */
  debris: string;
}

export const DEATH_STYLES = [
  {
    id: 'cube-collapse',
    name: 'Cube Collapse',
    blurb: 'The standard derez: the body breaks from the boots up into chunky pixels in its own colours, tumbles, bounces and blinks out under a cyan edge glow.',
    mask: 0, dissolve: 0.58, tail: 0.4,
    glowA: 0x39dcff, glowB: 0xc4f7ff, power: 4.2, edge: 0.075, bias: 0.14,
    geometry: 'cube', palette: [0x5fe6ff, 0xffffff], debris: '~190 pixel cubes (2-5 cm) in sampled character colours; gravity, bounce, shrink out',
  },
  {
    id: 'void-uplift',
    name: 'Void Uplift',
    blurb: 'Lifted into the void (kill planes): the body dissolves bottom-up in vertical columns while cubes stretch into light streaks and are drawn upward, gone before they can fall. No beam.',
    mask: 1, dissolve: 0.72, tail: 0.44,
    glowA: 0xa678ff, glowB: 0xf3e8ff, power: 4.6, edge: 0.06, bias: 0.13,
    geometry: 'cube', palette: [0xb68cff, 0x9fe8ff, 0xffffff], debris: '~190 cubes pulled upward in a column, stretched into light streaks and fading out',
  },
  {
    id: 'glitch-tear',
    name: 'Glitch Tear',
    blurb: 'The model shreds into horizontal scan bands that shear sideways one by one, throwing flat pixel slabs while RGB-split bars sweep down the body. Kept for future use; not assigned to a weapon.',
    mask: 2, dissolve: 0.48, tail: 0.32,
    glowA: 0xff2f9e, glowB: 0x35f2ff, power: 4.8, edge: 0.035, bias: 0.12,
    geometry: 'cube', palette: [0xff2f9e, 0x23f0ff, 0xffffff], debris: '~150 flat slabs thrown sideways per scan band, short-lived, magenta/cyan/white',
  },
  {
    id: 'bit-burn',
    name: 'Bit Burn',
    blurb: 'A white-hot ember eats outward from the centre through ragged noise edges; charred bits lift off as glowing embers and ash that curl upward. Used by Packet Burst.',
    mask: 3, dissolve: 0.72, tail: 0.45,
    glowA: 0xff5a14, glowB: 0xffe08a, power: 5.2, edge: 0.15, bias: 0.14,
    geometry: 'cube', palette: [0xff7a1f, 0xffd36b, 0x2b1712], debris: '~160 warm embers and charred cubes; buoyant, curling turbulence, shrink to ash',
  },
  {
    id: 'signal-static',
    name: 'Signal Lost',
    blurb: 'Memory Leak corruption: the feed tears into flickering static, the silhouette breaks into noisy cells and tiny hot-magenta, pink, violet and cyan pixels scatter like corrupted memory while scan bars strobe across it.',
    mask: 4, dissolve: 0.44, tail: 0.28,
    glowA: 0xff3ec8, glowB: 0xffc2f4, power: 4.8, edge: 0.035, bias: 0.1,
    geometry: 'cube', palette: [0xff3ec8, 0xff8be8, 0xa44dff, 0x4df2ff, 0xfff2ff], debris: '~245 tiny flickering pixels in Memory Leak colours: hot magenta, pink, violet, cyan glitch accents and white sparks',
  },
  {
    id: 'stack-overflow',
    name: 'Stack Overflow',
    blurb: 'Kill Process derez: the stack unwinds from the top down into acid-lime pixels while stepped lime-white fizzle squares drift slowly outward from the centre, shrink and burn out — the railgun beam\'s own fizzle texture.',
    mask: 5, dissolve: 0.56, tail: 0.44,
    glowA: 0x33ff99, glowB: 0xe8ffe8, power: 4.2, edge: 0.06, bias: 0.12,
    geometry: 'fizzle', palette: [0x7cf64a, 0xb8ff8a, 0xe8ffe0, 0xffffff], debris: '~190 camera-facing fizzle squares using railFizzleTexture, drifting slowly outward, shrinking and fading; no rings, no fountain',
  },
  {
    id: 'memory-shard',
    name: 'Memory Shard',
    blurb: 'Frost-light races through the model in big chunks; the body snaps apart into angular glass shards that tumble out in icy blue and white. Used by Buffer Overflow.',
    mask: 6, dissolve: 0.52, tail: 0.45,
    glowA: 0x8fe8ff, glowB: 0xffffff, power: 4.4, edge: 0.06, bias: 0.12,
    geometry: 'shard', palette: [0x9fefff, 0xffffff, 0x5bb8ff], debris: '~95 larger angular shards, icy blue/white, gravity and tumble',
  },
] as const satisfies readonly DeathStyle[];

export type DeathStyleId = (typeof DEATH_STYLES)[number]['id'];
export const DEATH_STYLE_IDS: readonly DeathStyleId[] = DEATH_STYLES.map((s) => s.id);

export function getDeathStyle(id: string | null | undefined): DeathStyle | undefined {
  return DEATH_STYLES.find((s) => s.id === id);
}

/** The signature style: the default for anything without a specific style. */
export const DEFAULT_DEATH_STYLE: DeathStyleId = 'cube-collapse';

// ---------------------------------------------------------------------------------------------------------------
// Mask functions in plain JS (mirrors deathMask in dissolve.ts)

const frac = (v: number) => v - Math.floor(v);
/** Cell hash matching `fract(sin(dot(cell, k)) * 43758.5453)` on the GPU. */
const hash3 = (x: number, y: number, z: number) => frac(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453);
const hash1 = (v: number) => frac(Math.sin(v * 127.1 + 311.7) * 43758.5453);
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** CPU value of mask `mask` (0..6) at a bind-space point. Returns 0..1. */
export function deathMaskAt(mask: number, x: number, y: number, z: number): number {
  const h = sat(y / 1.9);
  const fine = hash3(Math.floor(x * 46), Math.floor(y * 46), Math.floor(z * 46));
  const coarse = hash3(Math.floor(x * 11), Math.floor(y * 11), Math.floor(z * 11));
  const row = Math.floor(h * 22);
  const rowHash = hash1(row);
  const col = hash3(Math.floor(x * 18), 0, Math.floor(z * 18));
  const chunk = hash3(Math.floor(x * 10), Math.floor(y * 10), Math.floor(z * 10));
  const d = sat(Math.hypot(x, y - 1.08, z - 0.03) / 0.95);
  switch (mask) {
    case 0: return sat(h + (fine - 0.5) * 0.28 + (coarse - 0.5) * 0.08); // cube-collapse: bottom-up pixels
    case 1: return sat(h * 0.70 + col * 0.30 + (fine - 0.5) * 0.06); // void-uplift: bottom-up columns
    case 2: return sat((1 - h) * 0.55 + rowHash * 0.45 + (fine - 0.5) * 0.03); // glitch-tear: top-down bands
    case 3: return sat(d * 0.78 + (coarse - 0.5) * 0.55 + (fine - 0.5) * 0.12 + 0.10); // bit-burn: centre out, ragged
    case 4: return sat(fine * 0.68 + rowHash * 0.20 + h * 0.12); // signal-static: noisy cells
    case 5: return sat((1 - h) * 0.72 + col * 0.28 + (fine - 0.5) * 0.05); // stack-overflow: top-down columns
    case 6: return sat(chunk * 0.70 + d * 0.30); // memory-shard: big chunks
    default: return h;
  }
}

/** When (0..1 through the dissolve) the mask's threshold reaches `maskValue`. Mirrors the shader threshold. */
export function dissolveTimeFor(maskValue: number, bias: number) {
  return sat((maskValue + bias) / (1 + 2 * bias));
}
