// Main menu: a panel on the left over the menu's 3D scene (menu/scene.ts).
//   Continue (Start when there's no save)  the last played save; Start goes to New game
//   New game   difficulty (Normal / Hard; skipped while DIFFICULTY_CHOICE is off), then the first empty save slot
//              (all full: pick one to overwrite)
//   Load game  the save slots
//   Options    mouse sensitivity, invert Y, field of view, resolution (render scale), volume (settings.ts)
// In game, Esc (or losing the mouse) opens the pause screen over the paused game (`showPause`): Resume, Save,
// Load, Settings, Quit to main menu. Load and Settings come back to it. Only the panel's controls take clicks.
// Resume asks the game to capture the mouse; the game hides the menu once it has it. Esc (which can never capture
// it) and a refused Resume go to `waitForClick`: the menu gives way to a separate "Click to resume" overlay in the
// middle of the screen (still paused; a click anywhere resumes, Esc = the menu).
// Keyboard: arrows move, Enter picks, Esc goes back (on the pause screen: resumes).

import type { Difficulty } from '@game/engine';
import { DIFFICULTY_CHOICE } from '../flags';
import { Progress, SLOTS, type SaveData } from '../progress';
import { RESOLUTIONS, SETTING_RANGES, defaultSettings, pixelRatioFor, type Settings } from '../settings';

export interface MenuCallbacks {
  /** Play a save slot as saved. */
  continueGame(slot: number): void;
  /** Start a new game in `slot` (its old save is replaced). */
  newGame(slot: number, difficulty: Difficulty): void;
  /** Options changed (apply and save them). */
  settingsChanged(s: Settings): void;
  /** Display name of a zone id (for save summaries). */
  zoneName?(id: string): string | undefined;
  /** Pause screen: back to the game. */
  /** Pause screen: back to the game (`byKey`: Esc, which can't capture the mouse: the game shows "Click to resume"). */
  resume?(byKey?: boolean): void;
  /** Pause screen: save the game now; returns what to tell the player. */
  save?(): string;
  /** Pause screen: leave the game for the main menu. */
  quit?(): void;
}

type Screen = 'main' | 'pause' | 'difficulty' | 'overwrite' | 'load' | 'options';

const DIFFICULTY_TEXT: Record<Difficulty, { name: string; text: string }> = {
  normal: { name: 'Normal', text: 'The game as intended.' },
  hard: { name: 'Hard', text: 'Harder enemies and harder platforming.' },
};

export class MainMenu {
  readonly root = document.createElement('div');
  private panel = document.createElement('div');
  private screen: Screen = 'main';
  private pendingDifficulty: Difficulty = 'normal';
  private _open = false;
  private _waiting = false;
  private clickOverlay = document.createElement('div');
  /** Opened in game (pause screen) rather than at the start. */
  private paused = false;

  constructor(
    private cb: MenuCallbacks,
    private settings: Settings,
    /** Game title shown above the menu (placeholder until there's a name and a logo). */
    private title = 'Neon Synapse',
  ) {
    injectStyle();
    this.root.id = 'main-menu';
    this.panel.className = 'mm-panel';
    this.root.append(this.panel);
    this.clickOverlay.id = 'mm-click-resume';
    this.clickOverlay.append(el('div', 'mm-click-text', 'Click to resume'));
    this.clickOverlay.addEventListener('click', () => this.cb.resume?.());
    document.body.append(this.root, this.clickOverlay);
    addEventListener('keydown', this.onKey, true);
  }

  get open() {
    return this._open;
  }

  /** The "Click to resume" overlay is up (the game is paused, waiting for a click to capture the mouse). */
  get waiting() {
    return this._waiting;
  }

  show() {
    this.paused = false;
    this.open_();
    this.go('main');
  }

  /** In game: the pause screen over the game (which stays drawn behind it, paused). */
  showPause() {
    this.paused = true;
    this.open_();
    this.go('pause');
  }

  /** Resume couldn't capture the mouse (Esc isn't a click to the browser): the "Click to resume" overlay instead. */
  waitForClick() {
    if (!this.pausedOpen && !this._waiting) return;
    this._open = false;
    this._waiting = true;
    this.root.classList.remove('show', 'mm-paused');
    this.clickOverlay.classList.add('show');
  }

  /** Is the pause screen (or one opened from it) showing? */
  get pausedOpen() {
    return this._open && this.paused;
  }

  hide() {
    this._open = false;
    this._waiting = false;
    this.clickOverlay.classList.remove('show');
    this.root.classList.remove('show', 'mm-paused');
    document.body.classList.remove('in-menu', 'paused');
  }

  private open_() {
    this._open = true;
    this._waiting = false;
    this.clickOverlay.classList.remove('show');
    this.root.classList.add('show');
    this.root.classList.toggle('mm-paused', this.paused);
    document.body.classList.add('in-menu');
    document.body.classList.toggle('paused', this.paused);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Where Back leads: the pause screen in game, else the main screen. */
  private get home(): Screen {
    return this.paused ? 'pause' : 'main';
  }

  // ---------------------------------------------------------------------------------------------

  private go(screen: Screen) {
    this.screen = screen;
    this.panel.replaceChildren();
    this.panel.append(el('div', 'mm-title', this.title));
    const body = el('div', 'mm-body');
    this.panel.append(body);
    if (screen === 'main') this.mainScreen(body);
    else if (screen === 'pause') this.pauseScreen(body);
    else if (screen === 'difficulty') this.difficultyScreen(body);
    else if (screen === 'overwrite') this.overwriteScreen(body);
    else if (screen === 'load') this.loadScreen(body);
    else this.optionsScreen(body);
    this.panel.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
  }

  private mainScreen(body: HTMLElement) {
    const saves = Progress.slots();
    const last = Progress.lastSlot();
    // Continue the last played save, or else the most recent one
    const resume = saves[last - 1]
      ? last
      : saves.reduce<number>((best, s, i) => (s && (!saves[best - 1] || s.savedAt > saves[best - 1]!.savedAt) ? i + 1 : best), 0);
    if (resume) {
      body.append(item('Continue', this.summary(saves[resume - 1]!), () => this.cb.continueGame(resume)));
    } else {
      body.append(item('Start', '', () => this.newGame()));
    }
    body.append(item('New game', '', () => this.newGame()));
    const load = item('Load game', '', () => this.go('load'));
    load.disabled = !saves.some(Boolean);
    body.append(load);
    body.append(item('Options', '', () => this.go('options')));
  }

  private pauseScreen(body: HTMLElement) {
    body.append(el('div', 'mm-heading', 'Paused'));
    body.append(item('Resume', '', () => this.cb.resume?.()));
    const save = item('Save', '', () => {
      setSub(save, this.cb.save?.() ?? '');
    });
    body.append(save);
    const load = item('Load', '', () => this.go('load'));
    load.disabled = !Progress.slots().some(Boolean);
    body.append(load);
    body.append(item('Settings', '', () => this.go('options')));
    const quit = item('Quit to main menu', '', () => {
      if (!quit.classList.contains('mm-armed')) {
        quit.classList.add('mm-armed'); // second press confirms
        setSub(quit, 'Press again to quit. Anything not saved is lost');
        return;
      }
      this.cb.quit?.();
    });
    body.append(quit);
  }

  /** New game: pick the difficulty, or straight to a save slot as Normal while the choice is off. */
  private newGame() {
    if (DIFFICULTY_CHOICE) this.go('difficulty');
    else this.startNew('normal');
  }

  private difficultyScreen(body: HTMLElement) {
    body.append(el('div', 'mm-heading', 'New game'));
    for (const d of ['normal', 'hard'] as const) {
      const b = item(DIFFICULTY_TEXT[d].name, DIFFICULTY_TEXT[d].text, () => this.startNew(d));
      b.classList.add(`mm-${d}`);
      body.append(b);
    }
    body.append(back(() => this.go('main')));
  }

  private startNew(d: Difficulty) {
    const saves = Progress.slots();
    const empty = saves.findIndex((s) => !s);
    if (empty >= 0) return this.cb.newGame(empty + 1, d);
    this.pendingDifficulty = d;
    this.go('overwrite');
  }

  private overwriteScreen(body: HTMLElement) {
    body.append(el('div', 'mm-heading', 'Every save is in use. Replace one?'));
    Progress.slots().forEach((s, i) => {
      const b = item(`Save ${i + 1}`, this.summary(s!), () => {
        if (!b.classList.contains('mm-armed')) {
          b.classList.add('mm-armed'); // second press confirms
          b.querySelector('.mm-sub')!.textContent = 'Press again to replace this save';
          return;
        }
        this.cb.newGame(i + 1, this.pendingDifficulty);
      });
      body.append(b);
    });
    body.append(back(() => this.go(DIFFICULTY_CHOICE ? 'difficulty' : 'main')));
  }

  private loadScreen(body: HTMLElement) {
    body.append(el('div', 'mm-heading', 'Load game'));
    Progress.slots().forEach((s, i) => {
      const b = item(`Save ${i + 1}`, s ? this.summary(s) : 'Empty', () => this.cb.continueGame(i + 1));
      b.disabled = !s;
      body.append(b);
    });
    body.append(back(() => this.go(this.home)));
  }

  private optionsScreen(body: HTMLElement) {
    body.append(el('div', 'mm-heading', 'Options'));
    const s = this.settings;
    const changed = () => this.cb.settingsChanged(s);
    const slider = (key: 'sensitivity' | 'fov' | 'volume', label: string, fmt: (v: number) => string) => {
      const r = SETTING_RANGES[key];
      const row = el('label', 'mm-option');
      const value = el('span', 'mm-value', fmt(s[key]));
      const input = Object.assign(document.createElement('input'), { type: 'range', min: String(r.min), max: String(r.max), step: String(r.step), value: String(s[key]) });
      input.oninput = () => {
        s[key] = Number(input.value);
        value.textContent = fmt(s[key]);
        changed();
      };
      row.append(el('span', 'mm-label', label), input, value);
      body.append(row);
    };
    slider('sensitivity', 'Mouse sensitivity', (v) => v.toFixed(2) + '×');
    const toggle = (key: 'invertY' | 'forwardSurf' | 'hideHud', label: string) => {
      const row = el('label', 'mm-option');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: s[key] });
      box.onchange = () => {
        s[key] = box.checked;
        changed();
      };
      row.append(el('span', 'mm-label', label), box);
      body.append(row);
    };
    toggle('invertY', 'Invert mouse Y');
    slider('fov', 'Field of view', (v) => `${v}°`);
    toggle('forwardSurf', 'Forward surfing (hold W on ramps)');
    toggle('hideHud', 'Hide HUD');
    // Resolution: render scale, shown with the pixel size it gives in this window
    const res = el('label', 'mm-option');
    const sel = document.createElement('select');
    const fill = () => {
      sel.replaceChildren(
        // On a normal-density screen native is 100%: list it once
        ...RESOLUTIONS.filter((r) => !(r === 1 && pixelRatioFor({ resolution: 0 }) <= 1 && s.resolution !== 1)).map((r) => {
          const k = pixelRatioFor({ resolution: r });
          const size = `${Math.round(innerWidth * k)}×${Math.round(innerHeight * k)}`;
          const name = r === 0 ? 'Native' : `${Math.round(r * 100)}%`;
          return new Option(`${name} · ${size}`, String(r), false, r === s.resolution);
        }),
      );
    };
    fill();
    sel.onchange = () => {
      s.resolution = Number(sel.value);
      changed();
    };
    sel.onfocus = fill; // the window may have been resized
    res.append(el('span', 'mm-label', 'Resolution'), sel);
    body.append(res);
    slider('volume', 'Volume', (v) => `${v}%`);
    const reset = item('Reset to defaults', '', () => {
      Object.assign(s, defaultSettings());
      changed();
      this.go('options');
    });
    reset.classList.add('mm-back');
    body.append(reset);
    body.append(back(() => this.go(this.home)));
  }

  private summary(s: SaveData) {
    const parts = DIFFICULTY_CHOICE ? [s.difficulty === 'hard' ? 'Hard' : 'Normal'] : [];
    if (s.completed.length) parts.push(`${s.completed.length} arena${s.completed.length > 1 ? 's' : ''} done`);
    if (s.zone) parts.push(this.cb.zoneName?.(s.zone) ?? prettify(s.zone));
    parts.push(new Date(s.savedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    return parts.join(' · ');
  }

  private onKey = (e: KeyboardEvent) => {
    if (this._waiting) {
      if (e.key === 'Escape' && !e.repeat) this.showPause(); // Esc on "Click to resume": back to the pause menu
      e.preventDefault();
      e.stopPropagation(); // still paused: the game doesn't see keys
      return;
    }
    if (!this._open) return;
    const focusables = [...this.panel.querySelectorAll<HTMLElement>('button:not(:disabled), input')];
    const i = focusables.indexOf(document.activeElement as HTMLElement);
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (document.activeElement as HTMLElement)?.tagName !== 'SELECT') {
      e.preventDefault();
      const n = focusables.length;
      focusables[(i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n]?.focus();
    } else if (e.key === 'Escape' && this.screen === 'pause') {
      e.preventDefault();
      if (!e.repeat) this.cb.resume?.(true);
    } else if (e.key === 'Escape' && this.screen !== 'main') {
      e.preventDefault();
      this.go(this.screen === 'overwrite' && DIFFICULTY_CHOICE ? 'difficulty' : this.home);
    }
    e.stopPropagation(); // the game doesn't see keys while the menu is open
  };
}

// -----------------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function item(label: string, sub: string, onClick: () => void) {
  const b = el('button', 'mm-item');
  b.append(el('span', 'mm-name', label));
  if (sub) b.append(el('span', 'mm-sub', sub));
  b.onclick = onClick;
  return b;
}

/** Set an item's second line (adds it if the item had none). */
function setSub(b: HTMLElement, text: string) {
  const sub = b.querySelector('.mm-sub') ?? b.appendChild(el('span', 'mm-sub'));
  sub.textContent = text;
}

function back(onClick: () => void) {
  const b = item('Back', '', onClick);
  b.classList.add('mm-back');
  return b;
}

const prettify = (id: string) => id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

let styled = false;
function injectStyle() {
  if (styled) return;
  styled = true;
  const style = document.createElement('style');
  style.textContent = `
#main-menu { position: fixed; inset: 0; z-index: 45; display: none; }
#main-menu.show { display: block; }
body.in-menu #hud, body.in-menu #help, body.in-menu #crosshair, body.in-menu #combat-hud { display: none; }
body.in-menu #tutorial, body.in-menu #boss-bar, body.in-menu #interact-prompt { display: none !important; }
#main-menu.mm-paused { background: rgba(2, 4, 10, 0.55); }
#mm-click-resume { position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
  cursor: pointer; background: rgba(2, 4, 10, 0.35); }
#mm-click-resume.show { display: flex; }
.mm-click-text { padding: .9em 1.6em; color: #f2fbff; font: 500 clamp(15px,1.3vw,22px)/1.25 Arial, sans-serif;
  letter-spacing: .24em; text-transform: uppercase; background: rgba(1, 4, 9, 0.8);
  text-shadow: 0 0 12px #8de9ff70; pointer-events: none; }
.mm-panel { position: absolute; left: 0; top: 0; bottom: 0; width: min(460px, 42vw); box-sizing: border-box;
  padding: 0 32px 0 max(32px, 6vw); display: flex; flex-direction: column; justify-content: center; gap: 28px;
  background: linear-gradient(90deg, rgba(3, 4, 10, 0.88) 55%, rgba(3, 4, 10, 0)); }
.mm-title { color: #cff; font-size: 30px; letter-spacing: 0.35em; text-transform: uppercase; text-shadow: 0 0 14px #0ff; }
.mm-body { display: flex; flex-direction: column; gap: 6px; }
.mm-heading { color: #6cc; letter-spacing: 0.25em; text-transform: uppercase; margin-bottom: 8px; }
.mm-item { all: unset; cursor: pointer; display: flex; flex-direction: column; gap: 2px; padding: 10px 14px;
  border-left: 2px solid transparent; color: #9ff; font: 18px/1.3 ui-monospace, monospace; letter-spacing: 0.2em; text-transform: uppercase; }
.mm-item:hover, .mm-item:focus-visible, .mm-item:focus { border-left-color: #0ff; background: linear-gradient(90deg, rgba(0, 255, 255, 0.14), transparent);
  color: #eff; text-shadow: 0 0 10px #0ff; }
.mm-item:disabled { cursor: default; color: #355; text-shadow: none; background: none; border-left-color: transparent; }
.mm-sub { font-size: 12px; letter-spacing: 0.05em; text-transform: none; color: #4a8; text-shadow: none; }
.mm-hard .mm-name { color: #fcd; } .mm-hard:hover, .mm-hard:focus { border-left-color: #f2a; background: linear-gradient(90deg, rgba(255, 30, 140, 0.16), transparent); }
.mm-armed { border-left-color: #f2a; } .mm-armed .mm-sub { color: #f6a; }
.mm-back { margin-top: 14px; font-size: 14px; color: #6aa; }
.mm-option { display: grid; grid-template-columns: 1fr 140px 64px; align-items: center; gap: 10px; padding: 6px 14px; color: #9ff; letter-spacing: 0.05em; }
.mm-option input[type=range] { accent-color: #0ff; width: 100%; }
.mm-option select { grid-column: 2 / 4; font: inherit; color: #9ff; background: rgba(0, 30, 40, 0.8); border: 1px solid #0aa; padding: 4px 6px; }
.mm-option input[type=checkbox] { accent-color: #0ff; justify-self: start; width: 18px; height: 18px; }
.mm-value { color: #6cc; text-align: right; }
`;
  document.head.append(style);
}
