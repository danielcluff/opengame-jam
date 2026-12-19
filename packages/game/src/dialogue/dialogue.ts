// Dialogue: conversations and barks from one Ink story (content/story/main.ink, compiled at build time).
//
// Conversations (BioWare style) pause the game: lines show one at a time with the speaker's name, and choices
// appear on the dialogue wheel. Barks are short companion lines during play that don't pause anything; they
// run in their own Ink flow, so they never disturb a conversation's position.
//
// Writing conventions (see content/story/README.md):
//   Companion: Line text.         "Name: text" sets the speaker (lines without one are narration)
//   * [Short wheel label] Full line the player says.     The bracket text is what the wheel shows
//   * [Label] #wheel:br           Wheel slot: tr r br tl l bl (default: filled in that order)
//   === bark_<event> ===          Bark for a game event (kill, low_health, surf, respawn, ...)
// Story flags are Ink VARs; the game sets a few (completedArenas) and can read any.
//   ~ prompt("slide")             Show a tutorial control prompt (packages/game/src/tutorial)

import { Story } from 'inkjs';

export interface DialogueLine {
  speaker: string | null;
  text: string;
  tags: string[];
}

export interface DialogueChoice {
  index: number;
  text: string;
  /** Wheel slot (tr, r, br, tl, l, bl) or null for automatic placement. */
  slot: string | null;
}

/** What a UI implements to show dialogue. */
export interface DialogueView {
  /** Show a conversation line; `choices` are shown with it when the line leads into a choice. */
  line(line: DialogueLine, choices: DialogueChoice[] | null): void;
  /** Conversation over. */
  close(): void;
  /** Show a bark subtitle (doesn't need input). */
  bark(line: DialogueLine): void;
}

export const dialogueTuning = {
  /** Seconds before the same bark event can play again. */
  barkCooldown: 25,
  /** Minimum seconds between any two barks. */
  barkGap: 5,
};

/** Game-facing variable names written by the game (declared as VARs in main.ink). */
export const STORY_VARS = ['completedArenas'] as const;

export class Dialogue {
  readonly story: Story;
  /** Knot of the running conversation, or null. */
  active: string | null = null;
  current: { line: DialogueLine; choices: DialogueChoice[] | null } | null = null;
  /** Called when a conversation starts (true, null) or ends (false, the knot it ran): pause/free mouse, autosave. */
  onActiveChange?: (active: boolean, knot: string | null) => void;
  /** Called after a bark plays (the companion's visor pulses; `knot` is the Ink knot that produced it). */
  onBark?: (line: DialogueLine, knot: string) => void;
  /** Called for each conversation line just before the view shows it (voiced cutscene dialogue). */
  onLine?: (line: DialogueLine, knot: string | null) => void;
  /** Ink called `prompt("id")` (EXTERNAL in main.ink): show a tutorial control prompt (`force`: show it again even if finished). */
  onPrompt?: (id: string, force?: boolean) => void;
  /** Set while a bark runs: prompt() calls from it should re-show finished prompts (death replays). */
  private forcePrompt = false;
  /** While `time < priorityUntil`, only priorityBark() may play (no other bark talks over a scripted reveal). */
  private priorityUntil = -Infinity;
  private priorityPlay = false;
  /** The last barkKnot() call ran its knot (even if it had no line, e.g. a knot that only calls prompt()). */
  barkRan = false;
  /** Name shown for the player's own lines (the text after a choice's [label]). */
  playerName = 'You';
  private justChose = false;
  private lastBark = -Infinity;
  private barkAt = new Map<string, number>();
  private time = 0;
  stats = { conversations: 0, barks: 0 };

  constructor(
    storyJson: unknown,
    private view: DialogueView,
  ) {
    this.story = new Story(storyJson as never);
    this.story.onError = (msg) => console.warn('[ink]', msg);
    // Not lookahead-safe: Ink must not call it while peeking ahead for glue, or a prompt would show early
    this.story.BindExternalFunction('prompt', (id: unknown) => void this.onPrompt?.(String(id), this.forcePrompt), false);
  }

  /** Does the story have this knot? */
  has(knot: string) {
    return !!this.story.KnotContainerWithName(knot);
  }

  get(name: string): unknown {
    const vs = this.story.variablesState as unknown as { $(n: string): unknown; GlobalVariableExistsWithName(n: string): boolean };
    return vs.GlobalVariableExistsWithName(name) ? vs.$(name) : undefined;
  }

  /** Set a story variable if the story declares it (ignored otherwise). */
  set(name: string, value: number | string | boolean) {
    const vs = this.story.variablesState as unknown as { $(n: string, v: unknown): void; GlobalVariableExistsWithName(n: string): boolean };
    if (vs.GlobalVariableExistsWithName(name)) vs.$(name, value);
  }

  // ---------------------------------------------------------------------------------------------
  // Save state

  /** The whole story state (variables, visit counts, flows) as JSON, for the save. */
  saveState(): string {
    return this.story.state.ToJson();
  }

  /** Restore a saved story state. Returns false if it doesn't fit this story (it was rewritten): keeps the fresh state. */
  loadState(json: string) {
    try {
      this.story.state.LoadJson(json);
      return true;
    } catch (e) {
      console.warn('[ink] saved story state could not be loaded; starting fresh', e);
      this.story.ResetState();
      return false;
    }
  }

  /** Start the story over (new game). */
  resetState() {
    this.end();
    this.story.ResetState();
    this.priorityUntil = -Infinity;
    this.priorityPlay = false;
  }

  // ---------------------------------------------------------------------------------------------
  // Conversations

  /** Start a conversation at `knot`. Returns false if one is running or the knot doesn't exist. */
  start(knot: string) {
    if (this.active || !this.has(knot)) return false;
    this.story.SwitchToDefaultFlow();
    this.story.ChoosePathString(knot);
    this.active = knot;
    this.stats.conversations++;
    this.onActiveChange?.(true, knot);
    this.next();
    return true;
  }

  /** Continue past the current line (no-op while choices are up). */
  advance() {
    if (!this.active || this.current?.choices) return;
    this.next();
  }

  /** Pick a choice by its index in the current choice list. */
  choose(index: number) {
    if (!this.active || !this.current?.choices) return false;
    if (!this.current.choices.some((c) => c.index === index)) return false;
    this.story.ChooseChoiceIndex(index);
    this.justChose = true;
    this.next();
    return true;
  }

  private next() {
    const s = this.story;
    while (s.canContinue) {
      const raw = s.Continue() ?? '';
      const line = parseLine(raw, s.currentTags ?? []);
      if (!line.text) continue; // empty lines (logic, glue)
      // The first unnamed line right after a choice is the player saying it
      if (this.justChose && !line.speaker) line.speaker = this.playerName;
      this.justChose = false;
      const choices = !s.canContinue && s.currentChoices.length ? this.choices() : null;
      this.current = { line, choices };
      this.onLine?.(line, this.active);
      this.view.line(line, choices);
      return;
    }
    if (s.currentChoices.length) {
      // Choices with no line before them: show them under an empty line
      this.current = { line: { speaker: null, text: '', tags: [] }, choices: this.choices() };
      this.view.line(this.current.line, this.current.choices);
      return;
    }
    this.end();
  }

  private choices(): DialogueChoice[] {
    return this.story.currentChoices.map((c) => {
      const slot = (c.tags ?? []).map((t) => /^wheel:\s*(\w+)/.exec(t.trim())?.[1]).find(Boolean) ?? null;
      return { index: c.index, text: c.text.trim(), slot };
    });
  }

  /** End the running conversation (also used to skip). */
  end() {
    if (!this.active) return;
    const knot = this.active;
    this.active = null;
    this.current = null;
    this.view.close();
    this.onActiveChange?.(false, knot);
  }

  // ---------------------------------------------------------------------------------------------
  // Barks

  /**
   * Play the bark for a game event (`bark_<event>` knot), unless a conversation is running, a bark played
   * recently, or this event barked within its cooldown (override with `cooldown` seconds). Returns the line
   * played, or null.
   */
  bark(event: string, force = false, cooldown = dialogueTuning.barkCooldown): DialogueLine | null {
    return this.barkKnot(`bark_${event}`, event, force, false, cooldown);
  }

  /**
   * Play any knot as a bark. `key` is what the per-event cooldown is tracked by (default
   * `dialogueTuning.barkCooldown`, override with `cooldown` seconds). `force` ignores the cooldowns
   * (and a running conversation); `forcePrompt` makes `prompt()` calls inside it re-show finished prompts.
   */
  barkKnot(knot: string, key = knot, force = false, forcePrompt = false, cooldown = dialogueTuning.barkCooldown): DialogueLine | null {
    this.barkRan = false;
    if (!this.has(knot)) return null;
    if (!this.priorityPlay && this.time < this.priorityUntil) return null; // a priority bark owns the subtitle/voice
    if (!force) {
      if (this.active) return null;
      if (this.time - this.lastBark < dialogueTuning.barkGap) return null;
      if (this.time - (this.barkAt.get(key) ?? -Infinity) < cooldown) return null;
    }
    const s = this.story;
    s.SwitchFlow('barks');
    s.ChoosePathString(knot);
    let line: DialogueLine | null = null;
    this.forcePrompt = forcePrompt;
    try {
      while (s.canContinue) {
        const l = parseLine(s.Continue() ?? '', s.currentTags ?? []);
        if (l.text && !line) line = l; // a bark is one line; extra lines are ignored
      }
    } finally {
      this.forcePrompt = false;
      s.SwitchToDefaultFlow();
    }
    this.barkRan = true;
    if (!line) return null; // e.g. a once-only bark that's used up
    this.lastBark = this.time;
    this.barkAt.set(key, this.time);
    this.stats.barks++;
    this.view.bark(line);
    this.onBark?.(line, knot);
    return line;
  }

  /**
   * True when a priority bark can play now without cutting off an earlier bark or its priority lock window:
   * no priority lock is active and at least `gap` seconds have passed since the last bark started.
   */
  canPriorityBarkNow(gap = 0): boolean {
    return this.time >= this.priorityUntil && this.time - this.lastBark >= gap;
  }

  /**
   * Play a knot as a priority bark: forced (ignores cooldowns and interrupts whatever is showing), and every
   * other bark is ignored for `seconds` so nothing talks over it.
   */
  priorityBark(knot: string, seconds = 5): DialogueLine | null {
    this.priorityPlay = true;
    let line: DialogueLine | null = null;
    try {
      line = this.barkKnot(knot, knot, true);
    } finally {
      this.priorityPlay = false;
    }
    if (line) this.priorityUntil = this.time + seconds;
    return line;
  }

  /** Clear the per-event cooldown for `key` so that bark can play again right away. */
  clearBarkCooldown(key: string) {
    this.barkAt.delete(key);
  }

  tick(dt: number) {
    this.time += dt;
  }

  /** Summary for tools. */
  state() {
    const vars: Record<string, unknown> = {};
    const vs = this.story.variablesState as unknown as { _globalVariables: Map<string, unknown>; $(n: string): unknown };
    for (const name of vs._globalVariables.keys()) vars[name] = vs.$(name);
    return { active: this.active, current: this.current, vars, stats: { ...this.stats } };
  }
}

/** "Name: text" → speaker + text; `#speaker:Name` tag overrides. */
export function parseLine(raw: string, tags: string[]): DialogueLine {
  let text = raw.trim();
  let speaker: string | null = null;
  const m = /^([A-Za-z][\w .'-]{0,24}):\s+(.*)$/s.exec(text);
  if (m) {
    speaker = m[1];
    text = m[2].trim();
  }
  for (const t of tags) {
    const sm = /^speaker:\s*(.+)$/.exec(t.trim());
    if (sm) speaker = sm[1].trim();
  }
  return { speaker, text, tags };
}
