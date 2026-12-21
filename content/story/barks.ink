// Barks: one short companion line for a game event. The game plays `bark_<event>` with cooldowns.
// Events: kill, low_health, aggro, surf, jump, boss_wake, creature_wake, emberclaw_wake, respawn, enter_<zone id with - as _>.
// Use {~a|b|c} shuffles or {&a|b} cycles so repeats vary. A first-time-only line checks the knot's own
// visit count (see bark_respawn: {bark_respawn == 1: ...} / {bark_respawn > 1: ...}).
// PLACEHOLDER WRITING.

=== bark_kill ===
Companion: {~Clean.|Process terminated.|That's one less.|Nice shot.|Gone.|Deleted.}
-> DONE

=== bark_low_health ===
Companion: {~You're fragmenting.|Integrity's low, get some cover.|Careful, you're coming apart.}
-> DONE

=== bark_aggro ===
Companion: {~You've been spotted.|They're coming your way.|Oh, here's another one.|You're under attack.|Enemy inbound.|They've seen you.|We've got company.|Hostiles inbound.|Watch your back.|Contact.}
-> DONE

=== bark_surf ===
Companion: {~Oh, now that's a sight.|I do love a good ride.|Look at that data fly.|Now this is the fun part.}
-> DONE

=== bark_jump ===
Companion: {~Nice launch.|Clean line.|Good air.|Easy now.}
-> DONE

=== bark_boss_wake ===
Companion: That's the Garbage Collector. Strip its plates, then hit the core.
-> DONE

=== bark_creature_wake ===
Companion: It's awake. Keep moving.
-> DONE

// Emberclaw Leviathan reveal during the Disintegrator deck collapse: forced priority bark, locks out other barks for 5 s.
=== bark_emberclaw_wake ===
Companion: Oh my, he doesn't look friendly.
-> DONE

// Garbage Collection Leviathan boss-fight mechanic callouts: queued one-time priority barks.
=== bark_emberclaw_hull ===
Companion: Small arms just bounce off that shell. Use Packet Burst or Kill Process!
-> DONE

=== bark_emberclaw_beam ===
Companion: Laser charging. Keep moving!
-> DONE

=== bark_emberclaw_eye_shield ===
Companion: It's shielding its eye with a claw. Shoot it when it fires the beam!
-> DONE

=== bark_emberclaw_shell_broken ===
Companion: Shell's down! The soft tissue takes double damage!
-> DONE

// Sustained shots into a claw in phases 2-3: suggest the pink ramp jump pads for higher ground.
=== bark_emberclaw_high_ground ===
Companion: Stop shooting the claw! Take the pink jump pads up to the ramps and hit its shell from above!
-> DONE

=== bark_respawn ===
{bark_respawn == 1: Companion: I can bring you back, but you might lose yourself in the process, so be careful.}
{bark_respawn > 1: {~Companion: Rebuilding you.|Companion: Try not to make a habit of it.|Companion: Back online. Again.|Companion: Restored from backup.}}
-> DONE

=== bark_gate_one ===
Companion: That's one down.
-> DONE

=== bark_gate_two ===
Companion: One to go.
-> DONE

=== bark_gates_cleared ===
Companion: That's the last of the programs. Head to the armory!
-> DONE

=== bark_gates_cleared_injured ===
Companion: The armory's unlocked, but let's get you patched up at the repair station first.
-> DONE

=== bark_enter_connector_1 ===
Companion: {Connector one. Stay on the lane and let the boosts carry you.|Back on the lane.}
-> DONE

=== bark_enter_arena_1 ===
Companion: {Memory vault. Something big lives here.|The vault again.}
-> DONE
