# Player vocal sound plan · Chloe

Short, non-dialogue vocalizations the player makes while moving through the world. Batches are ten clips at a time (usually four cues × four takes, or ten lines), with one shared loudness target and auditions in [voice.html](voice.html). Dialogue lines stay in their own batches from `dialogue.csv`.

## Current starting set: exertion

| Cue | What it is | Prompt |
| --- | --- | --- |
| **Jump** | Approved takes A and C saved (breathy h-forward push-off without the p) | `HHUH!!` |
| **Hit** | Selected **02C, 03D, 04B, 04D** and wired in game (non-lethal player hits, cycling); all four loudness-matched to the same active RMS | `AAH!` / `AHH!` |
| **Dying** | Approved takes A and D — in game, alternating when the player dies | `AAAAAAAAAGH!!!` |
| **Fall** | Approved take C saved — full natural-decay “uhngh”, no cut | `Uhngh!` |

**In game:** Chloe’s approved dying screams A and D alternate when the player dies. The selected hit grunts (02C, 03D, 04B, 04D) cycle on non-lethal player hits.

**Dying scream FX audition:** four post-processed versions in [voice.html](voice.html) (default **Dying scream FX** tab). First half is the natural scream; halfway through it stretches, distorts, breaks into fragments and dissolves into a digital code-stream fizz. Built from saved dying screams A and D, matched to −23 LUFS:
- **A · Tape drag** (from die-A, 1.88 s) — slowing tape-drag plunge, saturation, bit-crush, stutter fragments, code fizz.
- **B · Code-stream tear** (from die-D, 1.76 s) — pitch-slowed body, granular tearing, ring modulation, gated stutters, rising code stream.
- **C · Slow dissolve** (from die-A, 1.98 s) — echo/comb drag with closing filter, reversed ghost grains, soft data drift.
- **D · Packet shatter** (from die-D, 1.66 s) — staccato reversed shard grains, hard bit-crush, stutter gating, data-stream finish.

## Surf enjoyment vocalizations · Chloe (in game)

[chloe-surf-01](../../art/audio/voice/chloe-surf-01/manifest.json) was the first pass: four cues, four takes each — **Surf whoop** (`[excited, thrilled] Woo hoo!`), **Surf laugh** (`[laughing, delighted] Ha ha ha!`), **Surf giggle** (`[giggling, amused] Hehehe!`) and **Surf whee** (`[playful, exhilarated] Wheee!`), ElevenLabs `eleven_v4`, 224 credits, matched to −21.7 LUFS. Feedback: **Surf giggle A** is usable and kept; whoop and whee were dropped as cringe; the laugh and other giggles were too long (the laugh sounded like two separate laughs).

[chloe-surf-02](../../art/audio/voice/chloe-surf-02/manifest.json) is the shorter follow-up: **Short laugh** (`[short delighted laugh] Ha ha!`) and **Short giggle** (`[quick giddy giggle] Hehe!`), four takes each, 112 credits. The model rendered every take as two laughs in a row, so each take was cut at the midpoint of the first inter-laugh pause: only the first laugh burst is kept (with a 45 ms fade into the pause), giving 0.51–0.68 s clips, matched to −20.1 LUFS. Audition tab **Chloe · surf short takes**.

**In game:** `SurfVocals` (`packages/game/src/surf-vocals.ts`, ticked only in live play after the player moves) follows `Player.surfEffect` as a surf session. Every 5 s of surfing it rolls a 35% chance for a vocal; a continuous airborne stretch of 0.85 s is a big-air cue with a 60% chance (once per stretch). A session is capped at **2** vocalizations with a 2.5 s minimum gap, and the timer starts at zero so nothing fires on the first instant of a session. `Sfx.playSurfVocal()` picks randomly from **Short laugh C and D**, **Short giggle A–D**, the kept original **Surf Giggle A** and **Surf Woo D**, never the same take twice in a row. `surfVocalsTuning` holds the numbers.

[chloe-surf-woo-01](../../art/audio/voice/chloe-surf-woo-01/manifest.json) auditions new single **Surf woo** takes (`[quick excited whoop] Woo!`, four takes, 52 credits). The model rendered each as two bursts, so each was cut at the first inter-burst pause to one quick woo (0.48–0.64 s), matched to −20.0 LUFS. Audition tab **Chloe · surf woos**. **Woo D** was picked and is wired into the surf vocal pool in game.

## Void death scream · Chloe

[chloe-void-scream-01](../../art/audio/voice/chloe-void-scream-01/manifest.json) auditions a new death scream cue, **Void fall scream**. Pass 4 tightens the vowel run to `uuooaaAAAHH!!!` (letters chopped from the longer pass-3 build) with all emotion in the scream itself and no spoken words: a shaky, uneasy wail rising into a full terrified scream as she falls into the void, distinct from the existing painful death scream (A/D, still in use). Prompt: `[voice starts shaky and uneasy, rises into a full terrified scream] uuooaaAAAHH!!!`, four takes A–D, ElevenLabs `eleven_v4`, Chloe, 160 active credits (plus 549 for earlier passes), matched to −20.0 LUFS. Takes A–C generated two screams in sequence and were each cut at the quietest midpoint (the pause between screams) to keep only the first scream; D was already one scream. Final clips are about 1.7–2.0 s. Audition tab **Chloe · void death scream**. Takes B, C and D are wired in game: falling through a kill plane (Void Uplift death) cycles through them via `Sfx.playDeathScream(true)` (`voidScreamSamples`), shipped as MP3 alongside the WAV. Take A is audition-only. All other deaths keep the existing painful death screams A/D.

## Companion dialogue · Grant (in game)

Grant (`JT6JlLsNCIFkPtexGwcM`) is the companion voice. His wake-area speech triggers are wired in game: each bark knot plays its Grant take through `Sfx.playVoiceLine`, replacing a previous line, and stops on conversations, pause, death and zone travel. Dying in a hint room replays that room's line through the forced hint bark. Style: affectionately condescending but encouraging, like helping a beloved dim puppy, using plain script text with the acted tags `[warmly]`, `[sarcastic]` and `[mischievously]`. Batch: [grant-wake-01](../../art/audio/voice/grant-wake-01/manifest.json) — 12 lines, ElevenLabs `eleven_v4`, 476 active credits (plus 102 for the replaced `hint_armory` and `hint_drones` takes), matched to −20.7 LUFS. Excludes conversation cutscenes (recorded separately below). `hint_armory` uses the updated weapon-pickup line; `hint_drones` is now the post-clear line “You made quick work of those Glitch Drones.”, fired once both drone-room drones are dead; `tut_crouch` and `hint_hall_portal` are the two hallway barks.

| Knot | Trigger | Tag |
| --- | --- | --- |
| `hint_surf_1` | `wake-chamber/hint-surf-1` | `[warmly]` |
| `hint_surf_2` | `wake-chamber/hint-surf-2` | `[sarcastic]` |
| `hint_surf_3` | `wake-chamber/hint-surf-3` | `[warmly]` |
| `hint_surf_jump` | `wake-chamber/hint-surf-jump` | `[warmly]` |
| `hint_surf_turn` | `wake-chamber/hint-surf-turn` | `[mischievously]` |
| `hint_bhop` | `wake-chamber/hint-bhop` | `[warmly]` |
| `bhop_end` | `wake-chamber/bhop-end` | `[sarcastic]` |
| `hint_armory` | `wake-chamber/hint-armory` | `[warmly]` |
| `hint_drones` | `wake-chamber/hint-drones` | `[warmly]` |
| `armory_broken_drone` | armory broken-drone bark | `[mischievously]` |
| `tut_crouch` | `wake-chamber/tut-crouch` | `[warmly]` |
| `hint_hall_portal` | `wake-chamber/hint-hall-portal` | `[warmly]` |


**Enemy callouts (aggro bark):** [grant-aggro-01](../../art/audio/voice/grant-aggro-01/manifest.json) records all ten random variants of `bark_aggro` (`content/story/barks.ink`) in Grant's voice: sarcastic, snarky and playful, using the verified tags `[sarcastic]` and `[mischievously]`. Ten lines, ElevenLabs `eleven_v4`, 155 credits, matched to −20.6 LUFS. Audition tab **Grant · enemy callouts**. Wired in game: `bark_aggro` plays the matching take for whichever Ink variant it picks, keyed by the exact line text; two lines (“Oh, here's another one.” and “Watch your back.”) are played straight without a tag.

**Conversation cutscene lines:** [grant-cutscene-01](../../art/audio/voice/grant-cutscene-01/manifest.json) records every Companion line from the three conversation cutscenes in `content/story/main.ink`: `hub_intro` (9 spoken variants, including the automatic defiance → goal route), `hub_bottom_arrival` (2 lines) and `hub_armory_dialog` (2 lines). Delivery: matter-of-fact, calm and a little smug — not super condescending or sarcastic — using the audio tag `[matter-of-fact, faintly smug]`. Twelve generated takes plus `hub_intro_4_short` (the first sentence of line 04 cut at 3.67 s, used when the player asked “What is this place?” so the body-abduction sentence stays conditional on asking “Who are you?”), ElevenLabs `eleven_v4`, 766 active credits (plus 319 for replaced takes), matched to −21.5 LUFS. `T0NS (Tones)` is spoken as “Tones”. The target company is **Evermind** (from the Null Syndicate opening draft); `hub_intro_2` and `hub_intro_4` were re-recorded with the new name. Lines 09 and 10 (`hub_bottom_arrival`) were generated together in one take for consistent delivery and split at the pause between the two sentences. Audition tab **Grant · cutscene lines**. Wired in game: every Companion line in `hub_intro`, `hub_bottom_arrival` and `hub_armory_dialog` plays its Grant take through `Dialogue.onLine` → `Sfx.playVoiceLine`, stopping on advance, conversation end, pause, death and travel.

**Player cutscene lines:** [chloe-cutscene-01](../../art/audio/voice/chloe-cutscene-01/manifest.json) records all five unique player (`You`) lines from the `hub_intro` cutscene: “What is this place?”, “Who are you?”, “Null Syndicate?”, “And if I don't?” and “What do you want me to do?” (reused in the Defiance route and the Goal choice). Lines 04–05 approved and kept; lines 01–03 (“What is this place?”, “Who are you?” and “Null Syndicate?”) were re-recorded with the audio tag `[groggy, hazy, still adjusting]` to sound hazy and only just waking up. Plain script text otherwise, ElevenLabs `eleven_v4`, Chloe, 90 active credits (plus 22 for the replaced takes), matched to −19.5 LUFS. Audition tab **Chloe · cutscene lines**. Wired in game: all five takes play through `Dialogue.onLine` → `Sfx.playVoiceLine` (keyed by exact Ink text); “What do you want me to do?” serves both the Defiance route and the Goal choice.

**Hub barks:** [grant-hub-01](../../art/audio/voice/grant-hub-01/manifest.json) records four hub companion barks in the `[matter-of-fact, faintly smug]` delivery, ElevenLabs `eleven_v4`, 140 credits (plus 56.49 for the re-recorded `hub_gate_hint` take), matched to −20.1 LUFS. Audition tab **Grant · hub barks**. Wired in game via `Sfx.playVoiceLine`:
- `hub_gate_hint` — “Head to the Garbage Collection gate first. Clear out the processes gathered there.” — fired by the ObjectiveTracker 10 s after arriving in the upper hub (`hub-arrived` → `hub-gate-guided`; once, saved as `hub-gate-guided`). It auto-pings `wp-gc`; the `nav` Q prompt is shown later, when the first gate area is cleared.
- `bark_gate_one` — “That's one down.” — fired from ObjectiveTracker's `gate-cleared` event when the first required gate area is cleared.
- `bark_gate_two` — “One to go.” — second required gate area cleared.
- `bark_gates_cleared` — “That's the last of the programs. Head to the armory!” — all three required gate areas cleared.
- `bark_gates_cleared_injured` — “The armory's unlocked, but let's get you patched up at the repair station first.” — all three required gate areas cleared while the player is injured.

The gate progress events fire once per newly completed gate area and only after the tracker has recorded its baseline (so loading a mid-progress save doesn't replay earlier callouts); `main.ts` plays the matching knot as a forced bark so the final kill's `bark_kill` doesn't swallow it.

**Hub armory / gate lines:** [grant-hub-02](../../art/audio/voice/grant-hub-02/manifest.json) records two companion lines in the same `[matter-of-fact, faintly smug]` delivery, ElevenLabs `eleven_v4`, 66.50 active credits (plus 35.50 for the replaced gate-prompt take), matched to −20.1 LUFS. `head_to_gc` — “Let's head over to Garbage Collection.” — plays as a forced bark right after the `hub_armory_dialog` conversation ends. `gc_rocket_prompt` — “Use Packet Burst to open the way.” — plays when the armed player steps into the Garbage Collection gate box while the debris pile still blocks the doorway. Both are in `content/story/main.ink` and wired through `Sfx.playVoiceLine` (`voiceLineSamples`).

**Hub missing voice lines:** [grant-hub-03](../../art/audio/voice/grant-hub-03/manifest.json) fills the two hub lines that previously existed only as text, in the same `[matter-of-fact, faintly smug]` delivery, ElevenLabs `eleven_v4`, 171 credits, matched to −20.1 LUFS. `bark_gates_cleared_injured` — “The armory's unlocked, but let's get you patched up at the repair station first.” — the injured all-gate-areas-cleared bark, wired through `Sfx.playVoiceLine` → `barkLineSamples`. `head_to_armory` — “Now let's head to the armory.” — plays as a forced bark when the optional repair station objective resolves while the armory is open, wired through `voiceLineSamples`.

**Garbage Collection companion lines:** [grant-gc-01](../../art/audio/voice/grant-gc-01/manifest.json) records six Grant lines in the `[matter-of-fact, faintly smug]` delivery, ElevenLabs `eleven_v4`, 275 credits, matched to −20.3 LUFS (rail-to-−20.1 target where true peak allows), 1.87–5.55 s. Audition tab **Grant · GC lines** (now also holding the landing line below). Wired through `Sfx.playVoiceLine`:
- `gc_arrival` — three-line conversation cutscene on walking through the hall portal onto GC's entry platform (`gc-arrival-talk`): “We've arrived at Garbage Collection.”, “Over there is the center core, that's all backed up. We need to find our way over there and clean it out.”, “The giant weapon platform next to it should do the trick.”
- `gc_path_reveal` — “I'll create a path for us.” — bark on the jump-pad platform (`gc-path-reveal-talk`) as the first route ramp is cloaked into existence.
- `gc_checkpoint` — “We're almost there! Once we're on the stream it will take us the rest of the way.” — forced bark at the save point `checkpoint-2` (`gc-checkpoint-talk`).
- `gc_stream_ride` — “Stay steady, and when we get to the drop, aim for the center!” — forced one-time bark at the stream checkpoint / platform-5 (`gc-stream-ride-talk`).

**Garbage Collection landing line:** [grant-gc-02](../../art/audio/voice/grant-gc-02/manifest.json) records `gc_weapon_platform` — “Head over to the giant weapon platform and clear out this mess.” — in the same `[matter-of-fact, faintly smug]` delivery, ElevenLabs `eleven_v4`, Grant, 47 credits, matched to −20.1 LUFS, 3.71 s. In `garbage-collector-arena` it plays as a forced one-time bark on landing on the invisible plateau above the fishbowl (`landing-talk`, an enormous dialogue trigger covering the plateau while `!collector-bowl-broken`). The same landing arms an enormous walk-in checkpoint (`landing-checkpoint`, spawn `landing-spawn` at the plateau centre facing the weapon platform). The bark auto-pings the amber `wp-weapons` waypoint (“Giant weapon platform”, above the Disintegrator console) for 8 s; Q shows it again while `!collector-bowl-broken !disintegrator-fired`. No cutscene.

**Floating platforms line:** [grant-gc-03](../../art/audio/voice/grant-gc-03/manifest.json) records `gc_floating_platforms` — “Floating platforms, how original!” — Grant in a heavily sarcastic, dry deadpan delivery, audio tag `[sarcastic, dry, deadpan]`, ElevenLabs `eleven_v4`, 59 credits, matched to −21.0 LUFS (true-peak-capped), 3.02 s. In `garbage-collector-arena` it plays as a forced one-time bark when the player reaches the edge of the top catwalk above the floating-platform jumping puzzle (`gc-floating-platforms-talk`, covering the catwalk edge where the landing cutaway drops the player beside the first floating deck pad; hidden once `collector-bowl-broken`). Audition line 08 in **Grant · GC lines**.

**Emberclaw reveal line:** [grant-emberclaw-01](../../art/audio/voice/grant-emberclaw-01/manifest.json) records `bark_emberclaw_wake` — “Oh my, he doesn't look friendly.” — Grant in a startled, uneasy `[alarmed, uneasy]` delivery, ElevenLabs `eleven_v4`, 50 credits, matched to −20.1 LUFS, 2.53 s. Played via `Dialogue.priorityBark` when the Garbage Collection Leviathan wakes as the launched player reaches it during the Disintegrator deck collapse: forced, interrupts any bark in progress, replaces the generic `bark_creature_wake` for Emberclaw, and blocks every other companion bark for 5 s so jump, kill, aggro, low-health, surf and creature-wake callouts cannot override it. Audition tab **Grant · Emberclaw fight**.

**Emberclaw boss-fight callouts:** [grant-emberclaw-02](../../art/audio/voice/grant-emberclaw-02/manifest.json) records the companion's one-time mechanic callouts for the Garbage Collection Leviathan fight, ElevenLabs `eleven_v4`, Grant, 300 active credits (plus 47 for a replaced beam take and 91 for the original `emberclaw_hull` take, archived under `original/rejected`); `bark_emberclaw_hull` was re-recorded on 2026-12-21 via fal.ai (`elevenlabs/tts/eleven-v4`, request `01a29acd-a692-7d63-b7ba-56596ed6a481`, $0.08 per 1,000 characters list price) to name the in-game weapons Packet Burst and Kill Process, matched to −20.1 LUFS, 4.44 s. `EmberclawBoss` emits each beat once (`BossSystem.onCallout`); `BarkEvents.callout` queues it as a priority bark once the wake line's priority window and a 4 s gap clear, then holds a 4 s priority lock so kill/aggro/low-health barks cannot talk over it:
- `bark_emberclaw_hull` — “Small arms just bounce off that shell. Use Packet Burst or Kill Process!” — first light hit that bounces off a shell plate (`amt <= armorMinHit`). Delivery `[matter-of-fact, urgent]`.
- `bark_emberclaw_beam` — “Laser charging. Keep moving!” — the second eye-beam charge (first beam starts inside the wake priority window; the second is a clean, timely warning). Delivery `[urgent, sharp]`.
- `bark_emberclaw_eye_shield` — “It's shielding its eye with a claw. Shoot it when it fires the beam!” — when the eye-damage threshold makes the boss cover its eye with a claw (`coverEye`). Delivery `[urgent, matter-of-fact]`.
- `bark_emberclaw_shell_broken` — “Shell's down! The soft tissue takes double damage!” — when the last shell plate breaks. Delivery `[encouraging, urgent]`.
All four play through `Sfx.playVoiceLine` → `barkLineSamples` keyed by exact Ink text. The boss HUD bar now shows only `GARBAGE COLLECTION LEVIATHAN`, with no eye/shell status suffix. Audition tab **Grant · Emberclaw fight**.

**Emberclaw high-ground callout:** [grant-emberclaw-03](../../art/audio/voice/grant-emberclaw-03/manifest.json) records `bark_emberclaw_high_ground` — “Stop shooting the claw! Take the pink jump pads up to the ramps and hit its shell from above!” — Grant in an urgent `[matter-of-fact, urgent]` delivery, ElevenLabs `eleven_v4`, 118 active credits (plus 132 for a longer rejected take under `original/rejected`), matched to −20.1 LUFS, 5.25 s. In fight phases 2-3, shots stopping on an Emberclaw claw (`BossSystem.provider().shapeOwner` → `EmberclawBoss.noteClawHit`, once per fixed tick) build claw heat (1 per hit, decaying 2.5/s) only while the player is low (below boss y + 12 m); sustained fire to heat 8 queues the priority bark through the same boss-callout queue. The pink pads (`jump-pad`, `jump-pad-4`, `jump-pad-6`) launch onto the circling ramps; the cyan pads arc across the arena floor. Audition line 06 in **Grant · Emberclaw fight**.

**Event barks:** [grant-barks-01](../../art/audio/voice/grant-barks-01/manifest.json) records every remaining companion bark in `content/story/barks.ink` (excluding `bark_aggro`, already in `grant-aggro-01`, and the later `bark_emberclaw_wake`, in `grant-emberclaw-01`): `bark_kill` (6), `bark_low_health` (3), `bark_surf` (4), `bark_jump` (4), `bark_boss_wake` (1), `bark_creature_wake` (1), `bark_respawn` (5, including the first-respawn-only line) and the two placeholder zone barks (4). Delivery varies per line with natural-language audio tags — playful, boastful, overconfident, smug, teasing and delighted. 28 lines, ElevenLabs `eleven_v4`, 628 credits, matched to −22.5 LUFS. Audition tab **Grant · event barks**. Wired in game: every bark line plays its Grant take via `Sfx.playVoiceLine` → `barkLineSamples` keyed by exact Ink text; the first-respawn line plays once, then the respawn shuffle takes over.

## Broader inventory for a game player character

### Movement and exertion
- Jump push-off (“hup”) — current batch
- Long fall / hard landing (“ugh” / “oof”) — current batch
- Slide start or low crouch effort (short breath)
- Surf launch / ramp boost (brief breath or exhale; optional under the movement loop)
- Knockback or rocket-jump effort grunt
- Respawn / rematerialize inhale or gasp

### Damage and death
- Light hit grunt — current batch
- Heavy or critical hit cry (more pained than the light hit)
- Armor absorbing a hit (optional sharp breath; armor hit currently has its own sample)
- Dying scream — current batch
- Low-health strained breathing or weak exhale (optional; the low-health warning cue is retired)
- Death dissolve tail (fading breath; optional)

### Idle and thinking
- Idle hums and thinking “hmm”s
- Soft sighs or impatient breaths
- Curious “hm?” or small thinking mutter while looking around
- Quiet uneasy breath or shiver for story beats

### Pickups and combat feedback
- Health pickup relief (“phew” / sigh)
- Armor or power-up breath (optional)
- Weapon pickup reaction (optional)
- Empty-weapon frustration (soft sigh or tsk; optional)
- First weapon pickup reaction (optional)

### Story conversation
- Spoken dialogue lines from the script, generated in separate line batches (`chloe-01` holds the opening `wake_chamber` exchange).
