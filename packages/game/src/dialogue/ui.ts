// Dialogue UI (DOM overlay): the conversation panel (speaker + typewriter text), the choice wheel and bark
// subtitles. Input while a conversation is open: Space / Enter / left click (anywhere on the game) continues (first click finishes the
// typing), 1–6 or clicking an option picks a choice.

import type { DialogueChoice, DialogueLine, DialogueView } from './dialogue';

const CSS = `
.dlg-root { position: fixed; inset: 0; pointer-events: none; z-index: 20; font: 15px/1.45 ui-sans-serif, system-ui, sans-serif; color: #e8fbff; }
.dlg-root.open { pointer-events: auto; background: linear-gradient(transparent 55%, rgba(2, 4, 10, 0.75)); }
.dlg-panel { position: absolute; left: 50%; bottom: 40px; width: min(760px, calc(100vw - 40px)); transform: translateX(-50%);
  background: rgba(6, 10, 22, 0.88); border: 1px solid #1d4a5a; box-shadow: 0 0 24px rgba(0, 255, 255, 0.12); padding: 14px 18px 12px;
  display: none; cursor: pointer; }
.dlg-root.open .dlg-panel { display: block; }
.dlg-speaker { font: 600 12px/1 ui-monospace, Menlo, monospace; letter-spacing: 0.18em; text-transform: uppercase; margin-bottom: 8px; }
.dlg-text { min-height: 2.9em; white-space: pre-wrap; }
.dlg-hint { position: absolute; right: 12px; bottom: 6px; font: 11px ui-monospace, monospace; color: #4a8a99; }
.dlg-wheel { position: absolute; left: 50%; bottom: 235px; width: 0; height: 0; display: none; }
.dlg-root.choosing .dlg-wheel { display: block; }
.dlg-root.choosing .dlg-hint { display: none; }
.dlg-hub { position: absolute; left: -46px; top: -46px; width: 92px; height: 92px; border-radius: 50%;
  border: 2px solid rgba(0, 255, 255, 0.5); box-shadow: 0 0 18px rgba(0, 255, 255, 0.35), inset 0 0 18px rgba(0, 255, 255, 0.2); }
.dlg-opt { position: absolute; transform: translateY(-50%); width: max-content; padding: 7px 12px; cursor: pointer;
  background: rgba(6, 10, 22, 0.9); border: 1px solid #1d4a5a; display: flex; gap: 8px; align-items: center; max-width: 340px; }
.dlg-opt span.t { white-space: normal; }
.dlg-opt.right { left: 70px; }
.dlg-opt.left { right: 70px; flex-direction: row-reverse; text-align: right; }
.dlg-opt:hover, .dlg-opt.hot { border-color: #0ff; background: rgba(0, 60, 80, 0.92); box-shadow: 0 0 14px rgba(0, 255, 255, 0.3); }
.dlg-opt b { font: 600 11px ui-monospace, monospace; color: #0ff; border: 1px solid #0aa; padding: 1px 5px; }
.dlg-bark { position: absolute; left: 50%; bottom: 120px; transform: translateX(-50%); max-width: min(640px, calc(100vw - 40px));
  text-align: center; text-shadow: 0 0 6px #000, 0 0 2px #000; opacity: 0; transition: opacity 0.25s; }
.dlg-bark.show { opacity: 1; }
.dlg-bark .dlg-speaker { margin-bottom: 4px; }
`;

/** Wheel slots: side and vertical offset (px) from the wheel center. */
const SLOTS: Record<string, { side: 'left' | 'right'; y: number }> = {
  tr: { side: 'right', y: -58 },
  r: { side: 'right', y: 0 },
  br: { side: 'right', y: 58 },
  tl: { side: 'left', y: -58 },
  l: { side: 'left', y: 0 },
  bl: { side: 'left', y: 58 },
};
const SLOT_ORDER = ['tr', 'r', 'br', 'tl', 'l', 'bl'];

/** Speaker name colors: the player, the companion, everyone else. */
function speakerColor(name: string) {
  const n = name.toLowerCase();
  if (n === 'you') return '#ff6bf0';
  if (n === 'companion') return '#4ff4ff';
  let h = 0;
  for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 90% 70%)`;
}

export class DialogueUI implements DialogueView {
  /** Wired by the game: continue / pick a choice (index into the story's current choices). */
  onAdvance: () => void = () => {};
  onChoose: (index: number) => void = () => {};
  /** Characters per second for the typewriter. */
  typeSpeed = 70;

  private root: HTMLDivElement;
  private speaker: HTMLDivElement;
  private text: HTMLDivElement;
  private wheel: HTMLDivElement;
  private barkEl: HTMLDivElement;
  private choices: DialogueChoice[] = [];
  private full = '';
  private shown = 0;
  private typing = false;
  private barkTimer = 0;
  private open = false;

  constructor() {
    if (!document.getElementById('dlg-style')) {
      const style = document.createElement('style');
      style.id = 'dlg-style';
      style.textContent = CSS;
      document.head.append(style);
    }
    this.root = Object.assign(document.createElement('div'), { className: 'dlg-root' });
    const panel = Object.assign(document.createElement('div'), { className: 'dlg-panel' });
    this.speaker = Object.assign(document.createElement('div'), { className: 'dlg-speaker' });
    this.text = Object.assign(document.createElement('div'), { className: 'dlg-text' });
    panel.append(this.speaker, this.text, Object.assign(document.createElement('div'), { className: 'dlg-hint', textContent: 'Space / Click ▸' }));
    this.wheel = Object.assign(document.createElement('div'), { className: 'dlg-wheel' });
    this.barkEl = Object.assign(document.createElement('div'), { className: 'dlg-bark' });
    this.root.append(this.wheel, panel, this.barkEl);
    document.body.append(this.root);
    addEventListener('keydown', this.onKey, true);
    addEventListener('mousedown', this.onMouse);
  }

  get isOpen() {
    return this.open;
  }

  line(line: DialogueLine, choices: DialogueChoice[] | null) {
    this.open = true;
    this.root.classList.add('open');
    this.setSpeaker(this.speaker, line.speaker);
    this.full = line.text;
    this.shown = 0;
    this.typing = this.full.length > 0;
    this.text.textContent = '';
    this.choices = choices ?? [];
    this.buildWheel();
    this.root.classList.toggle('choosing', false); // the wheel appears once the line has typed out
    if (!this.typing) this.finishTyping();
  }

  close() {
    this.open = false;
    this.root.classList.remove('open', 'choosing');
    this.choices = [];
  }

  bark(line: DialogueLine) {
    this.barkEl.replaceChildren();
    const sp = Object.assign(document.createElement('div'), { className: 'dlg-speaker' });
    this.setSpeaker(sp, line.speaker);
    this.barkEl.append(sp, document.createTextNode(line.text));
    this.barkEl.classList.add('show');
    this.barkTimer = 1.6 + line.text.length * 0.05;
  }

  /** Per rendered frame: typewriter and bark timing (real time, so it runs while the game is paused). */
  update(dt: number) {
    if (this.typing) {
      this.shown = Math.min(this.full.length, this.shown + this.typeSpeed * dt);
      this.text.textContent = this.full.slice(0, Math.floor(this.shown));
      if (this.shown >= this.full.length) this.finishTyping();
    }
    if (this.barkTimer > 0) {
      this.barkTimer -= dt;
      if (this.barkTimer <= 0) this.barkEl.classList.remove('show');
    }
  }

  private finishTyping() {
    this.typing = false;
    this.text.textContent = this.full;
    if (this.choices.length) this.root.classList.add('choosing');
  }

  /** Space / Enter / click: finish the typing, else continue (when there are no choices). */
  private continue() {
    if (!this.open) return;
    if (this.typing) return this.finishTyping();
    if (!this.choices.length) this.onAdvance();
  }

  private pick(n: number) {
    const c = this.choices[n];
    if (!c || this.typing) return;
    this.onChoose(c.index);
  }

  private setSpeaker(el: HTMLElement, name: string | null) {
    el.textContent = name ?? '';
    el.style.display = name ? '' : 'none';
    if (name) el.style.color = speakerColor(name);
  }

  private buildWheel() {
    this.wheel.replaceChildren(Object.assign(document.createElement('div'), { className: 'dlg-hub' }));
    const used = new Set(this.choices.map((c) => c.slot).filter(Boolean));
    const free = SLOT_ORDER.filter((s) => !used.has(s));
    this.choices.forEach((c, n) => {
      const slot = SLOTS[c.slot && SLOTS[c.slot] ? c.slot : free.shift() ?? 'r'];
      const opt = Object.assign(document.createElement('div'), { className: `dlg-opt ${slot.side}` });
      opt.style.top = `${slot.y}px`;
      opt.append(Object.assign(document.createElement('b'), { textContent: String(n + 1) }), Object.assign(document.createElement('span'), { className: 't', textContent: c.text }));
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pick(n);
      });
      this.wheel.append(opt);
    });
  }

  /**
   * Left click (the attack button) on the game or the dialogue continues. On mousedown, not click, so letting go of a
   * trigger held from before the conversation doesn't skip its first line. Choices handle their own clicks.
   */
  private onMouse = (e: MouseEvent) => {
    if (!this.open || e.button !== 0) return;
    const t = e.target as Element;
    if (t.closest('.dlg-opt') || !(t instanceof HTMLCanvasElement || this.root.contains(t))) return;
    this.continue();
  };

  private onKey = (e: KeyboardEvent) => {
    if (!this.open) return;
    // Conversations own the keyboard: nothing reaches the game underneath
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      this.continue();
      return;
    }
    const d = /^Digit([1-6])$/.exec(e.code);
    if (d) this.pick(Number(d[1]) - 1);
  };
}
