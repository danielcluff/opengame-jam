// Dev-overlay drawer for playing with the death sequence on /editor: pick one of the four poses and ten VFX styles,
// play a single preview or auto-tour all styles / all poses, and choose a fixed camera angle for comparisons.
// Selections are saved locally and are also what real deaths use while this panel is mounted (the /editor route);
// normal game routes keep the plain defaults / URL params.
//
// The panel needs live game objects (start a death, orbit the camera, read the active beat), so it talks to main.ts
// through DeathDebugHost. It owns only DOM, choices, persistence and the tour state machine.

import { DEATH_POSES, DEATH_POSE_IDS, getDeathPose, type DeathPoseId } from './poses';
import { DEATH_STYLES, DEATH_STYLE_IDS, DEFAULT_DEATH_STYLE, getDeathStyle, type DeathStyleId } from './styles';

const STORAGE_KEY = 'ogj-death-debug-v1';
const OPEN_KEY = `${STORAGE_KEY}:open`;

export type DeathPoseChoice = 'random' | DeathPoseId;
export type DeathStyleChoice = 'random' | DeathStyleId;
export type DeathTourMode = 'styles' | 'poses';

/** Camera angles offered for previews. `angle` = camera yaw offset from the character's facing (0 = behind, π = front). */
export const DEATH_VIEWS = [
  { id: 'free', label: 'free camera', angle: null },
  { id: 'behind', label: 'behind', angle: 0 },
  { id: 'threequarter', label: '3/4 front', angle: 2.42 },
  { id: 'front', label: 'front', angle: Math.PI },
  { id: 'side', label: 'side', angle: Math.PI / 2 },
] as const;

export type DeathViewId = (typeof DEATH_VIEWS)[number]['id'];
const VIEW_IDS = DEATH_VIEWS.map((v) => v.id) as DeathViewId[];

/** What the drawer needs from main.ts. All callbacks must be cheap and safe to call at any time. */
export interface DeathDebugHost {
  /** Start a quiet preview death for explicit choices (no full-screen reason flash or companion respawn bark). */
  play(pose: DeathPoseId, style: DeathStyleId): void;
  /** Abort the current death and respawn (clears debris). */
  cancel(): void;
  /** Orbit the camera around the character's current facing to `angle` radians (null = leave it alone). */
  applyView(angle: number | null): void;
  isDying(): boolean;
  /** Whether a preview can start now (not in the editor, a conversation, a zone load or a host pause). */
  canPreview(): boolean;
  /** The pose/style of the current (or last) death beat, for the playing status line. */
  active(): { pose: string; style: string } | null;
}

export interface DeathDebugOptions {
  /** Session override (URL params) for the initial pose / style choice. */
  pose?: DeathPoseChoice;
  style?: DeathStyleChoice;
  view?: DeathViewId;
}

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];

export class DeathDebug {
  pose: DeathPoseChoice = 'random';
  style: DeathStyleChoice = DEFAULT_DEATH_STYLE;
  view: DeathViewId = 'free';
  /** Active tour, if any. */
  tour: DeathTourMode | null = null;

  private tourIndex = 0;
  private tourPlaying = false;
  private tourNextAt = 0;
  private open = false;

  private el: HTMLElement | null = null;
  private titleEl!: HTMLButtonElement;
  private noteEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private poseSel!: HTMLSelectElement;
  private styleSel!: HTMLSelectElement;
  private viewSel!: HTMLSelectElement;
  private playBtn!: HTMLButtonElement;
  private stopBtn!: HTMLButtonElement;
  private resetBtn!: HTMLButtonElement;
  private tourStylesBtn!: HTMLButtonElement;
  private tourPosesBtn!: HTMLButtonElement;
  private lastTitle = '';
  private lastNote = '';
  private lastStatus = '';

  constructor(private readonly host: DeathDebugHost, options: DeathDebugOptions = {}) {
    this.load();
    if (options.pose) this.pose = options.pose;
    if (options.style) this.style = options.style;
    if (options.view) this.view = options.view;
  }

  /** What a death should use (resolves random choices). */
  choose() {
    const pose = this.pose === 'random' ? pick(DEATH_POSE_IDS) : this.pose;
    const style = this.style === 'random' ? pick(DEATH_STYLE_IDS) : this.style;
    return { pose, style };
  }

  /** Camera offset for the chosen view, or null for the free/default camera. */
  viewAngle(): number | null {
    return DEATH_VIEWS.find((v) => v.id === this.view)?.angle ?? null;
  }

  /** Build and attach the drawer. Call once. */
  drawer(): HTMLElement {
    const el = document.createElement('div');
    el.id = 'death-drawer';
    this.el = el;
    el.classList.toggle('open', this.open);

    const title = document.createElement('button');
    title.className = 'title';
    title.onclick = () => {
      this.open = !this.open;
      el.classList.toggle('open', this.open);
      try {
        localStorage.setItem(OPEN_KEY, this.open ? '1' : '0');
      } catch {
        /* private mode */
      }
      this.lastTitle = '';
      this.refresh();
    };
    this.titleEl = title;

    const body = document.createElement('div');
    body.className = 'body';
    el.append(title, body);

    // Pose + style selectors.
    const row = (text: string, select: HTMLSelectElement) => {
      const label = document.createElement('label');
      label.className = 'row';
      const span = document.createElement('span');
      span.textContent = text;
      label.append(span, select);
      return label;
    };
    const addOption = (select: HTMLSelectElement, value: string, label: string, hint?: string) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      if (hint) o.title = hint;
      select.append(o);
    };

    const poseSel = document.createElement('select');
    poseSel.className = 'death-pose';
    addOption(poseSel, 'random', 'Random');
    for (const p of DEATH_POSES) addOption(poseSel, p.id, p.name, p.blurb);
    poseSel.value = this.pose;
    poseSel.onchange = () => {
      this.pose = poseSel.value as DeathPoseChoice;
      this.syncTitles();
      this.onChoiceChanged();
      poseSel.blur();
    };
    this.poseSel = poseSel;

    const styleSel = document.createElement('select');
    styleSel.className = 'death-style';
    addOption(styleSel, 'random', 'Random');
    for (const s of DEATH_STYLES) addOption(styleSel, s.id, s.name, s.blurb);
    styleSel.value = this.style;
    styleSel.onchange = () => {
      this.style = styleSel.value as DeathStyleChoice;
      this.syncTitles();
      this.onChoiceChanged();
      styleSel.blur();
    };
    this.styleSel = styleSel;

    body.append(row('pose', poseSel), row('style', styleSel));

    const note = document.createElement('div');
    note.className = 'note';
    this.noteEl = note;
    body.append(note);

    // Primary actions: preview once, stop, reset choices.
    const button = (text: string, hint: string) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.title = hint;
      return b;
    };
    const actions = document.createElement('div');
    actions.className = 'buttons';
    const playBtn = button('play', 'Play the selected pose and VFX as a quiet preview death');
    playBtn.className = 'play';
    playBtn.onclick = () => {
      playBtn.blur();
      this.playSelected();
    };
    const stopBtn = button('stop', 'Stop the tour/preview and respawn');
    stopBtn.onclick = () => {
      stopBtn.blur();
      this.stop(true);
    };
    const resetBtn = button('reset', 'Reset pose to Random, style to Cube Collapse and view to free camera');
    resetBtn.onclick = () => {
      resetBtn.blur();
      this.reset();
    };
    actions.append(playBtn, stopBtn, resetBtn);
    body.append(actions);
    this.playBtn = playBtn;
    this.stopBtn = stopBtn;
    this.resetBtn = resetBtn;

    // Tours: step through all ten styles with the chosen pose, or all four poses with the chosen style.
    const tours = document.createElement('div');
    tours.className = 'buttons';
    const tourStylesBtn = button('tour styles', 'Play every VFX style in turn (10 beats)');
    tourStylesBtn.onclick = () => {
      tourStylesBtn.blur();
      this.toggleTour('styles');
    };
    const tourPosesBtn = button('tour poses', 'Play every pain pose in turn (4 beats) with the chosen style');
    tourPosesBtn.onclick = () => {
      tourPosesBtn.blur();
      this.toggleTour('poses');
    };
    tours.append(tourStylesBtn, tourPosesBtn);
    body.append(tours);
    this.tourStylesBtn = tourStylesBtn;
    this.tourPosesBtn = tourPosesBtn;

    // Fixed camera angle, so a tour is watched from the same side every beat.
    const viewSel = document.createElement('select');
    viewSel.className = 'death-view';
    for (const v of DEATH_VIEWS) addOption(viewSel, v.id, v.label);
    viewSel.value = this.view;
    viewSel.onchange = () => {
      this.view = viewSel.value as DeathViewId;
      this.host.applyView(this.viewAngle());
      this.save();
      viewSel.blur();
      this.lastTitle = '';
      this.refresh();
    };
    this.viewSel = viewSel;
    body.append(row('view', viewSel));

    const status = document.createElement('div');
    status.className = 'status';
    this.statusEl = status;
    body.append(status);

    this.syncTitles();
    document.body.append(el);
    this.refresh();
    return el;
  }

  /**
   * Per rendered frame (safe to call with the wall clock): runs the tour state machine and refreshes the DOM when its
   * text or button states change. Does not move the game.
   */
  tick(now: number) {
    if (!this.el) return;
    if (this.tour) {
      const total = this.tourTotal();
      if (this.host.isDying()) {
        this.tourPlaying = true;
      } else if (this.tourPlaying) {
        // The beat (ours, or an unlucky real death during the gap) just ended: advance after a short pause.
        this.tourPlaying = false;
        this.tourIndex++;
        if (this.tourIndex >= total) this.tour = null;
        else this.tourNextAt = now + 700;
      } else if (this.tourNextAt === 0) {
        this.tourNextAt = now + 140;
      } else if (now >= this.tourNextAt) {
        if (this.host.canPreview()) {
          this.tourNextAt = 0;
          this.launchTourStep();
        } else {
          this.tourNextAt = now + 250;
        }
      }
    }
    this.refresh();
  }

  /** Stop any tour and abort the current beat (e.g. when the editor opens). */
  halt() {
    this.stop(true);
  }

  /** Debug state for __sandbox / MCP. */
  state() {
    return {
      pose: this.pose,
      style: this.style,
      view: this.view,
      tour: this.tour,
      tourIndex: this.tourIndex,
      playing: this.host.isDying(),
      open: this.open,
    };
  }

  // ---------------------------------------------------------------------------------------------------------------

  private tourTotal() {
    return this.tour === 'poses' ? DEATH_POSE_IDS.length : DEATH_STYLE_IDS.length;
  }

  private launchTourStep() {
    const mode = this.tour;
    if (!mode) return;
    let pose: DeathPoseId;
    let style: DeathStyleId;
    if (mode === 'styles') {
      style = DEATH_STYLE_IDS[this.tourIndex % DEATH_STYLE_IDS.length];
      pose = this.pose === 'random' ? pick(DEATH_POSE_IDS) : this.pose;
    } else {
      pose = DEATH_POSE_IDS[this.tourIndex % DEATH_POSE_IDS.length];
      style = this.style === 'random' ? pick(DEATH_STYLE_IDS) : this.style;
    }
    this.host.applyView(this.viewAngle());
    this.host.play(pose, style);
  }

  private playSelected() {
    if (this.tour) this.stop(false);
    if (this.host.isDying()) return; // a beat is already playing (play button is disabled then)
    const { pose, style } = this.choose();
    this.host.applyView(this.viewAngle());
    this.host.play(pose, style);
    this.lastTitle = '';
    this.refresh();
  }

  private toggleTour(mode: DeathTourMode) {
    if (this.tour === mode) {
      this.stop(true);
      return;
    }
    if (this.host.isDying()) this.host.cancel(); // clear a manual preview before the tour's first beat
    this.tour = mode;
    this.tourIndex = 0;
    this.tourPlaying = false;
    this.tourNextAt = 0;
    this.lastTitle = this.lastNote = this.lastStatus = '';
    this.tick(performance.now());
  }

  /** Stop the tour and/or the current death. `cancelPlaying` = abort the active beat (respawn). */
  private stop(cancelPlaying: boolean) {
    this.tour = null;
    this.tourPlaying = false;
    this.tourNextAt = 0;
    if (cancelPlaying && this.host.isDying()) this.host.cancel();
    this.lastTitle = this.lastNote = this.lastStatus = '';
    this.refresh();
  }

  private reset() {
    if (this.tour) this.stop(true);
    this.pose = 'random';
    this.style = DEFAULT_DEATH_STYLE;
    this.view = 'free';
    this.poseSel.value = this.pose;
    this.styleSel.value = this.style;
    this.viewSel.value = this.view;
    this.syncTitles();
    this.save();
    this.host.applyView(null);
    this.lastTitle = this.lastNote = this.lastStatus = '';
    this.refresh();
  }

  private onChoiceChanged() {
    // Taking manual control of a selector ends a running tour (and cancels its current beat).
    if (this.tour) this.stop(true);
    this.save();
    this.lastTitle = this.lastNote = this.lastStatus = '';
    this.refresh();
  }

  private syncTitles() {
    const pose = this.pose === 'random' ? null : getDeathPose(this.pose);
    const style = this.style === 'random' ? null : getDeathStyle(this.style);
    this.poseSel.title = pose ? pose.blurb : 'A random pain pose for every death';
    this.styleSel.title = style ? style.blurb : 'A random VFX style for every death';
  }

  private refresh() {
    if (!this.el) return;
    const dying = this.host.isDying();
    const active = dying ? this.host.active() : null;
    const tour = this.tour;
    let title: string;
    let note: string;
    let status: string;

    if (active) {
      title = `death  ${active.pose} / ${active.style}`;
      note = getDeathStyle(active.style)?.blurb ?? '';
      status = tour
        ? `${tour} tour ${Math.min(this.tourIndex + 1, this.tourTotal())}/${this.tourTotal()} — playing…`
        : 'playing…';
    } else if (tour) {
      const total = this.tourTotal();
      const n = Math.min(this.tourIndex + 1, total);
      const nextPose = tour === 'poses' ? DEATH_POSE_IDS[this.tourIndex % DEATH_POSE_IDS.length] : this.pose;
      const nextStyle = tour === 'styles' ? DEATH_STYLE_IDS[this.tourIndex % DEATH_STYLE_IDS.length] : this.style;
      title = `death  tour ${tour} ${n}/${total}`;
      note = tour === 'styles' ? (getDeathStyle(nextStyle)?.blurb ?? '') : (getDeathPose(nextPose)?.blurb ?? '');
      status = `next: ${nextPose} · ${nextStyle}${nextPose === 'random' || nextStyle === 'random' ? ' (random per beat)' : ''}`;
    } else {
      title = `death  ${this.pose} / ${this.style}`;
      note = this.style === 'random' ? 'A random VFX style for every death; covers all ten equally.' : (getDeathStyle(this.style)?.blurb ?? '');
      status = 'ready — also used for real deaths';
    }

    if (title !== this.lastTitle) {
      this.titleEl.textContent = title;
      this.lastTitle = title;
    }
    if (note !== this.lastNote) {
      this.noteEl.textContent = note;
      this.lastNote = note;
    }
    if (status !== this.lastStatus) {
      this.statusEl.textContent = status;
      this.lastStatus = status;
    }

    const touring = tour !== null;
    this.playBtn.disabled = dying || touring;
    this.stopBtn.disabled = !dying && !touring;
    this.poseSel.disabled = touring;
    this.styleSel.disabled = touring;
    this.tourStylesBtn.disabled = tour === 'poses';
    this.tourPosesBtn.disabled = tour === 'styles';
    this.tourStylesBtn.classList.toggle('on', tour === 'styles');
    this.tourPosesBtn.classList.toggle('on', tour === 'poses');
    this.tourStylesBtn.textContent = tour === 'styles' ? '■ tour styles' : 'tour styles';
    this.tourPosesBtn.textContent = tour === 'poses' ? '■ tour poses' : 'tour poses';
  }

  private load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Record<string, unknown> | null;
      if (saved && typeof saved === 'object') {
        if (saved.pose === 'random' || getDeathPose(saved.pose as string)) this.pose = saved.pose as DeathPoseChoice;
        if (saved.style === 'random' || getDeathStyle(saved.style as string)) this.style = saved.style as DeathStyleChoice;
        if (typeof saved.view === 'string' && (VIEW_IDS as string[]).includes(saved.view)) this.view = saved.view as DeathViewId;
      }
      this.open = localStorage.getItem(OPEN_KEY) === '1';
    } catch {
      /* no saved choice */
    }
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ pose: this.pose, style: this.style, view: this.view }));
    } catch {
      /* private mode */
    }
  }
}
