# Game Design (working draft)

> **Forced Uplink** is the current title. Everything here is a draft to argue with.

## Pitch

A third-person arcade shooter set inside a digital world built from a human mind. You play a girl whose mind
has been uploaded into a corporate machine. A holographic AI companion relays orders from the people who put you
there. You strafe-jump, rocket-jump and surf across neon ramps to three arenas, take down huge layered raid bosses,
and piece together why you were captured.

**Pillars**
1. **Movement is the game.** Quake-style air control, strafe-jumping and CS-style surfing are how you travel *and*
   how you fight. Every system (pads, ramps, weapons, bosses) should reward moving well.
2. **Big readable fights.** Trash mobs keep you moving; raid bosses are the set pieces. They are huge, have layered
   armor, and you take them apart piece by piece.
3. **A mind rendered as a computer.** Abstract Tron/cyberpunk spaces where computer-science ideas become places,
   enemies and mechanics.
4. **Light story with real choices.** BioWare-style dialogue choices, one companion, areas done in any order.

## Core loop

```
Hub ──(choose destination)──▶ Surf/platform connector (light enemies) ──▶ Arena (trash waves → raid boss)
 ▲                                                                                │
 └──────────────── story beat + companion dialogue + unlock ◀─────────────────────┘
After all 3 arenas: final area unlocks.
```

## Movement (Quake 3 + CS surf)

Fixed-tick custom character controller, not a rigid body. See [tech.md](tech.md#player-controller).

| Mechanic | Notes |
|---|---|
| Ground accel + friction | Q3-style values as a starting point, tuned for third person. |
| Air strafe / strafe-jump | Q3 `PM_AirMove` accel. Bunny-hopping keeps speed. |
| Surfing | Ramps steeper than the walkable limit (~45°) count as "air". Strafing into the ramp's normal holds you on and gravity speeds you up. Surf routes are the connector levels. |
| Surf air control | Regular air accel is CS's 10; touching a surf ramp switches to surf air accel (150, the CS surf server value). On ramps and in the air it never changes, at any speed. It ends (easing back over 0.5 s) when you touch the ground slower than 20 m/s, or 5 s after the last ramp contact. So surf → bhop → surf sections keep it if the bhop part is fast and under 5 s. Tuning: `airAccel`, `surfAirAccel`, `surfKeepSpeed`, `surfTimeout`, `surfBlendOut`. |
| Forward surfing | Option, on by default. In surf mode, holding forward with no strafe key strafes for you: on a ramp it pushes into the ramp on whichever side it is (so ramps that switch sides or curve either way need no key change); in the air it air-strafes the velocity toward the camera. Looking 45° or more away from the ramp steers off it. Strafe keys still work the classic way; turning it off gives classic surf only. Tuning: `forwardSurf`, `forwardSurfLeaveAngle`, `forwardSurfRampMemory`. |
| Ramp boosts | Accel zones attached to a surf ramp: a glowing chevron strip on the ramp surface between a start and an end (meters along the ramp), reaching player height above it, so you get it on the ramp or just above it. Boosts along the ramp (following its bends), same rules as accel zones. Editor: drag the start/end/middle handles along the ramp; it reshapes with the ramp. |
| Skating | Low-friction surfaces in arenas (rails/halfpipes made of data streams). Same physics with different surface params. |
| Rocket / splash jump | Self-knockback on splash weapons. Key to Q3 feel. |
| Jump pads | Fixed launch arcs to a target point (Q3 `trigger_push` style). |
| Accel pads | Add velocity along the pad's direction, capped. |
| Walk (Alt / Option) | 33% of run speed (3.3 m/s). |
| Crouch (Shift) | Capsule halves to 0.9 m. Crouch-walk 25% (2.5 m/s). Can't stand up under low ceilings. |
| Slide | Press crouch on the ground at ≥ 6 m/s. Drag = 8·(10/speed)^1.3 m/s² (strong when slow, ~1 m/s² at 50 m/s), downhill gravity, light steering, ends at crouch speed. Jumping out: speed = max(min(speed, 10), speed × 0.5), e.g. 50 → 25, 15 → 10. |
| Crouch-jump | Crouching in the air pulls the legs up (feet +0.9 m, head stays): more clearance and hang time (+0.1 s on a flat jump). Landing crouched never starts a slide, so crouch-bhopping works. |
| Optional: dash / double jump | Only if third-person camera needs extra forgiveness. Decide after playtests. |

Third-person camera: spring arm with collision. Shots are aimed by a camera-center ray, and projectiles leave the
muzzle and converge on that point.

## Weapons (Q3-shaped arsenal, own spin)

Hacking-term names. Definitions and tuning live in `packages/game/src/combat/weapons.ts`.

| Slot | Name | Role | Notes |
|---|---|---|---|
| 1 | **Disintegrator** | Machine gun (start weapon) | Hitscan, 10 dmg / 0.143 s (70 dmg/s), **unlimited ammo**: you always have a ranged option |
| 2 | **Brute Force** | Nailgun (replaces shotgun; Q3 Team Arena / UT flak style) | 15 nails × 15 dmg |
| 3 | **Memory Leak** | Flamethrower (replaces grenade launcher) | Growing flames, burning floor patches for area denial, good vs swarms |
| 4 | **Packet Burst** | Rocket launcher | 100 direct + 100 splash (3.75 m). Looking down past -60° fires straight down for clean rocket jumps |
| 5 | **Live Wire** | Lightning-gun beam | 8 dmg / 0.05 s, chains to 3 nearby targets |
| 6 | **Kill Process** | Railgun | 100 dmg, pierces every target in line |
| 7 | **Buffer Overflow** | Plasma | Fast bolts, small splash (plasma climbing) |
| 8 | **Zero Day** | BFG | Slow orb, 200 dmg / 4.5 m blast. **Combo:** hit its core with Kill Process: 4× radius (18 m), 2× damage (400) |

**Melee** is its own button (F), usable any time (even stowed), not a gun slot. One melee weapon is
active at a time (swap with V for now; later inventory/upgrades):

| Name | Style | Damage | Notes |
|---|---|---|---|
| **Kill Switch** | Balanced, single target | 200 | 0.6 s |
| **Wiper** | Sweep, area | 50 to everything within 4 m | 0.7 s |
| **Kernel Panic** | Heavy, single target | 500 | 0.35 s windup, 1.5 s |

**Health (Q3 rules):** 100 standard, 200 max via bonus items (small health, mega health), armor up to 200
absorbing 2/3 of damage. No health decay. No fall damage, no impact damage. Own splash damage is 25%,
knockback is full (rocket jumps cost ~25 HP without armor). Weapon refire timers are per weapon (switching takes 0.15 s), so combos work. G stows the weapon
(camera centers behind the player). Pickups: health (+25 to 100), small health
(+5 to 200), mega health (+100 to 200), armor shard (+5), armor (+50), heavy armor (+100), weapons, ammo.

## Enemies

**Trash mobs** (found in every zone, die fast, sometimes swarm):
- **Bit Crawlers**: small walkers that charge and explode. Swarm fodder for splash and beam weapons.
- **Glitch Drones**: flyers that strafe and shoot slow projectiles. They punish standing still.
- **Sentinels**: slow walkers that shield nearby mobs. Kill them first. (Cut candidate.)

**Raid bosses** (one per arena, the arena is built around the fight):
- Very large, many hitboxes, several layers of **armor plates** you break to expose weak points underneath.
- 2–3 phases. Arena layout and movement pads change or open up between phases.
- Boss ideas (CS concept → mind concept):
  1. **The Garbage Collector** (Memory arena). A huge sweeping machine that "collects" platforms. Strip its
     intake plates to reach the core. The arena shrinks as it eats the floor.
  2. **Firewall / ICE Wyrm** (Security arena). A long segmented serpent made of firewall segments, circling a
     surf ring. Break segments to split it.
  3. **The Scheduler** (Kernel/time arena). A clockwork titan that time-slices the arena. Zones are active or
     frozen in turn. Armor rotates to face you.

## World structure

- **Hub**: the "Boot Sector", a safe space. The companion, the story board, and gates to the three routes.
- **3 connectors**: surf + platforming routes with light mob encounters. They double as streaming corridors.
- **3 arenas**: one raid boss each.
- **Final area**: unlocks after all three arenas. It can reuse a modified hub plus a final boss or encounter (scope dependent).

Areas can be done in any order. Each one gives a story fragment and unlocks the next part of the plot. Dialogue checks
`completedArenas` count, not specific order, so writing stays manageable.

## Story (skeleton, to be developed)

- **Opening:** she wakes in the Boot Sector. The companion (holographic AI drone) explains: you've been captured, your mind
  is inside the machine, and you get out by completing the Corporation's "missions".
- **Missions:** espionage. Each arena hides data the Corporation wants extracted.
- **Possible directions for a twist** (parked, not a priority):
  - The "missions" are extracting secrets from **her own mind**. The arenas are her memories, and the bosses are her
    own defenses.
  - The companion is a **copy of someone she knew**, or of herself, and its loyalties shift based on your choices.
  - The Corporation is a cover. Another captive is talking to you through the machine.
- **Choices:** 2–4 options per dialogue node through a dialogue wheel. Choices set flags that change companion lines and
  the ending (2 endings is plenty).
- **Budget:** ~3–5 short conversations per area. Tooling: Ink (`inkjs`). See tech.md.

## Art direction

- **Characters:** anime / gacha look. Cel shading (2–3 band toon ramp), inverted-hull outlines, rim light,
  expressive faces. Our own designs: concept art → generated 3D model → rigged → animated with self-recorded
  mocap. See [tech.md](tech.md#character--animation-pipeline).
- **World:** Tron × cyberpunk inside a mind. Dark bases with neon emissive edges, grids, flowing data lines,
  holograms. Built mostly from **procedural / kitbashed primitives with shader materials**. That keeps it cheap to
  author, small to download and fast to render.
- **CS-as-place motifs:** stack towers, heap piles, linked-list bridges, binary-tree platforms, packet streams as surf
  ramps, cache lines as speed lanes, firewalls as literal walls.
- **Post-processing:** bloom (essential for neon), tone mapping, light chromatic aberration on damage. Keep it cheap
  because performance is judged.
- **Soft-body / cloth:** visual only. Companion's ribbons, hair or skirt cloth, hanging banners and curtains in the hub,
  liquid "data" pools. WebGPU only and turned off if unsupported.

## Jam tracks

- **Genre track:** undecided between **Shooter & survival** and **Platformer**. Pick once the game's balance of
  combat vs. traversal is clear (one genre per entry).
- **Sponsor tracks:** aim for all three, using each sponsor's credits in the asset pipeline:
  - **fal.ai**: concept art, character turnarounds, textures, UI/key art
  - **Meshy AI**: character, enemy, boss and prop models (image-to-3D from our concept art)
  - **ElevenLabs**: companion voice, VO barks, SFX
- Check each tool's (and each fal.ai model's) license terms before shipping its output. The jam requires the terms to allow our use.

## Jam scoring lens

Judges weight **creativity, depth, fun, performance, visual fidelity** equally. Implications:
- Performance counts as much as visuals. Hold a 60 fps budget and target ≥45 fps median at 1080p.
- "Depth" favors systems that interact (movement × weapons × boss armor) over raw content count.
- First impression matters: playable quickly (<10 s target) and an intro that gets to movement fast.
