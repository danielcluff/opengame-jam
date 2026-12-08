# Beginner design guidance for surf (tier 1 to 3), and how surf has been adapted beyond CS

Scope note: this covers about 20 searches and fetches. Steam Community guides (the "Surfing - A Beginner's Guide" id 165005424 and the "CS:S Advanced Surf Guide" id 144073931) returned HTTP 429, so their content appears only as search snippets. Reddit threads, GameBanana mapper pages and YouTube transcripts did not come up in any search. The sources are mostly community and esports-site guides, which repeat one another. No published GDC talk or postmortem specifically about surf turned up.

## 1. What makes a surf map beginner-friendly, and what new players struggle with

### Takeaway
Community sources agree on the traits of a beginner map: wide ramps, gentle angles, gentle turns, slower speeds, and a staged layout so that a fall costs one short section, not the whole run. They also agree on the typical beginner failures: holding W, keys and mouse that don't match, jerky mouse corrections, and bad landings. Guides even contradict each other on which strafe key to hold, which shows how confusing the input rule is.

### Cited Findings
**Map traits described as beginner-friendly**
- surf_beginner is described as having "wide ramps, gentle angles, and numbered stages that each teach one idea", and is called the usual first map. surf_utopia (tier 1) has "generous ramps". surf_kitsune is "a step up" with "tighter lines and a famous first jump that punishes lazy launches". — [csdb.gg How to Surf in CS2](https://csdb.gg/guides/how-to-surf-cs2/)
- Staged maps split the run at checkpoints, so a death restarts only the current stage, and they are "far friendlier for learning". On linear maps a death means repeating the whole map. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Beginner maps are described as having "broad ramps, gentle turns, and slower speeds", and as using "wide ramps, clear lines, and forgiving mistakes" so players learn without harsh penalties. These are search snippets, not fetched pages. — [xplay.gg best CS2 surf maps 2026](https://xplay.gg/blog/best-cs2-surf-maps-2026-top-maps-for-every-skill-level/), [csgobears](https://csgobears.com/blog/cs2-map-tips/how-to-play-surf-in-cs2/)
- Stage-based maps "allow for breaks and multiple attempts in each stage". surf_utopia is described as a linear tier 1 map with three checkpoints and flowing ramps. These are search snippets. — [PC Gamer How to surf in CS:GO](https://www.pcgamer.com/how-to-surf-csgo-maps-servers/), [tmck blog, favourite surf maps](https://tmck-code.github.io/articles/20240310_my_favourite_surf_maps/20240310_my_favourite_surf_maps.html)
- surf_beginner (by Kiiru, 2016) is a 7-stage map that gets harder each stage and is "arguably the easiest surf map to complete". Its follow-up, surf_rookie by the same author, is a slightly higher level, with 18 stages. These are search snippets. — [whatifgaming via search](https://whatifgaming.com/?p=99986), [totalcsgo](https://totalcsgo.com/guides/best-surf-maps)
- Curved ramps "can help on easy maps because beginners find them easier to land on". — [Momentum Mod docs: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/)
- Size has to be balanced: on small ramps players slide off the bottom, oversized ramps feel slow, and a ramp that is "too steep / wide may be considered awkward to board". — [Momentum Mod docs: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/)
- Seams in ramp collision cause players to get stuck or lose speed (rampbugs). Keep the surf collision simple and separate from the visuals, and give curved segments a flat base. Curved segments are rotated 2–5° per step, because larger steps feel bumpy. — [Momentum Mod docs: Creating Surf Ramps](https://docs.momentum-mod.org/guide/mapping/create_surf_ramps/)
- The standard ramp is a 5/4 rise over run, for example 640 units tall by 512 wide plus a 64-unit base. Curved steps of 2.5° or 5° are preferred. The repo notes it hasn't been maintained for about 5 years. — [momentum-mod/level-design](https://github.com/momentum-mod/level-design)
- Fail handling in Momentum Mod: a "teleport checkpoint" trigger acts as the death trigger and resets the player to the last stage entered, with an option to reset speed on teleport. — [momentum-mod/level-design](https://github.com/momentum-mod/level-design)
- On servers, `!r` / `!restart` resets the run, and on staged maps only the failed stage restarts. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)

**What new players struggle with**
- Holding W on a ramp: "forward input fights the slide physics and bleeds speed until you fall." — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/). Dignitas puts it as "Don't press W. The only movement you will make is with A and D." — [Dignitas CS2 surfing guide](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners)
- Keys and mouse that don't match: strafing one way while turning the other bleeds speed, and so do jerky flicks. Small, continuous adjustments are recommended. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Overcorrecting: beginners jerk the mouse when they feel themselves sliding off, which makes them slide off faster. This is a search snippet. — [PC Gamer](https://www.pcgamer.com/how-to-surf-csgo-maps-servers/)
- Most deaths come from bad landings, not slow launches. Players are told to aim for the top half of the next ramp. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Chasing speed too early. The advice is to ride ramps high before pushing for speed. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Curved ramps change the key rule: players press toward the direction the ramp bends, then return to the normal rule when the curve ends. — [Dignitas](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners). On the inside of a curve, players may have to switch keys. — [Momentum Mod docs: Surf](https://docs.momentum-mod.org/guide/gamemodes/surf/)
- Exit point: leaving from the top of a ramp gives height but less speed. — [Dignitas](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners)
- Expect "a few hours of falling off ramps and missing gaps" before the timing clicks. — [Dignitas](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners)
- Guides contradict each other on which strafe key to hold. One says "ramp on your left, hold A"; another says "if the ramp is on your left, you hold the D key". csdb says "on a ramp's left face hold D", which depends on what "face" means. — search snippets via [PC Gamer](https://www.pcgamer.com/how-to-surf-csgo-maps-servers/) / [bo3.gg](https://bo3.gg/articles/how-to-surf-in-cs2-a-step-by-step-guide); [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/). The physics rule is to hold the strafe key toward the ramp's peak. — [Momentum Mod docs: Surf](https://docs.momentum-mod.org/guide/gamemodes/surf/)
- High ping makes ramps "feel like ice". — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)

**Physics tuning as a difficulty knob**
- sv_airaccelerate 150 is the classic skill-surf standard. 400–800 is forgiving for a first session, so start high and lower it. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Surf took off after its creator changed airaccelerate from 10 to 100, "which made movement easier". — [Wikipedia: Counter-Strike surfing](https://en.wikipedia.org/wiki/Counter-Strike_surfing)
- In Source, a player can stand on slopes under 45.573°; anything steeper is surfable. — [Momentum Mod docs: Surf](https://docs.momentum-mod.org/guide/gamemodes/surf/). This game's MCP notes say surf ramps need more than about 46°.

### Inferences
- The most common beginner failure is input (W, the wrong key, mouse flicks), not the level. In a casual third-person game, tier 1 should not depend on the A/D-toward-the-peak rule at all. One option is to make holding the stick toward the slope, or holding nothing, keep the player on the ramp. Another is to make W harmless on a ramp. This is the biggest lever we have that CS mappers don't.
- "Wide ramps, gentle angles, gentle turns, slower speeds, staged" is consistent across sources and makes a sound core for tier 1. Curved ramps are easier to land on but change the key rule for keyboard surfers. If our input model removes that rule, curves suit tier 1; otherwise keep tier 1 ramps straight.
- Since most deaths come from landings, the landing (catch) ramp is where tier 1 should be most generous: wide, long, and placed where a lazy launch lands without air-strafing.
- Clean collision with no seams matters more than size: a rampbug punishes a beginner who did nothing wrong. Our ramps come from `curve.ts`, which can generate clean ones; check segment joins.

### Gaps
- No mapper-written checklist or numeric rules (ramp width in metres, maximum gap) for tier 1 turned up. The GameBanana and Steam guides were unreachable or never surfaced.
- No direct sources on "no blind drops" or "the next ramp is visible from the current one". This is likely true but uncited.
- No source on readable lighting, colour or edge signposting in surf maps.

## 2. How beginner maps teach skills in sequence

### Takeaway
The best-documented sequence is surf_beginner (7 stages, one idea per stage, rising difficulty) followed by surf_rookie (18 stages, slightly harder). Guides teach straight ramps before curves, and riding high and safely before chasing speed. Momentum Mod has no surf tutorial map that I could confirm.

### Cited Findings
- surf_beginner has 7 numbered stages, "each teach one idea", with difficulty rising by stage. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/), [totalcsgo (snippet)](https://totalcsgo.com/guides/best-surf-maps)
- surf_rookie is the next step, with 18 stages, slightly harder (snippet). — [whatifgaming](https://whatifgaming.com/?p=99986)
- The suggested progression is surf_beginner / surf_utopia (tier 1), then surf_kitsune (a tighter first jump), then surf_mesa ("short, clean, staged", for drilling transfers once riding is automatic). Ignore tier 4+ for the first few weeks. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Riding ramps high comes before chasing speed. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- Dignitas teaches straight ramps first, then curved ramps as an exception to the rule. — [Dignitas](https://dignitas.gg/articles/cs2-ultimate-surfing-guide-for-beginners)
- A Roblox surf experience's in-game text teaches: hold D or A to turn in the air, avoid W in the air, and "at the end of the surf, flick towards the spine to launch yourself across the gap and air strafe to the next surf" (snippet). — [Roblox "surf"](https://www.roblox.com/games/5315066937/surf)
- Momentum Mod's docs cover mapping and zoning, not a player tutorial. I could not confirm a built-in tutorial map. — [Momentum Mod docs](https://docs.momentum-mod.org/), [Moddb tutorials](https://www.moddb.com/mods/momentum2/tutorials)
- Titanfall's lesson for an untrusted movement mechanic: "Training people to trust the wall is hard because it looks like you're going to fall". It was fixed with training sections and early mandatory wall-running in the TF2 campaign. — [Game Developer: Titanfall controls interview](https://www.gamedeveloper.com/design/designer-interview-getting-i-titanfall-i-s-controls-just-right)

### Inferences
- A tier-1 teaching order supported by these sources:
  1. One straight ramp onto flat ground (trust the slope).
  2. A ramp, then a short gap, then a wide catch ramp in line with it (a transfer with no turn).
  3. Two or three transfers in a row.
  4. A gentle turn.
  5. Curves.
  6. A transfer that needs a little air steering (tier 2).
  Put each in its own short stage.
- The "trust" problem from Titanfall applies directly. A steep surf face looks like a wall you will fall off. A forced first ramp where falling is impossible or harmless, for example with a floor right below, builds that trust.

### Gaps
- No stage-by-stage breakdown of surf_beginner or surf_rookie (which stage teaches what) turned up. GameBanana and Workshop pages didn't surface.
- No YouTube transcript evidence.

## 3. Lessons from other games with surf or surf-like movement

### Takeaway
Few games ship surf as a designed, onboarded feature. Most adaptations (TF2, Roblox, Fortnite Creative, GMod) are community maps that copy CS conventions. SurfsUp (2025) and Hoverflow are standalone surf games. The best design evidence on making high-skill movement accessible comes from Titanfall: signal state through the camera, enforce early practice, forgive near-misses, reward speed, and give clear animation and sound feedback.

### Cited Findings
- Surf began by accident: Mariowned slid off a roof in his map Killbox, then built surf_the-gap in 2004. It spread to "several multiplayer games, including Team Fortress 2". Critics praise its "casual, relaxing nature" and call it a "fun palate-cleanser" that is "hard to learn at first" (Eurogamer). — [Wikipedia](https://en.wikipedia.org/wiki/Counter-Strike_surfing)
- SurfsUp (Nerdiful, July 2025, free to play) recreates CS surfing "designed for both veterans and newcomers". It has a 30-map random rotation and leaderboards, Steam reviews are Very Positive, and players complain about performance. — [Steam](https://store.steampowered.com/app/3454830), [Wikipedia](https://en.wikipedia.org/wiki/Counter-Strike_surfing), [gamebrain](https://gamebrain.co/game/surfsup)
- Hoverflow is a 3D platformer inspired by surf. It adds double jumps and bunny hops, focuses on "timing these movements to maintain your flow", and adds atmosphere, music and secrets around the surfing. — [80.lv](https://80.lv/articles/check-out-this-thrilling-3d-platformer-inspired-by-counter-strike-surf)
- Roblox: surf games copy CS controls. Auto-strafe exists only as third-party scripts, not as built-in easy modes. One guide advises starting on easy maps (snippets). — [roblox-surf-script](https://roblox-surf-script.pages.dev), [allroblox](https://allroblox.com/en/game/surf)
- Fortnite Creative: the closest find was "Neon-Surf Parkour Course" (0983-2790-7319), described as a parkour twist "not quite as elegant as a CS:GO surf map" (snippet). — [PC Gamer Fortnite Creative codes](https://www.pcgamer.com/uk/fortnite-creative-codes/)
- Titanfall:
  - The camera tilts away from the wall during a wall-run, and tilts as the player jumps toward one so they can anticipate it.
  - Wall-runs that start near the top of a wall carry the player over instead of dropping them.
  - The player just jumps into a wall and the run starts; the system scans for runnable surfaces and ignores things like step sides.
  - Wall-running, wall jumps and slides add speed (up to about 30 mph, more than double sprint), which answers "Why would you wall-run when you can just run around?"
  - The gun cants during a slide, and landing springs the view in proportion to the fall height.
  - "Any time we move the view without your input that can cause motion sickness."
  — [Game Developer](https://www.gamedeveloper.com/design/designer-interview-getting-i-titanfall-i-s-controls-just-right)
- Titanfall 2's beta slowed movement, and after feedback Respawn promised faster air and wall-run speed and easier chaining. — [Trusted Reviews](https://www.trustedreviews.com/news/titanfall-2-to-receive-gameplay-changes-after-underwhelming-tech-test-2937406)
- Apex scaled back free-form wall-running because unlimited wall climbs caused chaos on an open map. — [SI Videogames](https://videogames.si.com/features/apex-legends-making)

### Inferences
- Titanfall-style forgiveness translates to surf as follows:
  - Snap or attach onto a surf face when the player lands within a few degrees of a surfable angle.
  - Carry the player over a ramp's top edge instead of off it.
  - Use camera roll toward the ramp as a "you're surfing" signal, kept small to avoid motion sickness.
  - Play a distinct surfing sound loop.
  - Make surfing visibly faster than running, so it is worth doing.
- Third person helps: the player sees their body relative to the ramp edge, which first-person CS surfers can't.

### Gaps
- No usable sources on TF2 surf specifics, Splitgate, Garry's Mod surf, or Quake defrag ramp maps; searches returned nothing relevant.
- No game with an official surf "assist" or "no-fail" mode turned up.

## 4. How difficulty is perceived: punishment, precision, speed management, reaction time, number of inputs

### Takeaway
Tiers are informal community ratings, roughly 1 to 6+, and servers disagree on them. The community descriptions are: tier 1 "anyone should be able to surf", tier 2 "easy to a bit of a struggle", tier 3 "most casual surfers can beat it". Difficulty rises with precision (tighter lines, harder first jumps), the penalty for a fall (linear vs staged), speed (max velocity), and how much air-strafing or turning is needed.

### Cited Findings
- From the CS:S Advanced Surf Guide (search snippet; the page returned 429): tiers run 1 (easiest) to 6 (hardest). Tier 1 is "something anyone should be able to surf". Tier 2 "can differ between easy and a bit struggling for some". Tier 3 is "the level most casual surfers are able to beat". — [Steam guide 144073931](https://steamcommunity.com/sharedfiles/filedetails/?id=144073931)
- A CS2 guide: tier 1 for beginners, tier 2 low difficulty, tier 3 for experienced players. It advises tier 1 for a first try "regardless of how much time you've spent in Counter-Strike" (snippet). — [farmskins](https://farmskins.com/news/articles/how-to-surf-in-cs2-a-step-by-step-guide)
- Map listings give a tier, a type (linear with N checkpoints, or staged) and a max velocity, for example "Tier 3, Linear (6 checkpoints), Max Velocity 3500". One map is "a Tier 1 staged map with shortcuts of increasing difficulty making it a tier 3 map" (snippets). — [Steam Workshop tier 1-6 collection](https://steamcommunity.com/sharedfiles/filedetails/?id=2156453614)
- Servers rate the same maps differently (the KSF tier list is one example). — [ksfclan tiers gist](https://gist.github.com/PMArkive/46722a9fc97f4c5f5a84c7e9ac90d056)
- Momentum forum users debate where tier 1's cutoff sits and note that tiers aren't comparable across game modes. — [Momentum old forums](https://oldforums.momentum-mod.org/d/61/3)
- Server titles often advertise "T1–T3" as beginner territory. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- A staged map's death restarts one stage; a linear map's restarts the whole map. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)
- surf_kitsune's "famous first jump punishes lazy launches", which is precision at the transfer. — [csdb.gg](https://csdb.gg/guides/how-to-surf-cs2/)

### Inferences
Proposed tier ladder for this game, synthesised from the factors above; these numbers are not from sources and should be tuned with `play_run_script`.

**Tier 1 (strict rules)**
- Straight or gently curved ramps, wide and long.
- Every transfer lands on the next ramp with zero steering if the player releases at a natural exit; the catch ramp is in line, wider than the launch ramp, and slightly lower.
- The next ramp is visible before launch.
- A fall lands in a soft respawn back to the stage start, within about 5–10 s of play lost, or onto a floor that walks back.
- No precise air-strafing and no speed requirement: a slow pass still completes.
- Holding W or no key does not throw the player off.

**Tier 2**
- Gentle turns between ramps that need a little air steering.
- Narrower catch ramps.
- Some transfers need minimum speed, given by a boost or accel pad (the game already has accel zones).
- Curved ramps.
- Stages are longer, with checkpoints still frequent.

**Tier 3**
- Real air-strafe turns (90° or more).
- Speed management across several ramps, where a bad line leaves the player short.
- Height trade-offs.
- Fewer checkpoints (linear segments).
- Some blind or fast transfers that need memorisation.
- Still optional or a shortcut route, mirroring the "tier 1 staged with harder shortcuts" pattern.

Using shortcuts to express tiers within one layout fits a casual shooter well: the mandatory path stays tier 1, and skilled players take tier 2–3 lines.

### Gaps
- No quantitative tier definitions (ramp widths, gap lengths, required velocity) exist in any source found. Tiers are subjective community votes.

## 5. Published talks, articles and postmortems on surf-like traversal

### Takeaway
I found no GDC talk or postmortem specifically on surf. The closest material is Respawn's Titanfall controls interview (covered in section 3), a GDC 2018 talk on Titanfall 2 "action blocks" level prototyping, and general academic FPS level-design papers.

### Cited Findings
- GDC 2018: Titanfall 2 levels were designed with "action blocks", a rapid-prototyping method for movement-heavy spaces. — [80.lv](https://80.lv/articles/gdc18-designing-titanfall-levels-with-action-blocks)
- Respawn's controls interview, summarised in section 3. — [Game Developer](https://www.gamedeveloper.com/design/designer-interview-getting-i-titanfall-i-s-controls-just-right)
- Academic FPS level-design work uses Counter-Strike as the example but does not cover surf. — [Güttler & Johansson, Spatial principles of level-design in multi-player FPS](https://dl.acm.org/doi/10.1145/963900.963915)

### Inferences
- The "action blocks" approach (building reusable, pre-tested movement chunks) maps well onto tiered surf: build and test a set of tier-1 transfer chunks (ramp, gap, catch) with scripted runs, then compose levels from them.

### Gaps
- No Game Developer article, GDC talk or postmortem specifically about surf or surf-like traversal in casual games turned up. 3kliksphilip's video with Mariowned on surf history is referenced by the Momentum docs, but I couldn't access its content.
