# Player & enemy death VFX: 4 pain poses, 7 derez styles, weapon-driven mapping

Deaths get a **quick derez beat** instead of an instant respawn. The style comes from **what killed the target**
(weapon or hazard; Cube Collapse is the default for everything else). The same mapping drives the player and enemies.

## Weapon / cause → style mapping

Defined once in `packages/game/src/death/kill-map.ts` (`WEAPON_DEATH_STYLE`, `deathStyleForCause`, `deathStyleForReason`).

| Cause | Style | Where it applies |
| --- | --- | --- |
| **Anything not listed** (Disintegrator, Brute Force, Live Wire, Zero Day, melee, Bit Crawler explosion, Garbage Collector arm, generic boss bolts, …) | **Cube Collapse** | Default for everything |
| **Memory Leak** (stream packets, ground-patch ticks, corruption DoT, player killed by own patch) | **Signal Lost** (hot magenta / pink / violet / cyan Memory Leak palette) | Player and enemies |
| **Kill Process** (player railgun; a spider's red rail) | **Stack Overflow** (Kill Process fizzle squares) | Player and enemies |
| **Packet Burst** (player rocket direct + splash; a Walker's rocket; own rocket-jump splash) | **Bit Burn** (pieces burn up) | Player and enemies |
| **Buffer Overflow** (player plasma direct + small splash; drone/crimson plasma bolts; own plasma splash) | **Memory Shard** | Player and enemies |
| **Kill plane** (also deadly terrain / burning sun via `PadSystem.tick() === 'killed'`) | **Void Uplift** (no beam) | Player only |
| **Glitch Tear** | *Unassigned* — kept in `DEATH_STYLES` for future use and debug previews | — |

- The **final blow decides**: a corrupted enemy that dies to a rocket gets Bit Burn; corruption ticks themselves count as Memory Leak.
- **Player:** `Combat.damagePlayer(..., cause?)` carries the killer through `onPlayerDeath(reason, cause)` → `main.ts` `die(reason, cause)`. Self-splash carries its own weapon id (`splash(..., weapon)`), Memory Leak's own patch passes `'memoryLeak'`. The kill-plane path calls `die('you fell', 'killPlane')`. `deathStyleForReason` also maps the old death-message strings as a fallback for any call site that only has a reason.
- **Enemies:** `TargetProvider.hurt(id, amount, dot?, weapon?)` carries the weapon from `Combat.damage(..., weapon)` into `EnemySystem.hurt` → `kill(e, byPlayer, overkill, cause)`. All of Combat's damage paths pass it: hitscan (`w.id`), beam and chain (`w.id`), projectile direct + splash (`p.def.id`), BFG detonation (`w.id`), Memory Leak flames/corruption/patch ticks (`'memoryLeak'`), and melee/no-weapon damage leaves it unset (Cube Collapse).
- Enemy attacks that mirror player weapons pass their cause to `damagePlayer`: spider rail → `killProcess`, Walker rocket → `packetBurst`, drone/crimson plasma bolt + splash → `bufferOverflow`. Crawler explosions, boss arm hits and generic boss volleys have no weapon (Cube Collapse).

## Enemy deaths

`EnemySystem` does two things on a kill:

1. **Per-style burst (`EnemyDeathFx`, `death/enemy-death-fx.ts`)** around the enemy's centre, sized from the enemy radius and coloured with its theme colour. It is one pooled set of instanced primitives (`cube`, `shard`, `fizzle`) with a 900-mote cap, so a rocket wiping a wave stays cheap and needs no per-kill objects/materials. Styles use the same palettes and motion family as the player's:
   - **Cube Collapse** — cubes in the enemy's theme colour with cyan/white accent pixels, falling away.
   - **Signal Lost** — many tiny hot-magenta/pink/violet pixels with cyan glitch accents and white sparks.
   - **Bit Burn** — buoyant hot embers, orange/red cubes and charred ash curling upward.
   - **Stack Overflow** — Kill Process fizzle squares (same `railFizzleTexture`) drifting slowly outward from the enemy and shrinking.
   - **Memory Shard** — angular icy shards bursting out and tumbling under gravity.
2. **Style-aware fracture pieces (`breakUp` → `FractureSystem.shatter`)**: Voronoi pieces keep their existing flow (immediate overkill blast or corpse → delay → burst) with style-specific cut-face colours, life and shrink behaviour:
   - Bit Burn: orange cut faces (`0xff7a1f`), short life (`1.05 s`), long fizzle (`0.9 s`) and strong shrink (`0.92`) so pieces visibly burn up while embers rise around them.
   - Stack Overflow: lime cut faces (`0x33ff99`), `1.15 s` life / `0.85 s` fizzle / `0.7` shrink.
   - Signal Lost: magenta cut faces (`0xff3ec8`), `1.1 s` life / `0.55 s` fizzle / `0.65` shrink.
   - Memory Shard: icy cut faces (`0x8fe8ff`), `1.3 s` life / `0.7 s` fizzle.
   - Cube Collapse / anything else: existing fracture look (enemy colour cut faces, normal life, `0.5` shrink).
   - `ShatterOptions.shrink` (`fracture.ts`, default 0.5) is the new per-shatter scale reduction over the fizzle.

Enemy bursts are stepped in `main.ts` (`enemyDeathFx.update(lastFrameDt, camera)`), cleared by `EnemySystem.reset()`, and warmed in the loading screen. Bosses keep their own existing behaviour.

## The four poses (player)

Authored procedurally in `packages/game/src/death/poses.ts` on top of the neutral `Idle` clip (the GLB has no death clips). Each has a hit snap with a small overshoot, a tremble, and a settle that grows through the dissolve. The first frame blends from a snapshot of the live pose, so the transition works from running, surfing, crouching or sliding. Real deaths pick a random pose; any pose can pair with any style.

| id | Name | What happens |
| --- | --- | --- |
| `backlash` | **Backlash** | Struck from the front: pelvis tips back, spine/chest/head arch backward, arms fly wide and open, knees buckle; during the derez she folds forward and the arms drop. |
| `gutfold` | **Gut Fold** | Doubles over around a core hit: hips drop, spine/chest curl forward, head tucks, upper arms hang by her sides so the elbows sit in by her waist and the forearms wrap down and across her stomach, hands grabbing at her sides (staggered so the forearms don't overlap); knees knock, a heave runs down the spine. |
| `shortcircuit` | **Short Circuit** | Electrocuted while standing: the body locks upright with a moderate arch and lifted head, shoulders jump up, elbows stay in by her ribs while both bent forearms snap up with clawed hands in front of her shoulders, knees flex and knock — and the whole figure rattles at once (head, torso, hips and all four limbs juddering at different high frequencies). Stays on both feet, facing forward. |
| `voidpull` | **Void Pull** | Lifted off the floor by the void: boots rise (`0.09 → 0.27 m`), the torso keeps only a gentle backward tilt, shoulders shrug slightly, arms spread wide out to just past horizontal and shiver, legs dangle and pedal weakly, and the head only lifts and shudders as she rises into the derez. |

## The seven styles

Styles live in `packages/game/src/death/styles.ts` (metadata + masks) and `death-fx.ts` (player debris + light layers). Player materials share one dissolve shader path, so there are no extra material variants at death time. The earlier **Chroma Bloom**, **Null Erase** and **Hex Flake** styles (and their masks, geometry and layers) have been removed; **Glitch Tear** stays as an unassigned style.

| id | Name | Used by | Look | Debris | Light layers |
| --- | --- | --- | --- | --- | --- |
| `cube-collapse` | **Cube Collapse** | **Default for everything** | Derez from the boots up into chunky pixels in the model's own colours; cyan→ice rim; cubes tumble, bounce and blink out. | ~190 cubes (2–5 cm), gravity + soft bounce, shrink-out (player); enemy-themed cubes for enemies. | Soft cyan flash, thin ground ring. |
| `void-uplift` | **Void Uplift** | Kill planes only | Bottom-up vertical columns are drawn into the void; violet→white rim; cubes stretch into light streaks pulled upward to a vanishing point 6.5 m over the body and gone before falling. **No beam.** | ~190 cubes, upward spring + swirl, velocity stretch up to 4.4×. | Three soft rings only: violet and cyan ground rings + a pale violet billboard ring. |
| `glitch-tear` | **Glitch Tear** | *Unassigned (kept)* | Top-down scan bands vanish in hash order; magenta→cyan rim; flat pixel slabs shear sideways; RGB-split scan bars sweep down. | ~150 thin slabs, short-lived. | Magenta flash, cyan billboard ring, four glitch scan bars (magenta/cyan/white/pink). |
| `bit-burn` | **Bit Burn** | **Packet Burst** | Ragged ember eaten outward from the centre; orange→yellow-white wide rim; embers, ash and enemy pieces burn upward. | ~160 small cubes: hot yellow-white embers, charred ash, burning colour; buoyant with curling turbulence. | Orange flash, two ground rings (orange, then gold). |
| `signal-static` | **Signal Lost** | **Memory Leak** | Corruption static: noisy cell mask breaks the silhouette like bad memory; **Memory Leak palette** — hot magenta (`#ff3ec8`) rim blending to pale pink, with pink, violet, cyan glitch pixels and white sparks. | ~245 tiny flickering pixels (1.2–3 cm): hot magenta 40%, pink 24%, violet 18%, cyan glitch 12%, white 6%; fast scatter, short lives. | Hot-magenta flash, violet billboard ring, four scan bars in magenta / pink / cyan / violet. |
| `stack-overflow` | **Stack Overflow** | **Kill Process** | Railgun derez: the stack unwinds from the top down in acid-lime pixels (lime→white rim) while **Kill Process fizzle squares** peel off. | ~190 camera-facing fizzle quads using `railFizzleTexture()` (the beam's stepped lime→white square, alpha-blended so the bands stay crisp). They **drift slowly outward from the character's centre and shrink to nothing** — no gravity, no fountain, no bounce. | **No green foot rings.** Only a small soft lime flash at the centre. |
| `memory-shard` | **Memory Shard** | **Buffer Overflow** | Big-chunk mask with icy blue→white rim; the model snaps apart into angular shards that tumble and bounce. | ~95 octahedral shards (6–13.5 cm, non-uniform stretch), icy blue/white/violet palette. | Bright ice flash, billboard ring, cyan ground ring. |

`DEFAULT_DEATH_STYLE = 'cube-collapse'`. Every style's mask is defined twice in matching form: TSL (`death/dissolve.ts`) for the GPU shader and plain JS (`styles.ts: deathMaskAt`) for scheduling debris. Masks are numbered 0..6 in that table order.

## How the player dissolve works

- `PlayerAvatar.load()` bakes a static `deathPos` attribute on every character mesh: the bind-pose vertex position in **figure space** (metres, feet at y = 0, head ≈ 1.9, forward +Z). Face, hair and body geometry live in different bone-local spaces, so using `positionGeometry` directly would make them dissolve in unrelated coordinate frames; `deathPos` puts them all in one frame and is unaffected by skinning.
- `pbrCharacterMaterial` already exposes a per-object dithered `opacityNode` (`userData.fade`, `alphaTest=0.5`). The player material multiplies that by `visible = step(threshold, mask)` and adds `glow × edgeRim` to `emissiveNode`. No discard/material variants/new blend modes are introduced: one shader, shared by all eleven player materials, driven by shared uniforms (`t`, `mode`, `glowA/B`, `power`, `edge`, `bias`).
- `threshold = t × (1 + 2·bias) − bias`; `bias` keeps the first/last ~8–14% of the dissolve time clear so the effect starts and ends crisply.
- Debris samples: 320 vertices spread across all character meshes, each with a linear RGB colour read from the material's albedo texture at load. At the dissolve start, `PlayerAvatar.deathSamples()` CPU-skins those vertices (`SkinnedMesh.applyBoneTransform`) into the posed world positions. Each mote's delay is `dissolveTimeFor(maskAt(bindPos), bias) × dissolve` (±25 ms), so debris peels off right behind the shader front.
- Effects are one `InstancedMesh` per primitive (cube / shard / fizzle; max 380 live motes), so a death adds at most **one instanced draw call** plus the few light layers that the style uses. Cubes and shards share a white unlit material with HDR `instanceColor`; fizzle squares use `railFizzleTexture()` on a normal-blended, camera-facing quad material so the stepped lime→white bands read instead of blowing out under bloom.
- Mid-air deaths (`player.state === 'air'`) disable the floor bounce (`frame.floorY = null`). On the ground/surf, `floorY` is the player's feet height even when the pose lifts her (Void Pull), so cubes bounce on the real floor.
- Debris and light layers are stepped separately from the beat (`deathFx.update(lastFrameDt, camera)` every rendered frame), so anything still drifting/fading keeps going after respawn; the next death (or a manual respawn/travel/editor open) clears it.

## Timing

The player beat freezes the simulation for roughly **1.1–1.6 s**:

1. **Pain pose** (`0.42–0.46 s`): the avatar snaps from the frozen live pose into the chosen pain pose; the gun stows and the camera eases in (`zoom` → `rig.dolly`).
2. **Derez** (`0.44–0.72 s`): the skinned character dissolves via its mask and `DeathFx` spawns debris + layers at the dissolve start.
3. **Tail** (`0.28–0.45 s`): respawn with the tinted reason flash; leftover debris keeps drifting/fading.

Total: `pose.duration + style.dissolve + style.tail`. The simulation is paused in `tick()` while `dying`; `PlayerDeath.update` advances per rendered frame, so menus/host pause hold it. `R`, teleporting, MCP respawn or zone reload cancels immediately (`PlayerDeath.cancel`, clearing leftovers). Style durations (`dissolve + tail`): Cube Collapse 0.98 s, Void Uplift 1.16 s, Glitch Tear 0.80 s, Bit Burn 1.17 s, Signal Lost 0.72 s, Stack Overflow 1.00 s, Memory Shard 0.97 s.

## The `/editor` death drawer

On the dev `/editor` route, press backquote to close the editor fly camera so the top-right dev overlay is visible; the collapsible **`death`** drawer sits under **`speed fx`** and **`hair`** (it is hidden only while the fly camera is active, like the other drawers).

- **pose** — `Random` or a fixed pose: Backlash, Gut Fold, Short Circuit, Void Pull.
- **style** — `Random` or any of the seven styles (including Glitch Tear). The note below shows the style's description and follows the active beat during previews/tours.
- **play** — starts a single quiet preview at the character's current spot with the selected pose/style. Previews skip the full-screen reason flash and companion respawn bark.
- **stop** — aborts the current preview/tour and respawns.
- **reset** — back to `pose: Random`, `style: Cube Collapse`, `view: free camera`.
- **tour styles** — plays every style in turn (7 beats) with the chosen pose (random pose per beat when pose is `Random`), waiting 700 ms between beats and stopping by itself; the button shows `■ tour styles` while running.
- **tour poses** — plays all four poses in order with the chosen style (or a random style per beat when style is `Random`); `■ tour poses` while running.
- **view** — `free camera` (leave the camera where you orbit it), `behind`, `3/4 front`, `front`, `side`. Fixed views orbit the camera around the character's current facing, apply before every preview/tour beat, and are restored on respawn so a tour is watched from the same angle each time. Moving normally still turns the character to the camera.
- The title shows the selection (`death  backlash / cube-collapse`), the active beat during a preview/tour, or tour progress; the status line shows `playing…`, the next tour step, or `preview only — real deaths follow the weapon`.
- **Preview-only settings:** the drawer's pose/style choices no longer override real deaths — those always follow the weapon/cause mapping. The choices (plus view and open state) persist locally in `ogj-death-debug-v1` / `ogj-death-debug-v1:open` for the next preview session. Opening the editor fly camera stops any running tour/preview; unknown saved styles (e.g. removed Chroma Bloom) fall back to defaults.
- Buttons and selects blur after use so Space/typing stay game inputs.

### Other ways to preview / inspect

- In dev (`__sandbox`):
  - `__sandbox.death.play('shortcircuit', 'memory-shard')` — start a preview death with explicit pose/style (omitted pose/style use the drawer/URL/default choice). Optional 4th argument `quiet = true` skips the reason flash/bark.
  - `__sandbox.death.state()` / `__sandbox.death.fx()` — player beat and debris/layer state.
  - `__sandbox.death.panel()` — drawer state (`pose`, `style`, `view`, `tour`, `tourIndex`, `playing`, `open`), or `null` off `/editor`.
  - `__sandbox.death.enemyFx()` — active enemy death bursts (`{ motes, byStyle }`).
  - `__sandbox.death.styleFor(cause)` — the mapping, e.g. `death.styleFor('packetBurst') === 'bit-burn'`, `death.styleFor('killPlane') === 'void-uplift'`, `death.styleFor(undefined) === 'cube-collapse'`.
  - `__sandbox.death.cancel()` — abort and respawn immediately. `__sandbox.death.poses` / `.styles` — the id lists.
- URL params seed **previews** (and the drawer's initial values): `?zone=movement-test&deathPose=voidpull&deathStyle=void-uplift` or `deathStyle=random`. Real deaths ignore these and follow the weapon. Invalid ids log a dev warning and fall back.
- `PlayerAvatar.updateDeath(t, dt, player)`, `PlayerDeath`, `DeathFx`, `EnemyDeathFx`, `DeathDebug`, `deathStyleForCause`, `deathStyleForReason` and `WEAPON_DEATH_STYLE` are exported from `@game/game`; `main.ts` wires `die(reason, cause)` → `startDeath` → `PlayerDeath.update` → `finishDeath` → `respawn`, and attaches `enemyDeathFx` to `EnemySystem`. `DeathDebug` owns only DOM, persistence and the tour state machine (`packages/game/src/death/debug-panel.ts`).
