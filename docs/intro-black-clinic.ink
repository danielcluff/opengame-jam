// Standalone opening, second take. Working names only.
// The Black Clinic sells stolen secrets. Stitch runs this extraction.
// He pitches himself as the field guide. Play him like a brilliant host
// who has arranged every detail of an evening for his own amusement.
// The Continuity Exchange is the cover story. The Vault label hides Control Plane.
// Play from the top for the chamber. Other knots are separate scene entries.

VAR trust = 0
VAR asked_who = false
VAR met_companion = false
VAR asked_why = false
VAR asked_body = false
VAR asked_job = false

-> wake_chamber

=== wake_chamber ===
~ met_companion = true
// A small flying machine is practicing his introduction in the glass.
Companion: On behalf of the entire staff of the Black Cli–
// She opens her eyes.
Companion: Oh, you're finally here. How much of that did you hear?
You: Black Clinic.
// A beat.
Companion: Well, that saves us the introductions.
You: I was on the train.
Companion: You were. We took you off at South Ferry.
You: That's six stops past my house.
Companion: Better elevators. We had a stretcher.
You: Where am I?
Companion: Your body's at the Clinic. We've linked your mind to the Continuity Exchange.
You: The place that keeps backups of people?
Companion: That's the one. I'm Stitch. I'll be showing you around.
You: I want out, Stitch.
Companion: And we want the keys to the Exchange. Get me into the Vault and I'll send you home.
-> questions

=== questions ===
* {not asked_body} [Prove I'm alive.] Let me see my body.
    Companion: I can do audio.
    // A monitor ticks. A train rattles by. Three descending notes from a station PA.
    You: That's the South Ferry chime.
    Companion: Good ear.
    You: You're still at the station.
    Companion: And that's enough audio.
    ~ asked_body = true
    -> questions
* {not asked_why} [Why me?] What makes you think I can break into the Exchange?
    Companion: We sent in a hundred Orderlies. The system took them apart, put them back together and sent them right back at us.
    You: So you started pulling people off trains?
    Companion: The Exchange is built to let human minds in. Seems worth a try.
    You: You could've asked.
    Companion: Would you have said yes?
    ~ asked_why = true
    -> questions
* {not asked_job} [What's in the Vault?] Whose backup are you after?
    Companion: Imagine you could decide who gets restored. Who gets a second life. What do you suppose people would pay for that?
    You: You want the whole Exchange.
    Companion: Now you're caught up.
    ~ asked_job = true
    -> questions
* {not asked_who} [Who's in charge?] Put me through to whoever planned this.
    Companion: What would you like to say?
    You: You picked the wrong girl.
    Companion: I'll make sure he gets every word.
    ~ asked_who = true
    -> questions
+ [Show me the Vault.] Fine. Show me the Vault.
    ~ trust += 1
    Companion: Gladly. Come stand by the glass.
    -> chamber_exit
+ [What if I refuse?] What if I just sit here?
    ~ trust -= 1
    Companion: Then we get to hear the rest of my welcome speech.
    You: How long is it?
    Companion: There's an intermission.
    You: Move.
    -> chamber_exit

=== chamber_exit ===
// A narrow view of the hub. Stitch projects VAULT over the structure above it.
Companion: See that tower? Central Processing. The Vault's right above it.
You: What's all that stuff spilling out of the bottom?
Companion: Ah. That's where we come in.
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
// A machine with the same Black Clinic emblem as Pip is trying to force a door.
=== intro_orderly ===
You: Same badge as yours.
Companion: Orderly Six. Used to carry my equipment.
{not asked_why:
    Companion: The Exchange turned our first wave against us. They'll go after anything with a Clinic signature.
}
You: Including me?
Companion: Check your wrist.
// A black surgical cross lights up under her skin.
You: Take it off.
Companion: That's your return ticket.
-> END

=== intro_pickup ===
Companion: Take the weapon from the rack. Six is coming through.
-> DONE

=== intro_clear ===
Companion: There goes a perfectly good pair of hands.
-> DONE

=== intro_final_run ===
Companion: Under the gate, around the bend, then jump the gap. One more Orderly on the far side.
-> DONE

=== central_processing_arrival ===
// A cascade of discarded objects pours into the hub, spilling across both side exits.
Companion: Welcome to Central Processing. Mind the luggage.
You: Is that a train seat?
Companion: Somewhere under all that is Garbage Collection. Our first attack jammed it solid.
You: And the way up?
Companion: Behind a firewall and a locked door. Both controls are buried in this mess.
You: So I get Garbage Collection running again.
Companion: Exactly. I'll find you a way down.
// A pale, many-jointed thing pulls the seat free. It carefully smooths the fabric.
You: One of yours?
Companion: No. We call that stuff Bloom. Give it room.
// It lunges when her marked wrist comes into view. A shutter drops between them.
You: It went straight for the mark.
Companion: Lucky you kept it on the other side of the glass.
-> END

// Return beats for the proposed route. Either middle objective can come first.
VAR firewall_open = false
VAR door_open = false

=== collection_restarted ===
// The pile drains. FIREWALL and ACCESS CONTROL come into view on opposite sides.
Companion: There we are. Two ways to make my day.
You: Firewall lets your people through. Access Control gets the door open.
Companion: Dealer's choice. We'll need both.
-> END

=== firewall_complete ===
~ firewall_open = true
// Fresh Orderlies enter Central Processing, helping suppress the remaining rogues.
You: That one's waving at me.
Companion: Fresh shift. Now the Firewall's open, I can bring them in as fast as we lose them.
You: How do I tell which ones are ours?
Companion: Ours wave.
-> route_check

=== access_complete ===
~ door_open = true
You: It accepted my override.
Companion: Of course it did.
You: Of course?
Companion: I have tremendous faith in you.
-> route_check

=== route_check ===
{
- firewall_open && door_open:
    Companion: Look up. The Vault's open.
    // Keep the real name hidden until the reveal.
- firewall_open:
    Companion: That leaves the lock. Access Control is across the hub.
- else:
    Companion: Door's unlocked. Now we need a way through the Firewall.
}
-> END

// Optional late payoff. The false label peels away to reveal CONTROL PLANE.
=== control_plane_reveal ===
You: Where's the Vault?
Companion: You needed a reason to come up here.
You: This is my link. That's my name.
Companion: Yes.
You: Who's on the other end, Stitch?
{asked_who:
    Companion: You had a message for him once. Do you remember?
    You: You picked the wrong girl.
    Companion: I heard you the first time.
- else:
    Companion: Oh, you've been talking to him since South Ferry.
}
-> END
