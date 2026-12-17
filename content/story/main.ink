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

// Wake chamber hallway: the fallen column to duck under, then the wall to jump over
=== tut_crouch ===
~ prompt("crouch")
-> DONE

=== tut_jump ===
~ prompt("jump")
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
Companion: There's your gun, right under the light. Grab it and the door on the far side should unlock.
-> DONE

=== hint_drones ===
Companion: Glitch Drones. The two in the back aggro the second you walk in — stay moving and take them out.
-> DONE

// Armory scripted beat: the malfunctioning drone flies through the door after the weapon pickup.
=== armory_broken_drone ===
Companion: Looks like this one's broken, we should still take him out.
-> DONE

// Hub bottom ramp platform: companion line on arriving from the armory portal.
=== hub_bottom_arrival ===
Companion: This is the final one. The hub is up ahead, right through that hole in the ceiling.
-> DONE

// ---- Wake chamber: first conversation (the opening cutscene sits her up and drops straight into it; the
// wake-chamber intro-talk dialogueTrigger also starts it as a fallback) ----
=== hub_intro ===
~ met_companion = true
Companion: Oh, you're finally here. Don't try to move too fast, your mind is still loading.
Companion: You're in the Boot Sector. Everything you see is running on their machine. Including you.
* [Who are you?] Who are you? Where am I really?
    ~ asked_who = true
    Companion: I'm your guide in here. They built me to keep you on task. I'd rather just keep you alive.
* [Get me out.] Get me out of here. Now.
    ~ trust -= 1
    Companion: If there were a door, I'd have opened it. The only way out is through their missions.
* [What do they want?] What do they want from me?
    Companion: Data. Three vaults, three routes out of this sector. They want what's inside.
- Companion: The routes are surf lines. Keep your speed up and you'll be fine.
* [I can do that. #wheel:tr] I can do that.
    ~ trust += 1
    Companion: I know you can. I've seen your reflexes.
* [Why should I trust you? #wheel:br] Why should I trust anything you say?
    ~ trust -= 1
    Companion: You shouldn't, yet. Watch what I do, not what I say.
* [Later. #wheel:l] Let's just go.
- Companion: The north gate. I'll be in your ear the whole way.
-> END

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
