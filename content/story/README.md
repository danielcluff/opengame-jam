# Story (Ink)

Dialogue is written in [Ink](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md).
`main.ink` is the entry point (it `INCLUDE`s the other files). The game compiles it at build time; in dev, saving
a `.ink` file reloads the page, and compile errors show in Vite's overlay. MCP `story_check` compiles it and lists
knots, variables and errors without the game running.

## Conventions

```ink
=== hub_intro ===                               // a conversation: a dialogueTrigger (or code) starts this knot
Companion: Line text.                           // "Name: text" sets the speaker; no name = narration
* [Who are you?] Who are you, really?           // [wheel label] + the full line the player says
    Companion: An answer.
* [Get me out. #wheel:br] Get me out of here.   // #wheel:<slot> in the brackets: tr r br tl l bl
    ~ trust -= 1                                // flags are Ink VARs (declared in main.ink)
- Companion: Lines after the choices rejoin here.
-> END
```

- **Speakers:** `Companion` and `You` have fixed colors; other names get their own. The text after a choice's
  `[label]` is shown as the player (`You`) speaking.
- **Wheel:** 2–6 choices. Without `#wheel:` tags they fill top-right, right, bottom-right, then the left side.
  Keys 1–6 pick in the order written.
- **Camera shot:** a line ending in `#shot:door` frames both characters from behind their midpoint with the
  conversation's doorway centered between them (used by the wake-chamber closing line). `#shot:reveal` holds a
  long-lens shot on the conversation's destination doorway, then pulls back into a wide two-shot of both characters
  with the route up ahead in frame (used by `hub_bottom_arrival`; tag every line of that beat so the move continues).
  `#shot:focus` holds a long lens on a distant landmark for the whole line without pulling back (used by
  `gc_checkpoint` to point out the destination platform). Without a target any of these falls back to the normal two-shot.
- **Conversations pause the game.** End them with `-> END` (or `-> DONE`).
- **Barks** are one-line knots named `bark_<event>`, played during gameplay without pausing (`barks.ink`).
  Events: `kill`, `low_health`, `aggro`, `surf`, `jump`, `boss_wake`, `respawn`, `enter_<zone id, - as _>`. Use `{~a|b}`
  shuffles so repeats vary; for a one-time first line, check the knot's visit count in the knot itself
  (e.g. `=== bark_respawn ===` with `{bark_respawn == 1: Companion: First line.}` and `{bark_respawn > 1: {~Companion: Later line.}}`). Cooldowns: 25 s per event
  (`aggro` 10 s), 5 s between any barks (`dialogueTuning`).
- **Variables the game sets:** `completedArenas` (arenas whose boss is defeated). The story state (VARs, choices,
  which lines played) is saved with the game's progress, so renaming or removing a VAR can invalidate old saves
  (the game then starts the story fresh). The game can read any VAR (MCP `dialogue_state`).
- **Triggers:** a `dialogueTrigger` zone entity starts its `knot` when the player walks in (`mode`: conversation
  or bark; `once` by default). Add one in the editor palette ("Dialogue").
  `requires` (zone ids) / `requiresCount` hold a trigger back until those arenas are completed
  (e.g. `hub_after_arena_1`).

- **Tutorial prompts:** `~ prompt("slide")` shows a control prompt (ids in `packages/game/src/tutorial/tutorial.ts`).
  To teach something in a place, point a `dialogueTrigger` (mode `bark`) at a knot that calls it, like `tut_walk`.
- **Room hints:** knots named `hint_<room>` are companion barks (one line + optional `~ prompt(...)`) placed at each room
  entrance with a `dialogueTrigger` (`mode: bark`, `once: true` — the default). They fire once per playthrough on
  entry; the game remembers the last one fired and, when the player dies, replays that hint after respawning (forced,
  about one death in three) and shows its prompt again; otherwise the generic respawn bark plays. Set
  `replayOnDeath: false` on the trigger for a one-time line (never replayed after a death).

All current writing is placeholder.
