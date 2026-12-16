// FIRST STOP  /  Standalone opening draft for Ink. Play from the top for the chamber.
// After the chamber, each named knot is an independent entry point in play order.
// Comments beginning with @ are performance cues. The game does not speak them.
// T0NS = “Tones”. He's enjoying this. He can afford to let her win an argument.
// She's scared and listening closely. By the end she's using him to test a theory.
// Working cover story: Evermind stores human backups. TRACE is a Null search program.
// No live triggers, game state, levels or audio are changed by this file.

VAR heard_room = false
VAR asked_why = false
VAR asked_boss = false
VAR asked_tune = false
VAR tested_operator = false

-> wake_chamber

EXTERNAL prompt(id)
=== function prompt(id) ===
~ return

// Conversation. A four-note fragment of his eventual boss theme.
=== wake_chamber ===
// @ Black. A man hums four notes, tries a different ending, starts again. Red light comes up. A small machine is hovering over the bed.
T0NS: Oh, you're finally here.
You: Did I miss my stop?
T0NS: By six. We took you off at South Ferry.
You: Who's “we”?
T0NS: Null Syndicate.
You: Get away from me.
// @ He backs up a few inches.
You: Further.
// @ He glides to the far side of the room. The voice stays just as close.
You: Why can I still hear you like that?
T0NS: I'm on your link.
You: I don't have a link.
T0NS: You do now.
// @ She feels behind her ear. Nothing.
T0NS: Your body's with us. We've put your mind inside Evermind's computer system.
You: Evermind? The people who back you up in case you die?
T0NS: That's them. I'm T0NS. Terminal Operator, Null Syndicate.
You: Then disconnect me, Tones.
T0NS: Get me into the Vault and I will. I'll even put you back on the train.
You: Whose backup are you after?
T0NS: We want control of Evermind.
You: You want me to hand you every person in there?
T0NS: I want you to open a door.
-> wake_questions

=== wake_questions ===
* {not heard_room} [Where's my body? #wheel:tl] Let me see where you're keeping me.
    ~ heard_room = true
    T0NS: I can give you the room mic.
    // @ A monitor ticks under the station chime. The last note catches and plays twice.
    You: South Ferry. They still haven't fixed that speaker.
    T0NS: Good ear.
    You: There's a clinic under the east platform. Is that where I am?
    // @ The feed cuts out.
    T0NS: That was a very productive three seconds for you.
    -> wake_questions
* {not asked_why} [Why me? #wheel:tr] You grabbed a stranger off a train. What makes you think I can get you in?
    ~ asked_why = true
    T0NS: Our first wave lasted eleven seconds. Then Evermind turned our own programs against us.
    T0NS: So we're trying something the system was built to let in. A living human mind.
    You: Anybody would've done?
    T0NS: More or less.
    You: Then why wait six stops?
    T0NS: South Ferry has an elevator. You were on a stretcher.
    -> wake_questions
* {not asked_boss} [Who's in charge? #wheel:l] Put me through to whoever planned this.
    ~ asked_boss = true
    T0NS: What would you like to say?
    You: You picked the wrong girl.
    T0NS: I'll make sure he gets every word.
    -> wake_questions
* {not asked_tune} [That tune… #wheel:r] What were you humming when I woke up?
    ~ asked_tune = true
    T0NS: Something I've been working on.
    You: You keep stopping at the same spot.
    T0NS: That's where the other parts come in.
    -> wake_questions
+ [Show me the way. #wheel:br] Show me how to get to the Vault.
    T0NS: We go through Central Processing. Just through that door.
    -> wake_door
+ [Prove you have control. #wheel:bl] You say you can let me out. Let's see you open that door.
    ~ tested_operator = true
    T0NS: Fair enough.
    -> wake_door

=== wake_door ===
// @ He turns to the door. A little flourish, as if he's holding it for her.
T0NS: Open.
// @ Two flat denial tones. The door stays red.
{tested_operator:
    You: Well, I'm convinced.
    T0NS: There's a reason I brought you along.
- else:
    You: Is that going to be a problem?
    T0NS: Let's find out.
}
T0NS: See the switch beside the door? Walk over and try it.
-> END

// Movement. Single lines play in motion. Use the existing interaction prompt at the switch.
=== door_opened ===
// @ The switch goes green at her touch. He slips through first.
T0NS: There. Same door. Different answer.
-> DONE

=== first_jump ===
~ prompt("jump")
T0NS: Jump over that first barrier.
-> DONE

=== first_duck ===
~ prompt("slide")
T0NS: Duck under this one.
-> DONE

=== platforms ===
// @ He floats over the first gap, then turns to watch her.
T0NS: Get a running start. Jump from the edge of each platform.
-> DONE

// Only after a short jump. Do not repeat on every attempt.
=== platform_retry ===
T0NS: A little later on the jump. You've got room for one more step.
-> DONE

// Conversation on solid ground before the first ramp.
=== surf_landing ===
// @ The floor ends. A luminous strip runs along a steeply banked wall.
You: What happened to the floor?
T0NS: See that strip along the wall?
You: Yeah.
T0NS: That's your floor.
You: Of course it is.
T0NS: Face along the ramp. Hold forward and walk straight onto it.
-> END

=== surf_straight ===
T0NS: That's surfing. Keep holding forward. The ramp will carry you.
-> DONE

// Before the curve, with time to read the line before the player reaches it.
=== surf_curve ===
T0NS: Keep holding forward. Turn your view with the bend as you reach it.
-> DONE

// Corrections are alternatives. Use only when the corresponding error is known.
=== surf_early ===
T0NS: Turn too soon and you fly off. Wait until the bend's under your feet.
-> DONE

=== surf_late ===
T0NS: You turned late and rode up the wall. Turn a little sooner to keep your speed.
-> DONE

=== surf_next ===
T0NS: Eyes on the stretch you're riding. The exit can wait.
-> DONE

=== surf_clear ===
{asked_tune:
    // @ He hums his four notes again, perfectly timed to her landing.
    T0NS: Right on cue.
- else:
    T0NS: Look at that. You're ahead of me.
}
-> DONE

// Conversation on a safe overlook. The player can inspect TRACE before it can hit her.
=== trace_encounter ===
// @ A crawler sweeps a narrow red line across the floor below. It bears the same insignia as T0NS.
You: That little spider down there. One of yours?
T0NS: TRACE. A search program.
{asked_why:
    You: One of the eleven-second wonders?
    T0NS: This one made it to nine.
- else:
    T0NS: Evermind turned our first wave against us. Now they go after anything with a Syndicate signature.
}
You: Can you shut it down?
T0NS: TRACE. Terminate.
// @ The same two denial tones as the door. The red line snaps to her wrist. A Null mark lights up under her skin.
You: What did you put in my arm?
T0NS: Our signature. It's how I keep track of you.
You: So that thing thinks I'm one of you.
T0NS: As far as it's concerned, you are.
You: Take it off.
T0NS: Then how would I find you when it's time to go home?
-> END

=== trace_pickup ===
// @ A weapon becomes available before the barrier opens. Leave the firing input to the on-screen prompt.
T0NS: Pick that up. You'll have to take TRACE out yourself.
-> DONE

=== trace_live ===
~ prompt("fire")
T0NS: Here it comes.
-> DONE

=== trace_clear ===
T0NS: Process terminated.
-> DONE

// Mixed run. Give each cue space. Skip a cue if she's already past it.
=== final_run ===
T0NS: Central Processing's just ahead. Duck under the gate and ride the bend.
-> DONE

=== final_gap ===
T0NS: Jump the gap. Another TRACE on the landing.
-> DONE

// Conversation at the hub entrance. Give the view a moment before he talks.
=== hub_intro ===
// @ The last TRACE breaks apart. The chamber opens up around her. He lets her take in the height of the shaft.
T0NS: Welcome to Central Processing.
You: Is that the Vault up there?
T0NS: Top of the shaft. Behind a firewall and a very expensive lock.
You: What's spilling out of those doors?
T0NS: Our first attack jammed Garbage Collection. Now the whole system's backing up.
T0NS: Get it running again and we can reach the Firewall and Access Control.
// @ Something pale stirs in the overflow. A soft jointed hand presses against the glass. She raises her hand to meet it.
You: What's this one called?
T0NS: Step back.
// @ It strikes the glass directly over the mark on her wrist. She pulls away.
You: That went for the mark.
T0NS: Yes.
You: Is it one of yours?
T0NS: No.
{heard_room:
    // @ The station chime drifts up from the overflow. The last note plays twice.
    You: You left the mic on.
    T0NS: I didn't.
    // @ Give her a moment to look back down.
}
{tested_operator:
    // @ He waits to one side of the next switch.
    You: My turn again, Mr. Operator?
    T0NS: You're getting the hang of this.
- else:
    You: And I suppose I'm opening all the doors.
    T0NS: If you'd be so kind.
}
You: Where do we start?
T0NS: First stop, Garbage Collection.
-> END
