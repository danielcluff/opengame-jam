// Ten ways for the player's model to come apart. Each style pairs:
//   - a mask (where the shader dissolves the skinned mesh, 0..1 per fragment, matched on the CPU for debris timing)
//   - an edge glow (two colours mixed by height, premultiplied for bloom)
//   - a debris primitive and motion (voxel/hex/shard instances in DeathFx)
//   - optional light layers (beam, null sphere, scan bars, rings, flash)
//
// The mask functions exist twice: TSL in player-avatar.ts (dissolve.ts) and plain JS below (for debris delays).
// Keep the two in step. Coordinates are figure bind space (metres, feet at y = 0, head ~1.9, forward +Z).

export type DeathGeometry = 'cube' | 'hex' | 'shard';

export interface DeathStyle {
  id: string;
  name: string;
  blurb: string;
  /** Index of the mask used by the shader and the CPU debris scheduler (0..9). */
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
    blurb: 'Derez from the boots up: the body breaks into chunky pixels in her own colours, tumbles, bounces and blinks out under a cyan edge glow.',
    mask: 0, dissolve: 0.58, tail: 0.4,
    glowA: 0x39dcff, glowB: 0xc4f7ff, power: 4.2, edge: 0.075, bias: 0.14,
    geometry: 'cube', palette: [0x5fe6ff, 0xffffff], debris: '~190 pixel cubes (2-5 cm) in sampled character colours; gravity, bounce, shrink out',
  },
  {
    id: 'void-uplift',
    name: 'Void Uplift',
    blurb: 'A void beam snaps down onto her; the body streams upward in vertical columns and light-streak cubes are ripped into the column above.',
    mask: 1, dissolve: 0.72, tail: 0.44,
    glowA: 0xa678ff, glowB: 0xf3e8ff, power: 4.6, edge: 0.06, bias: 0.13,
    geometry: 'cube', palette: [0xb68cff, 0x9fe8ff, 0xffffff], debris: '~190 cubes dragged up a column into a vanishing point, stretched into light streaks',
  },
  {
    id: 'glitch-tear',
    name: 'Glitch Tear',
    blurb: 'The model shreds into horizontal scan bands that shear sideways one by one, throwing flat pixel slabs while RGB-split bars sweep down the body.',
    mask: 2, dissolve: 0.48, tail: 0.32,
    glowA: 0xff2f9e, glowB: 0x35f2ff, power: 4.8, edge: 0.035, bias: 0.12,
    geometry: 'cube', palette: [0xff2f9e, 0x23f0ff, 0xffffff], debris: '~150 flat slabs thrown sideways per scan band, short-lived, magenta/cyan/white',
  },
  {
    id: 'hex-flake',
    name: 'Hex Flake',
    blurb: 'A honeycomb lattice lights up gold across the skin; hexagonal tiles peel off one cell at a time and drift away spinning like sparks.',
    mask: 3, dissolve: 0.6, tail: 0.4,
    glowA: 0xffb52e, glowB: 0xfff1b8, power: 4.0, edge: 0.065, bias: 0.12,
    geometry: 'hex', palette: [0xffc247, 0xffe7a0], debris: '~150 thin hexagonal plates, sampled colour warmed toward gold; slow spin, float and drag',
  },
  {
    id: 'bit-burn',
    name: 'Bit Burn',
    blurb: 'A white-hot ember eats outward from her chest through ragged noise edges; charred bits lift off as glowing embers and ash that drift upward.',
    mask: 4, dissolve: 0.72, tail: 0.45,
    glowA: 0xff5a14, glowB: 0xffe08a, power: 5.2, edge: 0.15, bias: 0.14,
    geometry: 'cube', palette: [0xff7a1f, 0xffd36b, 0x2b1712], debris: '~160 warm embers and charred cubes; buoyant, curling turbulence, shrink to ash',
  },
  {
    id: 'null-erase',
    name: 'Null Erase',
    blurb: 'A hard-edged void sphere opens at her chest and eats the body from the inside out; swallowed cubes spiral into the dark as the null orb grows.',
    mask: 5, dissolve: 0.58, tail: 0.3,
    glowA: 0x8a5cff, glowB: 0xffffff, power: 4.6, edge: 0.03, bias: 0.08,
    geometry: 'cube', palette: [0x9d7bff, 0xffffff], debris: '~160 violet/white cubes pulled inward in a spiral, shrinking into the null sphere',
  },
  {
    id: 'signal-static',
    name: 'Signal Lost',
    blurb: 'The feed tears into flickering scan static: the silhouette breaks up into noisy cells while tiny bright pixels scatter like interference and bars strobe across her.',
    mask: 6, dissolve: 0.44, tail: 0.28,
    glowA: 0x9ff5ff, glowB: 0xffffff, power: 4.8, edge: 0.035, bias: 0.1,
    geometry: 'cube', palette: [0xc8f8ff, 0xffffff, 0xff5ad8], debris: '~240 tiny flickering pixels, fast scatter, very short lives, white/cyan/magenta',
  },
  {
    id: 'stack-overflow',
    name: 'Stack Overflow',
    blurb: 'The stack unwinds from the top down: the head and shoulders erupt first, columns of cubes fountain upward, then rain back down like overflowed memory.',
    mask: 7, dissolve: 0.56, tail: 0.44,
    glowA: 0x6dff7a, glowB: 0xd8ffdc, power: 4.2, edge: 0.065, bias: 0.12,
    geometry: 'cube', palette: [0x7cff6b, 0xd8ffdc], debris: '~200 cubes launched in a top-down fountain, gravity arcs and a floor bounce, acid-green accents',
  },
  {
    id: 'memory-shard',
    name: 'Memory Shard',
    blurb: 'Frost-light races through her in big chunks; the body snaps apart into angular glass shards that tumble out in icy blue and white.',
    mask: 8, dissolve: 0.52, tail: 0.45,
    glowA: 0x8fe8ff, glowB: 0xffffff, power: 4.4, edge: 0.06, bias: 0.12,
    geometry: 'shard', palette: [0x9fefff, 0xffffff, 0x5bb8ff], debris: '~95 larger angular shards, icy blue/white, gravity and tumble',
  },
  {
    id: 'chroma-bloom',
    name: 'Chroma Bloom',
    blurb: 'A starburst of magenta and cyan light bursts from her chest; the body pixelates into neon confetti cubes blown outward on twin shock rings.',
    mask: 9, dissolve: 0.46, tail: 0.4,
    glowA: 0xff4fd8, glowB: 0x4fe9ff, power: 5.0, edge: 0.06, bias: 0.1,
    geometry: 'cube', palette: [0xff4fd8, 0x4fe9ff, 0xffe36b, 0xffffff], debris: '~230 neon confetti cubes blasted outward, low gravity, high drag and spin',
  },
] as const satisfies readonly DeathStyle[];

export type DeathStyleId = (typeof DEATH_STYLES)[number]['id'];
export const DEATH_STYLE_IDS: readonly DeathStyleId[] = DEATH_STYLES.map((s) => s.id);

export function getDeathStyle(id: string | null | undefined): DeathStyle | undefined {
  return DEATH_STYLES.find((s) => s.id === id);
}

/** The signature style: the user-facing default (little cubes breaking off and falling away). */
export const DEFAULT_DEATH_STYLE: DeathStyleId = 'cube-collapse';

// ---------------------------------------------------------------------------------------------------------------
// Mask functions in plain JS (mirrors tslMask in dissolve.ts)

const frac = (v: number) => v - Math.floor(v);
/** Cell hash matching `fract(sin(dot(cell, k)) * 43758.5453)` on the GPU. */
const hash3 = (x: number, y: number, z: number) => frac(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453);
const hash1 = (v: number) => frac(Math.sin(v * 127.1 + 311.7) * 43758.5453);
const sat = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** CPU value of mask `mask` (0..9) at a bind-space point. Returns 0..1. */
export function deathMaskAt(mask: number, x: number, y: number, z: number): number {
  const h = sat(y / 1.9);
  const fine = hash3(Math.floor(x * 46), Math.floor(y * 46), Math.floor(z * 46));
  const coarse = hash3(Math.floor(x * 11), Math.floor(y * 11), Math.floor(z * 11));
  const row = Math.floor(h * 22);
  const rowHash = hash1(row);
  const col = hash3(Math.floor(x * 18), 0, Math.floor(z * 18));
  const hexRow = Math.floor(y * 14);
  const off = ((hexRow % 2) + 2) % 2 * 0.5;
  const hex = hash3(Math.floor(x * 16 + off), hexRow, Math.floor(z * 16 + off));
  const chunk = hash3(Math.floor(x * 10), Math.floor(y * 10), Math.floor(z * 10));
  const d = sat(Math.hypot(x, y - 1.08, z - 0.03) / 0.95);
  switch (mask) {
    case 0: return sat(h + (fine - 0.5) * 0.28 + (coarse - 0.5) * 0.08);
    case 1: return sat(h * 0.70 + col * 0.30 + (fine - 0.5) * 0.06);
    case 2: return sat((1 - h) * 0.55 + rowHash * 0.45 + (fine - 0.5) * 0.03);
    case 3: return sat(hex * 0.72 + h * 0.28);
    case 4: return sat(d * 0.78 + (coarse - 0.5) * 0.55 + (fine - 0.5) * 0.12 + 0.10);
    case 5: return sat(d + (fine - 0.5) * 0.035);
    case 6: return sat(fine * 0.68 + rowHash * 0.20 + h * 0.12);
    case 7: return sat((1 - h) * 0.72 + col * 0.28 + (fine - 0.5) * 0.05);
    case 8: return sat(chunk * 0.70 + d * 0.30);
    case 9: return sat(d * 0.62 + fine * 0.34 + h * 0.04);
    default: return h;
  }
}

/** When (0..1 through the dissolve) the mask's threshold reaches `maskValue`. Mirrors the shader threshold. */
export function dissolveTimeFor(maskValue: number, bias: number) {
  return sat((maskValue + bias) / (1 + 2 * bias));
}
