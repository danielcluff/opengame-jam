# Surf map tier system (KSF, SurfHeaven, SurfTimer) and Tier 1 to 3 examples

Method note: the qualitative web material on tiers is thin and mostly from aggregator guides (csdb.gg, counterstrikewiki.com, Dignitas). I found no written per-tier rubric from KSF, SurfHeaven or the SurfTimer plugin. The strongest evidence is primary data: SurfHeaven's public API (`https://api.surfheaven.eu/api/maps`, 970 maps, fields `tier`, `type` (0 = linear, 1 = staged; checked against surf_utopia_njv = 0 and surf_beginner = 1), `checkpoints`, `bonus`, `times_played`, `completions`, `playtime`) and the KSF map list page (`https://ksf.surf/maps`, 960 maps, embedded JSON with `tier`, `isLinear`, `cp_count`, `b_count`, `completions`, `wrTime`). I read both on 2026-12-08 and computed the statistics below myself. Reddit (old.reddit.com) could not be fetched, so there are no r/surf quotes.

## What are the definitions of tiers 1 to 3, and what changes from T1 to T2 to T3?

### Takeaway
No server publishes a written rubric. The tier is a single number, set by staff or community. KSF and SurfTimer run tiers 1 to 8, SurfHeaven 1 to 7 and Momentum Mod 1 to 10. The common shorthand is: T1 has wide ramps, forgiving angles and basic movement; T2 has slightly narrower ramps and some air strafing; T3 has technical sections that need precise strafing. In the data, each tier step roughly halves how often a map gets finished.

### Cited Findings
- Common shorthand: T1 "Beginner: wide ramps, forgiving angles, basic movement"; T2 "Easy: slightly narrower ramps, basic air strafing required"; T3 "Medium: technical sections, precise strafing needed"; T4 has narrow ramps and complex routes; T5 is extremely precise; T6+ needs near-pixel-perfect movement. — [Counter-Strike Wiki: Surfing](https://counterstrikewiki.com/Surfing)
- The tier "is set by the mapper/community based on ramp steepness, gaps and required precision"; the scale runs 1 (beginner) to 6+ (expert). — [csdb.gg surf maps](https://csdb.gg/surf-maps/)
- Dignitas: everyone should be able to finish a T1 map with a little practice, and T2/T3 are already "quite difficult" for newcomers. Seen only in a search summary; I did not read the full article. — [Dignitas intermediate surf guide](https://dignitas.gg/articles/riding-the-waves-an-intermediate-csgo-surfing-guide)
- SurfTimer (the SourceMod plugin used by KSF-style servers) defines tiers 1 to 8. Map completion points double each tier up to T5 (T1 25, T2 50, T3 100, T4 200, T5 400, T6 600, T7 800, T8 1000), so the plugin treats each tier as about twice as hard as the one below. — [surftimer/SurfTimer README](https://github.com/surftimer/SurfTimer)
- KSF's live list has tiers 1 to 8 (for example surf_sync_njv is T8). — [ksf.surf](https://ksf.surf/)
- KSF tier distribution (960 maps): T1 80, T2 177, T3 265, T4 223, T5 112, T6 59, T7 33, T8 11. T3 is the largest bucket. — [ksf.surf/maps](https://ksf.surf/maps) (my count from the embedded JSON)
- SurfHeaven distribution (970 maps): T1 109, T2 202, T3 260, T4 201, T5 120, T6 57, T7 21; no T8. — [SurfHeaven API](https://api.surfheaven.eu/api/maps) (my count)
- Completions per play on SurfHeaven (sum of `completions` divided by sum of `times_played`): T1 3.66, T2 1.66, T3 0.75, T4 0.40, T5 0.20, T6 0.13, T7 0.03. Per-map medians (maps with >200 plays): T1 2.58, T2 1.49, T3 0.68. — [SurfHeaven API](https://api.surfheaven.eu/api/maps) (my computation)
- Median completions per map on KSF: T1 10,232; T2 4,789; T3 1,521; T4 845; T5 421. — [ksf.surf/maps](https://ksf.surf/maps) (my computation)
- Momentum Mod (standalone surf/bhop game) uses "a 10 Tier System for all gamemodes" that "won't map 1:1 to tiers from other games". — [Momentum Mod: Map Submission](https://docs.momentum-mod.org/guide/map_submission/map_submission/)

### Inferences
- An observable working definition from the data: on a T1 map an average session (one map rotation on a public server, ~20 min) produces several finishes per visit. On T2 it is about 1.5. On T3 fewer than one in sessions. This "completion rate" is a usable proxy for a game's own tier tests.
- The verbal shorthand from T1 to T3 focuses on two axes: ramp width and forgiveness, and how much air strafing or precision the gaps between ramps need. "Basic air strafing required" first appears at T2. This implies that at T1 transfers between ramps mostly work by just falling or holding into the next ramp, with little air steering. That is my inference from the wiki table, not a stated rule.

### Gaps
- No primary, written per-tier rubric from KSF, SurfHeaven or SurfTimer was found. The wiki and csdb definitions are unattributed community shorthand.
- No r/surf threads could be read (fetch blocked), so community descriptions in players' own words are missing.

## How are tiers assigned (who decides, voting, re-tiering), and do servers agree?

### Takeaway
Tiers are set per server by staff/admins, starting from a mapper's suggestion. There is no cross-server authority. KSF and SurfHeaven agree on about 84% of shared maps and differ by at most 1 tier (2 in two cases). Many famous "beginner" maps sit on the T1/T2 border.

### Cited Findings
- csdb: the tier is set by "the mapper/community". — [csdb.gg surf maps](https://csdb.gg/surf-maps/)
- SurfTimer forks ship an optional premade `ck_maptier.sql` ("Import the ck_maptier.sql file if you want to use my pre-made tiers"). Server operators load or set tiers in their own database, so tiers are a per-server setting. — [olokos/Surftimer](https://www.github.com/olokos/Surftimer) (via search snippet)
- Momentum Mod's formal process: the submitter suggests a tier ("choose an approximate tier based on your personal experience"), which "will be later refined by the gamemode's council". Moderators pick the final tier and ranked status, taking "player's reviews and opinions of the gamemode's council" into account, after at least a week of public testing. — [Momentum Mod: Map Submission](https://docs.momentum-mod.org/guide/map_submission/map_submission/)
- KSF vs SurfHeaven on 672 maps both list: 566 have the same tier, 104 differ by 1 and 2 differ by 2. Of KSF T1 maps also on SH, 45 of 50 match; T2 101 of 116; T3 164 of 193. — [ksf.surf/maps](https://ksf.surf/maps), [SurfHeaven API](https://api.surfheaven.eu/api/maps) (my comparison)
- Popular maps tiered differently (KSF vs SH): surf_rookie T2 vs T1; surf_forbidden_ways_ksf T2 vs T1; surf_reprise T2 vs T1; surf_calzone T2 vs T1; surf_ace T1 vs T2; surf_me T1 vs T2; surf_lessons T1 vs T2; surf_fruits T3 vs T2; surf_heaven_njv T2 vs T3; surf_acp_fix T3 vs T2. — same sources

### Inferences
- "Tier 1" is not a sharply defined class in the surf community. It is a staff judgment with about ±1 tier of noise between big servers. The disputed maps are mostly long (surf_rookie: 18 stages, 150 s WR) or have a stand-out harder section. That suggests length, and one hard section, can push a map up a tier even when its typical ramps are easy.

### Gaps
- I found no public description of KSF's or SurfHeaven's internal re-tier process (Discord-based; not reachable). I found no evidence of player voting on tiers on either.

## Linear vs staged; how do stage/checkpoint count and fail behaviour relate to tier?

### Takeaway
Both formats exist at every tier. T1 is split about evenly (KSF 43 linear / 37 staged; SH 57 / 52). Staged maps become the majority from T3 up. Typical structure barely changes across tiers: linear maps have about 3 to 4 checkpoints, staged maps about 5 to 6 stages. Staged maps are recommended for learning because a fall restarts only the current stage.

### Cited Findings
- Linear maps are point A to point B with difficulty rising through the map. Staged maps have "multiple stages or checkpoints, each an individual challenge", progress is saved between stages, and sections can be practised on their own. — [Counter-Strike Wiki: Surfing](https://counterstrikewiki.com/Surfing)
- Staged maps: "Dying restarts the current stage", "far friendlier for learning". `!r` / `!restart` resets the run on timer servers. — [csdb.gg How to Surf in CS2](https://csdb.gg/guides/how-to-surf-cs2/)
- KSF linear/staged by tier: T1 43/37, T2 106/71, T3 106/159, T4 88/135, T5 42/70, T6 17/42. Median `cp_count`: linear 3 (T1), 4 (T2 to T5); staged 6 (T1), 5 (T2 to T5). — [ksf.surf/maps](https://ksf.surf/maps) (my computation)
- SurfHeaven linear/staged: T1 57/52, T2 107/95, T3 98/162; median checkpoints linear 3 at T1 to T4, median stages 5 (T1, T2) and 4 (T3+). — [SurfHeaven API](https://api.surfheaven.eu/api/maps) (my computation). Note: SH's count is consistently one less than KSF's for the same map (surf_beginner: SH 6, KSF 7), so one of them counts the start or end zone.
- SurfTimer tracks checkpoint and stage records in tables (`ck_wrcps`, `ck_bonus`). — [surftimer/SurfTimer](https://github.com/surftimer/SurfTimer)

### Inferences
- Fall behaviour in practice (general surf knowledge, not from a source I read in full): on staged maps falling into the floor or trigger teleports you to the current stage start. On linear maps it teleports you to the map start or, on some maps, the last checkpoint area. The checkpoints on linear maps are mostly timing splits, not respawn points. Treat this as unverified.
- For a casual T1 in our game, the staged format (short stages, respawn at stage start) is the clearly beginner-friendly choice the community points to. Stage count itself (5 to 7) does not track tier.

### Gaps
- No source explicitly documents per-map fail behaviour (teleport target) on linear maps; the csdb guide says it does not cover it.

## Example maps for T1, T2 and T3 (verified tiers)

### Takeaway
The verified tiers mostly match the community's beginner list, with exceptions. surf_kitsune is T1 on both servers (its sequel surf_kitsune2 is T3). surf_rookie is T2 on KSF. surf_forbidden_ways_ksf is T2 on KSF but T1 on SH. surf_atrium is T2 (SH only). surf_easy1, surf_ski_2 and surf_10x are on neither list.

### Cited Findings
Tiers below: KSF from [ksf.surf/maps](https://ksf.surf/maps) (type, KSF cp/stage count, world-record time), SH from [SurfHeaven API](https://api.surfheaven.eu/api/maps).

Tier 1 (both servers agree unless noted):
- surf_beginner: KSF T1, staged 7, WR 45 s; SH T1. The classic first map; csdb describes it as "Wide ramps, gentle angles, numbered stages that each teach one idea" ([csdb guide](https://csdb.gg/guides/how-to-surf-cs2/)) and as seven staged runs teaching basics and air strafing ([csdb maps](https://csdb.gg/surf-maps/)).
- surf_utopia_njv: KSF T1, linear 4, WR 53 s; SH T1. csdb: "Linear layout with three checkpoints, flowing ramps" ([csdb maps](https://csdb.gg/surf-maps/)).
- surf_kitsune: KSF T1, staged 9, WR 92 s; SH (surf_kitsune_fix) T1. csdb calls it "a step up" with "tighter lines and a famous first jump" ([csdb guide](https://csdb.gg/guides/how-to-surf-cs2/)). One search summary called it hard / quickly harder; the tier data does not support that for the original.
- surf_mesa: surf_mesa_fixed KSF T1, linear 4, WR 49 s (most-completed KSF T1: 33,053); SH surf_mesa_fix T1 linear. csdb calls it "Short, clean, and staged", but both servers list it as linear, so csdb is wrong on the format.
- surf_aircontrol_ksf: KSF T1, linear 6, WR 35 s; SH T1. csdb calls it the easiest linear map to finish (seen only in a search snippet).
- surf_mom_fix: KSF T1, staged 6; SH T1.
- Other well-played T1s (KSF): surf_summit (L), surf_boreas (L), surf_leet_xl_beta7z (L, WR 18 s), surf_tendies (L), surf_andromeda (L), surf_pantheon (L), surf_ace (S; SH T2), surf_demise (L), surf_me (S; SH T2), surf_rebel_resistance_final3 (L), surf_derpis_ksf (S), surf_whiteout (S), surf_lovetunnel (L), surf_garden (S), surf_borderlands (S), surf_lux (L), surf_deathstar (S), surf_fornax (L), surf_calycate2 / surf_calycate_ksf (L), surf_year3000 (S), surf_akai_final (L), surf_school_fix (S), surf_lessons (S; SH T2), surf_beyond (S).
- SH-only T1 tutorials: surf_how2surf (staged, 20 stages), surf_water-run_banjo_skill (staged).

Tier 2:
- surf_rookie: KSF T2, staged 18, WR 150 s; SH T1 (disputed).
- surf_forbidden_ways_ksf: KSF T2, linear 7, WR 48 s; SH T1 (disputed).
- surf_atrium: SH T2, staged 5, 1 bonus; not on KSF.
- surf_beginner2: KSF T2 (staged 7); SH T2. surf_not_so_beginner is SH T2.
- Popular KSF T2s: surf_anzchamps (S), surf_reprise (L; SH T1), surf_crzyfrog_reloaded (S; SH T1), surf_orthodox (S, 16 stages), surf_fortum_fix (S), surf_delusional (S), surf_kloakk (L), surf_cyberwave_ksf (S), surf_rez (S), surf_calzone (S; SH T1), surf_summer_ksf (S), surf_simpsons_source (S), surf_syria (S), surf_sandtrap2 (L), surf_illusion (S), surf_ravine (L), surf_ethereal (S); also surf_classics / surf_classics2, surf_mesa_mine, surf_spacejam, surf_grassland, surf_tensile_njv, surf_heaven_njv (SH T3).

Tier 3:
- Popular KSF T3s: surf_fruits (S; SH T2), surf_vegetables (S; SH T2), surf_olympics (S), surf_acp_fix (S; SH T2), surf_oasis (S; SH T2), surf_kitsune2 (S, 12 stages, WR 214 s), surf_healthy, surf_jenocide (SH T2), surf_ember, surf_liberation2, surf_meme, surf_omnibus, surf_voteforthisone, surf_2012_beta12, surf_1day, surf_compulsive_njv, surf_amplitude_apex, surf_bob, surf_dusk, surf_mesa_aether (L, 7 cp; SH T3), surf_christmas (S), surf_cartoon, surf_wasteland/2, surf_eunoia (L), surf_strafe (L).
- SH-only frequent T3s: surf_not_so_whynot (L), surf_eos (L), surf_quickie (L; KSF surf_quickie_fix is T4), surf_fast (S).

For reference, higher tiers: surf_lt_omnific KSF T6 / SH T6 (staged 18); surf_nyze SH T5; surf_beginner_hell KSF/SH T4.

### Inferences
- Map names are not reliable tier labels: "beginner" variants span T1 (surf_beginner), T2 (surf_beginner2, surf_not_so_beginner) and T4 (surf_beginner_hell).
- A map's tier sticks to a family: sequels are usually 1 to 2 tiers higher (kitsune T1 → kitsune2 T3; mesa T1 → mesa_aether T3).

### Gaps
- surf_easy1, surf_ski_2 and surf_10x are on neither KSF nor SurfHeaven (my name search). Their tiers could not be verified; they are likely combat/"skill-surf" or older maps outside timer servers.
- I found no player-written difficulty descriptions for specific T2/T3 maps (Reddit not reachable).

## What skills does each tier assume, what is the typical fail, and how long do runs take?

### Takeaway
T1 assumes ramp riding without pressing W, holding strafe into the ramp and smooth mouse motion, plus landing on the next ramp. T2 adds air strafing between ramps on narrower ramps. T3 adds precise strafing in "technical sections". The typical fail is a bad landing (missing or hitting the bottom of the next ramp), not falling off mid-ramp. A T1 world record is about 30 to 55 s (median 43 s on KSF), with T2 median 53 s and T3 62 s. Ordinary players take several times longer.

### Cited Findings
- Core T1 skills/advice: never press W while on a ramp (the most common beginner mistake); move the mouse smoothly, since jerky movement throws you off ramps; strafe into the ramp surface (A for left-side ramps, D for right-side). — [Counter-Strike Wiki: Surfing](https://counterstrikewiki.com/Surfing)
- "Smooth, sweeping motions with the mouse are necessary to avoid slipping off the ramps and losing momentum." — [Wikipedia: Counter-Strike surfing](https://en.wikipedia.org/wiki/Counter-Strike_surfing)
- T2 = "basic air strafing required"; T3 = "precise strafing needed". — [Counter-Strike Wiki: Surfing](https://counterstrikewiki.com/Surfing)
- Learning order from csdb: ride ramps high without chasing speed; then slide down the face later on each ramp; then "aim for the top half of the next ramp", since most deaths come from bad landings; chase the timer only once you reliably finish a T1. — [csdb.gg How to Surf in CS2](https://csdb.gg/guides/how-to-surf-cs2/)
- Servers expect `sv_airaccelerate 150` (community standard); otherwise movement feels wrong. — [csdb.gg surf maps](https://csdb.gg/surf-maps/)
- Median world-record times on KSF: T1 43 s, T2 53 s, T3 62 s, T4 71 s, T5 77 s, T6 79 s, T7 92 s. Long T1 outliers: surf_kitsune 92 s, surf_me 105 s, surf_beyond 118 s; surf_rookie (T2) 150 s. — [ksf.surf/maps](https://ksf.surf/maps) (my computation)
- SurfHeaven median playtime per map play (a whole map session, not a run time): T1 ~20 min, T2 ~24 min, T3 ~27 min, T4 ~38 min. — [SurfHeaven API](https://api.surfheaven.eu/api/maps) (my computation)

### Inferences
- WR times barely rise with tier (43 → 62 s from T1 to T3). Tier measures how precise you need to be, not how long the map is. Completion rate (falling sharply per tier) is the better difficulty measure.
- An observable T1 spec for our game, from the above: ramps wide and forgiving; transfers between ramps that land in the next ramp's upper half without deliberate air strafing; no W needed; a fail sends you back only to a nearby stage start. T2 is the first tier where you must steer in the air between ramps on narrower ramps.

### Gaps
- No source gives casual-player (non-WR) completion times per tier; the SH session time is only a rough upper bound.
- No sourced per-tier statement on boosters or bhop sections (bhop-only bonuses exist, and Momentum ranks them separately, but nothing links them to T1 to T3).

## Community advice for new players: where to start and progression order

### Takeaway
Every guide says start on T1 (surf_beginner, then surf_utopia_njv, surf_kitsune, surf_mesa), prefer staged maps and T1 to T3 servers, and move up one tier at a time once runs are consistent. Skip T4+ for the first weeks.

### Cited Findings
- Progression: surf_beginner → surf_utopia → surf_kitsune ("a step up") → surf_mesa (for drilling transfers). Servers show their tier range in the name ("T1–T3" means beginner-friendly). Ignore tier 4+ for the first few weeks. — [csdb.gg How to Surf in CS2](https://csdb.gg/guides/how-to-surf-cs2/)
- Start on surf_beginner and surf_utopia_njv, repeat full runs until automatic, move up one tier at a time, and join populated servers to follow better players. — [csdb.gg surf maps](https://csdb.gg/surf-maps/)
- Start with T1 (surf_beginner, surf_rookie, surf_kitsune) and be patient. — [Counter-Strike Wiki: Surfing](https://counterstrikewiki.com/Surfing). Note that the wiki calls surf_rookie T1, but KSF tiers it T2 (SH T1).
- KSF's EU server runs "Tiers 1-6" (seen only in a search snippet). — [KSF community Steam group](https://steamcommunity.com/groups/ksfcommunity)

### Inferences
- The de facto onboarding path is 3 to 4 maps, all T1, each finishable in under a minute by experts. A casual-friendly game "tier 1" should aim for that scale and for frequent finishes, which SurfHeaven's data shows as more than two finishes per session.

### Gaps
- No guide gives a T2 → T3 progression list. The T2/T3 examples above come from completion data, not from advice.
