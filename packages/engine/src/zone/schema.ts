// Zone file format (content/zones/<id>/zone.json).
// Shared by the runtime, the editor and the MCP server. Imports zod only, so Node can load it.
//
// Conventions: meters, +Y up, rotations are Euler degrees applied in YXZ order (yaw, then pitch, then roll).

import { z } from 'zod';
import { CONDITION_PATTERN, FLAG_PATTERN } from './conditions';

export const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3>;

/** Hex color as a number (0xff00ff) or a "#rrggbb" string. */
export const Color = z.union([z.number().int(), z.string().regex(/^#[0-9a-fA-F]{6}$/)]);

const base = {
  id: z.string().min(1),
  name: z.string().optional(),
  /** Editor group (outliner folder). Selecting the group moves/rotates/deletes all its members. */
  group: z.string().min(1).optional(),
  /**
   * Flags this entity needs to exist in the game (zone/conditions.ts): e.g. "hard", "!hard", "arena-1:done",
   * "returnPath". Unset = always there. Otherwise it has no visuals or collider and no game system sees it.
   */
  when: z.string().regex(CONDITION_PATTERN, 'flags separated by spaces, ! = not (e.g. "hard", "!hard returnPath")').optional(),
  position: Vec3,
  rotation: Vec3.default([0, 0, 0]),
};

/**
 * Progress requirement (gates, teleporters, dialogue triggers): active once every zone in `requires` is completed
 * (an arena is completed when its boss is defeated) and at least `requiresCount` arenas are completed in total.
 */
const requirement = {
  requires: z.array(z.string()).default([]),
  requiresCount: z.number().int().min(0).default(0),
};

/** Static box (floors, walls, platforms). surface "skate" = zero friction. */
export const BoxEntity = z.object({
  ...base,
  type: z.literal('box'),
  size: Vec3,
  color: Color.default(0x4060ff),
  surface: z.enum(['default', 'skate']).default('default'),
  /** Skate surfaces: which way the light pulses travel along the box's long side (local +X or -Z). */
  flow: z.enum(['forward', 'reverse']).default('forward'),
  /** Solid light (floor strips, light panels): brightness of a flat glow in `color`. 0 = the usual neon surface. */
  glow: z.number().min(0).max(20).default(0),
  /** true: a hologram window (data cubes and pipes behind dark glass) in `color`. The pane is thin along local X; usually `solid: false`. */
  hologram: z.boolean().default(false),
  /** false: no collider (decoration you can walk through, e.g. light strips set into the floor). */
  solid: z.boolean().default(true),  /**
   * Shape union: boxes and cylinders with the same name draw their edge lines as one solid (no lines inside
   * other members or across their faces). The editor's Union button sets it for a selection.
   */
  union: z.string().min(1).optional(),
});

/**
 * Cylinder (centered on position, axis = local Y, `height` tall): discs, round platforms, ring walls
 * (`innerRadius` > 0) and arcs of them (`arc` < 360: the arc is centered on local -Z, so yaw aims it; gaps for doors).
 * `glow` and `solid` work like the box's (glowing rings, light bands).
 */
export const CylinderEntity = z.object({
  ...base,
  type: z.literal('cylinder'),
  radius: z.number().positive().default(4),
  /** 0 = solid disc; otherwise a ring (tube) with this hole. */
  innerRadius: z.number().nonnegative().default(0),
  height: z.number().positive().default(1),
  /** Degrees of the circle that exist, centered on local -Z. */
  arc: z.number().gt(0).max(360).default(360),
  /** Segments for a full circle (fewer for a faceted look). */
  segments: z.number().int().min(3).max(256).default(64),
  color: Color.default(0x4060ff),
  glow: z.number().min(0).max(20).default(0),
  solid: z.boolean().default(true),
  /**
   * Shape union: boxes and cylinders with the same name draw their edge lines as one solid (no lines inside
   * other members or across their faces). The editor's Union button sets it for a selection.
   */
  union: z.string().min(1).optional(),
});

/**
 * Jump pad. Modes:
 *   target: launches the player to land on `target` (world space), peaking `apex` meters above the
 *     higher of the pad and the target (Q3 trigger_push style).
 *   angled: launches at `speed` m/s, `pitch` degrees above horizontal, toward the pad's facing
 *     (its yaw; local -Z).
 *   vertical: straight up at `speed` m/s (horizontal speed is cancelled).
 */
export const JumpPadEntity = z.object({
  ...base,
  type: z.literal('jumpPad'),
  mode: z.enum(['target', 'angled', 'vertical']).default('target'),
  radius: z.number().positive().default(1.5),
  /** target mode: landing point (world space). */
  target: Vec3.default([0, 0, 0]),
  /** target mode: arc height above the higher end (m). */
  apex: z.number().positive().default(4),
  /** angled / vertical: launch speed (m/s). */
  speed: z.number().positive().max(200).default(20),
  /** angled: degrees above horizontal. */
  pitch: z.number().min(0).max(90).default(45),
  color: Color.default(0xffff00),
});

/**
 * Accel zone: a volume (centered on `position`, `size` = full extents) you pass through. While the
 * player overlaps it, their speed along the zone's facing (local -Z after rotation, tilt included)
 * is raised to at least `speed`. Not solid: place them on surf ramps for boosts.
 */
export const AccelZoneEntity = z.object({
  ...base,
  type: z.literal('accelZone'),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([4, 4, 8]),
  /** Speed added along the zone's facing (m/s) per pass, on top of your speed. It never takes you past 2x this. */
  speed: z.number().positive().default(25),
  /** Seconds over which `speed` is added after you touch the zone (it keeps adding if you leave). */
  duration: z.number().positive().default(0.5),
  color: Color.default(0x00ff88),
});

/**
 * Synthwave terrain (conduit levels): a low-poly heightfield centered on `position`, `width` across local X and
 * `length` along local Z. A valley down the middle (y = 0 at `position`) rises into mountains on both sides; a
 * wandering chasm runs the full length, and an optional cross chasm runs across it at `crossAt` of the length.
 * Chasm walls drop to a floor `chasmDepth` below. Faces are dark, the polygon edges glow in `color`.
 * Generator: zone/terrain.ts.
 */
export const TerrainEntity = z.object({
  ...base,
  type: z.literal('terrain'),
  /** Uniform scale of the whole terrain (every length and height setting below is before scaling). */
  scale: z.number().positive().default(1),
  width: z.number().positive().default(240),
  length: z.number().positive().default(600),
  /** Grid cell (m). Smaller = finer facets, more triangles. */
  cell: z.number().min(1).max(50).default(6),
  seed: z.number().int().default(1),
  /** Random offset of the grid vertices (fraction of a cell): the hand-drawn wobble in the lines. */
  jitter: z.number().min(0).max(0.9).default(0.35),
  /** Full width of the valley floor (mountains start rising past it). */
  valleyWidth: z.number().min(0).default(110),
  /** How much the valley floor rises from the middle to its edges (m). */
  valleyRise: z.number().default(4),
  /** Valley floor bumps (m) and their size (m). */
  floorNoise: z.number().min(0).default(3),
  floorScale: z.number().positive().default(60),
  /** Valley floor terraces: step height (m), 0 = smooth. */
  terrace: z.number().min(0).default(1.5),
  /** Fraction of each terrace step that is slope (the rest is flat). */
  terraceSlope: z.number().min(0.01).max(1).default(0.35),
  mountainHeight: z.number().min(0).default(70),
  /** Distance over which the mountains grow in past the valley edge (m). */
  mountainRamp: z.number().min(0).default(40),
  /** Average distance between peaks (m). */
  peakSpacing: z.number().positive().default(40),
  /** Noise on the mountain slopes (m). */
  mountainDetail: z.number().min(0).default(6),
  chasmWidth: z.number().min(0).default(22),
  /** Width variation along the chasm (fraction). */
  chasmWidthVar: z.number().min(0).max(0.9).default(0.4),
  /** How far the chasm meanders off the center line (m), and the length of its bends (m). */
  chasmWander: z.number().min(0).default(30),
  chasmWanderScale: z.number().positive().default(110),
  /** Jagged chasm edges: amplitude (m) and size (m) of the edge noise. */
  jag: z.number().min(0).default(2.5),
  jagScale: z.number().positive().default(9),
  /** Cross chasm (across the width): on/off, where along the length (0..1), width and meander (m). */
  cross: z.boolean().default(true),
  crossAt: z.number().min(0).max(1).default(0.5),
  crossWidth: z.number().min(0).default(18),
  crossWander: z.number().min(0).default(14),
  /** Mountains wear down toward the cross chasm over this distance (m, 0 = sheer cliffs); `erosionNoise` varies it along the edge. */
  crossErosion: z.number().min(0).default(60),
  erosionNoise: z.number().min(0).max(1).default(0.6),
  /** Chasm floor depth below the valley (m); `chasmFloor: false` leaves the chasm bottomless (add a kill plane). */
  chasmDepth: z.number().positive().default(60),
  chasmFloor: z.boolean().default(true),
  /** Quad diagonals get a line where the surface bends more than this (degrees): facets on slopes, a grid on flats. */
  diagonalAngle: z.number().min(0).max(90).default(12),
  /** Line thickness in pixels (≤ 1 = plain 1 px lines). */
  lineWidth: z.number().min(0.5).max(12).default(1.5),
  color: Color.default('#ff2d7a'),
  /**
   * False floor: a flat glowing surface at `lakeLevel` (m relative to the valley middle, before scaling; negative =
   * below it) under the whole terrain, seen only where the chasms open: a glowing river or lake. Visual only (no
   * collider: add a kill plane). Pair it with the zone sky's low haze (`lowTop` just below the valley floor).
   */
  lake: z.boolean().default(false),
  lakeLevel: z.number().default(-20),
  lakeColor: Color.default('#ff4f8a'),
  /** Brightness of the lake surface (× its color). */
  lakeGlow: z.number().min(0).default(1.5),
});

/**
 * See-through portal: an invisible rectangle (`size` = width × height, in the local XY plane, centered on
 * `position`) linked to another portal by `target` (an id in this zone, or "zone/id" in another zone; link both
 * ways). Looking through it shows the target's surroundings (that zone's geometry, sky and fog) as if they
 * continued here; crossing it moves the player, projectiles and enemies there, keeping speed and facing relative
 * to the two portals. Both sides work. Build the visible frame into the zone's geometry. The target zone is kept
 * loaded while you're in this one (no need to list it in `neighbours`).
 */
export const PortalEntity = z.object({
  ...base,
  type: z.literal('portal'),
  size: z.tuple([z.number().positive(), z.number().positive()]).default([4, 6]),
  target: z.string().default(''),
  /**
   * Farther than this (m) the far side isn't rendered: the opening shows the target zone's horizon color, like
   * fully fogged distance. The view fades into that over the last fifth of the distance.
   */
  viewDistance: z.number().positive().default(100),
});

/** Bézier anchor for surf ramps. `in`/`out` are handle offsets from `p`; zero handles = straight. */
export const CurvePoint = z.object({
  p: Vec3,
  in: Vec3.default([0, 0, 0]),
  out: Vec3.default([0, 0, 0]),
  /** Bank angle in degrees around the curve direction (positive = right side down). */
  roll: z.number().default(0),
});

/**
 * Surf ramp: a cross-section swept along a chain of cubic Bézier segments (local space).
 * profile "surf": wedge with its base on the curve, sides at `angle` (> ~46° is surfable).
 * profile "oneSided": a single sloped slab (only one surfable face), `side` says which side of the
 *   curve direction it faces; the high edge runs along the curve, `thickness` is the slab depth.
 * profile "flat": strip with its top surface on the curve, `thickness` deep.
 * profile "halfpipe": U channel with its floor on the curve: `halfWidth` to each lip, curved
 *   transitions of radius `depth` (walls are as tall as `depth`), `thickness` shell.
 */
export const SurfRampEntity = z.object({
  ...base,
  type: z.literal('surfRamp'),
  points: z.array(CurvePoint).min(2),
  profile: z.enum(['surf', 'oneSided', 'flat', 'halfpipe']).default('surf'),
  /** oneSided only: which side (relative to the curve direction) the surfable face is on. */
  side: z.enum(['left', 'right']).default('left'),
  halfWidth: z.number().positive().default(5),
  angle: z.number().gt(0).lt(90).default(60),
  thickness: z.number().positive().default(1),
  /** halfpipe only: wall height and transition radius. */
  depth: z.number().positive().default(4),
  /** skate = frictionless (slides keep speed, like skate floors). */
  surface: z.enum(['default', 'skate']).default('default'),
  /** Skate surfaces: light pulses travel from the first point to the last (forward) or back (reverse). */
  flow: z.enum(['forward', 'reverse']).default('forward'),
  /** Samples per meter along the curve. */
  resolution: z.number().positive().max(8).default(1),
  /** Closed loop: the last point joins back to the first (no end caps). Needs 3+ points. */
  closed: z.boolean().default(false),
  /** glass: see-through, refracts the world behind it, glowing edge rails. neon: opaque dark surface with a grid. */
  shader: z.enum(['glass', 'neon']).default('glass'),
  /**
   * Glass only: what's on the glass. hex: hex seams painted on one smoothly warped sheet. hexLens: every hex tile
   * bends the view on its own (a lens per tile). lines: thin stripes along the ramp. clear: just the warped sheet.
   */
  texture: z.enum(['hex', 'hexLens', 'lines', 'clear']).default('hex'),
  color: Color.default(0xff00ff),
});

/**
 * Kill plane: a horizontal rectangle (local XZ, `size` = [width, length], centered on position).
 * A player passing down through it dies and respawns. Editor-only visual; meant for under the map.
 */
export const KillPlaneEntity = z.object({
  ...base,
  type: z.literal('killPlane'),
  size: z.tuple([z.number().positive(), z.number().positive()]).default([2000, 2000]),
  color: Color.default(0xff2040),
});

export const SpawnEntity = z.object({
  ...base,
  type: z.literal('spawn'),
});

/**
 * Checkpoint: an invisible box (centered on position, `size` = full extents, rotated). When the player walks in,
 * it becomes the active checkpoint: from then on dying respawns them at its `spawn` (the id of a
 * `checkpointSpawn` or `spawn` in the same zone), facing that spawn's direction. The last checkpoint walked
 * through wins. Entering another zone with its own `spawn` goes back to that zone's spawn until a checkpoint
 * there is reached.
 */
export const CheckpointEntity = z.object({
  ...base,
  type: z.literal('checkpoint'),
  spawn: z.string().default(''),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([6, 4, 6]),
});

/**
 * Flag trigger: an invisible box (centered on position, `size` = full extents, rotated). When the player walks in,
 * it sets `flag` to `value` (saved with progress). Entities whose `when` uses the flag appear or go.
 */
export const FlagTriggerEntity = z.object({
  ...base,
  type: z.literal('flagTrigger'),
  flag: z.string().regex(FLAG_PATTERN, 'a flag name (letters, digits, _ . : -)'),
  value: z.boolean().default(true),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([6, 4, 6]),
});

/** Where a checkpoint respawns the player (feet on position, facing its yaw). Not a zone's start point. */
export const CheckpointSpawnEntity = z.object({
  ...base,
  type: z.literal('checkpointSpawn'),
});

/** Weapon ids (shared by pickups here and the weapon definitions in packages/game). */
export const WEAPON_IDS = [
  'disintegrator',
  'bruteForce',
  'memoryLeak',
  'packetBurst',
  'liveWire',
  'killProcess',
  'bufferOverflow',
  'zeroDay',
] as const;
export const WeaponId = z.enum(WEAPON_IDS);
export type WeaponId = z.infer<typeof WeaponId>;

/** Training dummy: a player-sized target with health that respawns. For testing weapons. */
export const DummyEntity = z.object({
  ...base,
  type: z.literal('dummy'),
  health: z.number().positive().default(200),
  /** Seconds until it stands back up after being killed. */
  respawn: z.number().nonnegative().default(3),
  color: Color.default(0xffaa22),
});

/**
 * Pickup (Q3 rules). health +25 up to 100, healthSmall +5 and megaHealth +100 up to 200,
 * armorShard +5 / armor +50 / heavyArmor +100 up to 200, weapon (gives the weapon and some ammo),
 * ammo (for `weapon`). `respawn` overrides the default respawn time in seconds.
 */
export const PickupEntity = z.object({
  ...base,
  type: z.literal('pickup'),
  item: z.enum(['health', 'healthSmall', 'megaHealth', 'armorShard', 'armor', 'heavyArmor', 'weapon', 'ammo']).default('health'),
  weapon: WeaponId.optional(),
  respawn: z.number().nonnegative().optional(),
});

/**
 * Enemy spawner: when the player comes within `activation` meters, spawns `count` enemies within
 * `radius`. Once the wave is cleared it can trigger again after `respawn` seconds (0 = once).
 */
/** Enemy kinds: crawler (ground charger), drone (flyer), and the crimson Sentinels: crimson (flyer), spider and tripod (ground). */
export const EnemyKind = z.enum(['crawler', 'drone', 'crimson', 'spider', 'tripod']);
export type EnemyKind = z.infer<typeof EnemyKind>;

/** Opt-in capabilities. Future organic kinds have no skin picker by default. */
export const supportsEnemySkin = (kind: EnemyKind): kind is 'drone' | 'crimson' | 'spider' | 'tripod' =>
  kind === 'drone' || kind === 'crimson' || kind === 'spider' || kind === 'tripod';

export const SENTINEL_GUNMETAL = 0x483f42;
const skinRGB = z.number().int().min(0).max(0xffffff);

export const BossKind = z.enum(['garbageCollector', 'neonThornburst', 'celestialManta', 'emberclawLeviathan']);
export type BossKind = z.infer<typeof BossKind>;
export const bossNames: Record<BossKind, string> = {
  garbageCollector: 'Garbage Collector', neonThornburst: 'Neon Thornburst',
  celestialManta: 'Celestial Manta', emberclawLeviathan: 'Emberclaw Leviathan',
};
const hitPoints = z.number().int().positive();
const armorPoints = z.number().int().nonnegative();
export const BossProfile = z.strictObject({
  hp: hitPoints, armor: armorPoints,
  scale: z.number().positive().optional(), radius: z.number().positive().optional(),
  cooldown: z.tuple([z.number().nonnegative(), z.number().nonnegative()])
    .refine(([min, max]) => min <= max, 'Minimum cooldown exceeds maximum').optional(),
  speed: z.number().nonnegative(), patrolSpeed: z.number().nonnegative(),
});
export type BossProfile = z.infer<typeof BossProfile>;
export const BossProfiles = z.partialRecord(BossKind, BossProfile);

export const EnemyProfile = z.strictObject({
  hp: hitPoints.optional(),
  armor: armorPoints.optional(),
  scale: z.number().positive(),
  radius: z.number().positive(),
  speed: z.number().nonnegative(),
  patrolSpeed: z.number().nonnegative(),
  cooldown: z.tuple([z.number().nonnegative(), z.number().nonnegative()]).optional(),
});
export type EnemyProfile = z.infer<typeof EnemyProfile>;
export const EnemyProfiles = z.partialRecord(EnemyKind, EnemyProfile).superRefine((profiles, ctx) => {
  for (const kind of EnemyKind.options) {
    const p = profiles[kind];
    if (!p) continue;
    if ((kind === 'drone' || kind === 'crimson') !== !!p.cooldown ||
        (p.cooldown && p.cooldown[0] > p.cooldown[1]))
      ctx.addIssue({ code: 'custom', path: [kind], message: 'Invalid weapon cooldown range' });
  }
});

export const EnemyDefaults = z.strictObject({ sentinelSkinColor: skinRGB, profiles: EnemyProfiles, bosses: BossProfiles.optional() });
export type EnemyDefaults = z.infer<typeof EnemyDefaults>;

/** Older files saved the skin alongside each kind. Prefer the first customized sentinel swatch. */
export function parseEnemyDefaults(raw: unknown): EnemyDefaults {
  if (raw && typeof raw === 'object' && ('profiles' in raw || 'sentinelSkinColor' in raw)) return EnemyDefaults.parse(raw);
  const legacy = z.partialRecord(EnemyKind, EnemyProfile.extend({ skinColor: skinRGB.optional() })).parse(raw);
  const profiles: EnemyDefaults['profiles'] = {};
  let customColor: number | undefined;
  for (const kind of EnemyKind.options) {
    if (!legacy[kind]) continue;
    const { skinColor, ...profile } = legacy[kind];
    if (supportsEnemySkin(kind) && skinColor !== SENTINEL_GUNMETAL) customColor ??= skinColor;
    profiles[kind] = profile;
  }
  return EnemyDefaults.parse({ sentinelSkinColor: customColor ?? SENTINEL_GUNMETAL, profiles });
}

export const EnemySpawnEntity = z.object({
  ...base,
  type: z.literal('enemySpawn'),
  enemy: EnemyKind.default('crawler'),
  count: z.number().int().min(1).max(64).default(6),
  radius: z.number().nonnegative().default(6),
  activation: z.number().positive().default(35),
  respawn: z.number().nonnegative().default(20),
  /**
   * Until they notice the player, the enemies patrol: `patrol` = id of a `waypoint` (they follow its `next` chain) or a
   * `patrolVolume` (they wander inside it) in the same zone. Empty = they idle around the spawn point.
   */
  patrol: z.string().default(''),
  /** They notice the player within this many meters (with line of sight), or when hurt. A noticing enemy alerts its wave. */
  aggro: z.number().positive().default(25),
});

/**
 * One placed enemy (display, tests, scripted encounters). Faces its rotation (yaw). `ai`: `idle` = frozen in place (never
 * moves, notices or fires; still takes damage), `patrol` = walks its `patrol` (waypoint / patrolVolume id) or mills about
 * until it notices the player, `combat` = engaged from the start. Ground enemies stand with their feet at `position`;
 * fliers hang at it. `respawn` (s) brings it back after it is killed (0 = only when the world resets).
 */
export const EnemyEntity = z.object({
  ...base,
  type: z.literal('enemy'),
  enemy: EnemyKind.default('crawler'),
  skinColor: Color.optional(),
  ai: z.enum(['idle', 'patrol', 'combat']).default('idle'),
  patrol: z.string().default(''),
  aggro: z.number().positive().default(25),
  /** Spawned while the player is within this many meters (the editor always shows it). */
  activation: z.number().positive().default(60),
  respawn: z.number().nonnegative().default(0),
});

/**
 * Patrol path point (editor-only). Chain them with `next` (a waypoint id in the same zone): a chain that comes back
 * to itself loops, an open one is walked back and forth. Enemies pause `wait` seconds here. Fliers keep the point's
 * height; ground enemies only use its x/z.
 */
export const WaypointEntity = z.object({
  ...base,
  type: z.literal('waypoint'),
  next: z.string().default(''),
  wait: z.number().nonnegative().default(0),
});

/** Patrol volume (editor-only): enemies whose spawner patrols it wander between random points inside it. */
export const PatrolVolumeEntity = z.object({
  ...base,
  type: z.literal('patrolVolume'),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([16, 6, 16]),
  /** Seconds they linger at each point (random in this range). */
  wait: z.tuple([z.number().nonnegative(), z.number().nonnegative()]).default([0.5, 2.5]),
});

export const BossEntity = z.object({
  ...base,
  type: z.literal('boss'),
  boss: BossKind.default('garbageCollector'),
  // Existing authored encounters used distance activation before AI was configurable.
  ai: z.enum(['idle', 'patrol', 'combat']).default('combat'),
  patrol: z.string().default(''),
  aggro: z.number().positive().default(25),
  activation: z.number().positive().default(45),
});

/**
 * Dynamic physics box (crates, props). Mass = size volume × density (water is density 1: lighter boxes
 * float). Health comes from the mass too (a 1 m crate at density 1 has 400 HP); enough damage breaks it.
 */
export const DynamicBoxEntity = z.object({
  ...base,
  type: z.literal('dynamicBox'),
  size: Vec3.default([1, 1, 1]),
  density: z.number().positive().default(1),
  color: Color.default(0xff3366),
});

/**
 * Water. `position` is the source: the water surface is at its height, and the water spreads out from
 * it in every direction until it meets geometry (walls, the rim of a basin), filling down to the floor.
 * If it reaches `maxRadius` or spills over an edge with no floor below, the basin leaks (drawn red).
 */
export const WaterEntity = z.object({
  ...base,
  type: z.literal('water'),
  /** How far the water may spread from the source (m). */
  maxRadius: z.number().positive().max(300).default(60),
  /** Fill grid cell size (m). Smaller follows curved shores more closely but costs more. */
  cell: z.number().min(0.25).max(4).default(1),
  color: Color.default(0x1a6cff),
});

/**
 * Dialogue trigger: a box (centered on position, `size` = full extents, rotated). When the player walks in,
 * it starts the Ink knot `knot` as a conversation (pauses the game) or plays it as a bark (one line, no pause).
 * `once` triggers fire a single time per session.
 */
export const DialogueTriggerEntity = z.object({
  ...base,
  type: z.literal('dialogueTrigger'),
  knot: z.string().regex(/^[A-Za-z_][\w.]*$/, 'an Ink knot name (letters, digits, _; stitch with .)'),
  /** Only fires once these are met (see `requirement`). */
  ...requirement,
  mode: z.enum(['conversation', 'bark']).default('conversation'),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([6, 4, 6]),
  once: z.boolean().default(true),
});

/**
 * Teleporter: a cube (`size` = edge length, always a cube) standing on `position`. Walking in moves the player
 * to the `target` teleporter instantly, keeping their speed and their facing relative to the teleporter:
 * enter heading along this one's arrow (local -Z) and you leave along the target's arrow. Same rotation on
 * both = same direction and velocity out as in. `target` is an id in the same zone, or "<zone>/<id>"
 * (another zone: the game travels there). Empty = exit only. With `requires`, it's hidden and inactive until
 * they're met (e.g. an arena's way back to the hub, after its boss).
 */
export const TeleporterEntity = z.object({
  ...base,
  type: z.literal('teleporter'),
  size: z.number().min(1.5).max(50).default(3),
  target: z.string().default(''),
  ...requirement,
  color: Color.default(0x9f5cff),
});

/**
 * Gate: a solid barrier (box, `size` = full extents, centered on position) blocking a route until its
 * requirement is met, then it opens (disappears). E.g. the hub's route 2 needs arena 1 completed.
 */
export const GateEntity = z.object({
  ...base,
  type: z.literal('gate'),
  size: Vec3.default([8, 6, 1]),
  ...requirement,
  color: Color.default(0xff3366),
});

/**
 * Sliding door: two panels that meet in the middle of the opening. `position` is the bottom center, `size` = [width,
 * height, thickness] (width along local X). Opening slides the panels sideways out of the opening (put the
 * opening's sides in walls so they disappear). Opened and closed by `switch` entities (E); `open` = starts open.
 * An open door shuts itself after `stayOpen` seconds.
 */
export const DoorEntity = z.object({
  ...base,
  type: z.literal('door'),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).default([4, 4, 0.25]),
  open: z.boolean().default(false),
  /** Seconds to open or close. Opening eases out (fast, then settles); closing eases in (slow start, slams shut). */
  duration: z.number().positive().default(0.35),
  /** Once fully open, it closes itself after this many seconds. 0 = stays open until a switch closes it. */
  stayOpen: z.number().min(0).default(5),
  color: Color.default(0x4060ff),
  /** Light along the panels' meeting edges. */
  lightColor: Color.default(0xff0a06),
  /**
   * Lights that show the door's state: glowing boxes / cylinders (ids in this zone, e.g. the frame's light strips).
   * They keep their own color while the door is closed and blend to `openLightColor` as it opens.
   */
  lights: z.array(z.string()).default([]),
  openLightColor: Color.default(0xffffff),
});

/**
 * Wall switch: a small panel with a lit button on its front (local -Z). The player presses E nearby (facing it) to
 * toggle `target`, a door id in the same zone.
 */
export const SwitchEntity = z.object({
  ...base,
  type: z.literal('switch'),
  target: z.string().default(''),
  color: Color.default(0x4060ff),
  /** Button color while the door is closed / open. Unset = match the door (its frame light color / `openLightColor`). */
  closedColor: Color.optional(),
  openColor: Color.optional(),
});

export const Entity = z.discriminatedUnion('type', [
  BoxEntity,
  CylinderEntity,
  SurfRampEntity,
  TerrainEntity,
  JumpPadEntity,
  AccelZoneEntity,
  SpawnEntity,
  CheckpointEntity,
  CheckpointSpawnEntity,
  FlagTriggerEntity,
  KillPlaneEntity,
  DummyEntity,
  PickupEntity,
  EnemySpawnEntity,
  EnemyEntity,
  WaypointEntity,
  PatrolVolumeEntity,
  BossEntity,
  DynamicBoxEntity,
  WaterEntity,
  DialogueTriggerEntity,
  TeleporterEntity,
  PortalEntity,
  GateEntity,
  DoorEntity,
  SwitchEntity,
]);
export type Entity = z.infer<typeof Entity>;
export type EntityInput = z.input<typeof Entity>;
export type EntityType = Entity['type'];

/**
 * Zone sky and fog (render/atmosphere.ts). Every field is optional: unset ones keep the default look (near-black,
 * black fog 60–220 m, no sun). Colors: hex. Angles: degrees. The game blends to a zone's sky when you enter it.
 */
export const ZoneSky = z.object({
  /** Sky gradient: straight up, at the horizon, below the horizon. */
  zenith: Color.optional(),
  horizon: Color.optional(),
  ground: Color.optional(),
  /** Bright band right at the horizon (0..). */
  horizonGlow: z.number().min(0).optional(),
  /** How high (0..1, 1 = straight up) the gradient reaches `zenith`. */
  zenithHeight: z.number().min(0).max(1).optional(),
  /** Sun disc: top and bottom colors, direction (yaw like entities: 0 = toward -Z), angular radius (0 = none). */
  sunTop: Color.optional(),
  sunBottom: Color.optional(),
  sunYaw: z.number().optional(),
  sunElevation: z.number().min(-90).max(90).optional(),
  sunSize: z.number().min(0).max(80).optional(),
  sunBrightness: z.number().min(0).optional(),
  /** Halo around the sun (also tints the fog that way). */
  sunGlow: z.number().min(0).optional(),
  /** Horizontal gaps in the lower half of the sun (0 = a plain disc). */
  sunStripes: z.number().min(0).max(40).optional(),
  /** Distance fog (fades to the sky color in that direction): start, full, max opacity (0..1). */
  fogNear: z.number().min(0).optional(),
  fogFar: z.number().positive().optional(),
  fogStrength: z.number().min(0).max(1).optional(),
  /** Low haze: below `lowTop` (world y) surfaces fade toward `lowColor`, fully (× lowStrength) at `lowBottom`. */
  lowColor: Color.optional(),
  lowTop: z.number().optional(),
  lowBottom: z.number().optional(),
  lowStrength: z.number().min(0).max(1).optional(),
});
export type ZoneSky = z.infer<typeof ZoneSky>;

/**
 * 3D skybox (Source-style): miniature scenery in another zone, drawn behind this zone as if `scale` times bigger
 * and far away. The point `anchor` (world, in this zone) corresponds to `origin` (in the backdrop zone); the camera
 * moves through the miniature 1/scale as fast, so it barely shifts. Fog distances apply in full-size meters
 * (× `fogScale` to see further into the backdrop). Shared by `skyFrom` groups. The backdrop zone is never drawn
 * directly: build it out of the way, at any size.
 */
export const ZoneBackdrop = z.object({
  zone: z.string().regex(/^[a-z0-9-]+$/),
  origin: Vec3,
  anchor: Vec3,
  scale: z.number().positive().default(16),
  fogScale: z.number().positive().default(1),
});
export type ZoneBackdrop = z.infer<typeof ZoneBackdrop>;

export const Zone = z.object({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  /**
   * Neighbouring zone ids. While the player is in this zone, its neighbours are loaded too, so a
   * connector's far end is ready by the time the player gets there.
   */
  neighbours: z.array(z.string()).default([]),
  /**
   * World-space box the player counts as "in this zone" (streaming, respawn checkpoint, editor target).
   * Omitted: the bounds of the zone's geometry, padded (taller above, for jumps and surf arcs).
   */
  bounds: z.object({ min: Vec3, max: Vec3 }).optional(),
  /** false: level surfaces have no glowing grid, only their edge lines (e.g. the wake chamber). */
  grid: z.boolean().default(true),
  /** Ambient (hemisphere) light while the player is in this zone. Omitted: the default blue sky / purple ground. */
  ambient: z.object({ sky: Color, ground: Color }).optional(),
  sky: ZoneSky.optional(),
  /**
   * Use another zone's sky and ambient light (a group of joined zones sharing one look, e.g. an area and its boss
   * arena): its id. Walking between zones with the same sky changes nothing.
   */
  skyFrom: z.string().regex(/^[a-z0-9-]+$/).optional(),
  backdrop: ZoneBackdrop.optional(),
  /** Flags set when this zone's arena is completed (its boss defeated), besides the built-in "<zone id>:done". */
  completeFlags: z.array(z.string().regex(FLAG_PATTERN)).optional(),
  entities: z.array(Entity),
});
export type Zone = z.infer<typeof Zone>;
export type ZoneInput = z.input<typeof Zone>;

/** Validate and fill defaults. Throws a readable error listing every problem. */
export function parseZone(data: unknown): Zone {
  const r = Zone.safeParse(data);
  if (!r.success) throw new Error('Invalid zone:\n' + z.prettifyError(r.error));
  const ids = new Set<string>();
  for (const e of r.data.entities) {
    if (ids.has(e.id)) throw new Error(`Invalid zone: duplicate entity id "${e.id}"`);
    ids.add(e.id);
  }
  return r.data;
}

export function parseEntity(data: unknown): Entity {
  const r = Entity.safeParse(data);
  if (!r.success) throw new Error('Invalid entity:\n' + z.prettifyError(r.error));
  return r.data;
}

// ---------------------------------------------------------------------------------------------
// Canonical file format: default values dropped, stable key order, number arrays on one line.
// Every writer (editor save, MCP zone tools) goes through this so diffs stay small.

const FIRST_KEYS = ['id', 'name', 'group', 'type', 'position', 'rotation'];

// Built on first use (only file writers need it): unused, the game build leaves out zod's JSON Schema converter
let defaultsCache: Record<string, Record<string, unknown>> | null = null;
const defaultsByType = (): Record<string, Record<string, unknown>> => (defaultsCache ??= (() => {
  const js = z.toJSONSchema(Entity, { io: 'input' }) as {
    oneOf?: { properties: Record<string, { const?: unknown; default?: unknown }> }[];
  };
  const out: Record<string, Record<string, unknown>> = {};
  for (const s of js.oneOf ?? []) {
    const d: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(s.properties)) if (p.default !== undefined) d[k] = p.default;
    out[String(s.properties.type.const)] = d;
  }
  return out;
})());

function compactPoint(pt: { p: Vec3; in: Vec3; out: Vec3; roll: number }) {
  const o: Record<string, unknown> = { p: pt.p };
  if (pt.in.some((n) => n !== 0)) o.in = pt.in;
  if (pt.out.some((n) => n !== 0)) o.out = pt.out;
  if (pt.roll !== 0) o.roll = pt.roll;
  return o;
}

export function serializeZone(zone: Zone): string {
  const entities = zone.entities.map((e) => {
    const rec = e as Record<string, unknown>;
    const defaults = defaultsByType()[e.type] ?? {};
    const keys = [...FIRST_KEYS, ...Object.keys(rec).filter((k) => !FIRST_KEYS.includes(k))];
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      let v = rec[k];
      if (v === undefined) continue;
      if (k in defaults && JSON.stringify(defaults[k]) === JSON.stringify(v)) continue;
      if (k === 'points' && Array.isArray(v)) v = v.map(compactPoint);
      out[k] = v;
    }
    return out;
  });
  const json = JSON.stringify(
    { version: zone.version, id: zone.id, name: zone.name, neighbours: zone.neighbours, bounds: zone.bounds, grid: zone.grid === false ? false : undefined, ambient: zone.ambient, sky: zone.sky, skyFrom: zone.skyFrom, backdrop: zone.backdrop, entities },
    null,
    2,
  );
  return (
    json
      // Arrays of plain numbers on one line: [0, 0.05, 15]
      .replace(/\[\n\s+(-?[\d.eE+-]+(?:,\n\s+-?[\d.eE+-]+)*)\n\s+\]/g, (_, inner: string) => `[${inner.split(/,\n\s+/).join(', ')}]`)
      // Curve points on one line: { "p": [..], "out": [..] }
      .replace(
        /\{\n\s+("p": \[[^\]\n]*\](?:,\n\s+"(?:in|out|roll)": (?:\[[^\]\n]*\]|-?[\d.eE+-]+))*)\n\s+\}/g,
        (_, inner: string) => `{ ${inner.split(/,\n\s+/).join(', ')} }`,
      ) + '\n'
  );
}

export function colorNumber(c: z.infer<typeof Color>): number {
  return typeof c === 'number' ? c : parseInt(c.slice(1), 16);
}
