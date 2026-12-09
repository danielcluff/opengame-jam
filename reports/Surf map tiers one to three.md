# Define tier 1 as the zero-steer layout

KSF-style surf tiers have no written rubric. A tier is one number a server's staff assign, and between the two biggest servers it is accurate to about ±1. What it measures is precision, not length. Each tier step roughly halves how often a map is finished: **3.66 completions per play at T1, 1.66 at T2 and 0.75 at T3** on SurfHeaven. World-record times barely change (KSF medians: **43 s at T1, 53 s at T2, 62 s at T3**). The community's own shorthand marks the boundaries. T1 has wide, forgiving ramps and basic movement. T2 is the first tier where **"basic air strafing" is required**. T3 adds "technical sections" with precise strafing. That gives a strict, testable definition for our game: **a layout is tier 1 if a bot that holds one strafe key into the ramp, with a fixed camera yaw per ramp and no mouse turning in the air, finishes every stage from its respawn**, landing in the upper half of each catch ramp. Each fall costs at most one short stage. Everything else in this report turns that idea into numbers for our pmove: gravity 25 m/s², 120 Hz, 0.94 m/s air-wish cap, surf air-accel 100. On that physics, ramps can be held up to **77.5°**, so the tier lever is ramp size, transfers and fall cost, not raw steepness. One finding needs early attention: the ramps in `movement-test` (halfWidth 6, 60°, a 12 m face) are about half the size of the community's standard ramp, so by width they are already T2-like.

## Tiers are a completion-rate judgment, not a geometry spec

No surf server publishes a tier rubric. The scale is set "by the mapper/community based on ramp steepness, gaps and required precision" ([csdb.gg](https://csdb.gg/surf-maps/)). KSF and SurfTimer use tiers 1 to 8, SurfHeaven 1 to 7 ([ksf.surf](https://ksf.surf/maps), [SurfHeaven API](https://api.surfheaven.eu/api/maps)). Momentum Mod uses 1 to 10, with a mapper's suggested tier "refined by the gamemode's council" after at least a week of public testing ([Momentum Mod: Map Submission](https://docs.momentum-mod.org/guide/map_submission/map_submission/)). The SurfTimer plugin doubles a map's completion points with each tier up to T5 (**T1 25, T2 50, T3 100**), so the timer itself treats each tier as about twice as hard as the one below ([SurfTimer README](https://github.com/surftimer/SurfTimer)).

The live data shows the same doubling. On SurfHeaven, completions per play fall from **3.66 (T1) to 1.66 (T2) to 0.75 (T3)**. On KSF, the median map gets **10,232 completions at T1, 4,789 at T2 and 1,521 at T3** ([SurfHeaven API](https://api.surfheaven.eu/api/maps), [ksf.surf/maps](https://ksf.surf/maps); computed by the research team from the published JSON). Map length stays almost flat across those tiers, so tier is about how precise a player must be, not how long the map runs. The servers agree on **566 of 672 shared maps**, and every disagreement but two is by one tier. The disputed maps are mostly long, or have one harder section: surf_rookie has 18 stages and a 150 s world record, and is T2 on KSF but T1 on SurfHeaven ([ksf.surf/maps](https://ksf.surf/maps), [SurfHeaven API](https://api.surfheaven.eu/api/maps)). The lesson for us is that **one hard transfer is enough to push a layout up a tier**. A "tier 1" rule therefore has to hold for every transfer, not on average.

T1 also sits on a broad base of real maps. KSF lists 80 T1, 177 T2 and 265 T3 maps, and T3 is the largest bucket ([ksf.surf/maps](https://ksf.surf/maps)). The common onboarding path is surf_beginner, then surf_utopia, then surf_kitsune ("a step up", with a "famous first jump that punishes lazy launches"), then surf_mesa ([csdb.gg guide](https://csdb.gg/guides/how-to-surf-cs2/)). surf_beginner is praised for "wide ramps, gentle angles, numbered stages that each teach one idea" (same source). Names are not tier labels: surf_beginner is T1, surf_beginner2 is T2 and surf_beginner_hell is T4 ([ksf.surf/maps](https://ksf.surf/maps)).

## Air steering, landing precision and fall cost separate the three tiers

The community descriptions vary along three axes. The first is **ramp generosity**: T1 has "wide ramps, forgiving angles, basic movement" and T2 "slightly narrower ramps" ([Counter-Strike Wiki](https://counterstrikewiki.com/Surfing)). The second is **air control between ramps**: T2 is where "basic air strafing" is first required, and T3 needs "precise strafing" in "technical sections" (same source). The third is **the cost of a fall**. On a staged map "dying restarts the current stage" and is "far friendlier for learning" than a linear map, where a death means repeating the whole run ([csdb.gg guide](https://csdb.gg/guides/how-to-surf-cs2/)). The format data agrees with the advice: T1 is split almost evenly between linear and staged (KSF 43/37), and staged maps become the majority from T3 (106/159) ([ksf.surf/maps](https://ksf.surf/maps)). Stage counts barely change across tiers (median about 5 to 7 stages, 3 to 4 checkpoints on linear maps), so the number of stages is not the lever. What a fall costs is.

Where players actually fail matters more than any single dimension. "Most deaths come from bad landings", and the guides tell players to aim for the top half of the next ramp ([csdb.gg guide](https://csdb.gg/guides/how-to-surf-cs2/)). The other killers are input mistakes: holding W, strafing against the mouse, and jerky corrections ([csdb.gg guide](https://csdb.gg/guides/how-to-surf-cs2/), [Dignitas](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners)). Mappers name the geometric levers qualitatively. Small ramps make players slide off the bottom, oversized ones feel slow, and "too steep / wide" ramps are awkward to board. Curved ramps are easier for beginners to land on, but they change which key to hold ([Momentum Mod: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/), [Dignitas](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners)). Windows, speed-checks and ramp strafes are named as tools for adding difficulty ([Chent-AU CS2 Surf Mapping](https://github.com/Chent-AU/CS2-Surf-Mapping)). A Steam guide (read only as a search snippet) puts the tiers as T1 "something anyone should be able to surf" and T3 "the level most casual surfers are able to beat" ([Steam guide 144073931](https://steamcommunity.com/sharedfiles/filedetails/?id=144073931)). The CS benchmark for "casual" is therefore T1 to T3, with only T1 promised to everyone.

**Per-tier differences.** S = sourced, D = derived from the data or from physics, P = proposal (a design choice to tune).

| Axis | Tier 1 | Tier 2 | Tier 3 | Basis |
|---|---|---|---|---|
| Community label | Beginner: wide ramps, forgiving angles | Easy: slightly narrower, basic air strafe | Medium: technical sections, precise strafing | S ([wiki](https://counterstrikewiki.com/Surfing)) |
| Completions per play (SurfHeaven) | 3.66 | 1.66 | 0.75 | S ([API](https://api.surfheaven.eu/api/maps)) |
| Median WR (KSF) | 43 s | 53 s | 62 s | S ([ksf.surf](https://ksf.surf/maps)) |
| Staged share (KSF) | 46% | 40% | 60% | S ([ksf.surf](https://ksf.surf/maps)) |
| Air steering on transfers | none required | small yaw corrections | real air turns, speed and height management | S (labels) + D |
| Typical fail | over-steering on the ramp, input errors | missed catch after a turn | coming up short after a bad line | S (landings) + D |
| Fall cost | one short stage | one stage, longer stages | linear segments, more lost per fall | S (format) + P |
| Hard sections | none; one hard transfer re-tiers the map | isolated | several, can need memorising | D (disputed maps) |

## A strict definition of tier 1 for our engine

The sources never define T1 geometrically, so the definition below is ours. It is built to be falsifiable with `play_run_script`, and it follows directly from the observations above: air strafing is the first T2 skill, landings are the main killer, and one hard section re-tiers a map.

**Definition (P).** A surf layout is **tier 1** when every stage passes the *one-key test*: starting from the stage's own respawn (velocity zero, the yaw the spawn gives), a scripted run that holds only `right: 1` or `right: -1` toward each ramp's ridge, with yaw fixed per ramp, no jump and no mid-air yaw change, finishes the stage. On every catch ramp, the run's first contact lands in the **upper half of the face**. The test also has to pass with the yaw off by **±10°** and the release (the moment the bot switches keys or yaw) **±0.25 s** early or late. Running it at both tolerance extremes stands in for a lazy human. A layout that needs any in-air yaw change, or a jump, to make a transfer is tier 2 by definition. A layout that needs a specific line across several ramps to carry enough speed or height is tier 3.

That definition comes with structural rules. Each fall must cost at most one stage, roughly **10 to 20 s of play** (P; Momentum's zoning guidance spaces checkpoints at least 10 s apart, per a search summary of the [Momentum zoning guide](https://docs.momentum-mod.org/guide/map_submission/map_zoning/)). The respawn faces the stage's first ramp with that ramp visible. Speed never has to be earned with skill: any climb or long gap is fed by a fixed boost placed where the player's incoming speed is known. The first ramp of the first stage sits over a floor you can walk back from, not a kill plane. That builds trust in a face that "looks like you're going to fall" ([Game Developer: Titanfall controls](https://www.gamedeveloper.com/design/designer-interview-getting-i-titanfall-i-s-controls-just-right)). Tier 2 and tier 3 lines can share a T1 layout as optional shortcuts, the pattern of "a Tier 1 staged map with shortcuts of increasing difficulty" ([Steam Workshop collection](https://steamcommunity.com/sharedfiles/filedetails/?id=2156453614), search snippet). The mandatory path stays T1.

## Our physics turns the rules into meters

### Convert Source geometry at 32 units per meter, not 1.905 cm

`pmove.ts` converted Quake/Source values at about **32 u per meter**: gravity 25 m/s² = 800 u/s², air-wish cap 0.94 m/s = 30 u/s, max run speed 10 m/s = 320 u/s, at a fixed `TICK = 1/120` (`apps/sandbox/src/main.ts`). To keep ballistic arcs, hold limits and speed-from-height identical to CS, **Source map geometry must be converted at the same 32 u/m** (D), not at the "1 u = 1.905 cm" level-design scale. On that basis the Momentum standard ramp (5:4 rise:run, 640 u face height, 64 u base) ([momentum-mod/level-design](https://github.com/momentum-mod/level-design)) becomes a **20 m tall ridge, 16 m horizontal run per side, 25.6 m along the face, 51.3°**. In `surfRamp` terms (`profile: "surf"`, ridge height = `halfWidth × tan(angle)`, face length = `halfWidth / cos(angle)`) that is **`halfWidth: 16, angle: 51.3`**. Our capsule is 0.8 m wide and 1.8 m tall, smaller than Source's 32 × 72 u hull at this scale (1.0 × 2.25 m). The same geometry is therefore about 25% more generous for us in body widths: the standard face is about **32 of our capsule widths** long.

### Ramp angle decides the holding margin, but not the tier

In Source, a plane with normal z below 0.7 (steeper than **45.57°**) is not ground ([source-sdk-2013 gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp)). We use the same rule: `walkableNormalY: 0.7`. The steepest face that can be held follows from tan θmax = cap × tick / g ([Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing); 68° at 66 tick). With our values that is tan θ = 0.94 × 120 / 25, so **θmax = 77.5°** (D). The share of the per-tick push left over after holding on is 1 − tan θ / tan θmax (D):

| Angle | normal.y | Push to spare | Reading |
|---|---|---|---|
| 46° | 0.695 | 77% | barely surf; seams may read as ground |
| 50° | 0.643 | 74% | very forgiving |
| 52° | 0.616 | 72% | forgiving (Momentum standard 51.3°) |
| 55° | 0.574 | 68% | forgiving |
| 60° | 0.500 | 62% | our schema default |
| 65° | 0.423 | 52% | demanding |
| 70° | 0.342 | 39% | expert |

Surf air-accel 100 makes strafing forgiving of sloppy aim, because `accelerate()` reaches the 0.94 cap within one tick even with an imperfect wish direction (D). So across 50 to 60° the angle shifts difficulty only a little. Ramp size, the transfers between ramps and the cost of a fall are the real tier levers. Keep T1 between **50 and 56°** (P): far enough above 45.6° that collider seams never read as ground (the rampbug risk) ([Momentum Mod: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/)), and close to the 51 to 53° community standard.

### Speed, gaps and our surf-mode rules

Without friction, a drop gives speed v = √(2gh) (D, g = 25). A drop of **8 m gives 20 m/s, 10 m gives 22.4 m/s, 20 m gives 31.6 m/s**. Climbs cost speed by the same formula, so climbing 10 m needs 22.4 m/s spare. A transfer launched horizontally at speed v that drops Δh covers v·√(2Δh/g) (D). At 20 m/s that is **11.3 m for a 4 m drop and 16 m for an 8 m drop**; at 25 m/s, 14.1 m and 20 m. Real exits leave the face with some upward or sideways velocity, so treat these figures as a starting point and confirm them with `play_run_script`.

The code adds three rules of its own (D, from `pmove.ts` and `pads.ts`):

- **Surf mode.** It starts on contact with any slope steeper than 45.6°. It ends after `surfTimeout` = **5 s** without touching a ramp, or on landing on ground slower than `surfKeepSpeed` = **20 m/s**, easing back to air-accel 10 over 0.5 s. A transfer with more than about 5 s of airtime therefore loses its forgiving air control.
- **Accel zones.** An `accelZone` adds its `speed` along its facing over `duration`, and never pushes the speed along that facing past 2× `speed`. Leaving it, that speed is the speed you entered with plus `speed`, at most 2× `speed`. The zone does not set a fixed speed. It only gives the same exit speed every time when the entry speed is known, for example right after a respawn (`player.teleport` zeroes velocity) or at a fixed point in a scripted line.
- **Kill planes and teleporters.** A `killPlane` respawns the player at the active `checkpoint`'s `checkpointSpawn` with zero velocity. A `teleporter` keeps speed and relative facing.

Two features of `accelerate()` also matter for beginners (D, untested). First, pressing W along your direction of travel adds nothing once you are faster than 0.94 m/s, because the add is capped. CS's worst beginner habit is therefore harmless here, unless the camera yaw points away from your direction of travel. Second, nothing in pmove caps total speed.

### Tier values in our units

| Parameter | Tier 1 | Tier 2 | Tier 3 | Basis |
|---|---|---|---|---|
| Ramp angle | 50–56° | 52–62° | 55–68° | P (bounds D: 45.6° min, 77.5° max) |
| `halfWidth` (horizontal run per side) | ≥ 12 m (face ≥ 19 m) | ≥ 9 m (face ≥ 14 m) | ≥ 6 m (face ≥ 10 m) | P, anchored on the Momentum standard of 16 m (S, converted D) |
| Ramp length along travel | 40–100 m, straight or curves ≤ 30° total yaw | 30–80 m, curves allowed | any; short ramps and ramp strafes | P |
| Turn between launch and catch heading | ≤ 10° | ≤ 45° | 90°+ | P |
| Catch ramp vs launch ramp | catch ridge 3–8 m below the exit, face at least as wide as the launch face | 0–5 m below, may be narrower | may be level or above (needs a carried line) | P, using the ballistic and v = √(2gh) figures (D) |
| Gap (exit point to the near edge of the catch face) | ≤ 0.7 × ballistic reach at the stage's slowest one-key speed | ≤ 0.9 × reach | needs a skilled line | P on D |
| Airtime per transfer | ≤ 1.2 s | ≤ 2 s | ≤ 4 s (stay under `surfTimeout` 5 s) | P (limit D) |
| Entry speed for a stage's first ramp | 15–22 m/s, from a drop or one accel zone at respawn | 20–30 m/s | 25–40 m/s | P on D (Source 900–1300 u/s ≈ 28–40 m/s at 32 u/m) |
| Required speed checks / climbs | none (boost-fed only) | a few, boost-fed | yes, earned by the line | P |
| Stage length (casual pace) | 10–20 s, 1–3 ramps | 20–40 s | linear segments ≥ 40 s | P (≥ 10 s spacing S) |
| Stages per layout | 5–7 | 5–7 | 4–6, or linear with 3–4 checkpoints | S (KSF/SH medians) |
| Fall handling | `killPlane` ≤ 15 m under the lowest face (about 1.1 s fall); respawn at stage start, facing the next ramp | same | may send the player back past checkpoints | P (fall time D) |
| One-key test | must pass with ±10° yaw and ±0.25 s timing | fails; passes with scripted air yaw changes | fails; needs an optimised line | P |

Existing content against this table (D): `movement-test` `ramp-a` and `ramp-b` (`halfWidth: 6, angle: 60`, 10.4 m ridge, 12 m face) fall in the T2 width band. `ramp-c` (`halfWidth: 4, angle: 50`, 6.2 m face) is T3-narrow. The schema defaults (`halfWidth: 5, angle: 60`, 10 m face) are also below the T1 bound. A T1 stage should set `halfWidth` explicitly.

## Tier 1 checklist and how to prove it

Hold a layout against every line. One failure makes it tier 2.

- [ ] Every `surfRamp` on the mandatory path is `profile: "surf"` or `"oneSided"`, with an `angle` from 50 to 56° and a `halfWidth` of at least 12 m.
- [ ] Each ramp is straight, or curves through at most 30° of yaw in total, with no collider seams. Any joined ramp is one continuous `curve.ts` sweep, not two touching entities.
- [ ] Every catch ramp lies within 10° of the launch heading, its ridge is 3 to 8 m below the launch exit, and its face is at least as wide as the launch face.
- [ ] No transfer has more than 1.2 s of airtime, and none needs a jump.
- [ ] No climb or long gap depends on speed the player has to earn. Each is fed by an `accelZone` placed where the entry speed is known (after the respawn, or at the start of the ramp).
- [ ] The layout is split into 5 to 7 stages of 10 to 20 s each. Each stage has a `checkpoint` plus a `checkpointSpawn` facing its first ramp, and that ramp is visible from the spawn.
- [ ] A `killPlane` covers every place the player can fall, at most 15 m below the lowest ramp face. The very first ramp has a walkable floor under it instead.
- [ ] One-key test: for each stage, `play_run_script` from the stage's `checkpointSpawn` (velocity 0, the spawn's yaw), with steps that hold `right: ±1` toward each ridge at a fixed yaw per ramp, passes at yaw +10°, yaw −10° and release ±0.25 s. In every case first contact on each catch is in the upper half of the face, and nobody falls.
- [ ] No stage has a "signature" transfer harder than the rest. The research shows that one is enough to re-tier a whole map.

To check the T2 and T3 bounds, run the same harness twice more. Add one mid-air yaw step of at most 45° per transfer: T2 must pass with it, and T1 must not need it. Then try an optimised line with several yaw steps and jumps: T3 should need that line. Running the one-key and loosened variants over many seeds approximates the completion-rate ratios from the server data (about 2× fewer finishes per tier). That turns "tier" from a staff vote into a regression test in our repo. The numbers marked P are starting points for that harness, not findings. In particular, the catch-drop band, the 0.7 × reach margin and the ±10° tolerance should be widened or tightened by running `play_run_script` sweeps on a test stage.

## Conclusion

The surf community's tiers carry more signal than their lack of a rubric suggests. The data shows that each tier halves the finish rate while run length barely changes, and the one-tier disputes show that a single harsh transfer decides a map's rating. For us, that turns tier 1 into a property we can check per transfer, not a mood: no air steering and an upper-half landing for a one-key bot, and at most one short stage lost per fall. Two of our engine's features make this cheaper than in CS. Respawns zero the player's velocity and accel zones add a fixed amount, so an accel zone at each stage start gives the same entry speed every time. Our 120 Hz tick and surf air-accel of 100 make ramp angle a weak difficulty lever, so the steepness debates in CS mapping matter less to us than the size of each ramp and how each transfer lines up.

The biggest unknown is the human side of a third-person camera. Every source assumes first-person mouse surfing. Whether our orbit camera's yaw, and players pressing W, behave as harmlessly as `accelerate()` suggests has to be shown with real input, not only scripted yaw steps. The immediate practical step is to build one T1 stage at the proposed sizes (`halfWidth` ≥ 12, 52°) next to the current `movement-test` ramps, and calibrate the P-marked bands against the one-key harness before any production surf layout is drawn.

## Addendum: calibrated on the `surf-t1` test zone

`content/zones/surf-t1` (x ≈ 1000, `?zone=surf-t1`) has five tier 1 stages: a long straight ramp over a walkable floor, an in-line transfer, a face switch, a 25° curve and a mid-ramp boost. Ramps are `halfWidth: 12, angle: 52`, neon. Each stage was run thousands of ticks through `__sandbox.runScript` with a scripted rider. These results replace several P-marked numbers above.

**The fixed-yaw one-key test is the wrong test.** A rider that never moves the camera tolerates only about ±1–2° of yaw at 30+ m/s. Yaw error drifts the rider up onto the ridge (which counts as ground and stops them) or off the bottom edge. Mouse steering of height on a ramp is needed even at tier 1, as in CS. What tier 1 leaves out is aiming in the air.

**Revised tier 1 test, which all five stages pass 18 of 18 times:**
- On the ramp, the bot aims along it and corrects its height every 0.2 s, holding about 60% of the face height, with a constant aim bias of −5°, 0 or +5°.
- In the air it never turns the camera; the camera may drift −10°, 0 or +10° once at take-off.
- It may switch strafe keys 0.25 s late.
- A sloppier margin run (±8°, 0.35 s reactions) breaks the face switch (7/18) and the curve (12/18) first, so those are the tier 1 elements closest to tier 2.

**Layout rules found by failing runs (D):**
- **Ramp end walls are the main hazard.** A surf ramp's start cap is a wall as tall as its ridge. Riders spread over 0.45–0.85 of the face height, about 6 m, so a catch ramp's ridge must sit **at least 9 m below the launch ramp's ridge**. Any higher and low riders fly into its end wall.
- **Starting a stage:** spawn on a pad 3 m above the first ramp's ridge, with the ramp starting under the pad. The launch accel zone must be in the air just past the pad edge; on the pad, ground friction eats it.
- **Landing pads:** top at least **13 m below the previous ridge**, so a low rider clears its back edge, and at least **44 m long**, so a high rider at about 33 m/s doesn't overshoot it.
- **Face switch** (`halfWidth` 12, 52°): catch ridge 9 m to the side, 9 m lower, 10 m gap, landing at about 0.6 of its face. The window is narrow, about 8.5–9.5 m of offset. Making the catch ramp wider did not help.
- **Curves:** the rider must be on the **inside** face. On the outside face the ramp bends away and a rider who doesn't turn flies off straight. 25° over 70 m passes.
- **No climbs at tier 1.** A dip-then-rise failed 6 of 18 runs, because rises throw riders off the face. A boost on a descending ramp passes 18 of 18.
- **Stage length:** each stage takes the bot 3.8–4.7 s, about 22 s for all five, far shorter than the proposed 10–20 s per stage. Real players will be slower; time them before setting stage length.

## Addendum 2: the synth-sun route (60-second tier 1 run)

`synth-sun` now has a tier 1 route (editor group `surf-route`) down the valley from a start pad at z 1077 to the sun gate at z −1075 (centered on the map: the run's midpoint is at z ≈ 0). The generator is saved next to the research notes (`research_notes/…/gen_sun_route.py`); from here on the route should be tuned in the editor, not regenerated.

- **Run time (bot):** about 61–62.5 s from the start pad to the sun gate. Checkpoints are crossed at about 17, 31 and 46 s, and each leg from a respawn takes about 15 s (18 s for the last leg). Every leg passes 18 of 18 runs on the revised tier 1 test.
- **Layout:** eight straight 250 m ramps along the valley center line (`halfWidth` 12, 52°), alternating gently descending ramps (−6 m) and climbing ramps (+12 m). Each transfer drops the ridge by 9 m. The route floats 50–120 m above the valley floor, above the main chasm.
- **Climbs at tier 1 (amendment):** climbs are allowed when an accel zone guarantees the speed for them. An accel zone never pushes past 2× its speed, so it works as a speed floor: climbing ramps get a 19 m/s zone (a 38 m/s floor), and descending ramps get an 18 m/s pace zone (a 36 m/s floor). The pace zones bring respawned players up to speed and leave riders already that fast alone.
- **Checkpoints:** the trigger spans the transfer gap before ramps 3, 5 and 7, and the respawn is on a side platform beside the catch ramp's start (14–34 m out). The spawn faces 40° inward, and a launch accel zone (20 m/s) sits just past the platform's edge, in the air; on the platform, friction would cancel it. The respawned player drops onto the ramp's face at 0.45–0.65 of its height. The spawn has to sit on the walking line through the launch zone: the first version missed the zone entirely.
- **Finish:** a frictionless (skate) pad in front of the sun. Funnel walls narrow to 7 m inside the 10 m gate, and glowing walls around the gate block the rest of the sun disc, which burns anyone who touches it. Riders slide into the gate at about 36 m/s without steering.
- **Deadly terrain:** the new `terrain.deadly` field kills on any contact (ground, slopes, chasm walls). The kill plane now sits at the bottom of the lake ravine (y −85) and covers the whole terrain.
- **Climbing ramps bump:** riders on climbing ramps lose ramp contact for single ticks every few meters. The speed doesn't change, but a bot that stops steering during those blips fell off. A player probably won't notice, but it is a real collision quirk worth a look in `pmove`/Box3D if climbs feel jittery.
- **Speed and tolerance:** at about 40 m/s, sloppy aim carried the rider over the ridge on the climbing ramps. Keeping the speed floors at about 36–38 m/s fixed it.
