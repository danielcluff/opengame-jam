// Web Audio playback for sampled movement and weapons, and synthesized effects.


const samples = {
  hover: new URL('../../../../art/audio/first-pass/surf.hover.v3.wav', import.meta.url).href,
  breeze: new URL('../../../../art/audio/first-pass/speed.wind.v5.wav', import.meta.url).href,
  footstep: new URL('../../../../art/audio/second-pass/step.deck.v3.mp3', import.meta.url).href,
  waterWalk: new URL('../../../../art/audio/current-batch/water.walk-A.mp3', import.meta.url).href,
  waterRun: new URL('../../../../art/audio/current-batch/water.run-B-mix.mp3', import.meta.url).href,
  landing: new URL('../../../../art/audio/current-batch/land.soft-C.mp3', import.meta.url).href,
  surfImpact: new URL('../../../../art/audio/tone-batch/player.low-B.mp3', import.meta.url).href,
  amberFire: new URL('../../../../art/audio/crisp-batch/amber.fire-B.mp3', import.meta.url).href,
  railFire: new URL('../../../../art/audio/melt-batch/rail.fire-B.mp3', import.meta.url).href,
  railImpact: new URL('../../../../art/audio/sear-batch/rail.impact-A.mp3', import.meta.url).href,
  moverRun: new URL('../../../../art/audio/melt-batch/mover.run-C.wav', import.meta.url).href,
  emberBeam: new URL('../../../../art/audio/melt-batch/ember.fire-C.wav', import.meta.url).href,
  emberMelt: new URL('../../../../art/audio/sear-batch/ember.impact-B.wav', import.meta.url).href,
  emberSlamSplashA: new URL('../../../../art/audio/slam-batch/ember.slam.splash-A.mp3', import.meta.url).href,
  emberSlamSplashB: new URL('../../../../art/audio/slam-batch/ember.slam.splash-B.mp3', import.meta.url).href,
  emberSlamClunkA: new URL('../../../../art/audio/slam-batch/ember.slam.clunk-A.mp3', import.meta.url).href,
  emberSlamClunkC: new URL('../../../../art/audio/slam-batch/ember.slam.clunk-C.mp3', import.meta.url).href,
  emberGlassCrackA: new URL('../../../../art/audio/slam-batch/ember.glass.crack-A.mp3', import.meta.url).href,
  emberGlassCrackB: new URL('../../../../art/audio/slam-batch/ember.glass.crack-B.mp3', import.meta.url).href,
  emberGlassCrackC: new URL('../../../../art/audio/slam-batch/ember.glass.crack-C.mp3', import.meta.url).href,
  emberWake: new URL('../../../../art/audio/melt-batch/ember.wake-A.mp3', import.meta.url).href,
  emberDefeat: new URL('../../../../art/audio/roar-batch/ember.defeat-A.mp3', import.meta.url).href,
  mechanicalFallB: new URL('../../../../art/audio/sear-batch/enemy.fall.mechanical-B.mp3', import.meta.url).href,
  mechanicalFallC: new URL('../../../../art/audio/sear-batch/enemy.fall.mechanical-C.mp3', import.meta.url).href,
  amberImpact: new URL('../../../../art/audio/clink-batch/amber.impact-B.mp3', import.meta.url).href,
  leakSplat: new URL('../../../../art/audio/acid-batch/leak.splat-A.mp3', import.meta.url).href,
  leakStream: new URL('../../../../art/audio/gator-batch/leak.idea2-B.wav', import.meta.url).href,
  waterEnter: new URL('../../../../art/audio/gator-batch/water.enter-A.mp3', import.meta.url).href,
  hubShieldHit: new URL('../../../../art/audio/shape-batch/player.low-B.mp3', import.meta.url).href,
  spiderTrack: new URL('../../../../art/audio/tone-batch/player.low-A.mp3', import.meta.url).href,
  bowlShatter: new URL('../../../../art/audio/rumble-batch/bowl.shatter-A.mp3', import.meta.url).href,
  bowlDrain: new URL('../../../../art/audio/rumble-batch/bowl.drain-B.mp3', import.meta.url).href,
  leakPatch: new URL('../../../../art/audio/slate-batch/leak.patch-B.wav', import.meta.url).href,
  emberFlight: new URL('../../../../art/audio/slate-batch/ember.flight-A.wav', import.meta.url).href,
  emberArmor: new URL('../../../../art/audio/slate-batch/ember.armor1-A.mp3', import.meta.url).href,
  pressDistant: new URL('../../../../art/audio/slate-batch/press.distant-C.mp3', import.meta.url).href,
  catwalkDrop: new URL('../../../../art/audio/shale-batch/catwalk.drop-B.wav', import.meta.url).href,
  enemyDebris: new URL('../../../../art/audio/shale-batch/enemy.debris-A.mp3', import.meta.url).href,
  padLaunch: new URL('../../../../art/audio/hush-batch/boost.enter-C.mp3', import.meta.url).href,
  boostEnter: new URL('../../../../art/audio/velvet-batch/boost.enter-A.mp3', import.meta.url).href,
  droneHover: new URL('../../../../art/audio/bounce-batch/drone.hover-C-octave.wav', import.meta.url).href,
  cubeImpact: new URL('../../../../art/audio/shape-batch/player.low-B.mp3', import.meta.url).href,
  cubeBounce: new URL('../../../../art/audio/shape-batch/player.low-C.mp3', import.meta.url).href,
  disintegratorCharge: new URL('../../../../art/audio/reactor-batch/disintegrator.charge-B.mp3', import.meta.url).href,
  disintegratorBeam: new URL('../../../../art/audio/skyfall-batch/disintegrator.beam-A.wav', import.meta.url).href,
  explosionBig: new URL('../../../../art/audio/aftermath-batch/explosion.big-A.mp3', import.meta.url).href,
  explosionPrelude: new URL('../../../../art/audio/aftermath-batch/explosion.prelude-A.mp3', import.meta.url).href,
  armorHit: new URL('../../../../art/audio/blast-batch/armor.hit-A.mp3', import.meta.url).href,
  shardFire: new URL('../../../../art/audio/vial-batch/shard.fire-B.mp3', import.meta.url).href,
  seahorseFire: new URL('../../../../art/audio/equip-batch/weapon.draw.2-A.mp3', import.meta.url).href,
  shardSkip: new URL('../../../../art/audio/clink-batch/shard.skip-A.mp3', import.meta.url).href,
  organicFallA: new URL('../../../../art/audio/clink-batch/enemy.fall.organic-A.mp3', import.meta.url).href,
  organicFallB: new URL('../../../../art/audio/clink-batch/enemy.fall.organic-B.mp3', import.meta.url).href,
  organicFallC: new URL('../../../../art/audio/clink-batch/enemy.fall.organic-C.mp3', import.meta.url).href,
  shardImpact: new URL('../../../../art/audio/blast-batch/shard.impact-C.mp3', import.meta.url).href,
  doorClose: new URL('../../../../art/audio/transit-batch/door.close-C-contact.mp3', import.meta.url).href,
  doorOpen: new URL('../../../../art/audio/motion-batch/door.open-C.mp3', import.meta.url).href,
  switchPress: new URL('../../../../art/audio/transit-batch/switch.press-A.mp3', import.meta.url).href,
  teleport: new URL('../../../../art/audio/feedback-batch/teleport.pass-C.mp3', import.meta.url).href,
  terminal: new URL('../../../../art/audio/transit-batch/checkpoint.set-C.mp3', import.meta.url).href,
  enemyAlert: new URL('../../../../art/audio/feedback-batch/enemy.alert-A.mp3', import.meta.url).href,
  machineWarning: new URL('../../../../art/audio/pulse-batch/enemy.warning-B.mp3', import.meta.url).href,
  weaponPickup: new URL('../../../../art/audio/material-batch/pickup.weapon-B.mp3', import.meta.url).href,
  weaponDraw: new URL('../../../../art/audio/coupling-batch/weapon.draw.1-A.mp3', import.meta.url).href,
  weaponEmpty: new URL('../../../../art/audio/tone-batch/weapon.empty-B.mp3', import.meta.url).href,
  armorPickup: new URL('../../../../art/audio/field-batch/pickup.armor-C.mp3', import.meta.url).href,
  ammoPickup: new URL('../../../../art/audio/field-batch/pickup.ammo-C.mp3', import.meta.url).href,
  healthPickup: new URL('../../../../art/audio/clink-batch/pickup.health-A.mp3', import.meta.url).href,
  playerImpact: new URL('../../../../art/audio/material-batch/player.hurt.impact-C.mp3', import.meta.url).href,
  hitConfirm: new URL('../../../../art/audio/material-batch/confirm.hit-A.mp3', import.meta.url).href,
  creatureDownA: new URL('../../../../art/audio/organic-batch/enemy.burst.biological-A.mp3', import.meta.url).href,
  creatureDownB: new URL('../../../../art/audio/organic-batch/enemy.burst.biological-B.mp3', import.meta.url).href,
  creatureDownC: new URL('../../../../art/audio/organic-batch/enemy.burst.biological-C.mp3', import.meta.url).href,
  crawlerWarning: new URL('../../../../art/audio/energy-batch/crawler.fuse-B.mp3', import.meta.url).href,
  crawlerBurst: new URL('../../../../art/audio/energy-batch/crawler.blast-B.mp3', import.meta.url).href,
  walkerStep: new URL('../../../../art/audio/energy-batch/walker.step-A.mp3', import.meta.url).href,
  crawlerStepB: new URL('../../../../art/audio/signal-batch/crawler.step-B.mp3', import.meta.url).href,
  spiderStep: new URL('../../../../art/audio/synth-batch/spider.step-B.mp3', import.meta.url).href,
  crawlerStepC: new URL('../../../../art/audio/signal-batch/crawler.step-C.mp3', import.meta.url).href,
  deathOnset: new URL('../../../../art/audio/signal-batch/death.snap-A.mp3', import.meta.url).href,
  deathScreamA: new URL('../../../../art/audio/voice/chloe-exertion-01/die-A.mp3', import.meta.url).href,
  deathScreamD: new URL('../../../../art/audio/voice/chloe-exertion-01/die-D.mp3', import.meta.url).href,
  // Chloe void-fall death screams (terrified build, no words) used when falling through a kill plane.
  voidScreamB: new URL('../../../../art/audio/voice/chloe-void-scream-01/void_scream-B.mp3', import.meta.url).href,
  voidScreamC: new URL('../../../../art/audio/voice/chloe-void-scream-01/void_scream-C.mp3', import.meta.url).href,
  voidScreamD: new URL('../../../../art/audio/voice/chloe-void-scream-01/void_scream-D.mp3', import.meta.url).href,
  hitGrunt02C: new URL('../../../../art/audio/voice/saved/hit-C.mp3', import.meta.url).href,
  hitGrunt03D: new URL('../../../../art/audio/voice/saved/hit-AHH-D.mp3', import.meta.url).href,
  hitGrunt04B: new URL('../../../../art/audio/voice/saved/hit-short-B.mp3', import.meta.url).href,
  hitGrunt04D: new URL('../../../../art/audio/voice/saved/hit-short-D.mp3', import.meta.url).href,
  grantSurf1: new URL('../../../../art/audio/voice/grant-wake-01/01-hint_surf_1.mp3', import.meta.url).href,
  grantSurf2: new URL('../../../../art/audio/voice/grant-wake-01/02-hint_surf_2.mp3', import.meta.url).href,
  grantSurf3: new URL('../../../../art/audio/voice/grant-wake-01/03-hint_surf_3.mp3', import.meta.url).href,
  grantSurfJump: new URL('../../../../art/audio/voice/grant-wake-01/04-hint_surf_jump.mp3', import.meta.url).href,
  grantSurfTurn: new URL('../../../../art/audio/voice/grant-wake-01/05-hint_surf_turn.mp3', import.meta.url).href,
  grantBhop: new URL('../../../../art/audio/voice/grant-wake-01/06-hint_bhop.mp3', import.meta.url).href,
  grantBhopEnd: new URL('../../../../art/audio/voice/grant-wake-01/07-bhop_end.mp3', import.meta.url).href,
  grantArmory: new URL('../../../../art/audio/voice/grant-wake-01/08-hint_armory.mp3', import.meta.url).href,
  grantDrones: new URL('../../../../art/audio/voice/grant-wake-01/09-hint_drones.mp3', import.meta.url).href,
  grantBrokenDrone: new URL('../../../../art/audio/voice/grant-wake-01/10-armory_broken_drone.mp3', import.meta.url).href,
  grantCrouch: new URL('../../../../art/audio/voice/grant-wake-01/11-tut_crouch.mp3', import.meta.url).href,
  grantHallPortal: new URL('../../../../art/audio/voice/grant-wake-01/12-hint_hall_portal.mp3', import.meta.url).href,
  grantHubGate: new URL('../../../../art/audio/voice/grant-hub-01/01-hub_gate_hint.mp3', import.meta.url).href,
  grantHeadToGc: new URL('../../../../art/audio/voice/grant-hub-02/01-head_to_gc.mp3', import.meta.url).href,
  grantGcRocketPrompt: new URL('../../../../art/audio/voice/grant-hub-02/02-gc_rocket_prompt.mp3', import.meta.url).href,
  grantHeadToArmory: new URL('../../../../art/audio/voice/grant-hub-03/02-head_to_armory.mp3', import.meta.url).href,
  grantBarkGatesClearedInjured: new URL('../../../../art/audio/voice/grant-hub-03/01-bark_gates_cleared_injured.mp3', import.meta.url).href,
  // Garbage Collection companion lines (arrival cutscene, path reveal, checkpoint cutscene, stream ride bark).
  grantGcArrival1: new URL('../../../../art/audio/voice/grant-gc-01/01-gc_arrival_1.mp3', import.meta.url).href,
  grantGcArrival2: new URL('../../../../art/audio/voice/grant-gc-01/02-gc_arrival_2.mp3', import.meta.url).href,
  grantGcArrival3: new URL('../../../../art/audio/voice/grant-gc-01/03-gc_arrival_3.mp3', import.meta.url).href,
  grantGcPathReveal: new URL('../../../../art/audio/voice/grant-gc-01/04-gc_path_reveal.mp3', import.meta.url).href,
  grantGcCheckpoint: new URL('../../../../art/audio/voice/grant-gc-01/05-gc_checkpoint.mp3', import.meta.url).href,
  grantGcStreamRide: new URL('../../../../art/audio/voice/grant-gc-01/06-gc_stream_ride.mp3', import.meta.url).href,
  grantGcWeaponPlatform: new URL('../../../../art/audio/voice/grant-gc-02/01-gc_weapon_platform.mp3', import.meta.url).href,
  grantGcFloatingPlatforms: new URL('../../../../art/audio/voice/grant-gc-03/01-gc_floating_platforms.mp3', import.meta.url).href,
  grantBarkGateOne: new URL('../../../../art/audio/voice/grant-hub-01/02-bark_gate_one.mp3', import.meta.url).href,
  grantBarkGateTwo: new URL('../../../../art/audio/voice/grant-hub-01/03-bark_gate_two.mp3', import.meta.url).href,
  grantBarkGatesCleared: new URL('../../../../art/audio/voice/grant-hub-01/04-bark_gates_cleared.mp3', import.meta.url).href,
  grantBarkKillClean: new URL('../../../../art/audio/voice/grant-barks-01/01-kill_clean.mp3', import.meta.url).href,
  grantBarkKillTerminated: new URL('../../../../art/audio/voice/grant-barks-01/02-kill_terminated.mp3', import.meta.url).href,
  grantBarkKillOneless: new URL('../../../../art/audio/voice/grant-barks-01/03-kill_oneless.mp3', import.meta.url).href,
  grantBarkKillNiceshot: new URL('../../../../art/audio/voice/grant-barks-01/04-kill_niceshot.mp3', import.meta.url).href,
  grantBarkKillGone: new URL('../../../../art/audio/voice/grant-barks-01/05-kill_gone.mp3', import.meta.url).href,
  grantBarkKillDeleted: new URL('../../../../art/audio/voice/grant-barks-01/06-kill_deleted.mp3', import.meta.url).href,
  grantBarkLowFragmenting: new URL('../../../../art/audio/voice/grant-barks-01/07-low_fragmenting.mp3', import.meta.url).href,
  grantBarkLowIntegrity: new URL('../../../../art/audio/voice/grant-barks-01/08-low_integrity.mp3', import.meta.url).href,
  grantBarkLowCareful: new URL('../../../../art/audio/voice/grant-barks-01/09-low_careful.mp3', import.meta.url).href,
  grantBarkSurfSight: new URL('../../../../art/audio/voice/grant-barks-01/10-surf_sight.mp3', import.meta.url).href,
  grantBarkSurfRide: new URL('../../../../art/audio/voice/grant-barks-01/11-surf_ride.mp3', import.meta.url).href,
  grantBarkSurfDatafly: new URL('../../../../art/audio/voice/grant-barks-01/12-surf_datafly.mp3', import.meta.url).href,
  grantBarkSurfFun: new URL('../../../../art/audio/voice/grant-barks-01/13-surf_fun.mp3', import.meta.url).href,
  grantBarkJumpLaunch: new URL('../../../../art/audio/voice/grant-barks-01/14-jump_launch.mp3', import.meta.url).href,
  grantBarkJumpClean: new URL('../../../../art/audio/voice/grant-barks-01/15-jump_clean.mp3', import.meta.url).href,
  grantBarkJumpAir: new URL('../../../../art/audio/voice/grant-barks-01/16-jump_air.mp3', import.meta.url).href,
  grantBarkJumpEasy: new URL('../../../../art/audio/voice/grant-barks-01/17-jump_easy.mp3', import.meta.url).href,
  grantBarkBossGc: new URL('../../../../art/audio/voice/grant-barks-01/18-boss_gc.mp3', import.meta.url).href,
  grantBarkCreatureAwake: new URL('../../../../art/audio/voice/grant-barks-01/19-creature_awake.mp3', import.meta.url).href,
  grantBarkEmberclawWake: new URL('../../../../art/audio/voice/grant-emberclaw-01/01-emberclaw_wake.mp3', import.meta.url).href,
  grantBarkEmberclawHull: new URL('../../../../art/audio/voice/grant-emberclaw-02/01-emberclaw_hull.mp3', import.meta.url).href,
  grantBarkEmberclawBeam: new URL('../../../../art/audio/voice/grant-emberclaw-02/02-emberclaw_beam.mp3', import.meta.url).href,
  grantBarkEmberclawEyeShield: new URL('../../../../art/audio/voice/grant-emberclaw-02/03-emberclaw_eye_shield.mp3', import.meta.url).href,
  grantBarkEmberclawShellBroken: new URL('../../../../art/audio/voice/grant-emberclaw-02/04-emberclaw_shell_broken.mp3', import.meta.url).href,
  grantBarkEmberclawHighGround: new URL('../../../../art/audio/voice/grant-emberclaw-03/01-emberclaw_high_ground.mp3', import.meta.url).href,
  grantBarkRespawnFirst: new URL('../../../../art/audio/voice/grant-barks-01/20-respawn_first.mp3', import.meta.url).href,
  grantBarkRespawnRebuild: new URL('../../../../art/audio/voice/grant-barks-01/21-respawn_rebuild.mp3', import.meta.url).href,
  grantBarkRespawnHabit: new URL('../../../../art/audio/voice/grant-barks-01/22-respawn_habit.mp3', import.meta.url).href,
  grantBarkRespawnOnline: new URL('../../../../art/audio/voice/grant-barks-01/23-respawn_online.mp3', import.meta.url).href,
  grantBarkRespawnRestored: new URL('../../../../art/audio/voice/grant-barks-01/24-respawn_restored.mp3', import.meta.url).href,
  grantBarkEnterConn1Lane: new URL('../../../../art/audio/voice/grant-barks-01/25-enter_conn1_lane.mp3', import.meta.url).href,
  grantBarkEnterConn1Back: new URL('../../../../art/audio/voice/grant-barks-01/26-enter_conn1_back.mp3', import.meta.url).href,
  grantBarkEnterArenaBig: new URL('../../../../art/audio/voice/grant-barks-01/27-enter_arena_big.mp3', import.meta.url).href,
  grantBarkEnterArenaAgain: new URL('../../../../art/audio/voice/grant-barks-01/28-enter_arena_again.mp3', import.meta.url).href,
  grantAggroSpotted: new URL('../../../../art/audio/voice/grant-aggro-01/01-aggro_spotted.mp3', import.meta.url).href,
  grantAggroComing: new URL('../../../../art/audio/voice/grant-aggro-01/02-aggro_coming.mp3', import.meta.url).href,
  grantAggroAnother: new URL('../../../../art/audio/voice/grant-aggro-01/03-aggro_another.mp3', import.meta.url).href,
  grantAggroAttacked: new URL('../../../../art/audio/voice/grant-aggro-01/04-aggro_attacked.mp3', import.meta.url).href,
  grantAggroInbound: new URL('../../../../art/audio/voice/grant-aggro-01/05-aggro_inbound.mp3', import.meta.url).href,
  grantAggroSeen: new URL('../../../../art/audio/voice/grant-aggro-01/06-aggro_seen.mp3', import.meta.url).href,
  grantAggroCompany: new URL('../../../../art/audio/voice/grant-aggro-01/07-aggro_company.mp3', import.meta.url).href,
  grantAggroHostiles: new URL('../../../../art/audio/voice/grant-aggro-01/08-aggro_hostiles.mp3', import.meta.url).href,
  grantAggroWatchBack: new URL('../../../../art/audio/voice/grant-aggro-01/09-aggro_watch_back.mp3', import.meta.url).href,
  grantAggroContact: new URL('../../../../art/audio/voice/grant-aggro-01/10-aggro_contact.mp3', import.meta.url).href,
  grantCut1: new URL('../../../../art/audio/voice/grant-cutscene-01/01-hub_intro_1.mp3', import.meta.url).href,
  grantCut2: new URL('../../../../art/audio/voice/grant-cutscene-01/02-hub_intro_2.mp3', import.meta.url).href,
  grantCut3: new URL('../../../../art/audio/voice/grant-cutscene-01/03-hub_intro_3.mp3', import.meta.url).href,
  grantCut4: new URL('../../../../art/audio/voice/grant-cutscene-01/04-hub_intro_4.mp3', import.meta.url).href,
  grantCut4Short: new URL('../../../../art/audio/voice/grant-cutscene-01/13-hub_intro_4_short.mp3', import.meta.url).href,
  grantCut5: new URL('../../../../art/audio/voice/grant-cutscene-01/05-hub_intro_5.mp3', import.meta.url).href,
  grantCut6: new URL('../../../../art/audio/voice/grant-cutscene-01/06-hub_intro_6.mp3', import.meta.url).href,
  grantCut7: new URL('../../../../art/audio/voice/grant-cutscene-01/07-hub_intro_7.mp3', import.meta.url).href,
  grantCut8: new URL('../../../../art/audio/voice/grant-cutscene-01/08-hub_intro_8.mp3', import.meta.url).href,
  grantCut9: new URL('../../../../art/audio/voice/grant-cutscene-01/09-hub_bottom_1.mp3', import.meta.url).href,
  grantCut10: new URL('../../../../art/audio/voice/grant-cutscene-01/10-hub_bottom_2.mp3', import.meta.url).href,
  grantCut11: new URL('../../../../art/audio/voice/grant-cutscene-01/11-hub_armory_1.mp3', import.meta.url).href,
  grantCut12: new URL('../../../../art/audio/voice/grant-cutscene-01/12-hub_armory_2.mp3', import.meta.url).href,
  chloeCut1: new URL('../../../../art/audio/voice/chloe-cutscene-01/01-player_what_place.mp3', import.meta.url).href,
  chloeCut2: new URL('../../../../art/audio/voice/chloe-cutscene-01/02-player_who.mp3', import.meta.url).href,
  chloeCut3: new URL('../../../../art/audio/voice/chloe-cutscene-01/03-player_null_syndicate.mp3', import.meta.url).href,
  chloeCut4: new URL('../../../../art/audio/voice/chloe-cutscene-01/04-player_if_not.mp3', import.meta.url).href,
  chloeCut5: new URL('../../../../art/audio/voice/chloe-cutscene-01/05-player_what_do.mp3', import.meta.url).href,
  // Chloe surf enjoyment vocals: short laugh takes C/D, short giggles A-D, the kept original Surf Giggle A and Surf Woo D.
  surfLaughShortC: new URL('../../../../art/audio/voice/chloe-surf-02/surf_laugh_short-C.mp3', import.meta.url).href,
  surfLaughShortD: new URL('../../../../art/audio/voice/chloe-surf-02/surf_laugh_short-D.mp3', import.meta.url).href,
  surfGiggleShortA: new URL('../../../../art/audio/voice/chloe-surf-02/surf_giggle_short-A.mp3', import.meta.url).href,
  surfGiggleShortB: new URL('../../../../art/audio/voice/chloe-surf-02/surf_giggle_short-B.mp3', import.meta.url).href,
  surfGiggleShortC: new URL('../../../../art/audio/voice/chloe-surf-02/surf_giggle_short-C.mp3', import.meta.url).href,
  surfGiggleShortD: new URL('../../../../art/audio/voice/chloe-surf-02/surf_giggle_short-D.mp3', import.meta.url).href,
  surfGiggleA: new URL('../../../../art/audio/voice/chloe-surf-01/surf_giggle-A.mp3', import.meta.url).href,
  surfWooD: new URL('../../../../art/audio/voice/chloe-surf-woo-01/surf_woo-D.mp3', import.meta.url).href,
  respawn: new URL('../../../../art/audio/shape-batch/respawn.form-C.mp3', import.meta.url).href,
  playerDerez: new URL('../../../../art/audio/energy-batch/death.derez-A.mp3', import.meta.url).href,
  packetFire: new URL('../../../../art/audio/first-pass/packet.fire.mp3', import.meta.url).href,
  packetFlight: new URL('../../../../art/audio/first-pass/packet.flight.v5.wav', import.meta.url).href,
  packetImpact: new URL('../../../../art/audio/first-pass/packet.impact.mp3', import.meta.url).href,
  bufferFire: new URL('../../../../art/audio/first-pass/buffer.fire.v2.mp3', import.meta.url).href,
  bufferFlight: new URL('../../../../art/audio/first-pass/buffer.flight.v8.wav', import.meta.url).href,
  bufferImpact: new URL('../../../../art/audio/first-pass/buffer.impact.v2.mp3', import.meta.url).href,
};

type Sample = keyof typeof samples;
const creatureDownSamples = ['creatureDownA', 'creatureDownB', 'creatureDownC'] as const;
const deathScreamSamples = ['deathScreamA', 'deathScreamD'] as const;
/** Chloe's terrified void-fall screams (takes B, C, D) for falling through a kill plane. */
const voidScreamSamples = ['voidScreamB', 'voidScreamC', 'voidScreamD'] as const;
const hitGruntSamples = ['hitGrunt02C', 'hitGrunt03D', 'hitGrunt04B', 'hitGrunt04D'] as const;
/** Chloe surf enjoyment pool: short laugh C/D, short giggles A–D, Surf Giggle A and Surf Woo D. */
const surfVocalSamples = ['surfLaughShortC', 'surfLaughShortD', 'surfGiggleShortA', 'surfGiggleShortB', 'surfGiggleShortC', 'surfGiggleShortD', 'surfGiggleA', 'surfWooD'] as const;
/** Voiced dialogue barks for the wake-chamber speech triggers and armory broken-drone line (Grant). */
const voiceLineSamples: Record<string, Sample> = {
  hint_surf_1: 'grantSurf1',
  hint_surf_2: 'grantSurf2',
  hint_surf_3: 'grantSurf3',
  hint_surf_jump: 'grantSurfJump',
  hint_surf_turn: 'grantSurfTurn',
  hint_bhop: 'grantBhop',
  bhop_end: 'grantBhopEnd',
  hint_armory: 'grantArmory',
  hint_drones: 'grantDrones',
  armory_broken_drone: 'grantBrokenDrone',
  tut_crouch: 'grantCrouch',
  hint_hall_portal: 'grantHallPortal',
  hub_gate_hint: 'grantHubGate',
  head_to_gc: 'grantHeadToGc',
  head_to_armory: 'grantHeadToArmory',
  gc_rocket_prompt: 'grantGcRocketPrompt',
  gc_path_reveal: 'grantGcPathReveal',
  gc_stream_ride: 'grantGcStreamRide',
  gc_weapon_platform: 'grantGcWeaponPlatform',
  gc_floating_platforms: 'grantGcFloatingPlatforms',
};
/** Grant's enemy callouts: the ten random `bark_aggro` variants, keyed by their exact Ink text. */
const aggroLineSamples: Record<string, Sample> = {
  "You've been spotted.": 'grantAggroSpotted',
  "They're coming your way.": 'grantAggroComing',
  "Oh, here's another one.": 'grantAggroAnother',
  "You're under attack.": 'grantAggroAttacked',
  'Enemy inbound.': 'grantAggroInbound',
  "They've seen you.": 'grantAggroSeen',
  "We've got company.": 'grantAggroCompany',
  'Hostiles inbound.': 'grantAggroHostiles',
  'Watch your back.': 'grantAggroWatchBack',
  'Contact.': 'grantAggroContact',
};
/** Conversation cutscene lines (Grant and Chloe; hub_intro, hub_bottom_arrival, hub_armory_dialog, gc_arrival, gc_checkpoint), keyed by exact Ink text. */
const cutsceneLineSamples: Record<string, Sample> = {
  "We've arrived at Garbage Collection.": 'grantGcArrival1',
  "Over there is the center core, that's all backed up. We need to find our way over there and clean it out.": 'grantGcArrival2',
  'The giant weapon platform next to it should do the trick.': 'grantGcArrival3',
  "We're almost there! Once we're on the stream it will take us the rest of the way.": 'grantGcCheckpoint',
  "You're finally here. Don't rush, your mind is still adjusting.": 'grantCut1',
  "Your mind is inside the mainframe of Evermind's security system. You've been uploaded to subvert the system and grant access to the Null Syndicate.": 'grantCut2',
  'I am the Terminal Operator for Null Syndicate. You can call me t0ns.': 'grantCut3',
  'A criminal organization that specializes in cyber hacking. Your body has been abducted and your consciousness connected to the mainframe of Evermind.': 'grantCut4',
  'A criminal organization that specializes in cyber hacking.': 'grantCut4Short',
  "The security system has corrupted our processes and we needed someone disposable to get things under control. Succeed and you'll earn your freedom.": 'grantCut5',
  'I suppose you can sit there until your body dies of thirst.': 'grantCut6',
  "First things first, we need to get up to Central Processing. My programs are running out of control up there and need to be reset. I'll guide you along the way.": 'grantCut7',
  "When you're ready, head through that door over there.": 'grantCut8',
  "Up there is the door to Central Processing. Once we go through, we'll have to deal with more rogue processes, so get ready for a fight.": 'grantCut9',
  "Clear out the enemies and I'll be able to regain some control over the area.": 'grantCut10',
  "Now that you're better equipped, we can open the way to Garbage Collection.": 'grantCut11',
  'The system is flooded with useless data and needs to be reset.': 'grantCut12',
  // Chloe — player lines in hub_intro ("What do you want me to do?" is reused in the Defiance route and Goal choice).
  'What is this place?': 'chloeCut1',
  'Who are you?': 'chloeCut2',
  'Null Syndicate?': 'chloeCut3',
  "And if I don't?": 'chloeCut4',
  'What do you want me to do?': 'chloeCut5',
};
/** Grant's general event barks (kill, low health, surf, jump, boss wake, creature wake, respawn, placeholder zone enter barks), keyed by exact Ink text. */
const barkLineSamples: Record<string, Sample> = {
  "Clean.": 'grantBarkKillClean',
  "Process terminated.": 'grantBarkKillTerminated',
  "That's one less.": 'grantBarkKillOneless',
  "Nice shot.": 'grantBarkKillNiceshot',
  "Gone.": 'grantBarkKillGone',
  "Deleted.": 'grantBarkKillDeleted',
  "You're fragmenting.": 'grantBarkLowFragmenting',
  "Integrity's low, get some cover.": 'grantBarkLowIntegrity',
  "Careful, you're coming apart.": 'grantBarkLowCareful',
  "Oh, now that's a sight.": 'grantBarkSurfSight',
  "I do love a good ride.": 'grantBarkSurfRide',
  "Look at that data fly.": 'grantBarkSurfDatafly',
  "Now this is the fun part.": 'grantBarkSurfFun',
  "Nice launch.": 'grantBarkJumpLaunch',
  "Clean line.": 'grantBarkJumpClean',
  "Good air.": 'grantBarkJumpAir',
  "Easy now.": 'grantBarkJumpEasy',
  "That's the Garbage Collector. Strip its plates, then hit the core.": 'grantBarkBossGc',
  "It's awake. Keep moving.": 'grantBarkCreatureAwake',
  "Oh my, he doesn't look friendly.": 'grantBarkEmberclawWake',
  "Small arms just bounce off that shell. Use Packet Burst or Kill Process!": 'grantBarkEmberclawHull',
  'Laser charging. Keep moving!': 'grantBarkEmberclawBeam',
  "It's shielding its eye with a claw. Shoot it when it fires the beam!": 'grantBarkEmberclawEyeShield',
  "Shell's down! The soft tissue takes double damage!": 'grantBarkEmberclawShellBroken',
  "Stop shooting the claw! Take the pink jump pads up to the ramps and hit its shell from above!": 'grantBarkEmberclawHighGround',
  "I can bring you back, but you might lose yourself in the process, so be careful.": 'grantBarkRespawnFirst',
  "Rebuilding you.": 'grantBarkRespawnRebuild',
  "Try not to make a habit of it.": 'grantBarkRespawnHabit',
  "Back online. Again.": 'grantBarkRespawnOnline',
  "Restored from backup.": 'grantBarkRespawnRestored',
  "Connector one. Stay on the lane and let the boosts carry you.": 'grantBarkEnterConn1Lane',
  "Back on the lane.": 'grantBarkEnterConn1Back',
  "Memory vault. Something big lives here.": 'grantBarkEnterArenaBig',
  "The vault again.": 'grantBarkEnterArenaAgain',
  "That's one down.": 'grantBarkGateOne',
  'One to go.': 'grantBarkGateTwo',
  "That's the last of the programs. Head to the armory!": 'grantBarkGatesCleared',
  "The armory's unlocked, but let's get you patched up at the repair station first.": 'grantBarkGatesClearedInjured',
};
const organicFallSamples = ['organicFallA', 'organicFallB', 'organicFallC'] as const;
export type ProjectileSound = 'packet' | 'buffer';
export type FlightSound = ProjectileSound | 'ember';
export type HoverKind = 'drone' | 'crimson';
type Loop = { source: AudioBufferSourceNode; gain: GainNode; level: number };
type Spatial = { gain: GainNode; filter: BiquadFilterNode; pan: StereoPannerNode; darkHz?: number };
type Flight = { kind: FlightSound; at: Vec3Like; loop?: Loop; spatial?: Spatial };
type Hover = { kind: HoverKind; at: Vec3Like; loop?: Loop; spatial?: Spatial };

export type SfxName = 'shoot' | 'heavy' | 'explode' | 'pickup' | 'zap' | 'ricochet';

type Vec3Like = { x: number; y: number; z: number };

/** Distance falloff for positional sounds (`play(name, at)`). Live: MCP `tuning_set { sfx }`. */
export const sfxTuning = {
  /** Full volume within this distance (m). */
  refDistance: 6,
  /** Inverse-distance rolloff past refDistance: gain = ref / (ref + rolloff * (d - ref)). */
  rolloff: 1.2,
  /** Silent beyond this (m); fades out from fadeStart × maxDistance to maxDistance. */
  maxDistance: 80,
  fadeStart: 0.6,
  /** Low-pass cutoff at maxDistance (Hz); far sounds get muffled, near ones are unfiltered. */
  farCutoff: 900,
  /** Stereo pan strength (0 = mono, 1 = hard left/right for sounds directly to the side). */
  pan: 0.7,
};

export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  private _volume = 0.25;
  private _muted = false;
  private readonly buffers = new Map<Sample, AudioBuffer>();
  private readonly loading = new Set<Sample>();
  private readonly beds = new Map<'hover' | 'breeze' | 'moverRun' | 'catwalkDrop' | 'leakStream', Loop>();
  private readonly flights = new Map<object, Flight>();
  private readonly hovers = new Map<string, Hover>();
  private leakPatchLoop?: { loop: Loop; spatial: Spatial };
  private nextCreatureDownSample = 0;
  private nextDeathScream = 0;
  private nextVoidScream = 0;
  private nextHitGrunt = 0;
  private lastSurfVocal?: Sample;
  private voiceLine?: Loop;
  private pendingVoice?: Sample;
  private crawlerStepFlip = false;
  private lastCrawlerStep = -1;
  private mechanicalFallC = true; // start the mechanical-fall alternation on C

  /** Master volume (settings). */
  get volume() {
    return this._volume;
  }
  set volume(v: number) {
    this._volume = v;
    this.muted = this._muted; // re-apply the gain
  }

  /** Muted by the host page (OpenGame's mute button). */
  get muted() {
    return this._muted;
  }
  set muted(m: boolean) {
    this._muted = m;
    if (this.master) this.master.gain.value = m ? 0 : this.volume;
  }
  /** Listener (player head) and facing, set each frame by `setListener`. */
  private readonly ear = { x: 0, y: 0, z: 0 };
  private readonly right = { x: 1, y: 0, z: 0 };

  /** Where positional sounds are heard from: `pos` (the player's head) facing `forward` (the camera). */
  setListener(pos: Vec3Like, forward: Vec3Like) {
    this.ear.x = pos.x;
    this.ear.y = pos.y;
    this.ear.z = pos.z;
    // right = forward × up, flattened so looking up/down doesn't swap channels
    const len = Math.hypot(forward.x, forward.z);
    if (len > 1e-4) {
      this.right.x = -forward.z / len;
      this.right.z = forward.x / len;
    }
  }

  private distance(at: Vec3Like) {
    return Math.hypot(at.x - this.ear.x, at.y - this.ear.y, at.z - this.ear.z);
  }

  private makeSpatial(ctx: AudioContext, at: Vec3Like, darkHz = 0): Spatial {
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const pan = ctx.createStereoPanner();
    gain.connect(filter).connect(pan).connect(this.master!);
    const spatial: Spatial = { gain, filter, pan, darkHz };
    this.positionSpatial(spatial, at);
    return spatial;
  }

  private disconnectSpatial({ gain, filter, pan }: Spatial) {
    gain.disconnect();
    filter.disconnect();
    pan.disconnect();
  }

  private positionSpatial(spatial: Spatial, at: Vec3Like, smooth = false) {
    const t = sfxTuning;
    const dx = at.x - this.ear.x, dz = at.z - this.ear.z;
    const d = this.distance(at);
    let gain = d <= t.refDistance ? 1 : t.refDistance / (t.refDistance + t.rolloff * (d - t.refDistance));
    const fade0 = t.maxDistance * t.fadeStart;
    if (d >= t.maxDistance) gain = 0;
    else if (d > fade0) {
      const k = (d - fade0) / (t.maxDistance - fade0);
      gain *= 1 - k * k * (3 - 2 * k);
    }
    const ctx = this.ctx!;
    const near = Math.min(20000, ctx.sampleRate / 2);
    let cutoff = near * Math.pow(t.farCutoff / near, Math.min(1, d / t.maxDistance));
    if (spatial.darkHz) cutoff = Math.min(cutoff, spatial.darkHz);
    const pan = d > 0.5 ? ((dx * this.right.x + dz * this.right.z) / d) * t.pan : 0;
    if (smooth) {
      spatial.gain.gain.setTargetAtTime(gain, ctx.currentTime, .02);
      spatial.filter.frequency.setTargetAtTime(cutoff, ctx.currentTime, .02);
      spatial.pan.pan.setTargetAtTime(pan, ctx.currentTime, .02);
    } else {
      spatial.gain.gain.value = gain;
      spatial.filter.frequency.value = cutoff;
      spatial.pan.pan.value = pan;
    }
  }

  private output(ctx: AudioContext, at?: Vec3Like): AudioNode | null {
    if (!at) return this.master!;
    if (this.distance(at) >= sfxTuning.maxDistance) return null;
    return this.makeSpatial(ctx, at).gain;
  }

  /** Browsers only allow audio after a user gesture; call from an input handler. */
  unlock() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
        this.master = this.ctx.createGain();
        this.master.gain.value = this._muted ? 0 : this.volume;
        this.master.connect(this.ctx.destination);
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    for (const key of Object.keys(samples) as Sample[]) {
      if (!this.buffers.has(key) && !this.loading.has(key)) void this.loadSample(this.ctx, key);
    }
  }

  private async loadSample(ctx: AudioContext, key: Sample) {
    this.loading.add(key);
    try {
      const response = await fetch(samples[key]);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      this.buffers.set(key, await ctx.decodeAudioData(await response.arrayBuffer()));
      // A voiced bark asked for before its clip finished loading: play it now if it's still the latest one.
      if (this.pendingVoice === key) {
        this.pendingVoice = undefined;
        this.startVoiceLine(key);
      }
    } catch (error) {
      console.warn('[audio] Could not load ' + key, error);
    } finally {
      this.loading.delete(key);
    }
  }

  private startSample(key: Sample, output: AudioNode, level: number, repeat: boolean, rate = 1): Loop | undefined {
    const ctx = this.ctx;
    const buffer = this.buffers.get(key);
    if (!ctx || ctx.state !== 'running' || !buffer) return;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    source.loop = repeat;
    source.playbackRate.value = rate;
    gain.gain.value = repeat ? 0 : level;
    source.connect(gain).connect(output);
    source.addEventListener('ended', () => {
      source.disconnect();
      gain.disconnect();
    }, { once: true });
    source.start();
    const loop = { source, gain, level: repeat ? 0 : level };
    if (repeat) this.setLoopGain(loop, level);
    return loop;
  }

  private setLoopGain(loop: Loop, level: number) {
    if (level !== 0 && Math.abs(level - loop.level) < .01) return;
    loop.level = level;
    loop.gain.gain.setTargetAtTime(level, this.ctx!.currentTime, .025);
  }

  private stopLoop(loop: Loop) {
    this.setLoopGain(loop, 0);
    loop.source.stop(this.ctx!.currentTime + .12);
  }

  /** Player-local beds, controlled by ramp contact and horizontal speed. */
  setMovement(hover: number, breeze: number) {
    this.setBed('hover', hover * 0.5);
    this.setBed('breeze', breeze);
  }

  /** Gentle moving-mover drive loop (silent while movers dwell at stops). */
  setMoverMoving(active: boolean) {
    this.setBed('moverRun', active ? .42 : 0);
  }

  /** Garbage Collection catwalk-drop motor loop: approved shale-batch take B. */
  setCatwalkDrop(active: boolean) {
    this.setBed('catwalkDrop', active ? .5 : 0);
  }

  /** Memory Leak firing loop: approved gator-batch wobble bass growl take B. */
  setLeakStream(active: boolean) {
    this.setBed('leakStream', active ? .55 : 0);
  }

  /** Memory Leak ground-patch corrosion loop: approved slate-batch take B, nearest active patch only. */
  setLeakPatch(target: { at: Vec3Like; level: number } | null) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return;
    if (!target || target.level <= .005 || this.distance(target.at) >= sfxTuning.maxDistance) {
      this.stopLeakPatch();
      return;
    }
    if (!this.buffers.has('leakPatch')) return;
    const level = target.level * .9;
    if (this.leakPatchLoop) {
      this.positionSpatial(this.leakPatchLoop.spatial, target.at, true);
      this.setLoopGain(this.leakPatchLoop.loop, level);
      return;
    }
    const spatial = this.makeSpatial(ctx, target.at);
    const loop = this.startSample('leakPatch', spatial.gain, level, true);
    if (!loop) {
      this.disconnectSpatial(spatial);
      return;
    }
    loop.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
    this.leakPatchLoop = { loop, spatial };
  }

  private stopLeakPatch() {
    const entry = this.leakPatchLoop;
    if (!entry) return;
    this.leakPatchLoop = undefined;
    this.stopLoop(entry.loop);
  }

  private setBed(key: 'hover' | 'breeze' | 'moverRun' | 'catwalkDrop' | 'leakStream', level: number) {
    if (!this.master) return;
    const loop = this.beds.get(key);
    if (level <= .005) {
      if (loop) this.stopLoop(loop);
      this.beds.delete(key);
    } else if (loop) {
      this.setLoopGain(loop, level);
    } else {
      const started = this.startSample(key, this.master, level, true);
      if (started) this.beds.set(key, started);
    }
  }

  playFootstep(speed: number, crouched: boolean, inWater: boolean) {
    if (!this.master) return;
    // Sit under weapons and movement beds (~5 dB below the first pass): a tactile
    // underfoot tap, not a beat. Slight pitch/level jitter keeps repeats from ticking.
    const level = (crouched ? 0.20 : 0.28 + 0.14 * Math.min(speed / 10, 1)) * (0.94 + Math.random() * 0.12);
    const rate = 0.975 + Math.random() * 0.05;
    const sound = !inWater ? 'footstep' : crouched || speed < 6 ? 'waterWalk' : 'waterRun';
    this.startSample(sound, this.master, level, false, rate);
  }

  playJump() {
    if (this.master) this.startSample('footstep', this.master, .61, false);
  }

  playLanding(descent: number) {
    if (!this.master) return;
    // A normal ground jump (~8.4 m/s fall) lands on a firm, slightly heavier boot step;
    // real drops keep the heavier soft-landing impact.
    if (descent < 11) {
      const weight = Math.min(descent / 8.4, 1);
      this.startSample('footstep', this.master, 0.36 + 0.28 * weight, false, 1 - 0.08 * weight);
      return;
    }
    this.startSample('landing', this.master, .48 + .28 * Math.min(descent / 8, 1), false);
  }

  playSwitch() {
    if (this.master) this.startSample('switchPress', this.master, .68, false);
  }

  /** Fast hard landing onto a surf ramp: the saved Low Health Warning B pulse. */
  playSurfImpact() {
    if (this.master) this.startSample('surfImpact', this.master, .78, false);
  }

  /** Jump pad launch: hush-batch Surf Ramp Speed Boost C repurposed as the jump pad sound. */
  playPadLaunch() {
    if (this.master) this.startSample('padLaunch', this.master, .78, false);
  }

  /** Surf ramp boost / accel zone: approved velvet-batch Surf Ramp Speed Boost take A. */
  playBoostEnter() {
    if (this.master) this.startSample('boostEnter', this.master, .8, false);
  }

  /** Armor absorbed a hit: approved blast-batch take A. */
  playArmorHit() {
    if (this.master) this.startSample('armorHit', this.master, .74, false);
  }

  /** Brute Force 15-shard volley fire: approved vial-batch take B. */
  playShardFire() {
    if (this.master) this.startSample('shardFire', this.master, .95, false);
  }

  /** Seahorse brood blast: approved equip-batch pneumatic air-seal take A, spatial at the belly pouch. */
  playSeahorseFire(at: Vec3Like) {
    this.playWorldSample('seahorseFire', at, 1.35);
  }

  /** Brute Force crystal shards shatter on contact: approved blast-batch take C. */
  playShardImpact(at: Vec3Like) {
    this.playWorldSample('shardImpact', at, 1.15);
  }

  /** Brute Force shard skips off a surface: approved clink-batch take A. */
  playShardSkip(at: Vec3Like) {
    this.playWorldSample('shardSkip', at, 1.05, .95 + Math.random() * .1);
  }

  /** Organic enemy piece lands on the floor: approved clink-batch takes A/B/C, randomized with slight pitch variation. */
  playOrganicFall(at: Vec3Like) {
    const index = Math.floor(Math.random() * organicFallSamples.length);
    this.playWorldSample(organicFallSamples[index], at, .82, .93 + Math.random() * .14);
  }

  /** Disintegrator bolt launch: approved crisp-batch take B. */
  playAmberFire() {
    if (this.master) this.startSample('amberFire', this.master, .8, false);
  }

  /** Disintegrator bolt hit: approved clink-batch take B. */
  playAmberImpact(at: Vec3Like) {
    this.playWorldSample('amberImpact', at, 1.05);
  }

  /** Memory Leak new ground patch: approved acid-batch splat take A. */
  playLeakSplat(at: Vec3Like) {
    this.playWorldSample('leakSplat', at, 1.35);
  }

  /** Water entry splash: approved gator-batch water.enter take A, louder with faster entry. */
  playWaterEnter(intensity = 1) {
    if (this.master) this.startSample('waterEnter', this.master, .55 + .3 * Math.min(1, Math.max(0, intensity)), false);
  }

  /** Hard airborne collision with the hub's force field: saved Low Health Warning shape-batch take B. */
  playHubShieldHit() {
    if (this.master) this.startSample('hubShieldHit', this.master, .82, false);
  }

  /** Falling data cube hard landing: saved shape-batch Low Health Warning take B, turned up a little. */
  playCubeImpact(at: Vec3Like, size01 = 0.5) {
    this.playWorldSample('cubeImpact', at, .98 + .16 * Math.min(1, Math.max(0, size01)));
  }

  /** Falling data cube smaller bounce after landing: saved shape-batch Low Health Warning take C, slight pitch variation. */
  playCubeBounce(at: Vec3Like) {
    this.playWorldSample('cubeBounce', at, .55, .94 + Math.random() * .12);
  }

  /** Giant Disintegrator charge-up (natural buildup length matches platformFireTuning.charge, ends as the beam snaps on). */
  playDisintegratorCharge() {
    if (this.master) this.startSample('disintegratorCharge', this.master, .9, false);
  }

  /** Giant Disintegrator beam: approved skyfall-batch beam loop take A. Returns a stop function. */
  playDisintegratorBeam() {
    if (!this.master) return;
    const sample = this.startSample('disintegratorBeam', this.master, .9, true);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  /** Big cutscene explosion body: approved aftermath-batch explosion-only take A. */
  playExplosionBig(level = .95, rate = 1) {
    if (this.master) this.startSample('explosionBig', this.master, level, false, rate);
  }

  /** Energy-bolt prelude for the beam impact: approved aftermath-batch prelude take A. */
  playExplosionPrelude(level = .8) {
    if (this.master) this.startSample('explosionPrelude', this.master, level, false);
  }

  /** Spider aiming/tracking sequence: Low Health Warning tone-batch take A. */
  playSpiderTrack(at: Vec3Like) {
    this.playWorldSample('spiderTrack', at, .9);
  }

  /** Garbage Collection bowl shatters: approved rumble-batch bowl.shatter take A. */
  playBowlShatter() {
    if (this.master) this.startSample('bowlShatter', this.master, 1.5, false);
  }

  /** Garbage Collection bowl drains: approved rumble-batch bowl.drain take B, layered under the shatter. */
  playBowlDrain() {
    if (this.master) this.startSample('bowlDrain', this.master, 1.05, false);
  }

  /** Distant industrial press stroke in the Garbage Collection backdrop: approved slate-batch take C. */
  playPressDistant() {
    if (this.master) this.startSample('pressDistant', this.master, .58, false);
  }

  /** Kill Process / spider rail fire: approved melt-batch take B. */
  playRailFire(at?: Vec3Like) {
    if (at) this.playWorldSample('railFire', at, 1.15);
    else if (this.master) this.startSample('railFire', this.master, 1.1, false);
  }

  /** Kill Process / spider rail impact: approved sear-batch take A (hit + lingering sizzle). */
  playRailImpact(at: Vec3Like) {
    this.playWorldSample('railImpact', at, 1.2);
  }

  /** Emberclaw beam fire: approved melt-batch take C. Non-spatial loop on the master bus so the beam is always heard across the arena. Returns a stop function. */
  playEmberBeam() {
    if (!this.master) return;
    const sample = this.startSample('emberBeam', this.master, 1, true);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  /** Emberclaw beam melt: approved sear-batch take B, a subtle spatial loop. Returns a stop function. */
  playEmberMelt(at: Vec3Like) {
    const sample = this.playWorldSample('emberMelt', at, .85, 1, true);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  /**
   * Emberclaw arena slam (1 = first phase smash, 2 = second, 3 = final dying smash): random huge splash A/B,
   * glass clunk A for the first two or C for the final, and glass crack C -> B -> A across the three slams.
   * Non-spatial on the master bus so the huge impact carries across the arena.
   */
  playEmberSlam(smash: 1 | 2 | 3) {
    if (!this.master) return;
    const splash = Math.random() < .5 ? 'emberSlamSplashA' : 'emberSlamSplashB';
    this.startSample(splash, this.master, .95, false);
    this.startSample(smash === 3 ? 'emberSlamClunkC' : 'emberSlamClunkA', this.master, .9, false);
    const crack = smash === 1 ? 'emberGlassCrackC' : smash === 2 ? 'emberGlassCrackB' : 'emberGlassCrackA';
    this.startSample(crack, this.master, 1, false);
  }

  /** Emberclaw wake: approved melt-batch take A. */
  playEmberWake(at: Vec3Like) {
    this.playWorldSample('emberWake', at, .95);
  }

  /** Emberclaw defeat: approved roar-batch take A. */
  playEmberDefeat(at: Vec3Like) {
    this.playWorldSample('emberDefeat', at, .95);
  }

  /** Emberclaw shell plate breaks: approved slate-batch ember.armor idea 1 take A. */
  playEmberArmor(at: Vec3Like) {
    this.playWorldSample('emberArmor', at, .95);
  }

  /** Mechanical enemy piece landing: approved sear takes B and C alternate at half volume, slight pitch variation. */
  playMechanicalFall(at: Vec3Like) {
    const key = this.mechanicalFallC ? 'mechanicalFallC' : 'mechanicalFallB';
    this.mechanicalFallC = !this.mechanicalFallC;
    this.playWorldSample(key, at, .42, .94 + Math.random() * .12);
  }

  /** Enemy breakup scatter/fizzle: approved shale-batch take A, once per breakup (no per-piece playback). */
  playEnemyDebris(at: Vec3Like) {
    this.playWorldSample('enemyDebris', at, .78, .97 + Math.random() * .06);
  }

  playTeleport() {
    // The pass take is very quiet (peak ~0.20); lift it to sit level with pickups and doors.
    if (this.master) this.startSample('teleport', this.master, 2.2, false);
  }

  playTerminal() {
    if (this.master) this.startSample('terminal', this.master, .72, false);
  }

  playWeaponPickup() {
    if (this.master) this.startSample('weaponPickup', this.master, .72, false);
  }

  /** Equip, swap, draw or holster: approved coupling-batch Warm Synth Tuck refined A. */
  playWeaponDraw() {
    if (this.master) this.startSample('weaponDraw', this.master, .8, false);
  }

  playArmorPickup() {
    if (this.master) this.startSample('armorPickup', this.master, .78, false);
  }

  playAmmoPickup() {
    if (this.master) this.startSample('ammoPickup', this.master, .74, false);
  }

  /** Health vial pickup: clink-batch take A was adopted as the final health pickup sound. */
  playHealthPickup() {
    if (this.master) this.startSample('healthPickup', this.master, .76, false);
  }

  /** Trigger pulled with no ammo left, right before the automatic switch. */
  playEmpty() {
    if (this.master) this.startSample('weaponEmpty', this.master, .72, false);
  }

  playPlayerImpact(self: boolean) {
    if (this.master) this.startSample('playerImpact', this.master, self ? .34 : .67, false);
  }

  /** Player hit-voice grunt: cycles the selected 02C, 03D, 04B and 04D takes (loudness-matched). */
  playPlayerHitVoice() {
    if (!this.master) return;
    const key = hitGruntSamples[this.nextHitGrunt % hitGruntSamples.length];
    this.nextHitGrunt = (this.nextHitGrunt + 1) % hitGruntSamples.length;
    this.startSample(key, this.master, .78, false);
  }

  /** Player surf enjoyment vocal: random selected laugh/giggle, never the same take twice in a row. */
  playSurfVocal() {
    if (!this.master) return;
    const n = surfVocalSamples.length;
    let i = Math.floor(Math.random() * n);
    if (surfVocalSamples[i] === this.lastSurfVocal) i = (i + 1 + Math.floor(Math.random() * (n - 1))) % n;
    const key = surfVocalSamples[i];
    this.lastSurfVocal = key;
    this.startSample(key, this.master, .82, false);
  }

  playHitConfirm() {
    if (this.master) this.startSample('hitConfirm', this.master, .72, false);
  }

  playEnemyAlert(at: Vec3Like) {
    this.playWorldSample('enemyAlert', at, .82);
  }

  playMachineWarning(at: Vec3Like) {
    this.playWorldSample('machineWarning', at, .85);
  }

  playCreatureDown(at: Vec3Like) {
    for (let i = 0; i < creatureDownSamples.length; i++) {
      const index = (this.nextCreatureDownSample + i) % creatureDownSamples.length;
      if (this.playWorldSample(creatureDownSamples[index], at, .9)) {
        this.nextCreatureDownSample = (index + 1) % creatureDownSamples.length;
        return;
      }
    }
  }

  playCrawlerWarning(at: Vec3Like) {
    const sample = this.playWorldSample('crawlerWarning', at, .9, 1.26);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  playCrawlerBurst(at: Vec3Like) {
    this.playWorldSample('crawlerBurst', at, 1);
  }

  playWalkerStep(at: Vec3Like) {
    this.playWorldSample('walkerStep', at, .55);
  }

  /** Spider footfall: approved cleaned synth-batch take B, light and dainty with slight pitch variation. */
  playSpiderStep(at: Vec3Like) {
    this.playWorldSample('spiderStep', at, .8, .95 + Math.random() * .1);
  }

  /** Bit Crawler footfall: alternates the two approved takes, slightly detuned, at most one per 40 ms for a swarm. */
  playCrawlerStep(at: Vec3Like) {
    const now = this.ctx?.currentTime ?? 0;
    if (now - this.lastCrawlerStep < .04) return;
    this.crawlerStepFlip = !this.crawlerStepFlip;
    const rate = .94 + Math.random() * .12;
    // Quarter of the old level: a faint skitter under the player's own steps.
    if (this.playWorldSample(this.crawlerStepFlip ? 'crawlerStepB' : 'crawlerStepC', at, .125, rate)) this.lastCrawlerStep = now;
  }

  /** The instant the death pose begins, before the dissolve. */
  playDeathOnset() {
    if (this.master) this.startSample('deathOnset', this.master, .8, false);
  }

  /**
   * Player death voice: alternates Chloe's painful dying-scream takes A/D, or with `voidFall` (falling through a
   * kill plane) cycles the terrified void-fall screams B/C/D instead.
   */
  playDeathScream(voidFall = false) {
    if (!this.master) return;
    let key: Sample;
    if (voidFall) {
      key = voidScreamSamples[this.nextVoidScream % voidScreamSamples.length];
      this.nextVoidScream = (this.nextVoidScream + 1) % voidScreamSamples.length;
    } else {
      key = deathScreamSamples[this.nextDeathScream % deathScreamSamples.length];
      this.nextDeathScream = (this.nextDeathScream + 1) % deathScreamSamples.length;
    }
    this.startSample(key, this.master, .84, false);
  }

  /** Play a voiced dialogue line for a story knot (Grant's wake barks, callouts and cutscene lines); replaces any line still playing. */
  playVoiceLine(knot: string, text?: string) {
    if (!this.master) return;
    const key = voiceLineSamples[knot]
      ?? (knot === 'bark_aggro' && text ? aggroLineSamples[text] : undefined)
      ?? (text ? cutsceneLineSamples[text] : undefined)
      ?? (text ? barkLineSamples[text] : undefined);
    // A new (even unvoiced) line replaces whatever was still playing.
    this.stopVoiceLine();
    if (!key) return;
    if (!this.buffers.has(key)) {
      // Still loading: remember it and play as soon as the clip decodes (a newer line or a stop clears it).
      this.pendingVoice = key;
      if (this.ctx?.state === 'running' && !this.loading.has(key)) void this.loadSample(this.ctx, key);
      return;
    }
    this.startVoiceLine(key);
  }

  private startVoiceLine(key: Sample) {
    if (!this.master) return;
    const sample = this.startSample(key, this.master, .82, false);
    if (!sample) return;
    this.voiceLine = sample;
    sample.source.addEventListener('ended', () => {
      if (this.voiceLine === sample) this.voiceLine = undefined;
    }, { once: true });
  }

  /** Cut the current voiced dialogue line (new line, conversation start, pause, death, travel). */
  stopVoiceLine() {
    this.pendingVoice = undefined;
    const v = this.voiceLine;
    if (!v) return;
    this.voiceLine = undefined;
    try {
      v.gain.gain.setTargetAtTime(0, this.ctx!.currentTime, .02);
      v.source.stop(this.ctx!.currentTime + .08);
    } catch { /* already finished */ }
  }

  /** Player rematerializes at a checkpoint or spawn (not on initial load). */
  playRespawn() {
    if (this.master) this.startSample('respawn', this.master, .78, false);
  }

  playPlayerDerez() {
    if (!this.master) return;
    const sample = this.startSample('playerDerez', this.master, .76, false);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  playDoorClose(at: Vec3Like) {
    this.playWorldSample('doorClose', at, .85);
  }

  playDoorOpen(at: Vec3Like) {
    const sample = this.playWorldSample('doorOpen', at, .75);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  private playWorldSample(key: Sample, at: Vec3Like, gain: number, rate = 1, repeat = false) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.buffers.has(key) || this.distance(at) >= sfxTuning.maxDistance) return;
    const spatial = this.makeSpatial(ctx, at);
    const sample = this.startSample(key, spatial.gain, gain, repeat, rate);
    if (sample) sample.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
    else this.disconnectSpatial(spatial);
    return sample;
  }

  playProjectile(kind: ProjectileSound, phase: 'Fire' | 'Impact', at?: Vec3Like) {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    const key = kind + phase as Sample;
    if (!this.buffers.has(key)) {
      this.play(phase === 'Impact' ? 'explode' : kind === 'packet' ? 'heavy' : 'shoot', at);
      return;
    }
    if (at && this.distance(at) >= sfxTuning.maxDistance) return;
    const spatial = at ? this.makeSpatial(ctx, at) : undefined;
    // Levels are balanced on each sample's measured RMS so weapons sit at a similar loudness;
    // Packet Burst's rocket blast stays the deliberate exception (an explosion, not a splat).
    const player = at ? 0.6 : 1;
    const level = phase === 'Impact'
      ? (kind === 'packet' ? 1.9 : .73)
      : (kind === 'packet' ? .8 : .55) * player;
    const sample = this.startSample(key, spatial?.gain ?? this.master, level, false);
    if (sample && spatial) sample.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
  }

  /** Positions are owned and updated by the corresponding projectiles. */
  trackProjectile(id: object, kind: FlightSound, at: Vec3Like) {
    this.flights.set(id, { kind, at });
  }

  forgetProjectile(id: object) {
    const flight = this.flights.get(id);
    if (!flight) return;
    this.stopFlight(flight);
    this.flights.delete(id);
  }

  private stopFlight(flight: Flight) {
    if (flight.loop) this.stopLoop(flight.loop);
    flight.loop = undefined;
    flight.spatial = undefined;
  }

  /** Limit overlapping flight loops to the closest threats in each family. */
  updateFlights(active: boolean) {
    const ctx = this.ctx;
    if (!active || !ctx || ctx.state !== 'running') {
      for (const flight of this.flights.values()) this.stopFlight(flight);
      return;
    }
    if (!this.flights.size) return;
    const closest = [...this.flights.values()]
      .map(flight => ({ flight, distance: this.distance(flight.at) }))
      .filter(entry => entry.distance < Math.min(sfxTuning.maxDistance, 40))
      .sort((a, b) => a.distance - b.distance);
    const audible = new Set<Flight>();
    let packets = 0;
    let orbs = 0;
    let embers = 0;
    for (const { flight, distance } of closest) {
      if (flight.kind === 'packet') {
        if (packets >= 2) continue;
        packets++;
      } else if (flight.kind === 'buffer') {
        if (orbs >= 3) continue;
        orbs++;
      } else {
        if (embers >= 2) continue;
        embers++;
      }
      audible.add(flight);
      if (flight.spatial) {
        this.positionSpatial(flight.spatial, flight.at, true);
        this.setLoopGain(flight.loop!, this.flightGain(flight.kind, distance));
        continue;
      }
      const key = flight.kind === 'packet' ? 'packetFlight' : flight.kind === 'buffer' ? 'bufferFlight' : 'emberFlight';
      if (!this.buffers.has(key)) continue;
      const spatial = this.makeSpatial(ctx, flight.at);
      const loop = this.startSample(key, spatial.gain, this.flightGain(flight.kind, distance), true);
      if (!loop) {
        this.disconnectSpatial(spatial);
        continue;
      }
      loop.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
      flight.spatial = spatial;
      flight.loop = loop;
    }
    for (const flight of this.flights.values()) {
      if (!audible.has(flight)) this.stopFlight(flight);
    }
  }

  private flightGain(kind: FlightSound, distance: number) {
    if (kind === 'ember') return .85 * (1 - Math.max(0, (distance - 30) / 10));
    // The Buffer flight WAV is mastered much quieter than the packet loop (RMS ~0.008 vs 0.060):
    // boost it so both travel loops read at a comparable level (~0.04 RMS at close range).
    return (kind === 'packet' ? .65 : 4.5) * (1 - Math.max(0, (distance - 28) / 12));
  }

  /** Live flying drone sources (EnemySystem reports them each tick); positions are read by reference. */
  setHoverSources(sources: Iterable<{ id: string; kind: HoverKind; at: Vec3Like }>) {
    const seen = new Set<string>();
    for (const s of sources) {
      seen.add(s.id);
      const cur = this.hovers.get(s.id);
      if (cur) {
        cur.kind = s.kind;
        cur.at = s.at;
      } else this.hovers.set(s.id, { kind: s.kind, at: s.at });
    }
    for (const [id, h] of [...this.hovers]) {
      if (seen.has(id)) continue;
      this.stopHover(h);
      this.hovers.delete(id);
    }
  }

  private stopHover(h: Hover) {
    if (h.loop) this.stopLoop(h.loop);
    h.loop = undefined;
    h.spatial = undefined;
  }

  private hoverGain(kind: HoverKind, distance: number) {
    return (kind === 'drone' ? .65 : .55) * (1 - Math.max(0, (distance - 22) / 8));
  }

  /** Drone hover loops: closest flying drones only; crimson uses a darker, lower layer. */
  updateHoverLoops(active: boolean) {
    const ctx = this.ctx;
    if (!active || !ctx || ctx.state !== 'running') {
      for (const h of this.hovers.values()) this.stopHover(h);
      return;
    }
    if (!this.hovers.size) return;
    const closest = [...this.hovers.values()]
      .map(h => ({ h, distance: this.distance(h.at) }))
      .filter(entry => entry.distance < Math.min(sfxTuning.maxDistance, 30))
      .sort((a, b) => a.distance - b.distance);
    const audible = new Set<Hover>();
    let drones = 0;
    let crimsons = 0;
    for (const { h, distance } of closest) {
      if (h.kind === 'drone') {
        if (drones >= 2) continue;
        drones++;
      } else {
        if (crimsons >= 1) continue;
        crimsons++;
      }
      audible.add(h);
      if (h.spatial) {
        this.positionSpatial(h.spatial, h.at, true);
        this.setLoopGain(h.loop!, this.hoverGain(h.kind, distance));
        continue;
      }
      if (!this.buffers.has('droneHover')) continue;
      const crimson = h.kind === 'crimson';
      const spatial = this.makeSpatial(ctx, h.at, crimson ? 600 : 0);
      const loop = this.startSample('droneHover', spatial.gain, this.hoverGain(h.kind, distance), true, crimson ? .8 : 1);
      if (!loop) {
        this.disconnectSpatial(spatial);
        continue;
      }
      loop.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
      h.spatial = spatial;
      h.loop = loop;
    }
    for (const h of this.hovers.values()) {
      if (!audible.has(h)) this.stopHover(h);
    }
  }

  stopMovement() {
    this.setMovement(0, 0);
    this.updateFlights(false);
    this.updateHoverLoops(false);
    this.stopLeakPatch();
  }

  /** Play a sound. With `at` (world position) it falls off with distance from the listener; without, it's heard as-is (player sounds). */
  play(name: SfxName, at?: Vec3Like) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return;
    const out = this.output(ctx, at);
    if (!out) return;
    const t = ctx.currentTime;
    const tone = (type: OscillatorType, f0: number, f1: number, dur: number, gain: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + dur);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + dur);
    };
    const noise = (dur: number, gain: number, cutoff: number) => {
      const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(f).connect(g).connect(out);
      src.start(t);
    };
    switch (name) {
      case 'shoot': tone('square', 900, 300, 0.05, 0.15); break;
      case 'heavy': noise(0.25, 0.6, 1200); tone('sawtooth', 220, 60, 0.2, 0.2); break;
      case 'explode': noise(0.5, 0.9, 600); tone('sine', 120, 40, 0.4, 0.5); break;
      case 'pickup': tone('triangle', 600, 1200, 0.12, 0.25); break;
      case 'zap': tone('sawtooth', 2000, 800, 0.06, 0.08); break;
      // A shard skipping off a wall: a short bright tick that falls away
      case 'ricochet': tone('triangle', 2600, 1300, 0.07, 0.1); noise(0.03, 0.08, 6000); break;
    }
  }
}
