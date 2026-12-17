// Barks: one short companion line for a game event. The game plays `bark_<event>` with cooldowns.
// Events: kill, low_health, aggro, surf, jump, boss_wake, respawn, enter_<zone id with - as _>.
// Use {~a|b|c} shuffles or {&a|b} cycles so repeats vary; {first|{~later|lines}} plays a line once, then shuffles.
// PLACEHOLDER WRITING.

=== bark_kill ===
Companion: {~Clean.|Process terminated.|That's one less.|Nice shot.|Gone.}
-> DONE

=== bark_low_health ===
Companion: {~You're fragmenting. Find health!|Integrity's low, get some cover.|Careful, you're coming apart.}
-> DONE

=== bark_aggro ===
Companion: {~Oh, good. You've made friends. Try not to get them killed before they finish killing you.|Congratulations, you have their attention. I knew you'd be popular eventually.|I see we're skipping stealth. Bold. I'll just be over here, not being shot at.|They've noticed you. On the bright side, they're much easier to hit when they're angry.|Your position has been noted. I'd say well done, but I'm still busy pretending I don't know you.}
-> DONE

=== bark_surf ===
Companion: {There you go. Ride the data.|{~Keep it smooth.|Hold the line.|Nice and fast.}}
-> DONE

=== bark_jump ===
Companion: {~Nice launch.|Clean line.|Good air.|Easy now.}
-> DONE

=== bark_boss_wake ===
Companion: {That's the Garbage Collector. Strip its plates, then hit the core.|It's awake again. You know the drill.}
-> DONE

=== bark_creature_wake ===
Companion: It's awake. Keep moving.
-> DONE

=== bark_respawn ===
Companion: {~Rebuilding you. Try not to make a habit of it.|Back online. Again.|Restored from backup.}
-> DONE

=== bark_enter_connector_1 ===
Companion: {Connector one. Stay on the lane and let the boosts carry you.|Back on the lane.}
-> DONE

=== bark_enter_arena_1 ===
Companion: {Memory vault. Something big lives here.|The vault again.}
-> DONE
