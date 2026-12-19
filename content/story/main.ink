// Main story file. The game compiles this (and its INCLUDEs) at build time: see README.md for conventions.
// PLACEHOLDER WRITING: the scenes below exercise the system (lines, speakers, choices, flags, barks).
// Replace them with the real script; keep the knot names the game uses (hub_intro, bark_*) or update the triggers.

INCLUDE barks.ink

// ---- Story state (game-visible) ----
VAR completedArenas = 0     // set by the game
VAR trust = 0               // companion trust: + when you go along, - when you push back
VAR asked_who = false
VAR met_companion = false

-> DONE

// ---- Game functions ----
// prompt(id): show a tutorial control prompt (ids: packages/game/src/tutorial/tutorial.ts PROMPTS).
// The function below is the fallback for tools that run the story without the game.
EXTERNAL prompt(id)
=== function prompt(id) ===
~ return

// ---- Tutorial prompts in places: a dialogueTrigger (mode: bark) on one of these knots ----
=== tut_walk ===
~ prompt("walk")
-> DONE

// Wake chamber hallway: the fallen column to duck under, then the wall to jump over.
=== tut_crouch ===
~ prompt("crouch")
Companion: Sorry, this area is a bit of a mess right now. You'll need to crouch under here to get through.
-> DONE

=== tut_jump ===
~ prompt("jump")
-> DONE

// After ducking under the fallen column and jumping the wall: the portal at the end of the hall.
=== hint_hall_portal ===
Companion: That portal on the other end of the room will take us to where we need to go.
-> DONE

// Hub bottom platform, arriving through the portal after the drone room: first weapon picked up and first fight
// done, time to holster before surfing again.
=== tut_stow ===
~ prompt("stow")
-> DONE

// ---- Wake chamber: companion room hints (one dialogueTrigger mode bark per chamber, repeated on death) ----
// A room hint trigger fires when the player enters; dying replays it (forced) with its prompt.
=== hint_surf_1 ===
~ prompt("surf")
Companion: Walk onto the ramp to surf to the other side.
-> DONE

=== hint_surf_2 ===
Companion: You'll need to figure out how to move from one ramp to the other.
-> DONE

=== hint_surf_3 ===
Companion: I can't see the end from here. Hang on, let's go for a ride and see where it takes us.
-> DONE

=== hint_surf_jump ===
Companion: At the end of the ramp, steer towards the peak to get an extra boost to your height.
-> DONE

=== hint_surf_turn ===
Companion: You can change direction in the air by turning where you look. You'll need to do that to get past this obstacle.
-> DONE

// Bhop: fires on the second platform (the final jump pad), not at the entrance.
=== hint_bhop ===
~ prompt("bhop")
Companion: You can jump quickly after landing to preserve your momentum.
-> DONE

// Bhop end zone: reaching the last platform.
=== bhop_end ===
Companion: That's what they call bunny hopping.
-> DONE

// ---- Armory chamber (after bhop): your weapon, the locked door, and the drone training room ----
=== hint_armory ===
Companion: This basic Disintegrator should do the trick for now. Pick it up.
-> DONE

=== hint_drones ===
Companion: You made quick work of those Glitch Drones.
-> DONE

// Armory scripted beat: the malfunctioning drone flies through the door after the weapon pickup.
=== armory_broken_drone ===
Companion: Looks like this one's broken, we should still take him out.
-> DONE

// ---- Wake chamber: first conversation (the opening cutscene sits her up and drops straight into it; the
// wake-chamber intro-talk dialogueTrigger also starts it as a fallback) ----
=== hub_intro ===
~ met_companion = true
Companion: You're finally here. Don't rush, your mind is still adjusting.
* [What is this place?] What is this place?
    Companion: Your mind is inside the mainframe of Evermind's security system. You've been uploaded to subvert the system and grant access to the Null Syndicate.
* [Who are you?] Who are you?
    ~ asked_who = true
    Companion: I am the Terminal Operator for Null Syndicate. You can call me t0ns.
- You: Null Syndicate?
{asked_who: Companion: A criminal organization that specializes in cyber hacking. Your body has been abducted and your consciousness connected to the mainframe of Evermind.}
{not asked_who: Companion: A criminal organization that specializes in cyber hacking.}
Companion: The security system has corrupted our processes and we needed someone disposable to get things under control. Succeed and you'll earn your freedom.
* [And if I don't?] And if I don't?
    Companion: I suppose you can sit there until your body dies of thirst.
    You: What do you want me to do?
* [What do you want me to do?] What do you want me to do?
- Companion: First things first, we need to get up to Central Processing. My programs are running out of control up there and need to be reset. I'll guide you along the way.
Companion: When you're ready, head through that door over there. #shot:door
-> END

// Hub bottom platform, arriving from the wake-chamber armory portal: conversation on entry.
=== hub_bottom_arrival ===
Companion: Up there is the door to Central Processing. Once we go through, we'll have to deal with more rogue processes, so get ready for a fight. #shot:reveal
Companion: Clear out the enemies and I'll be able to regain some control over the area. #shot:reveal
-> END

// Hub main platform, 10 s after arriving in the upper area (arrival checkpoint timer, played by main.ts).
// The Q waypoint prompt is taught later, when the player clears their first gate area.
=== hub_gate_hint ===
Companion: Head to the Garbage Collection gate first. Clear out the processes gathered there.
-> DONE

// Hub armory, after arming at the terminal (dialogueTrigger armory-dialog, when "hub-armed"): conversation.
=== hub_armory_dialog ===
Companion: Now that you're better equipped, we can open the way to Garbage Collection.
Companion: The system is flooded with useless data and needs to be reset.
-> END

// Follow-up after the armory conversation ends (played as a bark by main.ts).
=== head_to_gc ===
Companion: Let's head over to Garbage Collection.
-> DONE

// Follow-up after the optional repair station objective is resolved during the armory stage (bark by main.ts).
=== head_to_armory ===
Companion: Now let's head to the armory.
-> DONE

// Hub Garbage Collection gate, stepping into the gate box while the debris pile still blocks the doorway.
=== gc_rocket_prompt ===
Companion: Use Packet Burst to open the way.
-> DONE

// Garbage Collection entry platform, stepping through the hall portal: Grant introduces the area and its goal.
=== gc_arrival ===
Companion: We've arrived at Garbage Collection.
Companion: Over there is the center core, that's all backed up. We need to find our way over there and clean it out.
Companion: The giant weapon platform next to it should do the trick.
-> END

// Garbage Collection jump-pad platform: the companion cloaks a route ramp into existence.
=== gc_path_reveal ===
Companion: I'll create a path for us.
-> DONE

// Garbage Collection checkpoint-2: one-line bark when landing on the platform (no cutscene).
=== gc_checkpoint ===
Companion: We're almost there! Once we're on the stream it will take us the rest of the way.
-> DONE

// Garbage Collection giant stream: bark once the player reaches/gets onto the stream.
=== gc_stream_ride ===
Companion: Stay steady, and when we get to the drop, aim for the center!
-> DONE

// Garbage Collection arena landing plateau above the fishbowl: point the player at the giant weapon platform.
=== gc_weapon_platform ===
Companion: Head over to the giant weapon platform and clear out this mess.
-> DONE

// Garbage Collection arena catwalk edge: bark on reaching the edge overlooking the floating-platform jumping puzzle.
=== gc_floating_platforms ===
Companion: Floating platforms, how original!
-> DONE

// ---- Hub: back from arena 1 (dialogueTrigger return-talk, requires arena-1) ----
=== hub_after_arena_1 ===
Companion: You're back. The first vault is open, and they noticed.
{trust > 0: Companion: You did that faster than they planned for. I like that.}
{trust < 0: Companion: You still don't trust me. Fine. The vault speaks for itself.}
* [What was in it?] What was in the vault?
    Companion: Pieces of you. Memories they filed away. I'll show you when it's safe.
* [What's next?] Where to now?
- Companion: Route two just opened on the east side. {completedArenas} down, two to go.
-> END
