// Zone file format (content/zones/<id>/zone.json).
// Shared by the runtime, the editor and the MCP server. Imports valibot only, so Node can load it.
//
// Conventions: meters, +Y up, rotations are Euler degrees applied in YXZ order (yaw, then pitch, then roll).

import * as v from 'valibot';
import { CONDITION_PATTERN, FLAG_PATTERN } from './conditions.ts'; // .ts: Node loads this file directly (MCP server)

/** An object whose keys are some of `keys` (each optional), nothing else. */
function partialOf<K extends string, S extends v.GenericSchema>(keys: readonly K[], schema: S) {
  return v.strictObject(Object.fromEntries(keys.map((k) => [k, v.optional(schema)])) as { [P in K]: v.OptionalSchema<S, undefined> });
}

export const Vec3 = v.tuple([v.number(), v.number(), v.number()]);
export type Vec3 = v.InferOutput<typeof Vec3>;

/** Hex color as a number (0xff00ff) or a "#rrggbb" string. */
export const Color = v.union([v.pipe(v.number(), v.integer()), v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/))]);

const base = {
  id: v.pipe(v.string(), v.minLength(1)),
  name: v.optional(v.string()),
  /** Editor group (outliner folder). Selecting the group moves/rotates/deletes all its members. */
  group: v.optional(v.pipe(v.string(), v.minLength(1))),
  /**
   * Flags this entity needs to exist in the game (zone/conditions.ts): e.g. "hard", "!hard", "arena-1:done",
   * "returnPath". Unset = always there. Otherwise it has no visuals or collider and no game system sees it.
   */
  when: v.optional(v.pipe(v.string(), v.regex(CONDITION_PATTERN, 'flags separated by spaces, ! = not (e.g. "hard", "!hard returnPath")'))),
  position: Vec3,
  rotation: v.optional(Vec3, () => [0, 0, 0]),
};

/**
 * Progress requirement (gates, teleporters, dialogue triggers): active once every zone in `requires` is completed
 * (an arena is completed when its boss is defeated) and at least `requiresCount` arenas are completed in total.
 */
const requirement = {
  requires: v.optional(v.array(v.string()), () => []),
  requiresCount: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
};

/** Static box (floors, walls, platforms). surface "skate" = zero friction. */
export const BoxEntity = v.object({
  ...base,
  type: v.literal('box'),
  size: Vec3,
  /** true: empty inside (a room): `wall`-thick floor, walls and ceiling within `size`. Not for fence, facade or hologram boxes. */
  hollow: v.optional(v.boolean(), false),
  /** Thickness (m) of a hollow box's walls, floor and ceiling. */
  wall: v.optional(v.pipe(v.number(), v.minValue(0.05)), 0.5),
  color: v.optional(Color, 0x4060ff),
  surface: v.optional(v.picklist(['default', 'skate']), 'default'),
  /** Skate surfaces: which way the light pulses travel along the box's long side (local +X or -Z). */
  flow: v.optional(v.picklist(['forward', 'reverse']), 'forward'),
  /** Solid light (floor strips, light panels): brightness of a flat glow in `color`. 0 = the usual neon surface. */
  glow: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(20)), 0),
  /** Layered cyan glass cladding with a six-meter floor pitch. */
  facade: v.optional(v.boolean()),
  /** One-based rows from the bottom of this box that expose the building core. */
  glasslessRows: v.optional(v.array(v.pipe(v.number(), v.integer(), v.minValue(1)))),
  /** true: a hologram window (data cubes and pipes behind dark glass) in `color`. The pane is thin along local X; usually `solid: false`. */
  hologram: v.optional(v.boolean(), false),
  /** Hologram boxes: draw only the top (+Y) face (texture only on the surface above, none below). */
  hologramTopOnly: v.optional(v.boolean(), false),
  /** false: no collider (decoration you can walk through, e.g. light strips set into the floor). */
  solid: v.optional(v.boolean(), true),
  /** true: not drawn in the game (the editor shows its outline): an invisible collider, e.g. a ramp under fake steps. */
  invisible: v.optional(v.boolean(), false),
  /**
   * true: drawn as the hub's shield fence instead of a box: an armored rail along local X at the box's bottom, the
   * energy curtain rising from it, facing local +Z. Usually `solid: false`, with an `invisible` wall for collision.
   */
  fence: v.optional(v.boolean(), false),
  /**
   * Shape union: boxes and cylinders with the same name draw their edge lines as one solid (no lines inside
   * other members or across their faces). The editor's Union button sets it for a selection.
   */
  union: v.optional(v.pipe(v.string(), v.minLength(1))),
});

/**
 * Cylinder (axis = local Y, `height` tall): discs, round platforms, ring walls (`innerRadius` > 0) and arcs of them
 * (`arc` < 360: the arc is centered on local -Z, so yaw aims it; gaps for doors). `anchor` puts `position` at the
 * vertical center (default) or at the top face (`top`: changing `height` extends the bottom downward, keeping the
 * top fixed). `glow` and `solid` work like the box's (glowing rings, light bands).
 */
export const CylinderEntity = v.object({
  ...base,
  type: v.literal('cylinder'),
  radius: v.optional(v.pipe(v.number(), v.gtValue(0)), 4),
  /** 0 = solid disc; otherwise a ring (tube) with this hole. */
  innerRadius: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  height: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
  /** Vertical anchor: center = position is the middle; top = position is the top face (the height hangs below it). */
  anchor: v.optional(v.picklist(['center', 'top']), 'center'),
  /** Radius at the top (unset = `radius`): a taper (frustum); with few `segments`, sloped faces like a pyramid. */
  topRadius: v.optional(v.pipe(v.number(), v.gtValue(0))),
  /** Degrees of the circle that exist, centered on local -Z. */
  arc: v.optional(v.pipe(v.number(), v.gtValue(0), v.maxValue(360)), 360),
  /** Segments for a full circle (fewer for a faceted look). */
  segments: v.optional(v.pipe(v.number(), v.integer(), v.minValue(3), v.maxValue(256)), 64),
  color: v.optional(Color, 0x4060ff),
  /** Clear refractive glass tinted by color. Takes precedence over glow. */
  glass: v.optional(v.boolean(), false),
  /** Additive light shell (a hollow pillar/beam of light): brightest at grazing edges, clear in the middle. */
  beam: v.optional(v.boolean(), false),
  glow: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(20)), 0),
  solid: v.optional(v.boolean(), true),
  /** true: not drawn in the game (the editor shows it): an invisible collider. */
  invisible: v.optional(v.boolean(), false),
  /**
   * Shape union: boxes and cylinders with the same name draw their edge lines as one solid (no lines inside
   * other members or across their faces). The editor's Union button sets it for a selection.
   */
  union: v.optional(v.pipe(v.string(), v.minLength(1))),
  /** Shatter the cylinder into prefractured Voronoi shards when `flag` is set (e.g. the arena's glass floor). */
  shatterOn: v.optional(v.object({
    flag: v.pipe(v.string(), v.regex(FLAG_PATTERN)),
    drainTo: v.optional(Vec3),
  })),
});

/**
 * Jump pad. Modes:
 *   target: launches the player to land on `target` (world space), peaking `apex` meters above the
 *     higher of the pad and the target (Q3 trigger_push style).
 *   angled: launches at `speed` m/s, `pitch` degrees above horizontal, toward the pad's facing
 *     (its yaw; local -Z).
 *   vertical: straight up at `speed` m/s (horizontal speed is cancelled).
 */
export const JumpPadEntity = v.object({
  ...base,
  type: v.literal('jumpPad'),
  mode: v.optional(v.picklist(['target', 'angled', 'vertical']), 'target'),
  radius: v.optional(v.pipe(v.number(), v.gtValue(0)), 1.5),
  /** target mode: landing point (world space). */
  target: v.optional(Vec3, () => [0, 0, 0]),
  /** target mode: arc height above the higher end (m). */
  apex: v.optional(v.pipe(v.number(), v.gtValue(0)), 4),
  /** Target mode: hold the launch heading in flight and cap horizontal speed on landing. */
  guided: v.optional(v.boolean(), false),
  /** angled / vertical: launch speed (m/s). */
  speed: v.optional(v.pipe(v.number(), v.gtValue(0), v.maxValue(200)), 20),
  /** angled: degrees above horizontal. */
  pitch: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(90)), 45),
  /** Don't play the companion's launch bark when this pad fires (e.g. a pad whose landing has an urgent hint). */
  muteBark: v.optional(v.boolean(), false),
  color: v.optional(Color, 0xffff00),
});

/** An open glass vessel. The meridian runs from the foot to the rim. */
export const BowlShellEntity = v.object({
  ...base,
  type: v.literal('bowlShell'),
  /** Pairs of outer radius and local height, in meters. */
  profile: v.pipe(v.array(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.number()])), v.minLength(2), v.maxLength(64),
    v.check((points) => points.every((point, i) => i === 0 || point[1] > points[i - 1][1]), 'Bowl profile heights must increase')),
  thickness: v.optional(v.pipe(v.number(), v.gtValue(0)), 0.5),
  /** Maximum height variation along the fractured rim. */
  jagged: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /** Height of an opaque liquid insert, sampled from the interior profile. */
  liquidLevel: v.optional(v.number()),
  color: v.optional(Color, '#a48af4'),
  shatterOn: v.optional(v.object({
    flag: v.pipe(v.string(), v.regex(FLAG_PATTERN)),
    /** Local point that the liquid collapses toward when the shell breaks. */
    drainTo: v.optional(Vec3),
  })),
});

/**
 * Accel zone: a volume (centered on `position`, `size` = full extents) you pass through. While the
 * player overlaps it, their speed along the zone's facing (local -Z after rotation, tilt included)
 * is raised to at least `speed`. Not solid: place them on surf ramps for boosts.
 */
export const AccelZoneEntity = v.object({
  ...base,
  type: v.literal('accelZone'),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [4, 4, 8]),
  /** Speed added along the zone's facing (m/s) per pass, on top of your speed. It never takes you past 2x this. */
  speed: v.optional(v.pipe(v.number(), v.gtValue(0)), 25),
  /** Seconds over which `speed` is added after you touch the zone (it keeps adding if you leave). */
  duration: v.optional(v.pipe(v.number(), v.gtValue(0)), 0.5),
  color: v.optional(Color, 0x00ff88),
});

/**
 * Ramp boost: an accel zone attached to a surf ramp (`ramp` = its id in this zone). It covers the ramp's riding
 * surface from `from` to `to` (meters along the ramp's curve, from its first point) and reaches `height` above it,
 * so a player in the air just over the ramp gets it too. The boost points along the ramp from `from` toward `to`
 * (put `to` before `from` to boost the other way) and follows its bends. Same boost rules as accelZone. Built on the
 * ramp, so it moves and reshapes with it; position/rotation are not used (the editor keeps position at its middle).
 */
export const RampBoostEntity = v.object({
  ...base,
  position: v.optional(Vec3, () => [0, 0, 0]),
  type: v.literal('rampBoost'),
  ramp: v.string(),
  /** Start (m along the ramp's curve). */
  from: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /** End (m along the ramp's curve). */
  to: v.optional(v.pipe(v.number(), v.minValue(0)), 10),
  /** How far above the surface it reaches (m). 2 = about the player's height. */
  height: v.optional(v.pipe(v.number(), v.gtValue(0)), 2),
  /** Two-sided (surf profile) ramps: which faces it covers, relative to the curve direction. Ribbons: left = top face, right = underside. */
  faces: v.optional(v.picklist(['both', 'left', 'right']), 'both'),
  /** Speed added along the ramp (m/s) per pass, on top of your speed. It never takes you past 2x this. */
  speed: v.optional(v.pipe(v.number(), v.gtValue(0)), 25),
  /** Seconds over which `speed` is added after you touch it (it keeps adding if you leave). */
  duration: v.optional(v.pipe(v.number(), v.gtValue(0)), 0.5),
  color: v.optional(Color, 0x00ff88),
});

/**
 * Synthwave terrain (conduit levels): a low-poly heightfield centered on `position`, `width` across local X and
 * `length` along local Z. A valley down the middle (y = 0 at `position`) rises into mountains on both sides; a
 * wandering chasm runs the full length, and an optional cross chasm runs across it at `crossAt` of the length.
 * Chasm walls drop to a floor `chasmDepth` below. Faces are dark, the polygon edges glow in `color`.
 * Generator: zone/terrain.ts.
 */
export const TerrainEntity = v.object({
  ...base,
  type: v.literal('terrain'),
  /** Uniform scale of the whole terrain (every length and height setting below is before scaling). */
  scale: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
  width: v.optional(v.pipe(v.number(), v.gtValue(0)), 240),
  length: v.optional(v.pipe(v.number(), v.gtValue(0)), 600),
  /** Grid cell (m). Smaller = finer facets, more triangles. */
  cell: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(50)), 6),
  seed: v.optional(v.pipe(v.number(), v.integer()), 1),
  /** Random offset of the grid vertices (fraction of a cell): the hand-drawn wobble in the lines. */
  jitter: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(0.9)), 0.35),
  /** Full width of the valley floor (mountains start rising past it). */
  valleyWidth: v.optional(v.pipe(v.number(), v.minValue(0)), 110),
  /** How much the valley floor rises from the middle to its edges (m). */
  valleyRise: v.optional(v.number(), 4),
  /** Valley floor bumps (m) and their size (m). */
  floorNoise: v.optional(v.pipe(v.number(), v.minValue(0)), 3),
  floorScale: v.optional(v.pipe(v.number(), v.gtValue(0)), 60),
  /** Valley floor terraces: step height (m), 0 = smooth. */
  terrace: v.optional(v.pipe(v.number(), v.minValue(0)), 1.5),
  /** Fraction of each terrace step that is slope (the rest is flat). */
  terraceSlope: v.optional(v.pipe(v.number(), v.minValue(0.01), v.maxValue(1)), 0.35),
  mountainHeight: v.optional(v.pipe(v.number(), v.minValue(0)), 70),
  /** Distance over which the mountains grow in past the valley edge (m). */
  mountainRamp: v.optional(v.pipe(v.number(), v.minValue(0)), 40),
  /** Average distance between peaks (m). */
  peakSpacing: v.optional(v.pipe(v.number(), v.gtValue(0)), 40),
  /** Noise on the mountain slopes (m). */
  mountainDetail: v.optional(v.pipe(v.number(), v.minValue(0)), 6),
  chasmWidth: v.optional(v.pipe(v.number(), v.minValue(0)), 22),
  /** Width variation along the chasm (fraction). */
  chasmWidthVar: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(0.9)), 0.4),
  /** How far the chasm meanders off the center line (m), and the length of its bends (m). */
  chasmWander: v.optional(v.pipe(v.number(), v.minValue(0)), 30),
  chasmWanderScale: v.optional(v.pipe(v.number(), v.gtValue(0)), 110),
  /** Jagged chasm edges: amplitude (m) and size (m) of the edge noise. */
  jag: v.optional(v.pipe(v.number(), v.minValue(0)), 2.5),
  jagScale: v.optional(v.pipe(v.number(), v.gtValue(0)), 9),
  /** Cross chasm (across the width): on/off, where along the length (0..1), width and meander (m). */
  cross: v.optional(v.boolean(), true),
  crossAt: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1)), 0.5),
  crossWidth: v.optional(v.pipe(v.number(), v.minValue(0)), 18),
  crossWander: v.optional(v.pipe(v.number(), v.minValue(0)), 14),
  /** Mountains wear down toward the cross chasm over this distance (m, 0 = sheer cliffs); `erosionNoise` varies it along the edge. */
  crossErosion: v.optional(v.pipe(v.number(), v.minValue(0)), 60),
  erosionNoise: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1)), 0.6),
  /** Chasm floor depth below the valley (m); `chasmFloor: false` leaves the chasm bottomless (add a kill plane). */
  chasmDepth: v.optional(v.pipe(v.number(), v.gtValue(0)), 60),
  chasmFloor: v.optional(v.boolean(), true),
  /** Quad diagonals get a line where the surface bends more than this (degrees): facets on slopes, a grid on flats. */
  diagonalAngle: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(90)), 12),
  /** Line thickness in pixels (≤ 1 = plain 1 px lines). */
  lineWidth: v.optional(v.pipe(v.number(), v.minValue(0.5), v.maxValue(12)), 1.5),
  color: v.optional(Color, '#ff2d7a'),
  /**
   * False floor: a flat glowing surface at `lakeLevel` (m relative to the valley middle, before scaling; negative =
   * below it) under the whole terrain, seen only where the chasms open: a glowing river or lake. Visual only (no
   * collider: add a kill plane). Pair it with the zone sky's low haze (`lowTop` just below the valley floor).
   */
  lake: v.optional(v.boolean(), false),
  lakeLevel: v.optional(v.number(), -20),
  lakeColor: v.optional(Color, '#ff4f8a'),
  /** Brightness of the lake surface (× its color). */
  lakeGlow: v.optional(v.pipe(v.number(), v.minValue(0)), 1.5),
  /** Touching the terrain (ground, slopes, chasm walls) kills the player: the level is played above it. */
  deadly: v.optional(v.boolean(), false),
});

/**
 * See-through portal: an invisible rectangle (`size` = width × height, in the local XY plane, centered on
 * `position`) linked to another portal by `target` (an id in this zone, or "zone/id" in another zone; link both
 * ways). Looking through it shows the target's surroundings (that zone's geometry, sky and fog) as if they
 * continued here; crossing it moves the player, projectiles and enemies there, keeping speed and facing relative
 * to the two portals. Both sides work. Build the visible frame into the zone's geometry. The target zone is kept
 * loaded while you're in this one (no need to list it in `neighbours`).
 */
export const PortalEntity = v.object({
  ...base,
  type: v.literal('portal'),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [4, 6]),
  target: v.optional(v.string(), ''),
  /**
   * Farther than this (m) the far side isn't rendered: the opening shows the target zone's horizon color, like
   * fully fogged distance. The view fades into that over the last fifth of the distance.
   */
  viewDistance: v.optional(v.pipe(v.number(), v.gtValue(0)), 100),
  /**
   * Seen more than this many degrees off straight on, the opening fades out (over the last 10°): looking at a
   * floating window from far below or the side shows the fade instead of the far zone at a steep angle. 90 = never.
   */
  viewAngle: v.optional(v.pipe(v.number(), v.minValue(10), v.maxValue(90)), 90),
  /**
   * What a faded opening (too far, or past viewAngle) shows: horizon = the target zone's horizon color, color =
   * `fadeColor`, clear = nothing (whatever is behind the portal shows through, e.g. a `sun` disc).
   */
  fade: v.optional(v.picklist(['horizon', 'color', 'clear']), 'horizon'),
  fadeColor: v.optional(Color, 0xff8a5c),
  /**
   * Exit only: things come out of it, but nothing goes in (player, shots, enemies, the camera arm), and its view
   * isn't drawn, except while the camera arm reaches through its partner (looking back at the player).
   */
  oneWay: v.optional(v.boolean(), false),
});

/**
 * Sun: a glowing striped disc in the world (local XY plane, facing -Z and +Z), like the sky's sun but with real
 * size and parallax: put a portal in its middle (portal `fade: clear`) for a doorway that looks like it's in the sun.
 * Not lit, not fogged. `burn`: a player passing through the disc dies and respawns (the portal is crossed first).
 */
export const SunEntity = v.object({
  ...base,
  type: v.literal('sun'),
  radius: v.optional(v.pipe(v.number(), v.gtValue(0)), 40),
  top: v.optional(Color, 0xff8a5c),
  bottom: v.optional(Color, 0xff2d7a),
  /** Brightness (× colors; > 1 blooms). */
  glow: v.optional(v.pipe(v.number(), v.minValue(0)), 1.3),
  /** Horizontal gaps across the lower half, wider toward the bottom (0 = none). */
  stripes: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(20)), 6),
  burn: v.optional(v.boolean(), true),
  /**
   * Seen from farther than this (m), the sun is scaled up to keep the size it has from here, so it looks huge and far
   * off and only starts to grow once you're within this distance (render/farSun.ts). 0 = always its real size.
   */
  farDistance: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
});

/** Bézier anchor for surf ramps. `in`/`out` are handle offsets from `p`; zero handles = straight. */
export const CurvePoint = v.object({
  p: Vec3,
  in: v.optional(Vec3, () => [0, 0, 0]),
  out: v.optional(Vec3, () => [0, 0, 0]),
  /** Bank angle in degrees around the curve direction (positive = right side down). */
  roll: v.optional(v.number(), 0),
});

/**
 * Surf ramp: a cross-section swept along a chain of cubic Bézier segments (local space).
 * profile "surf": wedge with its base on the curve, sides at `angle` (> ~46° is surfable).
 * profile "oneSided": a single sloped slab (only one surfable face), `side` says which side of the
 *   curve direction it faces; the high edge runs along the curve, `thickness` is the slab depth.
 * profile "flat": strip with its top surface on the curve, `thickness` deep; always counts as surf contact even
 *   when level, like a star stream face.
 * profile "ribbon": thin strip centered on the curve, `thickness` thick, both faces surfable (data streams).
 * profile "star": solid stream around the curve, `tips` points `halfWidth` out joined by faces bowed in by `pinch`;
 *   with `twist` the ridges spiral along it and riders work from face to face (data streams).
 * Frozen streams: `twist` rolls the cross-section along the curve (a corkscrew), `orbit` moves it off the curve
 * so it spirals around it (braids = copies on the same points with `twistOffset` 180° apart).
 */
export const SurfRampEntity = v.object({
  ...base,
  type: v.literal('surfRamp'),
  points: v.pipe(v.array(CurvePoint), v.minLength(2)),
  profile: v.optional(v.picklist(['surf', 'oneSided', 'flat', 'ribbon', 'star']), 'surf'),
  /** oneSided only: which side (relative to the curve direction) the surfable face is on. */
  side: v.optional(v.picklist(['left', 'right']), 'left'),
  halfWidth: v.optional(v.pipe(v.number(), v.gtValue(0)), 5),
  /** star only: half width at the last anchor, blending linearly from halfWidth (0 = no taper). */
  halfWidthEnd: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  angle: v.optional(v.pipe(v.number(), v.gtValue(0), v.ltValue(90)), 60),
  thickness: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
  /** star only: number of points (ridges). Default 5 = a five-point star. */
  tips: v.optional(v.pipe(v.number(), v.integer(), v.minValue(3), v.maxValue(12)), 5),
  /** star only: how far each face bows in toward the curve, as a fraction of the way from a straight edge to the curve (0 = straight; default 0.2 = gentle). */
  pinch: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(0.9)), 0.2),
  /** Fade the last this many meters of the ramp to transparent (0 = no fade): a flowing stream tip melts out into the bowl instead of ending in a hard cap. */
  tipFade: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /** skate = frictionless (slides keep speed, like skate floors). */
  surface: v.optional(v.picklist(['default', 'skate']), 'default'),
  /** Skate surfaces: light pulses travel from the first point to the last (forward) or back (reverse). */
  flow: v.optional(v.picklist(['forward', 'reverse']), 'forward'),
  /** Samples per meter along the curve. */
  resolution: v.optional(v.pipe(v.number(), v.gtValue(0), v.maxValue(8)), 1),
  /** Closed loop: the last point joins back to the first (no end caps). Needs 3+ points. */
  closed: v.optional(v.boolean(), false),
  /**
   * Frozen twist: degrees of roll per meter along the curve, on top of the points' roll (12 = a full turn every
   * 30 m). The ride face rolls past vertical, so riders cross the edge onto the other face. Closed loops round it
   * to whole turns.
   */
  twist: v.optional(v.number(), 0),
  /** Twist at the first point (degrees): offsets copies of one stream (braids). */
  twistOffset: v.optional(v.number(), 0),
  /** Meters the cross-section sits off the curve along its twisted up axis: with twist, it spirals around the curve. */
  orbit: v.optional(v.number(), 0),
  /** stream shader only: data cubes frozen inside the body, per 10 m of curve (0 = none). */
  cubes: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(40)), 0),
  /** glass: see-through, refracts the world behind it, glowing edge rails. neon: opaque dark surface with a grid. stream: frozen data stream: dark translucent body, glowing ridge lines with a fresnel halo, optional `cubes` inside. */
  shader: v.optional(v.picklist(['glass', 'neon', 'stream']), 'glass'),
  /** Neon only: grid = glowing grid lines. edge = no grid, a glow fading in from the ramp's edges. */
  neonTexture: v.optional(v.picklist(['grid', 'edge']), 'grid'),
  /**
   * Glass only: what's on the glass. hex: hex seams painted on one smoothly warped sheet. hexLens: every hex tile
   * bends the view on its own (a lens per tile). lines: thin stripes along the ramp. crisscross: diagonal lattice.
   * waves: swaying stripes. triangles: lines 60° apart. dots: staggered dots. clear: just the warped sheet.
   */
  texture: v.optional(v.picklist(['hex', 'hexLens', 'lines', 'crisscross', 'waves', 'triangles', 'dots', 'clear']), 'hex'),
  /**
   * Glass only (sheet textures): how fast the distortion drifts on its own. 0 = fixed to the glass, so it only
   * shifts as you move past it.
   */
  drift: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /**
   * Flag-gated cloak reveal: while this custom flag is unset the ramp is hidden and has no collider. When the flag
   * is set, a shimmering Fresnel reveal front sweeps along the curve from the first point to the last (if the flag is
   * already set when the zone loads, the ramp is already fully shown). Works on `shader: 'stream'` ramps.
   */
  revealFlag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN))),
  /** Seconds the reveal front takes to travel the whole curve when `revealFlag` triggers (default 6). */
  revealTime: v.optional(v.pipe(v.number(), v.gtValue(0)), 6),
  /** false = no collider: seen but passed through (a ledge you can't land on). */
  solid: v.optional(v.boolean(), true),
  color: v.optional(Color, 0xff00ff),
});

/**
 * Kill plane: a horizontal rectangle (local XZ, `size` = [width, length], centered on position).
 * A player passing down through it dies and respawns. Editor-only visual; meant for under the map.
 */
export const KillPlaneEntity = v.object({
  ...base,
  type: v.literal('killPlane'),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [2000, 2000]),
  /**
   * true: also kills when the feet are already below the plane inside its footprint, not only when crossing it
   * downward (a fall catcher under the whole map, e.g. the arena grinder pit).
   */
  below: v.optional(v.boolean(), false),
  color: v.optional(Color, 0xff2040),
});

export const SpawnEntity = v.object({
  ...base,
  type: v.literal('spawn'),
});

/** Decorative skybox press, positioned at the centre of the anvil's contact plane. */
export const CrusherEntity = v.object({
  ...base,
  type: v.literal('crusher'),
  width: v.optional(v.pipe(v.number(), v.gtValue(0)), 12),
  /** Offset in cycles, for staggering neighbouring presses. */
  phase: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1)), 0),
  /** false = idle parked open with the amber windows and work-face grid unlit. */
  powered: v.optional(v.boolean(), true),
});

/**
 * Checkpoint: an invisible box (centered on position, `size` = full extents, rotated). When the player walks in,
 * it becomes the active checkpoint: from then on dying respawns them at its `spawn` (the id of a
 * `checkpointSpawn` or `spawn` in the same zone), facing that spawn's direction. The last checkpoint walked
 * through wins. Entering another zone with its own `spawn` goes back to that zone's spawn until a checkpoint
 * there is reached. A story checkpoint sets `story` (space-separated event keys, e.g. "weapon:disintegrator
 * dialogue:hub_intro flag:hub-cleared arena:garbage-collector-arena"): it is never triggered by walking through
 * (`size` is then only the editor marker) — it activates, saves and becomes the respawn point when one of its
 * events fires in this zone.
 */
export const CheckpointEntity = v.object({
  ...base,
  type: v.literal('checkpoint'),
  spawn: v.optional(v.string(), ''),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [6, 4, 6]),
  /** Story checkpoint: event keys that activate it instead of walking through (blank = a normal walk-in checkpoint). */
  story: v.optional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_.:-]+(?:\s+[A-Za-z0-9_.:-]+)*$/, 'space-separated event keys (letters, digits, _ . : -)'))),
});

/**
 * Flag trigger: an invisible volume centered on position. When the player walks in, it sets `flag` to `value`
 * (saved with progress). Entities whose `when` uses the flag appear or go.
 * - `shape: "box"` (default): a rotated box, `size` = full extents [width, height, depth].
 * - `shape: "cylinder"`: a vertical cylinder with diameter `size[0]` and height `size[1]` (`size[2]` is unused;
 *   keep it equal to `size[0]`). Rotation is ignored. Use it for circular arenas/basins so the trigger does not
 *   reach past the round edge at its corners.
 */
export const FlagTriggerEntity = v.object({
  ...base,
  type: v.literal('flagTrigger'),
  flag: v.pipe(v.string(), v.regex(FLAG_PATTERN, 'a flag name (letters, digits, _ . : -)')),
  value: v.optional(v.boolean(), true),
  shape: v.optional(v.picklist(['box', 'cylinder']), 'box'),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [6, 4, 6]),
});

/** Where a checkpoint respawns the player (feet on position, facing its yaw). Not a zone's start point. */
export const CheckpointSpawnEntity = v.object({
  ...base,
  type: v.literal('checkpointSpawn'),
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
export const WeaponId = v.picklist(WEAPON_IDS);
export type WeaponId = v.InferOutput<typeof WeaponId>;

/** Training dummy: a player-sized target with health that respawns. For testing weapons. */
export const DummyEntity = v.object({
  ...base,
  type: v.literal('dummy'),
  health: v.optional(v.pipe(v.number(), v.gtValue(0)), 200),
  /** Seconds until it stands back up after being killed. */
  respawn: v.optional(v.pipe(v.number(), v.minValue(0)), 3),
  color: v.optional(Color, 0xffaa22),
});

/**
 * Pickup (Q3 rules). health +25 up to 100, healthSmall +5 and megaHealth +100 up to 200,
 * armorShard +5 / armor +25 / heavyArmor +100 up to 200, weapon (gives the weapon and some ammo),
 * ammo (for `weapon`). `respawn` overrides the default respawn time in seconds; weapon pickups never respawn
 * (once owned the pickup is gone). Weapon pickups show the weapon's real gun model (upright: barrel to the
 * ceiling; bobSpeed / spinSpeed tune the float).
 */
export const PickupEntity = v.object({
  ...base,
  type: v.literal('pickup'),
  item: v.optional(v.picklist(['health', 'healthSmall', 'megaHealth', 'armorShard', 'armor', 'heavyArmor', 'weapon', 'ammo']), 'health'),
  weapon: v.optional(WeaponId),
  respawn: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** Custom flag set the first time this pickup is collected (saved; pair with `when` to unlock things). */
  flag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN))),
  /** Weapon pickups (real gun model): float with the barrel pointing at the ceiling (default: horizontal). */
  upright: v.optional(v.boolean(), false),
  /** Weapon pickups: hover bob speed (rad/s). */
  bobSpeed: v.optional(v.pipe(v.number(), v.minValue(0)), 3),
  /** Weapon pickups: turn speed around the vertical axis (rad/s). */
  spinSpeed: v.optional(v.pipe(v.number(), v.minValue(0)), 2),
});

/**
 * Enemy spawner: when the player comes within `activation` meters, spawns `count` enemies within
 * `radius`. Once the wave is cleared it can trigger again after `respawn` seconds (0 = once).
 */
/** Enemy kinds: crawler (ground charger), drone (flyer), and the crimson Sentinels: crimson (flyer), spider and walker (ground). */
export const EnemyKind = v.picklist(['crawler', 'drone', 'crimson', 'spider', 'walker', 'seahorse']);
export type EnemyKind = v.InferOutput<typeof EnemyKind>;

/** Opt-in capabilities. Future organic kinds have no skin picker by default. */
export const supportsEnemySkin = (kind: EnemyKind): kind is 'drone' | 'crimson' | 'spider' | 'walker' =>
  kind === 'drone' || kind === 'crimson' || kind === 'spider' || kind === 'walker';

export const SENTINEL_GUNMETAL = 0x483f42;
/** Default Sentinel family skin: a slightly brighter, neutral gray than the authored gunmetal texture. */
export const SENTINEL_DEFAULT_SKIN = 0x5c5a5c;
const skinRGB = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(0xffffff));

export const BossKind = v.picklist(['garbageCollector', 'neonThornburst', 'celestialManta', 'emberclawLeviathan']);
export type BossKind = v.InferOutput<typeof BossKind>;
export const bossNames: Record<BossKind, string> = {
  garbageCollector: 'Garbage Collector', neonThornburst: 'Neon Thornburst',
  celestialManta: 'Celestial Manta', emberclawLeviathan: 'Garbage Collection Leviathan',
};
const hitPoints = v.pipe(v.number(), v.integer(), v.gtValue(0));
const armorPoints = v.pipe(v.number(), v.integer(), v.minValue(0));
export const BossProfile = v.strictObject({
  hp: hitPoints, armor: armorPoints,
  scale: v.optional(v.pipe(v.number(), v.gtValue(0))), radius: v.optional(v.pipe(v.number(), v.gtValue(0))),
  cooldown: v.optional(v.pipe(v.tuple([v.pipe(v.number(), v.minValue(0)), v.pipe(v.number(), v.minValue(0))]), v.check(([min, max]) => min <= max, 'Minimum cooldown exceeds maximum'))),
  speed: v.pipe(v.number(), v.minValue(0)), patrolSpeed: v.pipe(v.number(), v.minValue(0)),
});
export type BossProfile = v.InferOutput<typeof BossProfile>;
export const BossProfiles = partialOf(BossKind.options, BossProfile);

export const EnemyProfile = v.strictObject({
  hp: v.optional(hitPoints),
  armor: v.optional(armorPoints),
  scale: v.pipe(v.number(), v.gtValue(0)),
  radius: v.pipe(v.number(), v.gtValue(0)),
  speed: v.pipe(v.number(), v.minValue(0)),
  patrolSpeed: v.pipe(v.number(), v.minValue(0)),
  cooldown: v.optional(v.tuple([v.pipe(v.number(), v.minValue(0)), v.pipe(v.number(), v.minValue(0))])),
});
export type EnemyProfile = v.InferOutput<typeof EnemyProfile>;
export const EnemyProfiles = v.pipe(
  partialOf(EnemyKind.options, EnemyProfile),
  v.check((profiles) => {
    for (const kind of EnemyKind.options) {
      const p = profiles[kind];
      if (!p) continue;
      if ((kind === 'drone' || kind === 'crimson' || kind === 'seahorse') !== !!p.cooldown || (p.cooldown && p.cooldown[0] > p.cooldown[1])) return false;
    }
    return true;
  }, 'Invalid weapon cooldown range'),
);

export const EnemyDefaults = v.strictObject({ sentinelSkinColor: skinRGB, profiles: EnemyProfiles, bosses: v.optional(BossProfiles) });
export type EnemyDefaults = v.InferOutput<typeof EnemyDefaults>;

/** Older files saved the skin alongside each kind. Prefer the first customized sentinel swatch. */
export function parseEnemyDefaults(raw: unknown): EnemyDefaults {
  if (raw && typeof raw === 'object' && ('profiles' in raw || 'sentinelSkinColor' in raw)) return v.parse(EnemyDefaults, raw);
  const legacy = v.parse(partialOf(EnemyKind.options, v.strictObject({ ...EnemyProfile.entries, skinColor: v.optional(skinRGB) })), raw);
  const profiles: EnemyDefaults['profiles'] = {};
  let customColor: number | undefined;
  for (const kind of EnemyKind.options) {
    if (!legacy[kind]) continue;
    const { skinColor, ...profile } = legacy[kind];
    if (supportsEnemySkin(kind) && skinColor !== SENTINEL_GUNMETAL && skinColor !== SENTINEL_DEFAULT_SKIN) customColor ??= skinColor;
    profiles[kind] = profile;
  }
  return v.parse(EnemyDefaults, { sentinelSkinColor: customColor ?? SENTINEL_DEFAULT_SKIN, profiles });
}

/**
 * Wave encounter: runs `waves` waves in order in its zone. The `enemySpawn` entities in the same zone whose
 * `encounter` is this entity's id (and whose `wave` is 1..waves) are spawned by wave n when it starts. The encounter
 * waits until the player (in this zone) comes within `activation` meters, then starts after `startDelay` seconds.
 * A wave is cleared when all its enemies are dead; the next starts `waveDelay` seconds later. Clearing the last wave
 * sets `flag` (saved with the other flags) and the game grants `reward` requisition tokens. Put `!flag` in `when` so a
 * cleared encounter never comes back; use `when` to gate later stages on progression flags (e.g. `<zone>:done`).
 * An encounter with no spawners in wave 1 is dormant (lets later stages be authored before their spawners exist).
 * With `releaseFlag`, each wave that starts while the flag is unset spawns held in place (frozen, unaware and
 * invulnerable) until the flag is set, then its enemies are released to patrol and fight.
 */
export const EnemyWaveEntity = v.object({
  ...base,
  type: v.literal('enemyWave'),
  /** Custom flag set once all waves are cleared. Unset = no flag. */
  flag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN, 'flag name: letters, digits, _ . : -'))),
  waves: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(99)), 3),
  /** The player has to come within this many meters of the encounter (in its zone) to start it. */
  activation: v.optional(v.pipe(v.number(), v.gtValue(0)), 45),
  /** Seconds after the player comes into range before wave 1 spawns. */
  startDelay: v.optional(v.pipe(v.number(), v.minValue(0)), 0.75),
  /** Seconds between one wave being wiped out and the next wave spawning. */
  waveDelay: v.optional(v.pipe(v.number(), v.minValue(0)), 1.5),
  /** Requisition tokens granted when the encounter is cleared (0 = none). */
  reward: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 1),
  /**
   * Spawned enemies wait frozen and invulnerable in place until this flag is set, then walk out and fight.
   * Applies to any wave that begins before the flag is set (normally wave 1); unset = waves start active.
   */
  releaseFlag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN, 'flag name: letters, digits, _ . : -'))),
});

export const EnemySpawnEntity = v.object({
  ...base,
  type: v.literal('enemySpawn'),
  enemy: v.optional(EnemyKind, 'crawler'),
  count: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(64)), 6),
  radius: v.optional(v.pipe(v.number(), v.minValue(0)), 6),
  activation: v.optional(v.pipe(v.number(), v.gtValue(0)), 35),
  respawn: v.optional(v.pipe(v.number(), v.minValue(0)), 20),
  /**
   * Until they notice the player, the enemies patrol: `patrol` = id of a `waypoint` (they follow its `next` chain) or a
   * `patrolVolume` (they wander inside it) in the same zone. Empty = they idle around the spawn point.
   */
  patrol: v.optional(v.string(), ''),
  /**
   * They notice the player within this many meters (with line of sight), or when hurt. Unset = the kind's default
   * (`enemyDetectRange` in enemies.ts). A noticing enemy alerts its wave.
   */
  aggro: v.optional(v.pipe(v.number(), v.gtValue(0))),
  /**
   * Wave-controlled spawner: id of an `enemyWave` entity in the same zone. When set, the encounter spawns this group
   * when its `wave` begins instead of proximity (`activation` / `respawn` are ignored). Empty = standalone spawner.
   */
  encounter: v.optional(v.string(), ''),
  /** Which wave (1..encounter.waves) of `encounter` spawns this group. */
  wave: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 1),
  /** Seconds after its wave begins before this group spawns (stagger packs inside a wave). */
  spawnDelay: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /** Facing (rotation yaw) is used as the initial facing of the spawned enemies. */
  /**
   * Specific item each spawned enemy drops on a player kill, instead of the kind's random drop table.
   * Unset = random drops only. For `weapon` / `ammo`, `dropWeapon` picks the weapon.
   */
  drop: v.optional(v.picklist(['health', 'healthSmall', 'megaHealth', 'armorShard', 'armor', 'heavyArmor', 'weapon', 'ammo'])),
  dropWeapon: v.optional(WeaponId),
});

/**
 * One placed enemy (display, tests, scripted encounters). Faces its rotation (yaw). `ai`: `idle` = frozen in place (never
 * moves, notices or fires; still takes damage), `patrol` = walks its `patrol` (waypoint / patrolVolume id) or mills about
 * until it notices the player, `combat` = engaged from the start. Ground enemies stand with their feet at `position`;
 * fliers hang at it. `respawn` (s) brings it back after it is killed (0 = only when the world resets).
 */
export const EnemyEntity = v.object({
  ...base,
  type: v.literal('enemy'),
  enemy: v.optional(EnemyKind, 'crawler'),
  skinColor: v.optional(Color),
  ai: v.optional(v.picklist(['idle', 'patrol', 'combat']), 'idle'),
  patrol: v.optional(v.string(), ''),
  /** Notice distance (m); unset = the kind's default (`enemyDetectRange` in enemies.ts). */
  aggro: v.optional(v.pipe(v.number(), v.gtValue(0))),
  /** Spawned while the player is in this zone and within this many meters (the editor always shows it). */
  activation: v.optional(v.pipe(v.number(), v.gtValue(0)), 60),
  respawn: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /**
   * Sets this custom flag once every placed `enemy` with the same `clearFlag` in its zone has been killed
   * (needs `respawn: 0`). Use it (plus `when: "!<flag>"` on the enemies) so a cleared pre-wave stays cleared.
   */
  clearFlag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN, 'flag name: letters, digits, _ . : -'))),
  /**
   * Spiders only: mount on a wall/ceiling whose outward normal is this world-space vector. `position` is then the
   * contact point ON the surface (not the feet/ground point); the spider's up axis follows the normal and it crawls
   * in that plane, turning to face along the wall, and stays on it.
   */
  wallNormal: v.optional(Vec3),
  /**
   * Specific item dropped on a player kill, instead of the kind's random drop table. Unset = random drops only.
   * For `weapon` / `ammo`, `dropWeapon` picks the weapon.
   */
  drop: v.optional(v.picklist(['health', 'healthSmall', 'megaHealth', 'armorShard', 'armor', 'heavyArmor', 'weapon', 'ammo'])),
  dropWeapon: v.optional(WeaponId),
});

/**
 * Waypoint: an enemy patrol point, and/or a navigation hint marker.
 * Patrol: chain points with `next` (a waypoint id in the same zone): a chain that comes back to itself loops, an
 * open one is walked back and forth. Enemies pause `wait` seconds here. Fliers keep the point's height; ground
 * enemies only use its x/z.
 * Navigation hint: set `label` and/or `objective` and pressing the hint key (Q) in game shows a marker over this
 * point (a 3D overlay icon, outline-only when something is in the way) or an edge arrow when it is off screen. It
 * appears while its `objective` (ObjectiveTracker id: stage or sub-objective) is active and its `when` flags hold.
 * A point with no label and no objective stays a patrol-only point (never shown as a hint).
 */
export const WaypointEntity = v.object({
  ...base,
  type: v.literal('waypoint'),
  next: v.optional(v.string(), ''),
  wait: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /** Navigation hint text (shown beside the on-screen marker and off-screen arrow; empty = use the objective label). */
  label: v.optional(v.pipe(v.string(), v.maxLength(64)), ''),
  /**
   * Objective id this hint belongs to: a stage (briefing, travel, clear, armory, head, siege, garbage-collection,
   * garbage-collection-laser) or sub-objective (gc, fw, ac, rooftops, repair, breach) of the hub objective tracker.
   * Empty = no objective filter (shown whenever `when` holds, as long as a label is set).
   */
  objective: v.optional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_.:-]*$/, 'objective id (letters, digits, _ . : -) or blank')), ''),
  /** Marker color (hint waypoints). */
  color: v.optional(Color, 0x62f7ff),
});

/** Patrol volume (editor-only): enemies whose spawner patrols it wander between random points inside it. */
export const PatrolVolumeEntity = v.object({
  ...base,
  type: v.literal('patrolVolume'),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [16, 6, 16]),
  /** Seconds they linger at each point (random in this range). */
  wait: v.optional(v.tuple([v.pipe(v.number(), v.minValue(0)), v.pipe(v.number(), v.minValue(0))]), () => [0.5, 2.5]),
});

export const BossEntity = v.object({
  ...base,
  type: v.literal('boss'),
  boss: v.optional(BossKind, 'garbageCollector'),
  // Existing authored encounters used distance activation before AI was configurable.
  ai: v.optional(v.picklist(['idle', 'patrol', 'combat']), 'combat'),
  patrol: v.optional(v.string(), ''),
  aggro: v.optional(v.pipe(v.number(), v.gtValue(0)), 25),
  activation: v.optional(v.pipe(v.number(), v.gtValue(0)), 45),
  /** Optional horizontal limit for mobile creature bosses, centered on their authored position. */
  arenaRadius: v.optional(v.pipe(v.number(), v.gtValue(0))),
});

/**
 * Dynamic physics box (crates, props). Mass = size volume × density (water is density 1: lighter boxes
 * float). Health comes from the mass too (a 1 m crate at density 1 has 400 HP); enough damage breaks it.
 */
export const DynamicBoxEntity = v.object({
  ...base,
  type: v.literal('dynamicBox'),
  size: v.optional(Vec3, () => [1, 1, 1]),
  density: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
  color: v.optional(Color, 0xff3366),
  /** Look: grid = neon crate grid, panels = subtle glowing panels + bright edges, hologram = see-through scanlines. */
  style: v.optional(v.picklist(['grid', 'panels', 'hologram']), 'grid'),
  /** Locked in place: a static collider that cannot be pushed, moved or broken (e.g. steps that must stay stacked). */
  fixed: v.optional(v.boolean(), false),
});

/**
 * Water. `position` is the source: the water surface is at its height, and the water spreads out from
 * it in every direction until it meets geometry (walls, the rim of a basin), filling down to the floor.
 * If it reaches `maxRadius` or spills over an edge with no floor below, the basin leaks (drawn red).
 */
/**
 * Prism: a convex outline (`points`, local [x, z]) extruded `height` tall (centered on position like a box). `topPoints`
 * (same count, edges parallel to the bottom's) gives the top its own outline: sloped sides (a stair's walk surface, a
 * tapered plinth). `glow`, `solid` and `invisible` work like the box's.
 */
const XZ = v.tuple([v.number(), v.number()]);
export const PrismEntity = v.object({
  ...base,
  type: v.literal('prism'),
  points: v.optional(v.pipe(v.array(XZ), v.minLength(3)), () => [[-2, -2], [2, -2], [2, 2], [-2, 2]] as [number, number][]),
  topPoints: v.optional(v.pipe(v.array(XZ), v.minLength(3))),
  height: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
  color: v.optional(Color, 0x4060ff),
  glow: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(20)), 0),
  solid: v.optional(v.boolean(), true),
  invisible: v.optional(v.boolean(), false),
});

export const WaterEntity = v.object({
  ...base,
  type: v.literal('water'),
  /** How far the water may spread from the source (m). */
  maxRadius: v.optional(v.pipe(v.number(), v.gtValue(0), v.maxValue(300)), 60),
  /** Fill grid cell size (m). Smaller follows curved shores more closely but costs more. */
  cell: v.optional(v.pipe(v.number(), v.minValue(0.25), v.maxValue(4)), 1),
  color: v.optional(Color, 0x1a6cff),
});

/**
 * Volumetric fog (render/fogVolume.ts): a glowing cloud filling an SDF shape that fits in `size` (full extents,
 * centered on position, rotated). Raymarched against a small baked, tiling 3D noise texture that drifts slowly so
 * it never looks static. No collider. For close-up fog banks (pits, vents); distance fog is the zone's `sky`.
 */
export const FogVolumeEntity = v.object({
  ...base,
  type: v.literal('fogVolume'),
  size: v.optional(Vec3, () => [10, 4, 10]),
  /** SDF shape inside the box: rounded box, ellipsoid, or upright cylinder. */
  shape: v.optional(v.picklist(['box', 'ellipsoid', 'cylinder']), 'box'),
  /** Corner rounding of the box / cylinder (m). */
  rounding: v.optional(v.pipe(v.number(), v.minValue(0)), 1),
  /** Distance over which the fog fades in from the shape's surface (m). */
  softness: v.optional(v.pipe(v.number(), v.gtValue(0)), 2),
  /** Fog color; `glow` = emissive brightness (> 1 blooms). */
  color: v.optional(Color, 0x8a2be2),
  glow: v.optional(v.pipe(v.number(), v.minValue(0)), 1),
  /** Color deep inside (unset = `color` throughout): `color` at the surface blends to it over `gradient` m inward. */
  deepColor: v.optional(Color),
  gradient: v.optional(v.pipe(v.number(), v.gtValue(0)), 6),
  /** Thickness: opacity per meter at full density. */
  density: v.optional(v.pipe(v.number(), v.minValue(0)), 0.25),
  /** How far the noise pushes the surface in and out (m): billows. */
  noise: v.optional(v.pipe(v.number(), v.minValue(0)), 1.5),
  /** Size of one noise tile (m). */
  noiseScale: v.optional(v.pipe(v.number(), v.gtValue(0)), 8),
  /** Drift speed of the noise (m/s): the slow churn. 0 = still. */
  drift: v.optional(v.pipe(v.number(), v.minValue(0)), 0.4),
  /**
   * Only veil geometry inside/behind the volume (streams, cubes, props) and never draw over the sky/background or
   * other skybox layers. Drawn after streams so it reads their depth. Use for dark clouds that conceal objects
   * without showing as a black blob against the sky.
   */
  occludeOnly: v.optional(v.boolean(), false),
});

/**
 * Dialogue trigger: a box (centered on position, `size` = full extents, rotated). When the player walks in,
 * it starts the Ink knot `knot` as a conversation (pauses the game) or plays it as a bark (one line, no pause).
 * `once` triggers fire a single time per playthrough (the fired set is saved with progress). Room hint barks
 * (`hint_*`) always fire once on entry; `replayOnDeath` controls whether they repeat after a death.
 */
export const DialogueTriggerEntity = v.object({
  ...base,
  type: v.literal('dialogueTrigger'),
  knot: v.pipe(v.string(), v.regex(/^[A-Za-z_][\w.]*$/, 'an Ink knot name (letters, digits, _; stitch with .)')),
  /** Only fires once these are met (see `requirement`). */
  ...requirement,
  mode: v.optional(v.picklist(['conversation', 'bark']), 'conversation'),
  /** Barks only: play even if another bark played recently (e.g. a scripted line on arrival), and re-show its Ink tutorial prompt even if it was finished before. */
  force: v.optional(v.boolean(), false),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [6, 4, 6]),
  once: v.optional(v.boolean(), true),
  /** Barks only: room hints (`hint_*`) replay after a death while they are the current hint; false = one-time line only. */
  replayOnDeath: v.optional(v.boolean(), true),
});

/**
 * Teleporter: a square holographic pad standing on `position` (`size` sets its scale: the white floor ring and
 * voxel-pixel tower are drawn 1.1×`size`; the trigger is the central 0.5×`size` column, so the player walks well
 * inside the ring/hologram before it fires). Walking in moves the player to the `target` teleporter instantly,
 * keeping their speed and their facing relative to the teleporter: enter heading along local -Z and you leave
 * along the target's local -Z. Same rotation on both = same direction and velocity out as in. `target` is an id
 * in the same zone, or "<zone>/<id>" (another zone: the game travels there). Empty = exit only. With `requires`,
 * it's hidden and inactive until they're met (e.g. an arena's way back to the hub, after its boss).
 */
export const TeleporterEntity = v.object({
  ...base,
  type: v.literal('teleporter'),
  /** Internal pad scale (not exposed in the editor; teleporters cannot be resized there). */
  size: v.optional(v.pipe(v.number(), v.minValue(1.5), v.maxValue(50)), 3),
  target: v.optional(v.string(), ''),
  /** Exit only: you come out of it, but walking in does nothing. In game only its white floor ring is drawn (no hologram); the editor shows the whole pad. */
  oneWay: v.optional(v.boolean(), false),
  ...requirement,
  /** Hologram colour (the white ring stays white). */
  color: v.optional(Color, 0xff6e12),
});

/**
 * Gate: a solid barrier (box, `size` = full extents, centered on position) blocking a route until its
 * requirement is met, then it opens (disappears). E.g. the hub's route 2 needs arena 1 completed.
 */
export const GateEntity = v.object({
  ...base,
  type: v.literal('gate'),
  size: v.optional(Vec3, () => [8, 6, 1]),
  ...requirement,
  color: v.optional(Color, 0xff3366),
});

/**
 * Sliding door: two panels that meet in the middle of the opening. `position` is the bottom center, `size` = [width,
 * height, thickness] (width along local X). Opening slides the panels sideways out of the opening (put the
 * opening's sides in walls so they disappear). Opened and closed by `switch` entities (E); `open` = starts open.
 * An open door shuts itself after `stayOpen` seconds.
 */
export const DoorEntity = v.object({
  ...base,
  type: v.literal('door'),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0)), v.pipe(v.number(), v.gtValue(0))]), () => [4, 4, 0.25]),
  open: v.optional(v.boolean(), false),
  /** Opens automatically (and stays open) once this custom flag is set — e.g. a room cleared by killing its enemies. */
  openFlag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN))),
  /** Seconds to open or close. Opening eases out (fast, then settles); closing eases in (slow start, slams shut). */
  duration: v.optional(v.pipe(v.number(), v.gtValue(0)), 0.35),
  /** Once fully open, it closes itself after this many seconds. 0 = stays open until a switch closes it. */
  stayOpen: v.optional(v.pipe(v.number(), v.minValue(0)), 5),
  color: v.optional(Color, 0x4060ff),
  /** Light along the panels' meeting edges. */
  lightColor: v.optional(Color, 0xff0a06),
  /**
   * Lights that show the door's state: glowing boxes / cylinders (ids in this zone, e.g. the frame's light strips).
   * They keep their own color while the door is closed and blend to `openLightColor` as it opens.
   */
  lights: v.optional(v.array(v.string()), () => []),
  openLightColor: v.optional(Color, 0xffffff),
});

/**
 * Switch: a wall panel (default) or a floor-standing firing pedestal (`style: 'pedestal'`), each with a lit button
 * on its front (local -Z). The player presses E nearby (facing it) to toggle `target` (a door id in the same zone)
 * or set `flag`. Wall style position = panel center; pedestal style position = floor center of its base.
 */
export const SwitchEntity = v.object({
  ...base,
  type: v.literal('switch'),
  /** wall = small panel with a lit button; pedestal = floor-standing console with a round fire button. */
  style: v.optional(v.picklist(['wall', 'pedestal']), 'wall'),
  target: v.optional(v.string(), ''),
  /** Set this flag once on interaction instead of toggling a door. */
  flag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN))),
  color: v.optional(Color, 0x4060ff),
  /** Button color while the door is closed / open. Unset = match the door (its frame light color / `openLightColor`). */
  closedColor: v.optional(Color),
  openColor: v.optional(Color),
});

/**
 * Service terminal (hub): a solid console (static box collider) the player uses with E. `armory` grants the free
 * rocket launcher and railgun and sells one of the other weapons for requisition; `ammo` restocks every owned
 * weapon's ammo; `medbay` restores health. `ammo` and `medbay` act directly with no UI. The activation state and
 * currency live in the save (packages/game/src/stations).
 */
export const TerminalEntity = v.object({
  ...base,
  type: v.literal('terminal'),
  service: v.picklist(['armory', 'ammo', 'medbay']),
  /** Custom flag that unlocks the terminal (`when` + flag is met). It is always drawn; while locked it can't be used. */
  unlockFlag: v.optional(v.pipe(v.string(), v.regex(FLAG_PATTERN, 'flag name: letters, digits, _ . : -'))),
  color: v.optional(Color, 0x28d8ff),
});

/**
 * Service bay interior dressing (packages/engine/src/zone/bays.ts): chunky frame, paneled back wall, overhead
 * light, and the armory racks / health cross + vials. `position` = floor center against the bay's back wall;
 * the interior extends toward local -Z for `size` depth. No collider.
 */
export const ServiceBayEntity = v.object({
  ...base,
  type: v.literal('serviceBay'),
  service: v.picklist(['armory', 'medbay']),
  size: v.optional(v.tuple([v.pipe(v.number(), v.gtValue(2)), v.pipe(v.number(), v.gtValue(2)), v.pipe(v.number(), v.gtValue(1))]), () => [12, 6, 6] as [number, number, number]),
});

/** Wall mount for a displayed weapon (the actual held-gun model is attached in game when unowned). */
export const WeaponDisplayEntity = v.object({
  ...base,
  type: v.literal('weaponDisplay'),
  weapon: WeaponId,
  /** Displayed gun length (m). */
  length: v.optional(v.pipe(v.number(), v.gtValue(0.1)), 1.65),
  color: v.optional(Color, 0xff9a2a),
});

/**
 * Streamed glTF set piece (game: `ModelProps` loads it with the zone and attaches it; editor: its bounds outline).
 * Models are authored about 1 m long and blown up by `scale`. No collider.
 */
export const MODEL_PROP_IDS = ['disintegratorPlatform', 'skyClaw'] as const;
/** Each model's size at scale 1 (m, local x/y/z), for the editor outline and zone bounds before it loads. */
export const MODEL_PROP_SIZE: Record<(typeof MODEL_PROP_IDS)[number], [number, number, number]> = {
  disintegratorPlatform: [0.98, 0.301, 0.219], // barrel along -X
  skyClaw: [0.63, 0.85, 0.65], // hangs down; its cable runs 40 units up past this
};
/**
 * Rough collision per model (scale 1, model-local): capsules [x1, y1, z1, x2, y2, z2, radius] wrapped round the hull
 * so a jump can't carry the camera inside it. They're `alwaysSurf` surfaces: nobody can stand on them, a landing
 * slides off like a surf ramp.
 */
export const MODEL_PROP_COLLIDERS: Record<(typeof MODEL_PROP_IDS)[number], [number, number, number, number, number, number, number][]> = {
  disintegratorPlatform: [
    [-0.47, 0, 0, -0.14, 0, 0, 0.06], // barrel + muzzle rings
    [-0.16, 0, 0, 0.01, 0, 0, 0.095], // barrel/body joint
    [0.03, 0.045, 0, 0.27, 0.045, 0, 0.09], // chamber (taller than wide: two stacked)
    [0.03, -0.045, 0, 0.27, -0.045, 0, 0.09],
    [0.27, 0, 0, 0.4, 0, 0, 0.06], // rear neck
    [0.42, 0, 0, 0.49, 0, 0, 0.09], // hex loop
  ],
  skyClaw: [
    [0, 0.05, 0, 0, 0.36, 0, 0.1], // housing
    [0, -0.03, 0, 0, -0.03, 0, 0.17], // palm ring
  ],
};
export const ModelPropEntity = v.object({
  ...base,
  type: v.literal('model'),
  model: v.optional(v.picklist(MODEL_PROP_IDS), 'disintegratorPlatform'),
  /** Uniform scale. */
  scale: v.optional(v.pipe(v.number(), v.gtValue(0)), 40),
  /** Rough capsule hull (MODEL_PROP_COLLIDERS) that blocks the player and shots but can't be stood on. */
  collider: v.optional(v.boolean(), true),
});

/** One anchor of a curved mover path: offset in meters from the targets' placed position (world axes). */
export const MoverCurvePoint = v.object({
  p: Vec3,
  /** Bézier handles: offsets from p toward the previous / next anchor. */
  in: v.optional(Vec3, () => [0, 0, 0]),
  out: v.optional(Vec3, () => [0, 0, 0]),
});
export type MoverCurvePoint = v.InferOutput<typeof MoverCurvePoint>;

/**
 * Mover: moves other entities in this zone (`targets`: ids of boxes, cylinders, ramps… anything with a body; `groups`:
 * every member of those editor groups) together
 * along its path, offsets in meters from where they're placed (the start, [0, 0, 0], is implied; world axes, the mover's
 * rotation is unused). `path` is a simple list of stops (straight segments); `curve` is a cubic Bézier path with
 * anchors and handles (supersedes `path` when set; the first anchor is the start, normally [0, 0, 0]). Its position
 * only marks where the path is drawn in the editor. It's on when its `active` flags hold (unset = always) and its
 * switch state is on (`on` = the state it starts in; a `switch` targeting the mover toggles it).
 *   pingpong  moving platform: start → end, wait, back, wait… Stops where it is while off.
 *   loop      start → … → end → back to the start, around and around. Stops where it is while off.
 *   once      triggered geometry: goes to the end while on, back to the start while off. Already on when it's first
 *             seen (a saved flag, a zone streaming in) = starts at the end.
 *   occupied  elevator platform: rises to the end while the player stands on it, stays there as long as they do, and
 *             goes back to the start once they leave (or respawn/teleport away). Stops where it is while off.
 * The player rides what they stand on and is pushed by what moves into them. Pads, triggers and pickups don't follow.
 */
export const MoverEntity = v.object({
  ...base,
  type: v.literal('mover'),
  targets: v.optional(v.array(v.string()), () => []),
  /** Editor groups it moves too: every entity in these groups (in this zone), whatever joins them later. */
  groups: v.optional(v.array(v.string()), () => []),
  path: v.optional(v.pipe(v.array(Vec3), v.minLength(1)), () => [[0, 4, 0]]),
  /**
   * Curved path (offsets, world axes): cubic Bézier anchors, including the start as the first anchor (normally
   * [0, 0, 0]); when set this replaces `path`. `mode: loop` joins the last anchor back to the first.
   */
  curve: v.optional(v.pipe(v.array(MoverCurvePoint), v.minLength(2))),
  mode: v.optional(v.picklist(['pingpong', 'loop', 'once', 'occupied']), 'pingpong'),
  /** Travel speed (m/s). */
  speed: v.optional(v.pipe(v.number(), v.gtValue(0)), 4),
  /** Seconds for one trip along the whole path, overriding `speed` (0 = use speed). */
  duration: v.optional(v.pipe(v.number(), v.minValue(0)), 0),
  /** Pause at each end of the path (s). */
  wait: v.optional(v.pipe(v.number(), v.minValue(0)), 1),
  /** Ease in and out of each trip (false = constant speed). */
  ease: v.optional(v.boolean(), true),
  /** Flags it needs to be on, like `when` (e.g. "collector-bowl-broken"). Unset = always. */
  active: v.optional(v.pipe(v.string(), v.regex(CONDITION_PATTERN, 'flags separated by spaces, ! = not'))),
  /** Starts switched on. A `switch` whose target is this mover toggles it. */
  on: v.optional(v.boolean(), true),
});

export const Entity = v.variant('type', [
  BoxEntity,
  CylinderEntity,
  PrismEntity,
  SurfRampEntity,
  TerrainEntity,
  CrusherEntity,
  JumpPadEntity,
  BowlShellEntity,
  AccelZoneEntity,
  RampBoostEntity,
  SpawnEntity,
  CheckpointEntity,
  CheckpointSpawnEntity,
  FlagTriggerEntity,
  KillPlaneEntity,
  DummyEntity,
  PickupEntity,
  EnemyWaveEntity,
  EnemySpawnEntity,
  EnemyEntity,
  WaypointEntity,
  PatrolVolumeEntity,
  BossEntity,
  DynamicBoxEntity,
  WaterEntity,
  FogVolumeEntity,
  DialogueTriggerEntity,
  TeleporterEntity,
  PortalEntity,
  SunEntity,
  GateEntity,
  DoorEntity,
  SwitchEntity,
  TerminalEntity,
  ServiceBayEntity,
  WeaponDisplayEntity,
  MoverEntity,
  ModelPropEntity,
]);
export type Entity = v.InferOutput<typeof Entity>;
export type EntityInput = v.InferInput<typeof Entity>;
export type EntityType = Entity['type'];
export type CylinderAnchor = 'center' | 'top';

/** World-space top elevation of a cylinder (center anchored: position.y + height/2; top anchored: position.y). */
export function cylinderTopY(def: { position: readonly [number, number, number]; height: number; anchor?: CylinderAnchor }) {
  return def.position[1] + (def.anchor === 'top' ? 0 : def.height / 2);
}

/**
 * Zone sky and fog (render/atmosphere.ts). Every field is optional: unset ones keep the default look (near-black,
 * black fog 60–220 m, no sun). Colors: hex. Angles: degrees. The game blends to a zone's sky when you enter it.
 */
export const ZoneSky = v.object({
  /** Sky gradient: straight up, at the horizon, below the horizon. */
  zenith: v.optional(Color),
  horizon: v.optional(Color),
  ground: v.optional(Color),
  /** Bright band right at the horizon (0..). */
  horizonGlow: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** How high (0..1, 1 = straight up) the gradient reaches `zenith`. */
  zenithHeight: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  /** Sun disc: top and bottom colors, direction (yaw like entities: 0 = toward -Z), angular radius (0 = none). */
  sunTop: v.optional(Color),
  sunBottom: v.optional(Color),
  sunYaw: v.optional(v.number()),
  sunElevation: v.optional(v.pipe(v.number(), v.minValue(-90), v.maxValue(90))),
  sunSize: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(80))),
  sunBrightness: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** Halo around the sun (also tints the fog that way). */
  sunGlow: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** Horizontal gaps in the lower half of the sun (0 = a plain disc). */
  sunStripes: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(40))),
  /** Exponential distance fog (fades to the sky color in that direction): start, full, max opacity (0..1). */
  voidGrid: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  fogNear: v.optional(v.pipe(v.number(), v.minValue(0))),
  fogFar: v.optional(v.pipe(v.number(), v.gtValue(0))),
  fogStrength: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  /** Low haze: below `lowTop` (world y) surfaces fade toward `lowColor`, fully (× lowStrength) at `lowBottom`. */
  lowColor: v.optional(Color),
  lowTop: v.optional(v.number()),
  lowBottom: v.optional(v.number()),
  lowStrength: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
});
export type ZoneSky = v.InferOutput<typeof ZoneSky>;

/**
 * 3D skybox (Source-style): miniature scenery in another zone, drawn behind this zone as if `scale` times bigger
 * and far away. The point `anchor` (world, in this zone) corresponds to `origin` (in the backdrop zone); the camera
 * moves through the miniature 1/scale as fast, so it barely shifts. Fog distances apply in full-size meters
 * (× `fogScale` to see further into the backdrop). Shared by `skyFrom` groups. The backdrop zone is never drawn
 * directly: build it out of the way, at any size.
 */
export const ZoneBackdrop = v.object({
  zone: v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/)),
  origin: Vec3,
  anchor: Vec3,
  scale: v.optional(v.pipe(v.number(), v.gtValue(0)), 16),
  fogScale: v.optional(v.pipe(v.number(), v.gtValue(0)), 1),
  /** Own fog distances for the backdrop (full-size meters from the camera), in place of the sky's × fogScale. */
  fogNear: v.optional(v.pipe(v.number(), v.minValue(0))),
  fogFar: v.optional(v.pipe(v.number(), v.gtValue(0))),
});
export type ZoneBackdrop = v.InferOutput<typeof ZoneBackdrop>;

export const Zone = v.object({
  version: v.literal(1),
  id: v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/)),
  name: v.string(),
  /**
   * Neighbouring zone ids. While the player is in this zone, its neighbours are loaded too, so a
   * connector's far end is ready by the time the player gets there.
   */
  neighbours: v.optional(v.array(v.string()), () => []),
  /**
   * World-space box the player counts as "in this zone" (streaming, respawn checkpoint, editor target).
   * Omitted: the bounds of the zone's geometry, padded (taller above, for jumps and surf arcs).
   */
  bounds: v.optional(v.object({ min: Vec3, max: Vec3 })),
  /** false: level surfaces have no glowing grid, only their edge lines (e.g. the wake chamber). */
  grid: v.optional(v.boolean(), true),
  /** Ambient (hemisphere) light while the player is in this zone. Omitted: the default blue sky / purple ground. */
  ambient: v.optional(v.object({ sky: Color, ground: Color })),
  sky: v.optional(ZoneSky),
  /**
   * Use another zone's sky and ambient light (a group of joined zones sharing one look, e.g. an area and its boss
   * arena): its id. Walking between zones with the same sky changes nothing.
   */
  skyFrom: v.optional(v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/))),
  backdrop: v.optional(ZoneBackdrop),
  /** Flags set when this zone's arena is completed (its boss defeated), besides the built-in "<zone id>:done". */
  completeFlags: v.optional(v.array(v.pipe(v.string(), v.regex(FLAG_PATTERN)))),
  entities: v.array(Entity),
});
export type Zone = v.InferOutput<typeof Zone>;
export type ZoneInput = v.InferInput<typeof Zone>;

/** Validate and fill defaults. Throws a readable error listing every problem. */
export function parseZone(data: unknown): Zone {
  const r = v.safeParse(Zone, data);
  if (!r.success) throw new Error('Invalid zone:\n' + v.summarize(r.issues));
  const ids = new Set<string>();
  for (const e of r.output.entities) {
    if (ids.has(e.id)) throw new Error(`Invalid zone: duplicate entity id "${e.id}"`);
    ids.add(e.id);
  }
  return r.output;
}

export const parseZoneSky = (data: unknown): ZoneSky => v.parse(ZoneSky, data);
export const parseZoneBackdrop = (data: unknown): ZoneBackdrop => v.parse(ZoneBackdrop, data);
export const parseBossProfile = (data: unknown): BossProfile => v.parse(BossProfile, data);
export const parseBossKind = (data: unknown): BossKind => v.parse(BossKind, data);
/** Throws if the profiles are invalid. */
export const checkEnemyProfiles = (data: unknown) => void v.parse(EnemyProfiles, data);
export const parseEnemyKind = (data: unknown): EnemyKind => v.parse(EnemyKind, data);

export function parseEntity(data: unknown): Entity {
  const r = v.safeParse(Entity, data);
  if (!r.success) throw new Error('Invalid entity:\n' + v.summarize(r.issues));
  return r.output;
}

// ---------------------------------------------------------------------------------------------
// Canonical file format: default values dropped, stable key order, number arrays on one line.
// Every writer (editor save, MCP zone tools) goes through this so diffs stay small.

const FIRST_KEYS = ['id', 'name', 'group', 'type', 'position', 'rotation'];

// Default value of every field that has one, per entity type (built on first use: only file writers need it)
let defaultsCache: Record<string, Record<string, unknown>> | null = null;
const defaultsByType = (): Record<string, Record<string, unknown>> => {
  if (defaultsCache) return defaultsCache;
  const out: Record<string, Record<string, unknown>> = {};
  for (const opt of Entity.options) {
    const d: Record<string, unknown> = {};
    for (const [k, s] of Object.entries(opt.entries as Record<string, v.GenericSchema>)) {
      if (s.type === 'optional' && (s as v.OptionalSchema<v.GenericSchema, unknown>).default !== undefined) d[k] = v.getDefault(s as v.OptionalSchema<v.GenericSchema, unknown>);
    }
    out[opt.entries.type.literal] = d;
  }
  return (defaultsCache = out);
};

function compactPoint(pt: { p: Vec3; in?: Vec3; out?: Vec3; roll?: number }) {
  const o: Record<string, unknown> = { p: pt.p };
  if (pt.in?.some((n) => n !== 0)) o.in = pt.in;
  if (pt.out?.some((n) => n !== 0)) o.out = pt.out;
  if (pt.roll) o.roll = pt.roll;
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
      if (k === 'points' && e.type === 'surfRamp' && Array.isArray(v)) v = v.map(compactPoint);
      if (k === 'curve' && e.type === 'mover' && Array.isArray(v)) v = v.map(compactPoint);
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

export function colorNumber(c: v.InferOutput<typeof Color>): number {
  return typeof c === 'number' ? c : parseInt(c.slice(1), 16);
}

