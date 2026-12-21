// Main menu: a panel on the left over the menu's 3D scene (menu/scene.ts).
//   Continue (Start when there's no save)  the last played save; Start goes to New game
//   New game   difficulty (Normal / Hard; skipped while DIFFICULTY_CHOICE is off), then the first empty save slot
//              (all full: pick one to overwrite)
//   Load game  the save slots
//   Options    mouse sensitivity, invert Y, field of view, resolution (render scale / native cap), bloom detail, volume (settings.ts)
//              and Keybinds: every gameplay action's key / mouse binding (keybinds.ts), with click-to-rebind,
//              conflict swap, Esc to cancel, Reset to defaults, saved in the same Settings object.
// In game, Esc (or losing the mouse) opens the pause screen over the paused game (`showPause`): Resume, Save,
// Load, Settings, Quit to main menu. Load and Settings come back to it. Only the panel's controls take clicks.
// Resume asks the game to capture the mouse; the game hides the menu once it has it. Esc (which can never capture
// it) and a refused Resume go to `waitForClick`: the menu gives way to a separate "Click to resume" overlay in the
// middle of the screen (still paused; a click anywhere resumes, Esc = the menu).
// Keyboard: arrows move, Enter picks, Esc goes back (on the pause screen: resumes).

import type { Difficulty } from '@game/engine';
import { DIFFICULTY_CHOICE } from '../flags';
import {
  KEYBIND_ACTIONS,
  KEYBIND_DEFS,
  KEYBIND_GROUPS,
  assignKeybind,
  bindingDescription,
  bindingKind,
  bindingLabel,
  customKeybindCount,
  isBindingAllowed,
  keyTokenFromCode,
  resetKeybinds,
  type KeybindAction,
} from '../keybinds';
import { Progress, SLOTS, type SaveData } from '../progress';
import { BLOOM_DETAILS, RESOLUTIONS, SETTING_RANGES, defaultSettings, pixelRatioFor, type BloomDetail, type Settings } from '../settings';
import wordmark from './forced-uplink.svg?url';

const GAME_TITLE = 'Forced Uplink';

export interface MenuCallbacks {
  /** Play a save slot as saved. */
  continueGame(slot: number): void;
  /** Start a new game in `slot` (its old save is replaced). */
  newGame(slot: number, difficulty: Difficulty): void;
  /** Options changed (apply and save them). */
  settingsChanged(s: Settings): void;
  /** Display name of a zone id (for save summaries). */
  zoneName?(id: string): string | undefined;
  /** Shipped Level Editor (shown once the final arena is beaten). */
  openEditor?(): void;
  /** Pause screen: back to the game. */
  /** Pause screen: back to the game (`byKey`: Esc, which can't capture the mouse: the game shows "Click to resume"). */
  resume?(byKey?: boolean): void;
  /** Pause screen: save the game now; returns what to tell the player. */
  save?(): string;
  /** Pause screen: leave the game for the main menu. */
  quit?(): void;
}

type Screen = 'main' | 'pause' | 'difficulty' | 'overwrite' | 'load' | 'options' | 'keybinds';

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
  /** Keybind screen: the action currently listening for its new key / mouse input. */
  private capturing: KeybindAction | null = null;
  private kbRows = new Map<KeybindAction, { button: HTMLButtonElement; row: HTMLDivElement }>();
  private kbStatus: HTMLDivElement | null = null;
  /** Swallow the click that follows a mouse-button capture (so it doesn't immediately start another). */
  private swallowClickUntil = 0;

  constructor(
    private cb: MenuCallbacks,
    private settings: Settings,
    private title = GAME_TITLE,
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
    addEventListener('mousedown', this.onCaptureMouse, true);
    addEventListener('click', this.onCaptureClick, true);
    addEventListener('wheel', this.onCaptureWheel, { capture: true, passive: false });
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
    this.capturing = null;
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
    this.capturing = null;
    this.swallowClickUntil = 0;
    this.kbRows.clear();
    this.kbStatus = null;
    this.panel.replaceChildren();
    const title = el('h1', 'mm-title', this.title);
    if (this.title === GAME_TITLE) {
      const logo = el('img', 'mm-logo');
      logo.src = wordmark;
      logo.alt = this.title;
      logo.draggable = false; // no click-drag of the logo image
      title.replaceChildren(logo);
    }
    this.panel.classList.toggle('mm-settings', screen === 'options' || screen === 'keybinds');
    this.panel.classList.toggle('mm-keybinds', screen === 'keybinds');
    this.panel.append(title);
    const body = el('div', 'mm-body');
    this.panel.append(body);
    if (screen === 'main') this.mainScreen(body);
    else if (screen === 'pause') this.pauseScreen(body);
    else if (screen === 'difficulty') this.difficultyScreen(body);
    else if (screen === 'overwrite') this.overwriteScreen(body);
    else if (screen === 'load') this.loadScreen(body);
    else if (screen === 'keybinds') this.keybindsScreen(body);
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
    if (this.cb.openEditor && Progress.editorUnlocked()) {
      body.append(item('Level editor', 'Unlocked · build and play your own levels', () => this.cb.openEditor?.()));
    }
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
    toggle('forwardSurf', `Forward surfing (hold ${bindingLabel(s.keybinds.forward)} on ramps)`);
    toggle('hideHud', 'Hide HUD');
    // Resolution: render scale, shown with the pixel size it gives in this window
    const res = el('label', 'mm-option');
    const sel = document.createElement('select');
    const fill = () => {
      const rows = RESOLUTIONS.map((r) => {
        const k = pixelRatioFor({ resolution: r });
        const w = Math.round(innerWidth * k),
          h = Math.round(innerHeight * k);
        const name = r === 0 ? 'Native' : r === -1 ? 'Native (1440p max)' : `${Math.round(r * 100)}%`;
        return { r, size: `${w}×${h}`, label: `${name} · ${w}×${h}` };
      });
      const seen = new Set<string>();
      const unique = rows.filter((row) => {
        if (seen.has(row.size)) return row.r === s.resolution; // duplicates only on 1× screens: keep the selected one
        seen.add(row.size);
        return true;
      });
      sel.replaceChildren(...unique.map((row) => new Option(row.label, String(row.r), false, row.r === s.resolution)));
    };
    fill();
    sel.onchange = () => {
      s.resolution = Number(sel.value);
      changed();
    };
    sel.onfocus = fill; // the window may have been resized
    res.append(el('span', 'mm-label', 'Resolution'), sel);
    body.append(res);
    const bloomRow = el('label', 'mm-option');
    const bloomSel = document.createElement('select');
    const bloomNames: Record<BloomDetail, string> = { high: 'High (½ res)', medium: 'Medium (¼ res)', low: 'Low (⅛ res)' };
    for (const d of BLOOM_DETAILS) bloomSel.append(new Option(bloomNames[d], d, false, d === s.bloomDetail));
    bloomSel.onchange = () => {
      s.bloomDetail = bloomSel.value as BloomDetail;
      changed();
    };
    bloomRow.append(el('span', 'mm-label', 'Bloom detail'), bloomSel);
    body.append(bloomRow);
    slider('volume', 'Volume', (v) => `${v}%`);
    const custom = customKeybindCount(s.keybinds);
    body.append(
      item('Keybinds', custom ? `Keyboard & mouse · ${custom} customized` : 'Keyboard & mouse · defaults', () => this.go('keybinds')),
    );
    const reset = item('Reset to defaults', '', () => {
      Object.assign(s, defaultSettings());
      changed();
      this.go('options');
    });
    reset.classList.add('mm-back');
    body.append(reset);
    body.append(back(() => this.go(this.home)));
  }

  /** Settings → Keybinds: every gameplay action with its current binding; click one and press the new input. */
  private keybindsScreen(body: HTMLElement) {
    body.append(el('div', 'mm-heading', 'Keybinds'));
    body.append(el('div', 'mm-kb-help', 'Select a binding, then press a key, mouse button or scroll direction. Esc cancels. A binding that is already in use swaps with the other action.'));
    const status = el('div', 'mm-kb-status', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    this.kbStatus = status;
    const list = el('div', 'mm-kb-list');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Key bindings');
    for (const group of KEYBIND_GROUPS) {
      if (!KEYBIND_ACTIONS.some((a) => a.group === group)) continue;
      list.append(el('div', 'mm-kb-group', group));
      for (const a of KEYBIND_ACTIONS) {
        if (a.group !== group) continue;
        const def = KEYBIND_DEFS[a.id];
        const row = el('div', 'mm-kb-row');
        row.dataset.action = def.id;
        const info = el('div', 'mm-kb-info');
        info.append(el('span', 'mm-kb-name', def.label));
        if (def.hint) info.append(el('span', 'mm-kb-hint', def.hint));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mm-kb-btn';
        btn.dataset.action = def.id;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.capturing === def.id) this.cancelCapture();
          else this.startCapture(def.id);
        });
        row.append(info, btn);
        list.append(row);
        this.kbRows.set(def.id, { button: btn, row });
      }
    }
    body.append(list, status);
    const actions = el('div', 'mm-kb-actions');
    const reset = item('Reset to defaults', '', () => {
      resetKeybinds(this.settings.keybinds);
      this.changed();
      this.syncKeybindRows();
      this.setStatus('All keybindings reset to defaults.');
    });
    reset.dataset.kbReset = '1';
    actions.append(reset, back(() => this.go('options')));
    body.append(actions);
    this.syncKeybindRows();
  }

  private changed() {
    this.cb.settingsChanged(this.settings);
  }

  private setStatus(text: string, warn = false) {
    if (!this.kbStatus) return;
    this.kbStatus.textContent = text;
    this.kbStatus.classList.toggle('warn', warn);
  }

  private syncKeybindRows() {
    const binds = this.settings.keybinds;
    for (const def of KEYBIND_ACTIONS) {
      const row = this.kbRows.get(def.id);
      if (!row) continue;
      const listening = this.capturing === def.id;
      const binding = binds[def.id];
      const custom = binding !== def.default;
      row.button.textContent = listening ? 'Listening…' : bindingLabel(binding);
      row.button.classList.toggle('listening', listening);
      row.button.classList.toggle('custom', custom && !listening);
      row.row.classList.toggle('listening', listening);
      row.button.setAttribute(
        'aria-label',
        listening
          ? `${def.label}: listening for a new binding. Press Escape to cancel.`
          : `${def.label}: ${bindingDescription(binding)}${custom ? ' (customized)' : ''}. Press to rebind.`,
      );
      row.button.title = listening ? 'Press a key, mouse button or scroll direction · Esc cancels' : `${bindingDescription(binding)} — press to rebind`;
    }
  }

  private startCapture(action: KeybindAction) {
    if (this.screen !== 'keybinds' || !this._open) return;
    this.capturing = action;
    this.setStatus(`Press a key, mouse button or scroll direction to bind ${KEYBIND_DEFS[action].label}. Esc cancels.`);
    this.syncKeybindRows();
  }

  private cancelCapture(silent = false) {
    if (!this.capturing) return;
    this.capturing = null;
    this.syncKeybindRows();
    if (!silent) this.setStatus('Rebinding cancelled.');
  }

  /** Bind `token` to the action being captured (swap on conflict; reject wheel for held actions). */
  private applyCapturedBinding(action: KeybindAction, token: string) {
    const def = KEYBIND_DEFS[action];
    const binds = this.settings.keybinds;
    if (!isBindingAllowed(def, token)) {
      const why = bindingKind(token) === 'wheel' ? 'Scroll directions can only be bound to press actions.' : 'That input cannot be bound.';
      this.setStatus(`${def.label}: ${why} Press another key or mouse button, or Esc to cancel.`, true);
      return; // keep listening
    }
    const label = bindingLabel(token);
    if (token === binds[action]) {
      this.capturing = null;
      this.syncKeybindRows();
      this.setStatus(`${def.label} is already ${label}.`);
      return;
    }
    const res = assignKeybind(binds, action, token);
    this.capturing = null;
    this.syncKeybindRows();
    if (!res.changed) {
      this.setStatus(`That input cannot be bound to ${def.label}.`, true);
      return;
    }
    this.changed(); // applies live (gameplay input + prompts) and saves
    if (res.swapped) {
      const other = KEYBIND_DEFS[res.swapped];
      this.setStatus(`${def.label} → ${label} · ${other.label} swapped to ${bindingLabel(binds[res.swapped])}.`);
    } else {
      this.setStatus(`${def.label} → ${label}.`);
    }
    this.kbRows.get(action)?.button.focus();
  }

  /** While listening for a binding, mouse buttons bind instead of clicking the UI. */
  private onCaptureMouse = (e: MouseEvent) => {
    if (!this._open || !this.capturing) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const action = this.capturing;
    this.swallowClickUntil = performance.now() + 250; // the trailing click of this press must not start a capture
    this.applyCapturedBinding(action, `Mouse${e.button}`);
  };

  private onCaptureClick = (e: MouseEvent) => {
    if (!this._open || performance.now() > this.swallowClickUntil) return;
    this.swallowClickUntil = 0;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  private onCaptureWheel = (e: WheelEvent) => {
    if (!this._open || !this.capturing) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.deltaY === 0) return;
    const action = this.capturing;
    this.applyCapturedBinding(action, e.deltaY < 0 ? 'WheelUp' : 'WheelDown');
  };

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
    // Rebinding: the next key press is the new binding (Esc cancels; repeats ignored).
    if (this.capturing) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code === 'Escape') {
        this.cancelCapture();
        return;
      }
      if (!e.code || e.code === 'Unidentified') return;
      this.applyCapturedBinding(this.capturing, keyTokenFromCode(e.code));
      return;
    }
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
      this.go(this.screen === 'overwrite' && DIFFICULTY_CHOICE ? 'difficulty' : this.screen === 'keybinds' ? 'options' : this.home);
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
#main-menu { position: fixed; inset: 0; z-index: 47; display: none; user-select: none; -webkit-user-select: none; -webkit-user-drag: none; }
#main-menu.show { display: block; }
#main-menu * { -webkit-user-select: none; user-select: none; -webkit-user-drag: none; }
#mm-click-resume, #mm-click-resume * { user-select: none; -webkit-user-select: none; -webkit-user-drag: none; }
body.in-menu #hud, body.in-menu #help, body.in-menu #crosshair, body.in-menu #combat-hud { display: none; }
body.in-menu #tutorial, body.in-menu #boss-bar, body.in-menu #interact-prompt { display: none !important; }
#main-menu.mm-paused { background: rgba(2, 4, 10, 0.55); }
#mm-click-resume { position: fixed; inset: 0; z-index: 47; display: none; align-items: center; justify-content: center;
  cursor: pointer; background: rgba(2, 4, 10, 0.35); }
#mm-click-resume.show { display: flex; }
.mm-click-text { padding: .9em 1.6em; color: #f2fbff; font: 500 clamp(15px,1.3vw,22px)/1.25 Arial, sans-serif;
  letter-spacing: .24em; text-transform: uppercase; background: rgba(1, 4, 9, 0.8);
  text-shadow: 0 0 12px #8de9ff70; pointer-events: none; }
.mm-panel { position: absolute; inset: 0 auto 0 0; width: min(620px, 44vw); box-sizing: border-box;
  padding: 5vh min(4vw,72px) 5vh min(6.5vw,140px); display: flex; flex-direction: column; justify-content: safe center; gap: clamp(20px, 6vh, 72px);
  overflow-y: auto; background: linear-gradient(90deg, rgba(1,4,9,.92), rgba(1,4,9,.8) 53%, transparent); }
.mm-title { margin: 0; color: #ebf4ff; font: 700 clamp(25px,3.8vw,63px)/1 Arial, sans-serif; letter-spacing: .075em; text-transform: uppercase; }
.mm-logo { display: block; width: min(100%,clamp(205px,22vw,375px)); height: auto; aspect-ratio: 345 / 104;
  pointer-events: none; -webkit-user-drag: none; user-select: none; -webkit-user-select: none; }
.mm-body { display: flex; flex-direction: column; gap: clamp(3px,.8vh,10px); }
.mm-heading { color: #b6d2e3; letter-spacing: .25em; text-transform: uppercase; margin-bottom: 8px; }
.mm-item { all: unset; position: relative; cursor: pointer; display: flex; flex-direction: column; gap: 4px;
  padding: .68em 1.1em; color: #a3b5c7; font: 500 clamp(14px,1.15vw,20px)/1.25 Arial, sans-serif;
  letter-spacing: .24em; text-transform: uppercase; }
.mm-item::before { content: ''; position: absolute; left: 0; top: 18%; bottom: 18%; width: 2px; }
.mm-item:is(:hover,:focus):enabled { color: #f2fbff; background: linear-gradient(90deg, #43749040, transparent 85%); text-shadow: 0 0 12px #8de9ff70; }
.mm-item:is(:hover,:focus):enabled::before { background: #a0eaff; box-shadow: 0 0 10px #54dfff; }
.mm-item:disabled { cursor: default; color: #566676; }
.mm-sub { font: 12px/1.4 ui-monospace, monospace; letter-spacing: .035em; text-transform: none; color: #8aa7bb; text-shadow: none; }
.mm-hard .mm-name, .mm-armed .mm-sub { color: #ffc5d7; }
.mm-item.mm-armed::before { background: #ff85ab; }
.mm-back { margin-top: 8px; font-size: 13px; }
.mm-settings { width: min(640px, 64vw); gap: 3vh; background: linear-gradient(90deg,#02060ced 70%,transparent); }
.mm-settings .mm-body { width: min(100%,406px); }
.mm-option { display: grid; grid-template-columns: minmax(0,1fr) 35% 52px; align-items: center; gap: 9px; padding: 6px 0; color: #d4e6f3; }
.mm-option input[type=range] { accent-color: #a0eaff; width: 100%; }
.mm-option select { grid-column: 2 / 4; min-width: 0; font: inherit; color: #c8edff; background: #0a1722; border: 1px solid #537686; padding: 4px 6px; }
.mm-option input[type=checkbox] { accent-color: #a0eaff; justify-self: start; width: 18px; height: 18px; }
.mm-value { color: #b6d2e3; text-align: right; }
.mm-keybinds { gap: 2vh; }
.mm-keybinds .mm-body { width: min(100%, 460px); min-height: 0; flex: 0 1 auto; display: flex; flex-direction: column; gap: 6px; overflow: hidden; }
.mm-kb-help { color: #8aa7bb; font-size: 11px; line-height: 1.45; letter-spacing: .02em; }
.mm-kb-status { min-height: 17px; font-size: 11px; line-height: 1.35; color: #7fffc4; text-shadow: 0 0 8px rgba(80, 255, 180, 0.45); }
.mm-kb-status.warn { color: #ffcf7a; text-shadow: 0 0 8px rgba(255, 180, 60, 0.5); }
.mm-kb-list { flex: 1 1 auto; min-height: 60px; max-height: min(48vh, 520px); overflow-y: auto; overscroll-behavior: contain;
  padding: 2px 6px 4px 0; border-top: 1px solid #1c3a4a; border-bottom: 1px solid #1c3a4a;
  scrollbar-width: thin; scrollbar-color: #3b6a80 transparent; }
.mm-kb-list::-webkit-scrollbar { width: 6px; }
.mm-kb-list::-webkit-scrollbar-thumb { background: #2f5a6e; border-radius: 3px; }
.mm-kb-group { margin: 8px 0 3px; font-size: 10px; letter-spacing: .26em; text-transform: uppercase; color: #6fa9c4; }
.mm-kb-group:first-child { margin-top: 4px; }
.mm-kb-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 4px 4px 6px;
  border-left: 2px solid transparent; }
.mm-kb-row.listening { border-left-color: #ffd27a; background: linear-gradient(90deg, rgba(255, 180, 60, 0.14), transparent 85%); }
.mm-kb-info { display: flex; flex-direction: column; min-width: 0; }
.mm-kb-name { color: #d4e6f3; font: 500 clamp(12px, 0.95vw, 14px)/1.25 Arial, sans-serif; letter-spacing: .06em; }
.mm-kb-hint { color: #6f8fa3; font: 10px/1.3 ui-monospace, monospace; letter-spacing: .02em; }
.mm-kb-row.listening .mm-kb-name { color: #fff3e0; text-shadow: 0 0 10px rgba(255, 180, 60, 0.6); }
.mm-kb-btn { all: unset; box-sizing: border-box; flex: 0 0 auto; min-width: 104px; max-width: 140px; padding: 5px 9px; text-align: center;
  cursor: pointer; font: 700 12px/1.2 ui-monospace, Menlo, monospace; letter-spacing: .06em; color: #d8f6ff;
  background: linear-gradient(#0d1a2a, #060b14); border: 1px solid #356476; border-bottom-width: 3px; border-radius: 5px;
  box-shadow: inset 0 0 6px rgba(0, 255, 255, 0.08); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mm-kb-btn:hover, .mm-kb-btn:focus-visible { color: #fff; border-color: #a0eaff; box-shadow: 0 0 12px rgba(84, 223, 255, 0.45); outline: none; }
.mm-kb-btn.custom { color: #ffd27a; border-color: #a6742c; box-shadow: 0 0 8px rgba(255, 180, 60, 0.22), inset 0 0 6px rgba(255, 180, 60, 0.1); }
.mm-kb-btn.listening { color: #1c1003; border-color: #ffd27a; background: linear-gradient(#ffd27a, #ff9a2a);
  box-shadow: 0 0 14px rgba(255, 154, 42, 0.55); animation: mm-kb-pulse 1s ease-in-out infinite; }
.mm-kb-actions { display: flex; gap: 8px; margin-top: 2px; }
.mm-kb-actions .mm-item { flex: 1 1 0; margin-top: 0; padding: .55em .8em; align-items: center; text-align: center;
  font-size: 12px; letter-spacing: .16em; }
.mm-kb-actions .mm-item::before { top: 12%; bottom: 12%; }
@keyframes mm-kb-pulse { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(1.12); } }
@media (prefers-reduced-motion: reduce) { .mm-kb-btn.listening { animation: none; } }
@media (max-height: 720px) {
  .mm-keybinds .mm-title { display: none; }
  .mm-keybinds { padding-block: 14px; gap: 10px; }
  .mm-kb-list { max-height: min(58vh, 520px); }
}
@media (min-aspect-ratio: 2/1) {
  .mm-panel:not(.mm-settings) { width: 38vw; background: linear-gradient(90deg,#010409ef,#010409d9 42%,transparent); }
  .mm-panel:not(.mm-settings) .mm-body { max-width: 410px; }
}
@media (max-aspect-ratio: 1/1) {
  .mm-panel { width: 100%; justify-content: safe end; background: linear-gradient(0deg,#010409 16%,#010409cb 40%,transparent 68%); gap: 3vh; }
  .mm-title { font-size: clamp(26px,7vw,48px); }
  .mm-logo { width: min(61vw,275px); }
  .mm-settings { background: #010409cf; }
}
@media (max-height: 570px) {
  .mm-panel { gap: 12px; padding-block: 12px; }
  .mm-settings .mm-title { display: none; }
  .mm-item, .mm-option { padding-block: 6px; }
}
`;
  document.head.append(style);
}
