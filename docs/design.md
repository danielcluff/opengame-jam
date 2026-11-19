# Game Design (working draft)

> Working title: **TBD** (placeholder: *Neon Synapse*). Everything here is a draft to argue with.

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
| Skating | Low-friction surfaces in arenas (rails/halfpipes made of data streams). Same physics with different surface params. |
| Rocket / splash jump | Self-knockback on splash weapons. Key to Q3 feel. |
| Jump pads | Fixed launch arcs to a target point (Q3 `trigger_push` style). |
| Accel pads | Add velocity along the pad's direction, capped. |
| Optional: dash / double jump | Only if third-person camera needs extra forgiveness. Decide after playtests. |

Third-person camera: spring arm with collision. Shots are aimed by a camera-center ray, and projectiles leave the
muzzle and converge on that point.

## Weapons (Q3-shaped arsenal, own spin)

The roles are borrowed from Q3. The names, looks and twists are ours, with a digital theme (all names are placeholders).

| Slot | Role | Placeholder name & twist |
|---|---|---|
| 1 | Melee / fallback | **Kill Switch**: energy blade, short lunge (movement tool) |
| 2 | Hitscan auto | **Pinger**: rapid hitscan, infinite ammo, low damage |
| 3 | Shotgun | **Packet Burst**: spread of packets |
| 4 | Splash / rocket | **Fork Bomb**: rockets that split on impact. Main rocket-jump tool |
| 5 | Beam | **Bus Line**: continuous lightning-style beam, chains between swarm enemies |
| 6 | Rail | **Root Access**: charged pierce shot. Strips boss armor plates |
| 7 | Plasma | **Overflow**: fast bouncing bolts, splash-climbing up walls |

Scope cut line: ship 4 weapons (Pinger, Packet Burst, Fork Bomb, Root Access) and add the others if time allows.
Pickups are placed in arenas (Q3 style), not a loadout screen.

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
