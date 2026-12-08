# Geometry and physics of CS (Source) surf maps, tiers 1–3

Conventions: 1 Source unit (u) = 0.01905 m (the "16 u = 1 ft" level-design convention, i.e. 1 u = 0.75 in). Speeds are in u/s; m/s = u/s × 0.01905. "Sourced" means a cited page or Valve source code says it. "Derived" means I computed it from sourced formulas or constants. "Estimated" means judgement with no source.

## 1. Source surf physics: why surfing works and what makes ramps surfable

### Takeaway
A surface is "ground" only if its normal's z component is at least 0.7, so anything steeper than about 45.57° has no friction and no jumping, and the player is effectively airborne on it. Collision removes only the part of velocity going into the face. Gravity (800 u/s²) pulls the player down the face, and air-strafing (each tick adds at most 30 u/s along the wish direction) holds them against it and steers. Together these turn height into speed. The steepest ramp a player can hold depends on the tick rate: tan θmax = 30·tickrate / gravity.

### Cited Findings
- **Ground test (sourced):** Source's `CategorizePosition` treats the player as off-ground when `pm.plane.normal[2] < 0.7`. Other ground checks use `normal[2] >= 0.7` — [ValveSoftware/source-sdk-2013 gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp) (lines ~1564, ~3864).
- **Threshold angle:** You can stand only on a surface "less than 45.573° from the horizontal"; steeper slopes make you slide — [Momentum Mod docs: Surf](https://docs.momentum-mod.org/guide/gamemodes/surf/). A second source gives "0.7 … about 45.6 degrees": a 40° slope is ground and a 50° slope is not — [geekradar](https://geekradar.co/article/counter-strike-source-surf-ramp-physics). acos(0.7) = 45.573° (derived).
- **Air speed cap of 30 u/s (sourced):** `GetAirSpeedCap()` returns 30.f — [gamemovement.h](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.h). `AirAccelerate` caps the wish speed at 30. It computes `addspeed = wishspd − velocity·wishdir` and `accelspeed = sv_airaccelerate × wishspeed(uncapped) × frametime × surfaceFriction`, then adds min(accelspeed, addspeed) along wishdir — [gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp) (~line 1705).
  - This is the key to air-strafing. Only the velocity component *along the wish direction* is capped at 30, not total speed. Holding a key perpendicular to your velocity adds up to 30 u/s per tick, and turning the mouse keeps the wish direction perpendicular, so speed keeps growing — [Healey, "The Math Behind Counter-Strike Surfing"](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **ClipVelocity (sourced):** on contact, `out = in − normal × (in·normal) × overbounce`, with overbounce = 1 on surf ramps. Only the into-surface component is removed, so a glancing landing keeps almost all speed — [gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp) (~line 3144); [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **Gravity and friction:** `sv_gravity` is 800 in Counter-Strike. Steep surfaces give no friction and no jumping, and gravity turns falling into speed along the ramp. Curved ramps and joins between ramps at different angles remove some speed — [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **Holdable steepness:** about 68° at 66 tick and about 75° at 100 tick. Past that, gravity beats the 30 u/s air push and you sink — [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **How players surf:** hold the direction key into the slope to stall the fall, keep the view parallel to the ramp, and move the cursor toward or away from the peak to trade speed for height and back. Raising air acceleration lets players turn downward speed into horizontal speed and horizontal speed into upward speed — [Momentum Mod docs: Surf](https://docs.momentum-mod.org/guide/gamemodes/surf/).
- **sv_maxvelocity 3500 (sourced):** the cap clamps *each axis* separately — [gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp) (~line 3075). That allows about 4950 u/s diagonally in the horizontal plane and about 6062 u/s in 3D — [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **Server settings (community, not official):** sv_airaccelerate 150 is the standard on most surf servers; the vanilla default (10) "makes surfing physically impossible" — [freakhosting CS:S surf server guide](https://help.freakhosting.com/games/counter-strike-source/setting-up-a-surf-server). Casual or fun servers use 400–800 and skill surf uses 150. A typical surf.cfg sets sv_accelerate 10, sv_airaccelerate 150, sv_maxvelocity 3500, sv_maxspeed 620 and sv_falldamage_scale 0. One CS2 guide recommends sv_accelerate 5.5 instead. The vanilla airaccelerate default is 10 in older titles and 12 in CS2 — search summary of [blog.cs2.ad](https://blog.cs2.ad/?p=247), [macmyths](https://macmyths.com/best-cs2-surf-server-settings-for-smooth-runs-2026-guide/) and [csdb.gg sv_maxvelocity](https://csdb.gg/commands/sv_maxvelocity). These are community blog values, so treat them as baselines.
- **History:** surfing took off after airaccelerate was raised from 10 to 100 — [Wikipedia: Counter-Strike surfing](https://en.wikipedia.org/wiki/Counter-Strike_surfing) (citing Eurogamer, 2019).

### Inferences
- **Hold-angle formula (derived):** For a face at angle θ, a horizontal air push of a u/s into it becomes a·cos θ up the slope after clipping. Gravity adds g·dt·sin θ down the slope each tick. The player can hold the face when tan θ ≤ a·tickrate / g. With a = 30 and g = 800:
  - 66 Hz: 68.0°
  - 100 Hz: 75.1°
  - 120 Hz: 77.5°
  - 128 Hz: 78.2°

  This matches Healey's 68° and 75°. **For our 120 Hz pmove:** if we copy the Quake/Source constants, ramps up to about 77° are holdable. The effective push is a 30 u/s cap at 120 Hz, i.e. 3600 u/s² ≈ 68.6 m/s². In meters: g = 800 u/s² = 15.24 m/s², and the air cap is 30 u/s = 0.57 m/s per tick.
- **Why airaccelerate matters (derived, with a caveat):** At airaccelerate 10 and 66 tick, accelspeed = 10 × 250 / 66 ≈ 38 u/s, which is already above the 30 cap. So the per-tick ceiling is the same at 10 and at 150 when the wish direction is exactly perpendicular. Higher airaccelerate matters when the wish direction isn't perpendicular, i.e. imperfect turning, and on higher tick rates (at 100 tick and airaccelerate 10: 25 u/s, below the cap). In practice, high airaccelerate makes strafing and ramp-holding forgiving of sloppy mouse input; that is why fun servers use 400–800. The claim that surfing is "physically impossible" at airaccelerate 10 overstates this; surf on default 1.6 settings existed before 100 became common. I haven't verified this in-game. **Design implication:** for casual surf, raise our air-accel multiplier rather than the 30 cap. Raising the cap changes air-strafe top-speed gain and bunnyhop feel as well.
- **Speed from height (derived, frictionless):** v = √(v0² + 2gh). Dropping from rest down a ramp:
  - 256 u (4.9 m) gives 640 u/s (12.2 m/s)
  - 512 u (9.75 m) gives 905 u/s
  - 640 u (12.2 m) gives 1012 u/s (19.3 m/s)
  - 1024 u (19.5 m) gives 1280 u/s
  - 2048 u (39 m) gives 1810 u/s (34.5 m/s)

  Surfers gain more than this by air-strafing. They lose speed by climbing (inverse of the same formula), by landing non-tangentially (the into-face component is clipped away), by seams and curves, and by stopping on flat ground.
- **Ground speed reference:** a running player is at 250 u/s (4.76 m/s), so a 1000 u/s entry is 4× run speed.

### Gaps
- The Valve Developer Community "Surf" page and "Dimensions" page returned HTTP 403, so I couldn't cite them directly.
- I found no primary source for the exact sv_airaccelerate default per game. The 10 (CS:S) and 12 (CS:GO/CS2) values come from community sources and memory.

## 2. Rampbugs and stops on seams

### Takeaway
In Source 1, `TryPlayerMove` zeroes velocity in several cases: the hull ends up in solid (allsolid), more than 5 clip planes are hit in one move, or crease-clipping ends at zero. Separately, `CategorizePosition` can briefly "land" the player on a sub-0.7-normal sliver at a seam or edge, and ground friction then applies. In CS2, rampbugs come from invisible micro-slopes (≤0.06 u) at mesh triangle edges. Mappers mitigate both with clean, clip-faced ramps, fewer seams, and server plugins.

### Cited Findings
- **Velocity-zeroing paths (sourced):** `TryPlayerMove` does `VectorCopy(vec3_origin, mv->m_vecVelocity)` when the trace is `allsolid` (trapped in solid). It does the same when `numplanes >= MAX_CLIP_PLANES` (5), and in the crease/corner cases where clipping against several planes cannot find a direction — [gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp) (lines ~2624, ~2696, ~2769–2794).
- **Ground-categorization quirk (sourced):** `CategorizePosition` traces down. If it hits a steep plane it also tests four sub-boxes (`TryTouchGroundInQuadrants`) for any shallower plane you could stand on. If one is found, the player counts as grounded, which is what can catch them on a seam or ramp edge — [gamemovement.cpp](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/gamemovement.cpp) (~line 3860).
- **CS2 rampbugs:** caused by "tiny, invisible slopes" usually no larger than 0.06 units, at the edges and intersections of mesh triangles. They are generated at map load, vary across CS2 versions, and roughly doubled after the "Call to Arms" update. In CS2, momentum can be redirected; in Source 1 it is lost — [zer0k-z CS2KZ rampbug fix gist](https://gist.github.com/zer0k-z/2eb0c230c8f2c62b5c46d36353cf8d8d).
  - **Plugin fix:** remembers the last valid plane and tries sliding along its normal, or in 26 directions, to step over the micro-slope. It does the same check in `CategorizePosition` before landing. It is server-side, so high-ping players see prediction errors — [same gist](https://gist.github.com/zer0k-z/2eb0c230c8f2c62b5c46d36353cf8d8d).
- **Mapper mitigations, CS2** — [Chent-AU CS2 Surf Mapping guide](https://github.com/Chent-AU/CS2-Surf-Mapping):
  - Put the surfable collision on separate `toolsplayerclip` faces thickened to 2 units.
  - Use physics type "Mesh" for straight ramps and the first segment, and "Multiple Convex Hulls" for curved segments.
  - Set the visual body's physics to None.
  - Clip the bottom and end caps separately.
- **Mapper mitigations, Source 1:** curved ramps get precision errors at the bottom of the segments; the fix is a flat, non-surfable base. Model collision can cause more rampbugs (Momentum fixes this in-engine) — [Momentum Mod: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/).

### Inferences
- **For our engine (Box3D colliders + custom pmove):** the same failure modes apply wherever ramp segments meet: tiny slivers or normals ≥ 0.7 at joins, and multi-plane creases.
  - Build each surf ramp's collider as one continuous surface. Our `curve.ts` sweeps should share vertices exactly.
  - Ignore "ground" contacts whose plane is not close to the previous ramp plane while moving fast. This is the same idea as the CS2KZ fix.
  - Never zero velocity on a crease when the speed is high. Remove only the blocked component.
  - These are estimates; not tested.

### Gaps
- I found no quantified Source 1 rampbug frequency or a seam tolerance (for example, how many units of misalignment trigger it).

## 3. Typical ramp dimensions, angles, gaps and speeds

### Takeaway
There is little published data. The one explicit standard (Momentum Mod's 2019 level-design repo) is a 5:4 rise:run face, about 51.3°, with a 64 u base. The example is 640 u tall by 512 u wide per side (≈ 12.2 m × 9.75 m). Curved ramps use 2.5–5° steps per segment. Real maps commonly run from about 46° to 60°. I found no published measurements of gaps, drops between ramps, or per-tier entry speeds.

### Cited Findings
- **Momentum 5:4 standard:** "Ramps will be at a 5/4 rise over run slope meaning if your ramp is 640 units tall, then it will be 512 units wide." Ramps get a 64-unit base, so the total height is 704 units. A spreadsheet lists sizes that follow the standard. A 2.5° or 5° step is preferable for curved ramps — [momentum-mod/level-design README](https://github.com/momentum-mod/level-design). The repo itself warns it is unmaintained (v0.02, 2019).
- **Current Momentum docs:** people "tend to use a 5:4 ratio" for ramp dimensions; example of 960 × 640 units for double-sided ramps; lower edge cut 64 units above the bottom corner — [Momentum Mod: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/).
  - Curved ramps: rotate 2–5° per copy, doubling the copies (5°, 10°, 20°).
  - func_brush curved variant: 96-unit segments rotated 2.5°.
  - "Too steep / wide" ramps are awkward to board. Small ramps cause sliding off the bottom. Oversized ramps feel slow.
- **CS2 guide:** the "Size & Steepness" section is still a stub ("must be > 45 degrees"; examples and recommended ratios "to include"). It lists ramp types: straight / trapezoid / reverse-trapezoid, each as half, full or inverted; half or full pyramid; slide; vertical-curved; horizontal-curved — [Chent-AU CS2 Surf Mapping](https://github.com/Chent-AU/CS2-Surf-Mapping).
- **Steepness is taste:** the steepness of a ramp, as long as its n.z stays below 0.7, is up to the mapper — search summary of [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **Booster example:** a `trigger_push` box takes a player from 260 u/s to 1599 u/s — [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **Gaps:** players bridge gaps by trading forward speed for upward speed, steering up the face of the ramp before leaving it — search summary of [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing). No numbers given.

### Inferences
- **Angles (derived):**
  - 5:4 rise:run = atan(1.25) = **51.3°**.
  - The 960 × 640 double-sided example (480 u run per side, 640 u rise) = **53.1°**.
  - Both sit 6–8° above the 45.57° threshold. That margin keeps a ramp from accidentally reading as ground (normal z = cos 51.3° = 0.625).
- **Momentum standard ramp in meters (derived):**

  | | Units | Meters |
  |---|---|---|
  | Face height | 640 u | 12.19 m |
  | Base | 64 u | 1.22 m |
  | Total height | 704 u | 13.41 m |
  | Run per side | 512 u | 9.75 m |
  | Double-sided width | 1024 u | 19.5 m |
  | Face length along slope | √(640² + 512²) = 820 u | 15.6 m |

  So the surfable face is about 11 player hull-widths (32 u) tall along the slope.
- **Angle bands for difficulty (estimated, no source):**
  - 46–50°: so shallow that a strong press can pop the player off; it barely holds speed and edges toward "ground" on noisy geometry.
  - About 50–58°: comfortable.
  - 60–68°: needs constant strafing into the face. At 66 tick, more than 68° can't be held at all.
  - For a 120 Hz game with Source constants, the hard ceiling is about 77°.
  - Casual target: about 50–55°.
- **Ramp length along the direction of travel (estimated, no source):** tier-1 maps tend to use long straight ramps, often thousands of units (1500–4000 u, about 29–76 m), so players have time to correct. This is impressionistic; I found no measurements.
- **Entry speeds (estimated from §1 drop math):** a first ramp after a drop of 500–1000 u gives about 900–1300 u/s (17–25 m/s). Sustained tier-1 surfing at about 1000–2000 u/s (19–38 m/s) is plausible. I found no source that states per-tier speeds.

### Gaps
- No published measurements of specific maps (surf_beginner, surf_utopia, surf_kitsune, etc.). Map files were not downloaded, per the constraints.
- No sourced numbers for gap lengths, height drop between consecutive ramps, or ramp lengths by tier.
- The Momentum ramp-size spreadsheet (Google Sheets) was not fetched.
- GameBanana surf ramp tutorials ([6241](https://gamebanana.com/tuts/6241), [6968](https://gamebanana.com/tuts/6968), [9114](https://gamebanana.com/tuts/9114)) rendered without their content.

## 4. Player hull and unit conversion

### Takeaway
The standing hull is 32 × 32 × 72 u, about 0.61 × 0.61 × 1.37 m with 1 u = 1.905 cm. The crouch hull differs by game (HL2 vs CS). Because the player model is short in real-world terms, Source maps look "1 u ≈ 1 inch" for characters and "16 u = 1 ft" for architecture. Scale CS layouts by player hull height, not by literal meters.

### Cited Findings
- **Standing hull:** height 72, width/depth 32, eye level 64.09 — Valve's (historical) [CS:GO Mapper's Reference](https://developer.valvesoftware.com/wiki/CS:GO_Mapper%27s_Reference), via search snippet; the page returned 403 on direct fetch. Healey also gives player height 72 u and knife run speed 250 u/s — [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **Jump clearances:** the same page's table lists 54 (55 at 128 tick) for a standing jump and 56 (57) for a crouch jump. The headers were garbled in the snippet, so these are probably obstacle clearances — [CS:GO Mapper's Reference](https://developer.valvesoftware.com/wiki/CS:GO_Mapper%27s_Reference) (snippet only).
- **Hull values per game:** the SDK reads hull and duck-hull sizes per game from `g_pGameRules->GetViewVectors()`, so there's no global constant — [shareddefs.h](https://github.com/ValveSoftware/source-sdk-2013/blob/master/src/game/shared/shareddefs.h).

### Inferences
- Player hull: 32 u = 0.61 m wide; 72 u = 1.37 m tall.
- Crouch hull from memory, not verified: about 36 u in HL2 and 54 u in CS:S/CS:GO.
- The CS jump-height figure of about 57 u (1.09 m) is from memory. It comes from jump impulse √(2·800·57) ≈ 302 u/s and is not verified.
- **Scaling to our game:** our character is probably about 1.8 m tall rather than 1.37 m. One way is to scale Source dimensions by player height (×1.31) instead of converting units literally. For example, the 640 u ramp face becomes 12.2 m literally or about 16 m by hull ratio. Pick one convention, and keep gravity and speed scaled to match: Source g = 15.24 m/s² literally.

### Gaps
- I couldn't confirm the CS:S/CS:GO duck hull height or the exact jump impulse from a primary source; the VDC pages returned 403.

## 5. Boosters, teleports, stage starts, speed caps and fall handling

### Takeaway
Surf maps reset on failure with teleport triggers (`trigger_teleport`, or Momentum's `trigger_momentum_teleport_checkpoint`) to the current stage start. Those triggers optionally kill velocity. Boosters (`trigger_push` and relatives) add or set speed. Start zones cap leave speed: Momentum's default is 350 u/s. Fall damage is disabled.

### Cited Findings
- **Momentum mapping standard:**
  - Timer start: `trigger_momentum_timer_start`.
  - Later stages: `trigger_momentum_timer_stage`.
  - "Death" triggers: `trigger_momentum_teleport_checkpoint`, which resets the player to the last stage entered (either an `info_teleport_destination` or the stage trigger's center). There's an option to reset speed on teleport.
  - The mod handles fall damage and movement settings for surf by map prefix.

  Source: [momentum-mod/level-design](https://github.com/momentum-mod/level-design).
- **Start-zone speed cap:** `mom_zone_start_maxleavespeed`, "Max leave speed for the start trigger", defaults to **350** u/s (6.7 m/s); 0 disables it; range 0–3500 — [Momentum docs](https://docs.momentum-mod.org/var/mom_zone_start_maxleavespeed/).
- **Speed and teleport entities:** Momentum documents `trigger_catapult`, `trigger_setspeed`, `trigger_momentum_push`, `trigger_reversespeed` and `trigger_teleport` — [Momentum docs tag list](https://docs.momentum-mod.org/tags/surf). I didn't fetch their contents.
- **Booster example:** `trigger_push` 260 → 1599 u/s — [Healey](https://healeycodes.com/the-math-behind-counter-strike-surfing).
- **CS2 guide topics:** trigger teleports; landmark anchors for relative teleport (preserving relative position); velocity killers; stage zones (linear vs staged/hybrid maps); exploit prevention — [Chent-AU CS2 Surf Mapping](https://github.com/Chent-AU/CS2-Surf-Mapping). These sections are mostly outlines.
- **Fall damage:** typical surf configs set `sv_falldamage_scale 0` — search summary of [blog.cs2.ad](https://blog.cs2.ad/?p=247).
- **Checkpoint spacing:** zoning guidance says checkpoints should generally be at least 10 s apart — search summary of [Momentum zoning guide](https://docs.momentum-mod.org/guide/map_submission/map_zoning/).

### Inferences
- **Casual design (estimated):**
  - Put a fail volume (our `killPlane` or teleporter) under every ramp.
  - Respawn at the stage start facing the next ramp, with velocity zeroed or set to a fixed entry speed.
  - Use boosters to give a fixed, known entry speed. Something like `setspeed` (overwrite velocity) is more forgiving than `push` (adds to velocity), because overwriting makes the next ramp's entry identical every time.
  - Our pads system (accel zones, teleporters that carry speed) maps onto these directly.

### Gaps
- No sourced trigger_push magnitude conventions per tier, and no "fall to water" specifics. Some maps use water floors in place of teleports; this is from memory and unsourced.

## 6. Geometric features that raise difficulty (tiers 1–3)

### Takeaway
Tiers run 1 (easiest; "everyone should be able to complete with a bit of practice") through about 6–8. Tiers 2–3 are already called "quite difficult". No source gives geometric thresholds per tier. Mapper guidance names the levers qualitatively:
- ramp size: small ramps make players slide off; steep or wide ones are awkward to board
- curved vs straight ramps: curves are easier for beginners to land on
- ramp strafes that make speed harder to keep
- windows and speed-checks that demand height, distance and precision

### Cited Findings
- **Tier descriptions:** Tier 1 is "a difficulty which everyone should be able to complete with a bit of practice". Tier 2–3 maps are "already considered quite difficult", given the very high skill ceiling — [Dignitas intermediate surf guide](https://dignitas.gg/articles/riding-the-waves-an-intermediate-csgo-surfing-guide). Maps are divided into tiers, with tier 1 the easiest — [Wikipedia](https://en.wikipedia.org/wiki/Counter-Strike_surfing).
- **SurfHeaven server labels:** "Very Easy [Tier 1]", "Easy [Tier 1–2]", "Medium [Tier 2–3]", "Hard [Tier 3–7]" — search summary of [progameguides SurfHeaven listing](https://progameguides.com/?p=561058).
- **Example tiers:** surf_nuclear and surf_school are tier 1; surf_ivory and surf_calzone are tier 2 — search summary of [tmck-code surf map table](https://tmck-code.github.io/articles/20240310_my_favourite_surf_maps/20240310_my_favourite_surf_maps.html). surf_beginner was recommended for its "wide ramps, gentle angles, numbered stages that each teach one idea" — search summary of [csdb.gg CS2 surf guide](https://csdb.gg/guides/how-to-surf-cs2/).
- **Boarding and size:** curved ramps can suit easy maps because beginners land on them more easily. "Too steep / wide" ramps can be awkward to board. Small ramps cause sliding off the bottom. Oversized ramps feel slow. Over-rotated curve segments feel bumpy — [Momentum Mod: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/).
- **Difficulty devices:** a window can be a speed-check or a precision test, depending on its height, distance and size; it can be bhoppable or reset the player on an unclean pass. Ramp strafes make it harder to keep speed, or make the setup for jumps more precise. Other obstacles listed: speed-checks (high jump, long jump) — [Chent-AU CS2 Surf Mapping](https://github.com/Chent-AU/CS2-Surf-Mapping).
- **Skill elements:** landing diagonally onto the next ramp is "the most fluid" and gives the most speed. Tight corner cuts save time. Maps have skips; one example route saves 6–7 s — [Dignitas](https://dignitas.gg/articles/riding-the-waves-an-intermediate-csgo-surfing-guide).
- **Tier definitions:** an old Momentum forum thread discusses where tier 1's lower bound ("non-trivial") sits and how tiers align across modes; there's no geometric definition — search summary of [oldforums.momentum-mod.org](https://oldforums.momentum-mod.org/d/61/3).

### Inferences
- **Mechanisms behind each lever (derived from §1 physics, estimated for tiers):**
  - **Narrow ramp:** less lateral room to correct the height-vs-speed line; the player slides off the bottom (low) or flies over the top (high). Tier 1 should allow several hull widths of error. For example, a 640 u (≈12 m) face is about 20 hull widths along the slope.
  - **Short ramp:** less time to settle after landing. A landing that isn't tangent loses speed through ClipVelocity, and a short ramp gives little run to regain it from the drop.
  - **Steep ramp:** a larger share of the 30 u/s/tick push is needed just to hold on (holding margin = 30·cos θ − g·dt·sin θ). At 65° and 66 tick the margin is about 1.7 u/s/tick, versus about 9.4 at 50°. The player must strafe almost perfectly to stay on.
  - **Shallow ramp (just over 45.6°):** risk of seams reading as ground, and a fast speed bleed when climbing.
  - **Long gap between ramps:** needs enough exit speed plus air-strafing; the ballistic arc follows from gravity = 800 u/s². A gap is free only if exit speed and drop cover it ballistically. Require air-strafe control only at tier 2+.
  - **Sharp turns between ramps:** the speed vector must be re-aimed in the air at 30 u/s per tick, with turning limited by strafe skill. Big turns need either a lot of air time or a curved ramp (which costs some speed; Healey).
  - **Upward ramps and climbs:** cost v² = 2gh. Climbing 512 u (9.75 m) needs at least 905 u/s spare, so too little speed means failure.
  - **Precise landings on top edges / windows:** small target windows.
  - **Transitions from one ramp side to the other:** the wish direction must flip at the apex.
- **Casual tier-1 profile for our game (estimated, no source):**
  - Ramps 50–55°, straight or gently curved.
  - Faces 10–15 m along the slope, runs 30–80 m long.
  - Next ramp below the exit point, so gaps are covered ballistically without strafing.
  - Turns ≤ 30–45° between ramps.
  - Fixed-speed boosters before any climb.
  - Instant teleport to stage start on a fall.

### Gaps
- No public, quantitative per-tier geometry criteria from KSF, SurfHeaven or Momentum.
- No measured dimensions for tier-1 reference maps. Getting them would require opening the map files, which was out of scope.
