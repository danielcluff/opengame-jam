# Level Design Lab (bays 21+)

A companion to the [Garbage Collection workshop](garbage-collection-workshop.md): the workshop's bays are short
movement snippets; the lab's bays are whole rooms, each built around one idea borrowed from Quake (1996) or
Jedi Knight: Dark Forces II (1997) and turned toward this game (surf, portals, movers, flags, the neon mind-world).

Open it with `?zone=level-lab&save=off`. Same rules as the workshop: walk into a numbered cube on the selector
deck, the white cube at the end of a bay returns you, the orange cube behind the start leaves early, falling
respawns you at the bay entrance. Bays that use flags reset them when you enter (a flag trigger on the start deck).

The coordinate source is `scripts/gen-level-lab.ts` (`node scripts/gen-level-lab.ts`). Once a bay is hand-tuned in
the editor, patch the zone in place instead of regenerating it.

## What the research pointed at

Sources: Quake Wiki level pages (E1M1, E1M7, E1M8, E2M3, E2M6, E3M2, E3M4, E4M3 …) and frame grids sampled from
full Quake and Jedi Knight longplays.

**Quake** builds levels as small rule sets the player learns and then sees twisted:

- *Bait and trap.* The Vaults of Zin show the Silver Key across from the start; it only releases zombies. The
  reward you can see is the lure.
- *Pickup as trigger.* In E1M1, taking the nailgun kills the lights and opens a wall with a Grunt behind it.
- *Arena as weapon.* Chthon can't be shot to death: you lower the Electric Terminals onto him with buttons.
- *A rule for the whole level.* Ziggurat Vertigo runs at 1/8 gravity; every jump and fall in it is rebuilt
  around that one change.
- *Machines that ignore you.* The Dismal Oubliette's tower elevator never stops moving between floors; its
  finale is a slow lift down a deep shaft while things come at you.
- *Hub and spokes.* The Oubliette is four parts off one bridge above a pit; Crypt of Decay is a tower ringed
  by canals; the Elder God Shrine opens movable walls into shortcuts back to places you have been.
- *Secrets you see first.* Most secrets are visible from the main route (a ledge, a grate, a gap) and reached
  some other way; E3M4 hides a wind tunnel.
- *Deathmatch shapes.* DM3's crate maze and DM6's stacked layers: routes in three dimensions, items as anchors.

**Jedi Knight** builds places at a scale Quake never tried, and gives them a job:

- *Vertical cities.* Nar Shaddaa: towers above a void, conveyors carrying crates across it, a landing pad
  with only sky around it.
- *Change the machine to make the path.* On the fuel station you drain the fuel lines and then walk through them.
- *The level falls apart.* The Sulon Star's interior tilts more and more as it crashes; floors become walls.
- *Air as a road.* The Valley approach rides the airflows of mining exhaust ports.
- *Timed crossings.* Bridges that retract unless you are fast (Force Speed).
- *Water channels as routes.* Sulon's irrigation channels lead out of the compound and into Barons Hed.
- *Long elevators and huge shafts.* Gray industrial shafts with catwalks, seen from the middle.

## Bays

| Bay | Name | Borrowed from | Playtest beat |
| --- | --- | --- | --- |
| 21 | Lockstep Lift | Quake E2M6 tower elevator | A lift that never stops runs up a four-storey ring tower. Hop off at the right floor, fight across the balcony, catch it again; the exit bridge is on the roof. |
| 22 | Grounding Pylons | Quake E1M7 (Chthon's electrodes) | A core on an island in a hot pit, drones overhead. Four switches on the ring each drop a hanging pylon as a bridge. The room is the weapon: what if a pylon could land *on* something? |
| 23 | Bait Pedestal | Quake E3M2 (the Silver Key bait) | The exit is visible behind a shutter; a mega health sits on a pedestal. Taking it lifts the shutter and drops four alcove walls full of crawlers. |
| 24 | Blackout Armory | Quake E1M1 (nailgun lights-out) | Take the Packet Burst: the white lamps die, red emergency strips come on, two wall panels slide away. The exit switch is inside the ambush closet. |
| 25 | Exhaust Vents | JK Valley exhaust ports, Quake E3M4 wind tunnel | Drop onto a glowing vent grate and it throws you up to a duct. The duct's draft (frictionless floor) flings you across the shaft onto a second vent that lifts you to the exit. Miss and it's the hot floor. |
| 26 | Cargo Lanes | JK Nar Shaddaa docks | Five lanes of crates slide back and forth across a void between towers. Hop lane to lane (each a little higher) to the landing pad. Timing, not distance, is the test. |
| 27 | Fuel Line | JK fuel station (drain the lines) | A flooded channel: swim it at 5 m/s under drone fire, or take the rim catwalk past a crawler and spider to the pump house and pull the drain valve. Drained, the channel is a frictionless 24 m/s run. |
| 28 | Listing Deck | JK Sulon Star crash | Four corridor sections rolled 6°, 14°, 24°, 34°, loose crates sliding to the low side. Then the floor is past walking: a 55° hull plate you surf over a breach, dropping into the hangar. |
| 29 | Ziggurat Vertigo | Quake E1M8 (1/8 gravity) | A stepped temple in a hot moat. Each tier is too tall to jump; pads with very high arcs float you around and up it, enemies on the terraces, a mega health on top and a long pad back out. |
| 30 | Moat Keep | Quake E2M3 (tower ringed by canals) | A keep inside a moat. Front door: a switch on the bank runs a drawbridge out. Back door: swim under the north wall through a culvert into the flooded cellar (heavy armor). Climb ledges inside to the roof exit. |
| 31 | Layer Cake | Quake DM6 (stacked layers) | Three layers in one room: a ground floor with pillars, an L of shelves at 6 m (ramp or pad), a bridge at 12 m (pads). An item anchors each layer; crawler and drone waves keep you moving between them. |
| 32 | Block Maze | Quake DM3 (crate maze) | A seeded maze of blocks: 1.2 m ones you hop, 2.4 m ones you climb from a lower one, 4.5 m walls you go around. A corner pad reaches a catwalk over it all (heavy armor). Crawlers hunt inside. |
| 33 | Rush Bridge | JK Force Speed bridges | A switch runs a 44 m bridge out of the deck for 3 s, then pulls it back, dragging you with it. Walking pace is too slow; hit the kick pad (frictionless) and you cross at ~17 m/s. |
| 34 | Spoke Hub | Quake E2M6 (four parts off one bridge) | A disc over a pit with four door frames. Each door is a portal into a wing far away (jump, fight, lift, skate), each holding a key; each key drops one of the four rings sealing the exit. |
| 35 | Recursion | Portals | A corridor whose far end brings you back in at its start, markers repeating. The way out is a niche behind you on the first lap: its switch breaks the loop and a bridge appears past the far end. |
| 36 | Peepholes | Quake windows into the next arena | Room A's two high windows and its door are portals into room B, 90 m away. Scout B's perch, three enemies and the mega health before you step through. |
| 37 | Shaft Descent | Quake E2M6 finale lift | A slow 20 s lift down a 52 m shaft; drones and a crimson wake as you pass their depth. Ledges with health and armor if you step off; the exit is at the bottom. |
| 38 | Roundabout | JK Sulon channels | A closed skate halfpipe ring around an island with a boost on one side. Circle as long as you like and pick an exit over the lip: health west, heavy armor north (island pad), the finish east. |
| 39 | Crusher Hall | Quake crushers | Four crushers on their own rhythms stop 1.2 m above the floor: standing, you wait for each one; crouched, you pass straight under. |
| 40 | Glimpse | Quake secrets | The vault and its heavy armor are seen through a window 2 m up from the main route. The way in is a hole behind two crates near the end, with a pad over the vault wall; a pad in the vault throws you back out through the window. |
| 41 | Rooftops | JK Nar Shaddaa | Roof to roof over a deadly street: short hops, a pad up to a tower roof, a slide down its slope into a long jump, a beam, a drop to the last roof. |
| 42 | Helix | JK's giant shafts | A three-turn flat spiral (15 m radius, 38 m climb) around a core, drones circling outside, armor halfway. Falling off only costs the height. |
| 43 | Switchboard | Quake teleporter puzzles | Five closed rooms joined only by pads, each pad in the color of the room it leads to. A→D→B→E is the way; wrong turns lead back to A; C is a dead end that knows B. |
| 44 | Collapse | JK: the level falls apart | A bridge of 4 m tiles: stepping on one drops the one behind you (flag trigger + one-shot mover). Tile 7 is already gone: jump. The start deck raises them all again. |
| 45 | Crosswinds | Quake currents, JK channels | A frictionless channel over lava with low push zones alternating sideways and grip islands between. Steer against each push or hop it. |
| 46 | Overwatch | Quake DM perches | A tower with the long gun (Zero Day) over a walled courtyard of crawlers, drones and a tripod. Snipe, then a pad on the perch throws you over the yard to the exit, or fight through on foot. |
| 47 | Pillar Forest | JK caverns | 42 seeded pillars in a dim 50 m hall: cover everywhere, sightlines of a few meters, spiders and crawlers hunting between them. Exit in the far corner. |
| 48 | Tram | JK moving platforms | A car loops a track over the void. A bridge 1.3 m over the car sweeps you off unless you crouch, a beam on the far side unless you jump, and you jump off at station 2 as it passes. |
| 49 | Sprint Door | Quake timed doors | The switch is at the start, the door 44 m away stays open 5.2 s. Two knee-high hurdles: walk and you're stopped, hop them at speed and you make it. |
| 50 | Piston Alley | Quake pushers | Seven pistons on their own rhythms shove you across the lane into a lava trench. Glowing pockets against the wall between them are safe. |
| 51 | Surf Bowl | Quake DM round arenas | An octagon of 55° plates around a lava pit and a pillar with mega health. Drop in, kicks on four plates carry you around the wall, and the ride flings you up onto the north rim and the exit. The pillar is a jump off the wall. |
| 52 | Paternoster | JK industrial lifts | Six open cars on a never-stopping vertical loop (up the west side, over, down the east). Step on at the bottom, off at the armor ledge halfway or the top walkway; a crimson flier circles. |
| 53 | Piano Keys | Rhythm platforming | A 5×5 grid of columns rising and falling at different tempos, each row reaching higher. Hop up the rising notes to the ledge at 6.8 m. |
| 54 | Counterweight | JK lifts | Two linked lifts: stand on whichever is down and it rises while the other sinks. Ride A up (dead end), drop onto B, ride B to the exit side. |
| 55 | Alarm Vault | Quake: the prize changes the level | Taking the armor from the altar sets an alarm: the way in shuts, red lights, crawlers and a drone appear in the closets, and the north exit's shutter grinds open over 4 s. |
| 56 | Sneak | JK patrol yards | A dark yard where a drone and two crawlers walk a lit square beat (waypoints, short 8-9 m aggro). Crate stacks make dark lanes across it; mega health on the middle stack. |
| 57 | Wraparound | Portals | A room split by a wall; its east and west walls are one portal pair. Enter the east half, walk out east, come in on the west side to reach the exit. |
| 58 | Corkscrew | CS surf | A two-sided surf ramp spiraling two turns (29 m) down around a tower. A chute drops you onto a straight lead-in on the ridge; a runout and finish at the bottom. |
| 59 | Waterslide | JK Sulon flumes | A skate halfpipe snaking 17 m downhill through four bends, launching you into a long pool; steps out on the far side. |
| 60 | Fortify | Quake: the arena as a weapon | Walking in rebuilds the arena: seven cover blocks rise out of the floor, the gate slams, crawlers and drones arrive, health appears in the corners. |
| 61 | Pad Chain | Quake jump pads | Each pad lands you on the next: one step rides you up five ledges to the top. A side pad on ledge 2 detours to an armor perch and back into the chain. |
| 62 | Flood Room | Quake water levels | Drop into a sealed room; the valve floods it to 6.8 m and you swim up onto the ledge by the door near the ceiling. Water that starts hidden by a flag fills when the flag turns on. Keep ledges in water solid to the floor with their faces on fill-cell boundaries (1 m around the water's position), or the fill leaves a dry strip that drops swimmers. |
| 63 | Shaft Climb | Moving platforms | Fifteen platforms stacked 1.3 m apart up a shaft, each sliding across at its own tempo. Hop up the stack to the top ledge. |
| 64 | Bigger Inside | Portals | A 6 m hut whose front door opens into a 60 m hall 90 m away; the hall's far door lets you out of the hut's back. |
| 65 | Ski Jump | Physics | A frictionless in-run, a kicker, a ~22 m flight over a chasm onto a skate landing hill and outrun. |
| 66 | Data Highway | Long gauntlet | 260 m in five acts with checkpoints: a three-pad chain over the void, a crusher corridor (crouch), a piston lane over a lava trench, a ferry across a gap, then a drop onto a two-sided surf ramp down to the finish. |
| 67 | Freefall | JK's long drops | A 150 m dive down a shaft. Eight red kill panels at four depths all leave the same north-east column open, narrowing as you fall: at 50+ m/s you can only drift a meter or two, so you line up on the plank at the top and commit. Lands in a pool with a ledge out. |
| 68 | Long Surf | CS surf | A 250 m two-sided surf ramp snaking down 49 m from a 66 m start, with two ramp boosts. A steering rider holds 16-22 m/s to the finish. |
| 69 | Fling | Portal | Walk off a board 40 m up into a tube; at the bottom a floor portal turns the fall into a flat flight out of a wall portal at ~45 m/s, across a chasm onto a landing hill ~55 m away. |
| 70 | Convoy | JK chases | Three cars run 55-62 m over the void on one shared rhythm, each a step higher: when one waits at its end the next waits at its start, so you hop forward car to car and jump off the last onto the terminal. Drones escort. |
| 71 | Cannonball | Extreme pad | A barrel-ringed jump pad with a 100 m apex throws you 150 m to an island 60 m up, held by crawlers, with a mega health. Tracer rings mark the arc. |
| 72 | Velodrome | Banked skate oval | A closed halfpipe oval (straights 60 m, turns R 18) with boosts on both straights; a steering rider laps at ~24 m/s. Jump off the north turn's wall at speed onto the perch behind it. |
| 73 | Retreat | Rail shooter | Stepping onto the cart starts a 45 s, 150 m ride; crawler and drone waves on side ledges come for you. An idle rider is killed before the station; walk back over the start line to rearm. |
| 74 | Siege | Hold the room | Step on the plate: the way in slams shut and the exit grinds open over 30 s while crawlers pour out of two side pens and a drone circles. Pillars for cover, health and armor at each. Waves tuned down from a first try that dealt ~600 damage to an idle player; not yet tuned in a real fight. |
| 75 | Tightrope | Precision | A 0.8 m skate beam falling 50 m over 150 m. Any strafe input slides you off its edge at once; gusts from the east only shove you onto the corner, where you hang on as long as you don't touch the strafe keys. |
| 76 | Lift Fight | Elevator ambush | Step onto the open lift (flush in the yard) and it climbs 60 m in 25 s while three drone pairs attack; an idle rider arrives with ~4 HP. Fall off and the lift is gone until you rearm at the start. |
| 77 | Pinball | Skate table | A 30×50 m skate floor with six bumper posts whose kick zones fling you about. Be thrown into all three lit wall targets to raise the exit gate. Four test shots hit all three. |
| 78 | Bullet Train | Speed slalom | A launch zone fires you down a 280 m skate tube at ~40 m/s through five gates with one open lane each, then off a kicker over a chasm. At that speed turning does nothing and W blocks strafing: let go of W and strafe (~9 m/s sideways). A scripted rider does that and clears every gate and the jump. |
| 79 | Spire | Pad climb | Eight guided pads spiral up a 90 m tower at an 11 m radius (any closer and the hop between ledges clips the tower) while drones circle. The last ledge is above the crown: hop down onto it. |
| 80 | Cascade | Downhill sprint | 14 slabs zigzag down 70 m (5 m drops, 3 m gaps, ±3.2 m side to side). Running off each edge at full speed carries you onto the next; a straight line falls. |
| 81 | Halfpipe Leap | Skate gap | A boosted halfpipe drops 13 m and ends in mid-air; keep to its center and you fly a 14 m gap into a wider second halfpipe that runs out to the finish. |
| 82 | Sump | Quake underwater passages | Dive into a flooded pool, take the lit tunnel under the dam (an air pocket: water only fills cells open to the sky) into the second pool, and climb out onto the far ledge. |
| 83 | Ramp Ladder | Speed climb | One boost, then four skate shelves each 3 m higher, joined by kickers over 8 m gaps; the skate surface carries the speed all the way up. A second boost on every shelf made you overshoot everything. |
| 84 | Cover Dash | Run under fire | A 120 m yard with eight staggered cover walls (health behind every other one) under three drones on the far balcony; a side ramp climbs to it. Running the exposed edge lane costs about 30 HP. |
| 85 | Ziggurat | Climb under pressure | Six 1 m tiers of a stepped pyramid (1.2 m stalled a jumping climber) while crawlers pour down from the back of the top; the finish is on the summit. |

Portal notes from building 34/35: a link may lead back into its own zone (the renderer now draws the zone in such
views and hides the exit's own panel), and keep the space behind each exit portal empty: a view can show what's
behind its exit when the clip plane isn't available.

Movement notes from 41-45: on a frictionless floor, holding forward cancels a push against your heading within ~0.1 s
(Q3 ground acceleration), but a sideways push stays, so currents should push sideways. The capsule rides the edge
of a box like a surf ramp (state `surf`), which saves players from gaps beside floors; a kill plane just under the
floor top beside the edge (45) makes a lip deadly. Equal-height roof gaps of 5.5 m are already too far from a run.
Movers carry riders (48) and push the player out of their way (39, 50), but a push doesn't throw: make a
piston's stroke cross the whole lane if it should shove someone into a hazard.

Surf ramp notes from 58-59: the `surf` profile's base is on the curve and its ridge `halfWidth × tan(angle)` above
it, so put the curve that far below where riders should land. Riders dropping onto the first meter of a wedge hit
its end face: start the curve with a straight lead-in under the drop. Halfpipe bends of ±10 m over 14 m launch
riders over the wall at ~15 m/s; ±5 m with 3.5 m walls holds them.

Notes from 66-70: movers with the same `duration` and `wait` stay in step (they share the clock from zone load), so
hand-offs between moving platforms work if a car that should arrive while another leaves starts at its far end
with a reversed path. In free fall a player drifts only a meter or two per panel at 50+ m/s: make deep drops a
read-it-from-the-top choice, not a slalom. A floor portal to a wall portal converts a 40 m fall into ~45 m/s of
flat flight.

Notes from 71-75: on a beam narrower than the capsule, gusts push you only onto the corner (the edge holds you like a
surf ramp) while any strafe input throws you off. Accel zones fire again at every `runScript` call that starts inside
them, so test gusts in one script, not closed-loop 0.1 s steps. Movers with `mode: once` + a flag make one-shot set
pieces (a cart ride, a gate that closes behind you); a `flagTrigger` with `value: false` at the bay start rearms them.

Notes from 76-80: on a skate floor, holding W cancels strafe input entirely; release W to strafe. Gravity is strong:
a 5 m drop carries a runner only ~6 m forward, and air control can't stop an overshoot, so small landing targets
(2.5-4 m discs) need a run-up timed to within ~0.05 s. Prefer long slabs you can land on at speed. A player can't step
onto a mover's body even 0.2 m up: set lifts flush in a cutout.

Notes from 81-85: water fills only cells open to the sky, so a tunnel under a dam stays dry between two flooded
pools; offset the water's position by half a cell so whole-meter wall faces fall on cell edges (no dry strips).
`b.end` and a few other helpers own ids (`runout`, `finish`, `entry`, `checkpoint`): don't reuse them in a bay.
