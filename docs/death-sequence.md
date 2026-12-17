# Player death sequence: 4 pain poses + 10 derez VFX

A **quick death beat** instead of an instant respawn. Dying freezes the simulation for roughly **1.1–1.6 s**:

1. **Pain pose** (`0.42–0.46 s`): the avatar snaps from whatever she was doing (idle, surf, slide, carrying a gun) into one of four authored pain poses. The gun stows; the camera eases in a little (`zoom` → `rig.dolly`).
2. **Derez** (`0.44–0.72 s`): the skinned character dissolves via a mask in bind/figure space with a glowing two-tone rim. At the same moment, the world-space `DeathFx` spawns:
   - instanced debris sampled from the *posed* character's surface (her own texture colours), scheduled to leave where the shader front is at that instant;
   - a small set of additive light layers (soft flash sprite, soft ring sprites, optional void beam, null sphere, scan bars).
3. **Tail** (`0.28–0.45 s`): the game respawns with the existing tinted reason flash. Debris and light layers are stepped separately (`deathFx.update(lastFrameDt, camera)` every frame), so anything still falling keeps going after respawn and fades out naturally; the next death (or a manual respawn/travel) clears it.

Total beat: `pose.duration + style.dissolve + style.tail` (1.14 s for Signal Lost, 1.62 s for Void Uplift). The simulation is frozen in `tick()` while `dying`; the beat advances per rendered frame in `render()` (`PlayerDeath.update`), so menus/host pause hold it like everything else. `R`, teleporting, MCP respawn, or zone reload cancels it immediately (`PlayerDeath.cancel`, which also clears leftovers).

## The four poses

Authored procedurally in `packages/game/src/death/poses.ts` on top of the neutral `Idle` clip (the GLB has no death clips). Each has a hit snap with a small overshoot, a tremble, and a settle that grows through the dissolve. The first frame blends from a snapshot of the live pose, so the transition works from running, surfing, crouching or sliding.

| id | Name | What happens | Pairs well with |
| --- | --- | --- | --- |
| `backlash` | **Backlash** | Struck from the front: pelvis tips back, spine/chest/head arch backward, arms fly wide and open, knees buckle; during the derez she folds forward and the arms drop. | `void-uplift`, `bit-burn`, `chroma-bloom`, `cube-collapse` |
| `gutfold` | **Gut Fold** | Doubles over around a core hit: hips drop, spine/chest curl forward, head tucks, upper arms hang by her sides so the elbows sit in by her waist and the forearms wrap down and across her stomach, hands grabbing at her sides (staggered so the forearms don't overlap); knees knock, a heave runs down the spine. | `null-erase`, `cube-collapse`, `signal-static` |
| `shortcircuit` | **Short Circuit** | Electrocuted while standing: the body locks upright with a moderate arch and lifted head, shoulders jump up, elbows stay in by her ribs while both bent forearms snap up with clawed hands in front of her shoulders, knees flex and knock — and the whole figure rattles at once (head, torso, hips and all four limbs juddering at different high frequencies). Stays on both feet, facing forward. | `glitch-tear`, `signal-static`, `memory-shard` |
| `voidpull` | **Void Pull** | Lifted off the floor by the void: boots rise (`0.09 → 0.27 m`), the torso keeps only a gentle backward tilt, shoulders shrug slightly, arms spread wide out to just past horizontal and shiver, legs dangle and pedal weakly, and the head only lifts and shudders as she rises into the derez. | `void-uplift`, `hex-flake`, `stack-overflow` |

By default a random pose is chosen on each death.

## The ten VFX styles

All ten live in `packages/game/src/death/styles.ts` (metadata + mask twins) and `death-fx.ts` (debris + layers). They share one dissolve shader path in the player materials, so there are no extra material variants at death time. Warmed behind the loading screen via `DeathFx.warmUp`.

| # | id | Name | The look | Debris | Light layers / extra |
| --- | --- | --- | --- | --- | --- |
| 1 | `cube-collapse` | **Cube Collapse** (default) | Derez from the boots up in chunky pixels; cyan edge rim; cubes inherit character colours, tumble, bounce once and blink out. | ~190 cubes (2–5 cm), gravity + soft floor bounce, shrink-out. | Soft cyan flash, thin ground ring. |
| 2 | `void-uplift` | **Void Uplift** | Bottom-up vertical columns stream into a void beam dropped from above; violet→white rim; cubes stretch into light streaks and get sucked into a vanishing point 6.5 m overhead. | ~190 cubes, upward spring + swirl, velocity stretch up to 4.4×, fade into the beam. | Vertical crossed-plane beam with feathered edges (soft outer + brighter core), three soft rings (two ground, one billboard). |
| 3 | `glitch-tear` | **Glitch Tear** | Top-down scan bands vanish in hash order; magenta→cyan split rim; the figure jitters horizontally; flat pixel slabs shear sideways; RGB-split scan bars sweep down the body. | ~150 thin slabs thrown left/right with short stutter, short lived. | Magenta flash, billboard ring, four animated scan bars (magenta/cyan/white). |
| 4 | `hex-flake` | **Hex Flake** | A gold honeycomb mask flakes cell by cell; amber→cream rim; hexagonal plates peel off, spin slowly and drift like sparks. | ~150 hex prisms (3.6–6.8 cm), sampled colour warmed toward gold, buoyant swirl + drag. | Gold ground ring + delayed echo ring, small warm flash. |
| 5 | `bit-burn` | **Bit Burn** | Ragged noise-edged ember eats outward from the chest; orange→yellow-white wide rim (hottest look); embers lift, curl and flicker. | ~160 small cubes: warm character colours, hot yellow-white embers, charred ash; buoyancy + turbulence. | Orange flash, two ground rings (orange, then gold). |
| 6 | `null-erase` | **Null Erase** | A hard-edged black-violet null sphere opens at her chest and matches the radial dissolve front; thin violet→white rim; swallowed cubes spiral inward and disappear. | ~160 violet/white and dark cubes, radial spring + vertical-axis swirl, killed inside the hole. | Opaque null sphere tracking the dissolve front, a soft violet halo ring hugging its rim, a second inner ring, small violet flash. |
| 7 | `signal-static` | **Signal Lost** | High-frequency cell mask breaks the silhouette like bad reception; white/cyan rim; pixels flicker on/off and scatter quickly. | ~245 tiny pixels (1.2–3 cm), fast scatter, very short life, frames skipped to strobe. | White-cyan flash, billboard ring, four scan bars that jump to random rows every 48 ms. |
| 8 | `stack-overflow` | **Stack Overflow** | Unwinds from the head down in vertical columns; acid-green rim; cubes fountain up and outward, arc under gravity, bounce and fade — memory overflowing. | ~205 cubes launched 4.2–8.4 m/s up with ±2.2 m/s sideways. | Green ground ring + echo ring, small green flash. |
| 9 | `memory-shard` | **Memory Shard** | Big-chunk mask + icy blue→white rim; the model snaps apart into angular octahedral shards that tumble and bounce. | ~95 shards (6–13.5 cm, stretched non-uniformly), sampled colour mixed 52–80% ice blue. | Bright ice flash, billboard ring, cyan ground ring. |
| 10 | `chroma-bloom` | **Chroma Bloom** | Center-out sparkle mask in the chest; magenta→cyan rim; neon confetti cubes burst out with swirl and drag. | ~230 confetti cubes, 100% neon palette (magenta, cyan, yellow, white), high spin. | Two flashes (magenta then cyan), three rings (magenta/cyan billboard, yellow ground). |

`DEFAULT_DEATH_STYLE = 'cube-collapse'`. Pose is random by default; style is fixed unless overridden (below). Every style's mask is defined twice in matching form: TSL (`death/dissolve.ts`) for the GPU shader and plain JS (`styles.ts: deathMaskAt`) for scheduling debris. Keep them in step.

## How the dissolve works on the skinned model

- `PlayerAvatar.load()` bakes a static `deathPos` attribute on every character mesh: the bind-pose vertex position in **figure space** (metres, feet at y = 0, head ≈ 1.9, forward +Z). Face, hair and body geometry live in different bone-local spaces, so using `positionGeometry` directly would make them dissolve in unrelated coordinate frames; `deathPos` puts them all in one frame and is unaffected by skinning.
- `pbrCharacterMaterial` already exposes a per-object dithered `opacityNode` (`userData.fade`, `alphaTest=0.5`). The player material multiplies that by `visible = step(threshold, mask)` and adds `glow × edgeRim` to `emissiveNode`. No discard/material variants/new blend modes are introduced: one shader, shared by all eleven player materials, driven by shared uniforms (`t`, `mode`, `glowA/B`, `power`, `edge`, `bias`).
- `threshold = t × (1 + 2·bias) − bias`; `bias` keeps the first/last ~10–14% of the dissolve time clear so the effect starts and ends crisply.
- Debris samples: 320 vertices spread across all character meshes, each with a linear RGB colour read from the material's albedo texture at load. At the dissolve start, `PlayerAvatar.deathSamples()` CPU-skins those vertices (`SkinnedMesh.applyBoneTransform`) into the posed world positions. Each cube's delay is `dissolveTimeFor(maskAt(bindPos), bias) × dissolve` (±25 ms), so debris peels off right behind the shader front.
- Effects are one `InstancedMesh` per primitive (cube / hex / shard; shared white unlit material, HDR `instanceColor`), so a death adds at most **one instanced draw call** plus the few light layers that the style uses. Max 380 live motes.
- Mid-air deaths (`player.state === 'air'`) disable the floor bounce (`frame.floorY = null`) so nothing bounces on an invisible plane in the sky. On the ground/surf, `floorY` is the player's feet height even when the pose lifts her (Void Pull), so cubes still bounce on the real floor.
- Soft layers use small transparent canvas textures instead of solid geometry: a radial-glow sprite for flashes, a bright-band ring for expanding rings, and a feathered column for the void beam, so additive brightness stays under control (no whiteout, no hard silhouette).
- Style durations (`dissolve + tail`): Cube Collapse 0.98 s, Void Uplift 1.16 s, Glitch Tear 0.80 s, Hex Flake 1.00 s, Bit Burn 1.17 s, Null Erase 0.88 s, Signal Lost 0.72 s, Stack Overflow 1.00 s, Memory Shard 0.97 s, Chroma Bloom 0.86 s.

## Trying them

### The `/editor` death drawer

On the dev `/editor` route, press backquote to close the editor fly camera so the top-right dev overlay is visible; the collapsible **`death`** drawer sits under **`speed fx`** and **`hair`**. If the page loaded directly into the editor, press backquote to go back to play mode — the drawers are hidden only while the fly camera is active.

- **pose** — `Random` (default; one of the four per death) or a fixed pose: Backlash, Gut Fold, Short Circuit, Void Pull.
- **style** — `Random` or any of the ten VFX. The note under the select describes the current style; during a preview/tour it switches to the active style's description.
- **play** — starts a single preview with the selected pose/style right where the character is standing. Preview deaths are *quiet* (no full-screen reason flash, no companion respawn bark) and use the fixed camera view below.
- **stop** — aborts the current preview/tour and respawns.
- **reset** — back to `pose: Random`, `style: Cube Collapse`, `view: free camera`.
- **tour styles** — plays all ten VFX styles in order (10 beats) using the chosen pose; with pose `Random`, each beat picks a random pose. The button turns into `■ tour styles` while running.
- **tour poses** — plays all four poses in order with the chosen style (or a random style per beat when style is `Random`); `■ tour poses` while running. Tours wait 700 ms between beats and stop by themselves after the last one.
- **view** — `free camera` (leave the camera wherever you orbit it), `behind`, `3/4 front`, `front`, `side`. The fixed views orbit the camera around the character's current facing, are applied before every preview/tour beat, and are restored on respawn so a tour is watched from the same angle each time. In free-camera mode you can drag the mouse to orbit and then press play — the camera stays there through the beat. Moving normally still turns the character to the camera; the fixed view is a preview aid.
- The title shows the selection (`death  backlash / cube-collapse`), or the active beat during a preview/tour; the status line shows `playing…`, the next tour step, or `ready — also used for real deaths`.
- **Selections are live settings:** while the drawer exists (`/editor` route), real deaths use the selected pose/style (including `Random`), and they are saved in localStorage `ogj-death-debug-v1` (open state in `ogj-death-debug-v1:open`). Other routes and builds keep the normal defaults and do not read this storage. `?deathPose=` / `?deathStyle=` seed the drawer for that session, with the same precedence as before. Opening the editor fly camera (`body.editing`) stops any running tour/preview; leaving it leaves the selections in place.
- Buttons and selects are blurred after use so Space/typing stay game inputs.

### Other ways

- In dev (`__sandbox`):
  - `__sandbox.death.play('shortcircuit', 'glitch-tear')` — start a death beat with a specific pose/style (omit args for defaults). Optional 4th argument `quiet = true` skips the reason flash/bark (the drawer uses this).
  - `__sandbox.death.state()` / `__sandbox.death.fx()` — sequence and debris/layer state.
  - `__sandbox.death.panel()` — drawer state (`pose`, `style`, `view`, `tour`, `tourIndex`, `playing`, `open`), or `null` off `/editor`.
  - `__sandbox.death.cancel()` — abort and respawn immediately.
  - `__sandbox.death.poses` / `.styles` — the id lists.
- URL params for a preview build:
  - `?zone=movement-test&deathPose=voidpull&deathStyle=void-uplift`
  - `?zone=movement-test&deathStyle=random` picks a random style each death; `deathPose=random` is the default behaviour.
  - Invalid ids log a dev warning and fall back to defaults.
- `PlayerAvatar.updateDeath(t, dt, player)`, `PlayerDeath` and `DeathDebug` are exported from `@game/game`; `main.ts` wires `die` → `startDeath` → `PlayerDeath.update` → `finishDeath` → `respawn`, and the drawer's host to the same `startDeath` / `respawn` / camera rig. `DeathDebug` owns only DOM, persistence and the tour state machine (`packages/game/src/death/debug-panel.ts`).
