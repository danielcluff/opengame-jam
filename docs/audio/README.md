# Forced Uplink · Audio plan

**First listening test** — Make a clean landing, an incoming threat and a confirmed kill recognizable with the HUD hidden. Start with movement and combat, score the result, then cast the conversation.

**Eight effects are in the game.** Surf hover, speed breeze and both three-part projectile sets use the approved audio. Walker rockets and drone plasma use the same cues as their player weapons. Other combat effects still use the synthesized [placeholders](../../packages/game/src/combat/sfx.ts). All score briefs start from scratch.

| Order | Work | Scope | What to check |
| --- | --- | --- | --- |
| P0A | [First playable set](effects.csv) | 29 effects, 4 of them loops | Can you tell when the boots catch, where a projectile is and what just happened to you? |
| P0B | [Remaining gameplay](effects.csv) | 36 effects, 9 loops | Each active weapon, enemy warning, pickup family and the basin fight has a distinct sound. |
| P1 | [World and interface](effects.csv) | 16 effects, 8 loops | Close your eyes in the clinic, chamber, hub, canyon and basin. Each should feel different. |
| P2 | [Original synthwave score](music.csv) | 4 instrumentals totaling 6 min 50 s. Optional fifth adds 96 s. | Check transitions and loop seams while moving, talking and fighting. |
| P3 | [Voice auditions and line list](dialogue.csv) | 12 audition reads selected from 146 script entries | Listen to the exchanges together. Record only the chosen script after it settles. |
| Hold | [Optional or inactive effects](effects.csv) | 51 ideas | Revisit only when a scene, feature or listening test calls for them. |

## P0A · First listening pass

**Velvet pass:** The air-batch **Surf Ramp Speed Boost** was remastered with more mid-tone frequency using a broad mid bell around 700 Hz (A +18 dB, B +8 dB, C +2 dB). **Option A** was chosen and is now in the game: it plays on the first effective acceleration from a surf ramp boost or accel zone, with contiguous strips grouped. [Velvet batch settings](../../art/audio/velvet-batch/manifest.json) · [Air batch takes and feedback](../../art/audio/air-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Air pass:** **Drone Hover loop** is now in the game (bounce-batch take C pitched down one octave): Glitch Drones play it in flight, crimson uses a darker lower layer, and it stops on crash. The bounce-batch Speed Boost, Slide Drag, Drone Crash and Emberclaw Move takes were rejected. **Surf Ramp Speed Boost** is tried again with a new ElevenLabs prompt: a fast rising air whistle swelling into a deep whoosh of rushing air, with a bass punch at the start and a crisp pressurized air hiss "tssshh" at the end. [Air batch settings](../../art/audio/air-batch/manifest.json) · [Bounce batch takes and feedback](../../art/audio/bounce-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Bounce pass:** **Surf Ramp Speed Boost C (hush-batch)** is now the jump pad launch sound; a fresh batch of full-spectrum speed-ramp boost takes is auditioned. **Drone Hover C** is pitched down one octave with ffmpeg (asetrate/aresample) as a deeper, slower synthwave drone take. **Slide Drag** takes a new socks-and-clothes-on-smooth-tile direction, slowed and darkened; **Drone Crash** retries the clean descending power-down glide; **Emberclaw Move** goes back for another pass. [Bounce batch settings](../../art/audio/bounce-batch/manifest.json) · [Hush batch takes and feedback](../../art/audio/hush-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Hush pass:** **Surf Ramp Speed Boost** goes back to the liked mellow-batch takes (C was closest), remastered with added bass and mid punch and rebalanced across low, mid and high tones at 0.88 s. **Drone Hover** changes to a slow, warm analog synthwave drone; **Drone Crash** drops the cartoony airplane for a clean descending electronic power-down glide; **Slide Drag** is softer, darker and muffled; **Emberclaw Move** goes back for another pass. [Hush batch settings](../../art/audio/hush-batch/manifest.json) · [Mellow batch takes and feedback](../../art/audio/mellow-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Mellow pass:** The nitro-batch takes were all too harsh. **Surf Ramp Speed Boost** is refined a little longer (0.88 s) and rebalanced across low, mid and high tones; **Drone Crash** (cartoony airplane), **Drone Hover** (low-key whoom), **Slide Drag** and **Emberclaw Move** are refined smoother and warmer with much less high-frequency bite. [Mellow batch settings](../../art/audio/mellow-batch/manifest.json) · [Nitro batch takes and feedback](../../art/audio/nitro-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Nitro pass:** **Catwalk Drop B** loops while the three Garbage Collection catwalk-drop movers move, replacing the generic mover loop for them, and **Enemy Debris A** plays once per enemy breakup. Skate Glide, Teleporter Idle and Water Swim are dropped; Water Below is also held since water is ankle level for now. New directions: **Surf Ramp Speed Boost** (a half-second charge-up into a nitro acceleration like an arcade kart racer), **Drone Crash** (cartoony airplane crash loop) and **Drone Hover** (low-key, slow ambient white-noise whoom). Slide Drag and Emberclaw Move go back for another pass. Approved earlier: Emberclaw Armor Break idea 1 A, Distant Press C, Emberclaw Bolt Flight A, Memory Leak Corrosion Loop B, Bowl Shatter A, Bowl Drain B, Spider Track (tone-batch A), Memory Leak loop idea 2 B and Water Enter A are in the game. [Nitro batch settings](../../art/audio/nitro-batch/manifest.json) · [Shale batch takes and feedback](../../art/audio/shale-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Shale pass:** **Emberclaw Armor Break** uses idea 1 take A (shell plate rip); idea 2 takes A and B (leviathan pain groan) are saved under Saved sounds. **Distant Press C** plays on visible powered press strikes in the Garbage Collection backdrop, **Emberclaw Bolt Flight A** follows boss bolts, and **Memory Leak Corrosion Loop B** plays from the nearest active patch cluster, fading during the patch's last 1.2 s. Enemy Damage is skipped — the game already has a hit-confirmation sound. **Catwalk Drop** is refined between takes A and B with much less noise; Enemy Debris and Drone Crash go back for another pass; new takes cover Slide Drag, Skate Glide, Teleporter Idle, Drone Hover, Emberclaw Move, Water Swim and Boost Enter. Approved earlier: Bowl Shatter A, Bowl Drain B, Spider Track (tone-batch A), Memory Leak loop idea 2 B and Water Enter A are in the game. [Shale batch settings](../../art/audio/shale-batch/manifest.json) · [Slate batch takes and feedback](../../art/audio/slate-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Slate pass:** **Bowl Shatter A** plays when the Garbage Collection bowl shatters, with **Bowl Drain B** layered underneath as the liquid drains. **Spider Track** uses the saved **Low Health Warning tone-batch take A** when a spider begins tracking and aiming. Rumble-batch **Enemy Damage B** was the best-liked take in that direction and is saved for reference while more variations are auditioned. **Emberclaw Armor** explores three different directions (shell plate rip, leviathan pain groan, titanic stress crack); **Distant Press** is refined into an enormous far-away collision of mostly mid and low tones that you feel, not muffled. Enemy Debris, Emberclaw Bolt Flight, Memory Leak Corrosion Loop and Drone Crash go back for another pass; Catwalk Drop is new. Approved earlier: Emberclaw Defeat A, Weapon Equip A, Memory Leak loop idea 2 B, Water Enter A and Low Health Warning shape-batch B (hub force field) are in the game. [Slate batch settings](../../art/audio/slate-batch/manifest.json) · [Rumble batch takes and feedback](../../art/audio/rumble-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

**Rumble pass:** **Memory Leak** idea 2 take B (wobble bass growl) is now the Memory Leak firing loop in the game, and **Water Enter A** plays when the player enters deep water (volume scales with entry speed). The saved **Low Health Warning shape-batch take B** plays on a hard airborne strike against the hub force field. Saved under Saved sounds: the Step Glass takes, Water Enter C (footstep candidate), Water Exit C (jump-in-water candidate) and Spider Track C (sonar reference). Loot Drop is dropped; Water Exit is dropped as a cue; Memory Leak concept 1 is not pursued. **Emberclaw Armor** gets a fuller, rumbly alligator-like pain roar; **Spider Track** explores gentle sonar pings; **Enemy Damage** tries a soft synth pop; **Enemy Debris** tries a light clatter into a static puff. Added Bowl Shatter, Bowl Drain, Distant Press, Emberclaw Bolt Flight, Memory Leak Corrosion Loop and Drone Crash. Approved earlier: **Emberclaw Defeat A** and **Weapon Equip A** are in the game. [Rumble batch settings](../../art/audio/rumble-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

The auditor shows one batch at a time, with each cue's three options, plus a Saved sounds tab for earlier takes kept for later use. [Gator-batch takes and feedback](../../art/audio/gator-batch/manifest.json) · [Snarl-batch takes and feedback](../../art/audio/snarl-batch/manifest.json)

UI Focus A, UI Accept A and UI Error A/B/C are the complete UI set: Back, Prompt, Save and Start move to Hold and reuse Focus A + Accept A (or UI Error) on the approved tone. The other pressure-batch sounds were rejected: Emberclaw Defeat returns to the synth-batch prompt that produced the closest take (saved as backup), and Memory Leak Stream Loop, Emberclaw Armor, Drone Charge, Spider Track and Spider Lock went back for another pass. [Pressure-batch takes and feedback](../../art/audio/pressure-batch/manifest.json)

UI Focus A, UI Accept A and UI Error A/B/C are approved as the warm synthwave UI tone reference and set aside in Saved sounds. Spider Step B plays on grounded spider footfalls (about every 0.6 m, with slight pitch variation). Memory Leak Stream Loop, Emberclaw Defeat, Spider Lock, UI Back, UI Prompt and UI Save went back for another pass; UI Start is new. [Synth-batch takes and feedback](../../art/audio/synth-batch/manifest.json)

Memory Leak Splat A plays when a new Memory Leak ground patch forms. Memory Leak Stream Loop A is saved as a backup while a thicker, less bathwater-like version is auditioned. Spider Step acid-batch takes had their good first tap isolated by cutting off the second tap. Emberclaw Defeat, Spider Lock and all five interface cues went back for another pass toward lower, more pleasant synthwave/cyberpunk tones. [Acid-batch takes and feedback](../../art/audio/acid-batch/manifest.json)

Rail Impact A plays at the end of Kill Process and spider rail shots. Emberclaw Melt Loop B plays quietly under the beam fire loop. Mechanical Enemy Fall takes B and C alternate at half volume (starting with C), and Emberclaw Wake A from the melt batch is adopted as the wake sound. Spider Step, Emberclaw Defeat and Spider Lock went back for another pass. Walker Charge is dropped: Walkers fire rockets with the existing Packet Burst sounds. [Sear-batch takes and feedback](../../art/audio/sear-batch/manifest.json)

Kill Process Rail Fire B, Mover Drive Loop C and Emberclaw Beam Fire Loop C are in the game; the mover loop fades out while movers dwell and returns when they move. Emberclaw Wake A is saved as a backup. Rail Impact, Memory Leak stream and splat, Emberclaw melt impact, Mechanical Enemy Fall and Spider Step went back for another pass. [Melt-batch takes and feedback](../../art/audio/melt-batch/manifest.json)

Kill Process Rail Fire A and Emberclaw Wake C are saved as backups. Mover Drive B was in the right direction but wanted mellower and clearer; the rest of the beam batch went back for another pass, with Emberclaw Beam Impact now a melting loop. [Beam-batch takes and feedback](../../art/audio/beam-batch/manifest.json)

Health Pickup A from the clink batch is now the final health pickup sound in the game; none of the squirt-batch health takes were kept. Rail Impact A is saved as a backup for a later round. Memory Leak drops its start and stop cues in favor of the loop spray and splat; Mover Stop is dropped for the moving loop. Kill Process fire, Emberclaw fire and impact, Mechanical Enemy Fall and Spider Step went back for another pass. [Squirt-batch takes and feedback](../../art/audio/squirt-batch/manifest.json)

Disintegrator Impact B plays when an amber bolt connects, Brute Force Shard Skip A plays on grazing shard skips, and organic Enemy Fall takes A, B and C randomize on organic debris landings. Slide Catch stays dropped. Health Pickup A was later adopted as the final health pickup sound; Kill Process, Memory Leak and Mechanical Enemy Fall went back for another pass. [Clink-batch takes and feedback](../../art/audio/clink-batch/manifest.json)

Brute Force Fire B plays once per 15-shard volley (in the game). Slide Catch is dropped as not needed. Brute Force Shard Skip C is saved as the right direction for another pass. Health pickup, Disintegrator impact, Kill Process rail cues, Memory Leak cues and Enemy Fall go back for another round. [Vial-batch takes and feedback](../../art/audio/vial-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

Launch Pad A plays when a jump pad launches the player, Armor Hit A plays when armor absorbs a hit, and Brute Force Shard Impact C plays when shards shatter (one per 50 ms cluster). Health pickup, slide catch, Disintegrator impact, Brute Force shard fire and skip, and the Kill Process rail cues went back for another pass. [Blast-batch takes and feedback](../../art/audio/blast-batch/manifest.json)

Disintegrator Fire B plays on every Disintegrator bolt, and the saved Low Health Warning B pulse is the fast hard surf-ramp impact (gentle ramp entry stays silent under the ride loop). Crisp-batch launch pad, health pickup, slide catch, armor hit and the Brute Force cues went back for another pass. [Crisp-batch takes and feedback](../../art/audio/crisp-batch/manifest.json)

Surge-batch Disintegrator Fire takes A and B are saved for comparison while a new set is auditioned. Arena Clear, the gentle Surf Catch and Surf Release cues are dropped; gentle ramp entry stays silent while the ride loop plays. The fast Surf Impact takes were rejected and Low Health Warning B informed the new ramp-hit direction. Weapon Equip takes are held for review. Portal Cross was dropped: walking through portals is seamless and silent. Armor Pickup C and Ammo Pickup C remain in the game. [Surge-batch takes and feedback](../../art/audio/surge-batch/manifest.json) · [Spark-batch takes and feedback](../../art/audio/spark-batch/manifest.json)

Armor Pickup C plays when armor is collected and Ammo Pickup C plays for ammo gain or an already-owned weapon adding reserves. Melee is out of the initial release, so all melee cues are on Hold. The remaining field-batch sounds return to audition. [Field-batch takes and feedback](../../art/audio/field-batch/manifest.json) · [Saved sounds](../../art/audio/saved/manifest.json)

Player Rematerialization C plays when the player rematerializes at a checkpoint or respawn; A and B are saved. Empty Weapon B plays when the trigger is pulled with no ammo. Low Health Warning takes B and C from the shape pass are saved and the cue is retired to Hold. Heavy Landing was dropped, Weapon Holster reuses Weapon Equip, and Mechanical Destruction A–C are held for review. [Shape-batch takes and feedback](../../art/audio/shape-batch/manifest.json) · [Tone-batch feedback](../../art/audio/tone-batch/manifest.json).

Crawler Steps B and C alternate on Bit Crawler footfalls and Death Onset A plays as the death pose begins. Weapon Equip B from that batch is the ammo pickup candidate. [Previous batch and selections](../../art/audio/signal-batch/manifest.json)

Machine Warning B plays at the start of a mechanical attack windup. The earlier detection alert and the Spider's lock cue still mark their own events. [Previous batch and selections](../../art/audio/pulse-batch/manifest.json)

Crawler Warning B and Walker Step A are in the game. Provisional Crawler Burst B plays on a completed fuse, and provisional Derez A plays as the player starts dissolving. The other mechanical steps and Rematerialization A are saved. [Previous batch and selections](../../art/audio/energy-batch/manifest.json)

Door Opening C plays when the panels start moving, and fades on reversal. Rematerialization A from the previous batch is saved as an unassigned sound. [Previous batch and selections](../../art/audio/motion-batch/manifest.json)

The three approved creature destruction takes rotate on crawler and seahorse deaths. [Creature destruction comparison](../../art/audio/organic-batch/comparisons/enemy.burst.biological.mp3) · [Previous batch and selections](../../art/audio/organic-batch/manifest.json)

Weapon Pickup B, Player Hit Impact C and Hit Confirmation A are in the game. A lethal hit keeps the visual indicator. The three Sarah reactions remain archived for a later voice decision. [Previous batch and selections](../../art/audio/material-batch/manifest.json)

Teleporter C plays once on a successful crossing. Terminal C plays on unlocked terminal use. The darker Enemy Alert A plays from the enemy that first notices the player. Checkpoints are silent. [Selections from the previous batch](../../art/audio/feedback-batch/manifest.json)

Door Close C plays its impact as the door seats. Switch A plays on a successful switch interaction. [Previous batch and selected takes](../../art/audio/transit-batch/manifest.json)

**Hollow Knock** is the default player footstep. It follows the grounded gait and plays more quietly when crouched. **Soft Thud** is saved for a future surface type. [Earlier footstep comparison](abstract-footsteps.mp3) · [Source and settings](../../art/audio/second-pass/manifest.json)

The game uses Water Walk A and a run step made from the thunk of Run B followed by a splash from Walk B. On a jump impulse it plays one louder Hollow Knock, and a grounded landing plays Landing C. [Selected movement preview](selected-movement.mp3) · [Prior batch and selections](../../art/audio/current-batch/manifest.json)

The projectile-flight comparison keeps each weapon’s launch and impact constant. The earlier Buffer Overflow comparison includes a burst at the game’s ten shots per second. [Projectile-flight preview](projectile-flight.mp3) · [Buffer Overflow preview](buffer-overflow.mp3)

The revised 174 ms Plasma Pulse and sizzling impact were approved in audition. The accompanying flight was rejected for its rattling quality. The two new flight options use different balances of fizz and tone at the same measured loudness. ElevenLabs MCP reported 12 credits for the pair. The 121 Hz cube flight was approved in audition. Warm Tone was preferred for the orb, with feedback that its low drone resembled a vacuum cleaner. [Compare Warm Tone with Soft Arc](orb-refinement.mp3), an edit that lowers the drone while retaining the upper texture. The [manifest](../../art/audio/first-pass/manifest.json) records both orb prompts and the cube synthesis settings.

Soft Arc still read as continuous air. The [Sparse Sparks comparison](orb-sparse-sparks.mp3) auditions eight short spark and sizzle fragments across a four-second loop, with silence between events. The edit uses the approved impact’s tail and a few fragments of the earlier orb texture.

Sparse Sparks sounded chopped up in audition. [Cartoon Fuse](orb-cartoon-fuse.mp3) uses one continuous papery burn with little crackles. The loop takes a steady section of the new recording, and the preview pairs it with the approved pulse and impact in a single shot and a rapid burst.

Cartoon Fuse was approved in audition at 25% of the earlier flight gain, a decrease of 12 dB. The quieter WAV already includes that gain change. [Quieter Cartoon Fuse preview](orb-cartoon-fuse-quiet.mp3)

The third pass filters the upper harmonics from the approved direction for the hover hum, uses a close soft exhale for speed, and gives cube flight an alien digital pulse. Use rounded electronic tones and glassy textures as the starting palette for future weapon takes. ElevenLabs MCP reported 17 credits for the two new recordings. The hover edit reused take 2. The fourth pass made the wind quieter and softened its high frequencies using a new close, relaxed exhale. ElevenLabs reported 8 credits for that recording. The fifth pass approaches surf air as tranquil outdoor ambience. ElevenLabs reported 12 credits for the new breeze. The darker cube flight reuses the approved launch and impact tails and a filtered layer from the third flight take.

| In the mix | Listen for |
| --- | --- |
| 0:00 · Surf | In the [earlier gameplay mix](fifth-pass.mp3), the hover dips at 4.2 s while the wind continues. Can you tell when the boots leave the ramp and catch again? |
| 0:08 · Packet Burst | Two cubes travel in opposite directions. Can you follow the flight between launch and impact on laptop speakers? |
| 0:13 · Buffer Overflow | A single pulse, a three-shot volley and a rapid burst. Do the pulses stay distinct and comfortable at ten per second? |

The [edited WAVs](../../art/audio/first-pass/) keep movement in stereo and the six positional effects in mono. The edits trim attacks, smooth volume swells in the wind and plasma flight, and crossfade each loop boundary. The mix simulates movement and timing offline. Review these eight before ordering variations. Another 22 P0A cues still need a first take.

Generated with ElevenLabs Sound Effects v3 via MCP. The quote with the 50% discount was 149.05 credits. The eight run receipts total 45 credits (45.49565 across the individual generation price fields). The [manifest](../../art/audio/first-pass/manifest.json) records prompts, settings, costs, edits and measurements. The [original MP3s](../../art/audio/first-pass/original/) are unchanged. Verify distribution rights before shipping.

| Group | Cues in [effects.csv](effects.csv) |
| --- | --- |
| First room | `step.deck`, `switch.press`, `door.open`, `door.close`, `jump.push`, `land.soft` |
| Surf route | `teleport.pass`, `surf.hover`, `speed.wind`, `pad.launch`, `boost.enter` |
| Terminals | `terminal.confirm` |
| Hub armory | `pickup.weapon`, both three-part projectile families above |
| Threat and result | `enemy.alert`, `crawler.fuse`, `enemy.burst.mechanical`, `enemy.burst.biological`, `confirm.hit`, `player.hurt.voice`, `player.hurt.impact`, `player.low` |
| Death and return | `death.snap`, `death.derez`, `respawn.form` |

The P0A timings and eventual variation targets are in the [effects inventory](effects.csv). The jump shares the default footstep recording.

## Sound direction

- **Clinic.** Keep the air close, the surfaces real and the equipment restrained. The camera moves slowly across a steel bed and a lit wrist cuff. Avoid a repeating monitor beep that could be mistaken for an alert.
- **Inside the machine.** Start with a tangible contact, then let a synthetic detail reveal the material. A boot compresses against ceramic. A switch seats and lights up. The red chamber feels enclosed, Central Processing opens vertically, and the Synth Sun canyon stretches out left and right.
- **Motion.** Magnetic lift is warm and close to the boots. Fast air is broad and smooth. A boost cuts forward, a jump pad springs up. Let the air carry momentum between ramps.
- **Enemies.** Give each threat a rhythm. Small claws skitter, the Walker bears down with a piston step, a spider’s scan locks, a flyer gathers charge. Reserve hard shell fractures for machines breaking apart. The player dissolves into fine glass pixels.
- **Music and speech.** Warm analog bass, soft glassy keys and darker drums tie the tracks together. Write each tune from scratch. Keep human voices close even when the floating companion moves away. Leave room for a dry joke to land.

## P0–P1 · Effects and reuse

The [current loadout](../../packages/game/src/combat/weapons.ts) starts empty. The [hub armory](../../content/zones/hub/zone.json) contains Packet Burst and Buffer Overflow, making them the first pair to audition. Use `/editor` or a dev `?loadout=all` route to hear other enabled weapons and enemies independently of route completion.

| Player action | Sound sequence | Sharing and timing |
| --- | --- | --- |
| Disintegrator | Amber ceramic snap → hot enamel chip | Seven short attacks per second. Keep the close pass optional. |
| Brute Force | Crystal fan → optional skip → cluster shatter | One attack per volley. Group 15 shards by time and place. Keep the 50 ms ricochet throttle. |
| Memory Leak | Open → liquid jet loop → pinch shut. Surface splat → corrosion loop | One held stream covers the 20 Hz packet rate. Use the nearest patch group. Stop at damage expiry while the visual fades. |
| Packet Burst | Heavy launch → furnace-like cube loop → pressure dome | Walker borrows all three after its own 0.6 s warning. Use one blast for a splash jump. |
| Kill Process | Taut electric snap → scorch and fizzle | Spider borrows the line after 1 s tracking and 1 s locked. Instant path, no travel loop. |
| Buffer Overflow | Soft pulse → light ion loop → compact splat | Player pulses every 100 ms. Glitch Drone and crimson charge for 400 ms, then share three pulses spaced 180 ms apart. |
| Kill Switch · Wiper · Kernel Panic | Quick slice · wide sweep · 350 ms windup and heavy swing | Each has a miss sound. Add one shared contact accent when anything connects. |
| Handling and supplies | Draw, stow, empty, health, armor, ammo, new weapon | Empty can trigger an automatic swap. There is no reload event. Pickup tiers share a family. |

- **Threats.** At [wave alert](../../packages/game/src/enemies/enemies.ts), play one cue from the discoverer. Use a dedicated 350 ms Bit Crawler fuse. Its self-detonation should be heavier than a player-caused breakup. A lethal hit confirms immediately. The world burst follows the actual fracture, which may be immediate, after a topple, or on flyer impact.
- **Basin.** In the [Garbage Collector Arena](../../content/zones/garbage-collector-arena/zone.json), break the bowl once, drain the water, lower the catwalks and seat them. The [current boss](../../packages/game/src/bosses/creature.ts) is Emberclaw Leviathan. Cover its wake, movement, shot, flight, hit, armor loss and defeat. The editor Garbage Collector’s detachable plates and phase change stay on hold.
- **Other uses.** Reuse menu focus and accept on the dialogue wheel, back and accept on pause and resume, and one prompt cue for grouped keycaps. Let routine animation, damage numbers, automatic saves and text advances remain quiet. Reuse the same denial at the door and TRACE if the draft is adopted.
- **Hold.** The sheet includes optional passes and status accents, crates and training, companion movement, standalone story effects, Live Wire, Zero Day and editor bosses. The nine alternate death styles can share the default dissolve with their own timing.

**ElevenLabs Sound Effects.** Copy the `text` column and use that row’s `duration_seconds`, `loop` and `prompt_influence`. The installed skill suggests `eleven_text_to_sound_v3`. Short requests include editing room. Trim to contact and the length in the prompt. `target_takes` counts usable variations including the first. Shuffle without immediate repeats.

`placeholder` identifies the generic cue being replaced or `new` for a missing sound. Shared entries may need new triggers for some uses. `Player` and `UI` stay close and dry. `World` follows a source. `Player/World` shares material between player and positional enemy. `Bed` is stereo ambience. `Scene` is a full-width event.

## P2 · Original score

Use each [music prompt](music.csv) independently with its `music_length_ms` and no audio reference. The installed music skill suggests `music_v2_5`. The listed tempos and bar counts are arrangement targets in 4/4. Check the resulting downbeats and edit clean loops before streaming.

**Menu music ideas:** five 10-second instrumental sketches explore new directions for the main menu — hazy vaporwave (Soft Error), dark retrowave (Night Watch), lonely synthwave (Empty Signal), eerie lo-fi vaporwave (Sleep Mode) and ominous synthwave ambient (Machine Room). Listen on the [main menu music auditions](menu-music-auditions.html); settings and sources are in the [menu-sketches manifest](../../art/audio/music/menu-sketches/manifest.json). Empty Signal and Sleep Mode were liked and extended to 30-second versions; Empty Signal v2 pushed one sparse piano melody forward with almost no backing; v3 is the middle ground with an eerie lead synth, understated pads, a gentle bass pulse and soft heartbeat drum ([menu-30s manifest](../../art/audio/music/menu-30s/manifest.json)). The v3 direction was extended into a full 2-minute song with intro, verse melody, bridge, chorus and outro; its v2 replaces the tremolo with a smooth sustained synth lead and a consistent steady low drone underneath, v3 keeps those elements in a freely arranged, melody-led 2-minute song with natural development and no fixed section template, and v4 removes the constant eighth-note repetition with still long-sustained pads and a slow held bass line ([2-minute manifest](../../art/audio/music/empty-signal-2m/manifest.json)). **Empty Signal v4 is now the in-game main menu music** (`MenuMusic`, `packages/game/src/menu/music.ts`): it loops while the main menu is showing, starts on the first user gesture, follows the Options volume, and honours host pause/mute.

| Piece | Intended cut | Musical idea |
| --- | --- | --- |
| **Cold Start** | Menu · 96 BPM · 90 s | Noir synthwave. Electric piano under a slow brass swell. Two cycles of the [45-second clinic camera](../../packages/game/src/menu/scene.ts). |
| **Private Channel** | Conversation · 72 BPM · 80 s | Dreamwave. Suspended keys and distant pads let the two people hesitate. |
| **Sunspill** | Surf · 128 BPM · 120 s | Bright outrun. Springy octaves and a long gliding lead over an unbroken pulse. |
| **Pressure Vessel** | Combat · 144 BPM · 120 s | Industrial darksynth. Syncopated bass and clipped brass leave gaps for attacks. |
| **Idle Current** | Optional exploration · 96 s | Beatless analog chords for the hub if the environmental beds alone feel sparse. |

Play one score state at a time with short crossfades. A staged conversation takes precedence, then sustained combat, then a committed surf run, then exploration. Brief barks leave the score in place. Carry the groove over small gaps and let threats clear for a few seconds before switching back. Dip the score at death and restore it on respawn.

**Ambient ideas:** five 10-second instrumental sketches for the ambient need — lonely synth drones with very little percussion in a rain-soaked 1980s neo-noir sci-fi mood: Rain Over the Sprawl, Empty Skyline, Undercurrent, Last Signal and Memory of a City. All five were liked and extended to 30-second and then full 2-minute versions, with Rain Over the Sprawl reworked without any rain or weather sounds ([ambient-30s manifest](../../art/audio/music/ambient-30s/manifest.json); [ambient-2m manifest](../../art/audio/music/ambient-2m/manifest.json)). Listen on the [ambient music auditions](ambient-music-auditions.html); 10-second settings/sources are in the [ambient-sketches manifest](../../art/audio/music/ambient-sketches/manifest.json).

**In-game music map (`GameMusic`, `packages/game/src/game-music.ts`):** a new game loops **Undercurrent** in the wake chamber until the armory teleporter (`wake-chamber/teleporter-7` → `teleporter-7-exit`), then pauses it through the armory/drone room. Walking through the portal into the lower hub plays **Midnight Polaris once** (non-looping); when that playthrough ends it hands over to **Memory of a City**, which loops for the hub. The synth tunnel (`synth-sun-hall`) is silent, Synth Sun plays **Neon Coastline** for surfing, the Sun→Garbage Collection tunnel (`garbage-collection-hall`) is silent, and Garbage Collection (plus the boss arena) plays **Afterimage** — the surf-idea track repurposed as the vibe for the whole area leading into the boss fight — layered instead of the old Rain Over the Sprawl ambient (which remains in the loops folder unused). Loop files live in [art/audio/music/loops](../../art/audio/music/loops/manifest.json); FFmpeg (`silencedetect` at −50 dB) trimmed leading/trailing silence and added short fades so they loop cleanly (Undercurrent 119.008 s, Midnight Polaris 119.042 s, Memory of a City 117.157 s, Neon Coastline 118.719 s, Afterimage 119.290 s, Rain Over the Sprawl 116.356 s, Sunspill 88.889 s, Empty Signal menu 118.299 s). The main menu track also uses its trimmed loop.

**Surf music ideas:** five 10-second sketches built from the overlap of Forhill, Downtown Binary, YOUTH 83, oDDling and A.L.I.S.O.N — dreamy chillsynth / lo-fi retrowave / chillwave with warm wide analog pads, soft Moog-style bass, relaxed forward grooves, subtle arpeggios and wistful melodies: Neon Coastline, Midnight Polaris, Tape Horizon, Solar Current and Afterimage. All five were liked and extended straight to full 2-minute versions with trailing silence trimmed/matched for looping; Solar Current was regenerated once with the same prompt/settings as a melody alternate (v2) ([surf-2m manifest](../../art/audio/music/surf-2m/manifest.json)). Listen on the [surf music auditions](surf-music-auditions.html); 10-second style notes and sources are in the [surf-ideas manifest](../../art/audio/music/surf-ideas/manifest.json).

**Combat music ideas:** five 15-second sketches that push the same chillsynth / lo-fi retrowave / chillwave synth palette into more intense techno and drum & bass energy: Neon Pursuit (chillsynth techno, 128 BPM), Signal Break (melodic liquid drum & bass, 172 BPM), Pulse Grid (hypnotic dark techno, 136 BPM), Broken Circuit (tech drum & bass, 168 BPM) and Afterburn (melodic retrowave-techno, 124 BPM). All five were extended to full 2:30 songs with trailing silence trimmed/matched for looping ([combat-2m30 manifest](../../art/audio/music/combat-2m30/manifest.json)). Listen on the [combat music auditions](combat-music-auditions.html); 15-second settings and sources are in the [combat-ideas manifest](../../art/audio/music/combat-ideas/manifest.json).

## P3 · Audition the conversation

These are candidates from the installed ElevenLabs voice guide. Account availability and performance are unverified. Start with **Sarah** for the player and **George** for the companion. Try **Daniel** as a more authoritative alternate companion. Compare Sarah with another available conversational female voice on the same lines at matched volume.

| Role | Casting brief | What to listen for |
| --- | --- | --- |
| You | Young adult woman. Natural conversational American English. Wakes disoriented, catches small inconsistencies, turns fear into precise questions. Dry humor in one breath. | “Did I miss my stop?” should feel half awake. “That went for the mark.” should feel like a deduction made under pressure. |
| Companion / draft T0NS | Adult man. Warm, articulate and unhurried. Delighted to be one step ahead. Let the amusement disappear when something genuinely surprises him. | “By six.” should come back instantly. “Step back.” needs to interrupt the pleasant manner without a theatrical shout. |

Filter [dialogue.csv](dialogue.csv) by `audition_order`. Read in order, in four exchanges of 4, 4, 2 and 2 lines. Generate only the words in `text`. Use `direction` as acting guidance, preserve `subtitle` and never speak the wheel label. T0NS reads “Tones” and TRACE reads “Trace.” Keep dry takes so any link processing can be adjusted later.

- **102 opening draft entries** come from [First Stop](../intro-null-syndicate.ink). The 12 audition reads are included. This draft is separate from the running game.
- **22 conversation entries and 22 bark alternatives** come from the [placeholder story](../../content/story/main.ink) and [barks](../../content/story/barks.ink). These include mutually exclusive choices. Hold the variable arena-count line, legacy zone IDs and editor boss references. Tutorial knots that only trigger a prompt have no speech.
- Treat the two scripts as alternatives. Keep speech skippable, synchronize subtitles and stop the previous line when advancing. Keep the existing [25 s per-event and 5 s global bark gaps](../../packages/game/src/dialogue/dialogue.ts) at minimum. Let a danger cue win over a quip.

## Playback checks for the implementation pass

1. **First press.** Unlock sound with a real input. Honor host mute and pause. Warm the current effects before play and stream long music. Keep separate level controls for player attacks, world effects, UI, ambience, music and voices.
2. **Movement.** Follow [surfEffect](../../packages/game/src/pmove.ts) for boot power, ramp contact for friction and horizontal speed for wind. Test ramp → air → ramp, slide → jump and water entry. Cancel the [door](../../packages/game/src/doors.ts) clunk when it reverses. Distinguish [instant transfers from walk-through portals](../../packages/game/src/pads.ts).
3. **Moving sources.** Attach a loop to each audible moving projectile that has a flight cue. Update its position across portals, prioritize incoming threats and fade less audible duplicates. End on impact, expiry, cancellation, reset or unload. Test both [player projectiles](../../packages/game/src/combat/combat.ts) and enemy bolts. Check rapid bursts for whine, clicks and stuck loops.
4. **Death.** Follow [PlayerDeath](../../packages/game/src/death/player-death.ts) even while simulation ticks are frozen. At pose start cut the movement loops. At 0.42–0.46 s trigger the dissolve, then allow the default 0.58 s breakup and 0.40 s tail. Rebuild at actual respawn. Check cancel and manual reset.
5. **Listening.** Prioritize the player’s attack and short warnings over beds and music. A kill replaces the hit tick. Check a crowded fight and a quiet room on headphones and laptop speakers. Keep raw takes, settings and credit receipts. Log each selected clip with its listener and date after an in-game review.
