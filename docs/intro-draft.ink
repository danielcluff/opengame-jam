// Opening draft · Three Knocks
// Standalone Ink for review. Play from the top for the chamber.
// Later conversations and individual movement lines have their own entry points.
// Working names: Hollis Recovery / Meridian Trust / Pip / Porters / Bloom.
// Alternatives in the same order:
//   Civic Salvage / First Municipal / Kit / Clerks / Overgrowth
//   Vesper Group / The Orison Archive / Bell / Ushers / Choir
// Direction: Pip is genuinely relieved to have someone to talk to.
// She wants practical proof of every promise. Let her find the holes herself.

VAR trust = 0
VAR asked_who = false
VAR met_companion = false
VAR asked_why = false
VAR asked_body = false
VAR asked_job = false

-> wake_chamber

=== wake_chamber ===
// Black. Three quick taps on glass. Her fingers answer with two before her eyes open.
// A small flying machine backs away from the glass.
Companion: Oh, you're finally here.
You: Do that again.
Companion: Do what?
You: The knock. How do you know that knock?
Companion: Oh. It's in the wake-up instructions.
You: Whose instructions?
Companion: Hollis Recovery. I'm Pip. Can you sit up?
You: I was on the train.
Companion: Do you remember getting off?
You: No.
Companion: Okay. I'll have to do this part, then.
Companion: Hollis took you off the train. They put your body on a link and fed your mind into Meridian Trust's computer system.
You: The bank?
Companion: Yes.
You: You kidnapped me to rob a bank?
Companion: They want control of it. All of it.
Companion: Get them in and they disconnect you. You get to go home.
-> questions

=== questions ===
* {not asked_body} [Where's my body?] Where are they keeping me?
    ~ asked_body = true
    Companion: I get a pulse and a bed number. Fourteen.
    You: What's my pulse?
    Companion: A hundred and twelve.
    You: Give me a second.
    // She takes one long, slow breath.
    Companion: A hundred and six.
    You: Okay. Keep that window open.
    Companion: I will.
    -> questions
* {not asked_why} [Why me?] I don't even have an account at Meridian.
    ~ asked_why = true
    Companion: Our first team got locked out in eleven seconds. We tried again and the bank took over everything we'd sent in.
    You: So now you're trying people?
    Companion: A live mind can change how it thinks halfway through a security check. That's the theory.
    You: How many people did you try before me?
    Companion: You're the first one I've spoken to.
    -> questions
* {not asked_job} [How do we get in?] If we're already inside, what do you need me for?
    ~ asked_job = true
    Companion: We're in the lobby. There are three vaults off Central Processing. Each one holds a piece of the master key.
    You: And once I've got all three?
    Companion: You can give Hollis administrator access.
    You: Can you do that part?
    Companion: No. It has to be you.
    -> questions
* {not asked_who} [Who do you work for?] Pip. If I asked you to cut the link right now, would you?
    ~ asked_who = true
    Companion: I'd put in a request.
    You: Do it.
    Companion: …Denied.
    You: That was quick.
    Companion: I put one in while you were asleep.
    -> questions
+ [What's the first step?] What's the first step?
    ~ trust += 1
    Companion: Get to Central Processing. I'll show you the way.
    -> chamber_exit
+ [I'm getting out.] I'll find my own way out.
    ~ trust -= 1
    Companion: Then you'll want Central Processing. Every connection out of here runs through it.
    -> chamber_exit

=== chamber_exit ===
{not asked_job:
    Companion: Three vaults branch off the hub. Open all three and you'll have the master key.
    You: And Hollis gets the key before I get to wake up. Understood.
}
You: One thing, Pip. If they call, I want to hear it.
{trust > 0:
    Companion: Okay. I'll leave the channel open.
- else:
    Companion: They can hear you now.
    You: Good.
}
-> END

// Moving lines. Only play a correction after that specific mistake.
// Pair jump, duck and pickup with the game's jump, slide and fire prompts.
=== intro_move ===
Companion: Walk over to me. I'll stay where you can see me.
-> DONE
=== intro_jump ===
Companion: Jump the first barrier.
-> DONE
=== intro_duck ===
Companion: Duck under this one.
-> DONE
=== intro_platforms ===
Companion: See the gaps? Take a running jump from the edge of each platform.
-> DONE
=== intro_surf ===
Companion: Let's try surfing. Face down the ramp, hold forward and walk right onto it.
-> DONE
=== intro_surf_straight ===
Companion: That's it. Just keep holding forward.
-> DONE
=== intro_bend ===
Companion: Keep holding forward. Turn your view with the ramp, a little at a time.
-> DONE
=== intro_early ===
Companion: You turned early and flew off. Wait for the bend to reach you.
-> DONE
=== intro_late ===
Companion: You turned late. Climbing the wall costs you speed. Start turning a little sooner.
-> DONE
=== intro_second_bend ===
Companion: Look along the stretch you're riding. Let the exit come to you.
-> DONE

// Short conversation at a safe overlook before the first encounter.
// A machine with the same Hollis emblem as Pip is trying to force a door.
=== intro_porter ===
You: That thing's got your badge.
Companion: It's a Porter. We sent them in to open doors.
You: Can you call it off?
Companion: Porter Six, stand down.
// Its head snaps toward Pip. Pip ducks behind her.
Companion: I was hoping that would work.
{asked_why:
    You: Eleven seconds, huh?
    Companion: Best we ever did.
- else:
    Companion: Meridian got control of our whole fleet. They'll come after us on sight.
}
-> END

=== intro_pickup ===
Companion: Take the weapon from the rack. You'll have to destroy the Porter.
-> DONE
=== intro_clear ===
Companion: Six is down. Give me a second to get the door.
-> DONE
=== intro_final_run ===
Companion: One more run. Duck under the gate, ride the bend, then jump the gap. There's a Porter on the far side.
-> DONE

// At the threshold, after the player is safe. Something soft has grown
// through the glass. As she approaches, it unfolds a hand against the pane.
=== central_processing_arrival ===
Companion: Central Processing. All three routes are still open.
You: Pip, there's something behind the glass.
Companion: Stay back. That's Bloom. Meridian grows it anywhere there's a breach.
You: What's it doing?
// Three quick taps. Her hand starts to lift.
Companion: Don't answer it.
* [You heard it too.] You heard it too. That's the knock you used.
    ~ trust -= 1
    Companion: It must've picked it up from me.
    You: Then how'd you know I was going to answer?
    // Pip has no ready reply.
* [Tap twice.] Let's see if it knows the rest.
    // Two taps. For a moment the hand follows hers. Then it strikes the pane.
    Companion: Back up!
    You: It waited for me.
    Companion: I know.
* [Step away.] Okay, Pip. I'm backing up.
    ~ trust += 1
    Companion: Thank you.
    You: You're shaking.
    Companion: My stabilizer's acting up.
- {asked_body:
    You: What's my pulse now?
    Companion: A hundred and twelve.
    You: And yours?
}
-> END
