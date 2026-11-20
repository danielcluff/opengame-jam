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

// ---- Hub: first conversation (dialogueTrigger at the hub spawn) ----
=== hub_intro ===
~ met_companion = true
Companion: You're awake. Good. Don't try to move too fast, your mind is still loading.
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
