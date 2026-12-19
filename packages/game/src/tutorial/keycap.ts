// Keycaps (DOM): styled key / mouse-button icons for control prompts, in the HUD's neon look.
//
// `keycaps("WASD")`, `keycaps("Shift + W")`, `keycaps("1-8 / Wheel")`: tokens separated by spaces.
//   WASD                  the four movement keys as a cluster
//   LMB RMB MMB Wheel     mouse with that button (wheel) lit; `Mouse` = the whole mouse (look)
//   /                     "or" between alternatives; `+` = held together
//   %action               the player's current binding for a keybind action (`%jump`, `%interact`, ...)
//   anything else         a keycap with that text (long names like Space or Shift get a wide cap)

import { activeKeybinds, bindingDescription, bindingLabel, type KeybindAction } from '../keybinds';

export const keycapCss = `;
.kc-row { display: inline-flex; align-items: center; gap: 5px; vertical-align: middle; }
.kc { box-sizing: border-box; min-width: 30px; height: 30px; padding: 0 7px; display: inline-grid; place-items: center;
  font: 700 13px/1 ui-monospace, Menlo, monospace; color: #dff; text-transform: uppercase; letter-spacing: 0.04em;
  background: linear-gradient(#0d1a2a, #060b14); border: 1px solid #3ff; border-bottom-width: 4px; border-radius: 6px;
  box-shadow: 0 0 8px rgba(0, 255, 255, 0.45), inset 0 0 6px rgba(0, 255, 255, 0.15); text-shadow: 0 0 6px #0ff; }
.kc.wide { min-width: 64px; }
.kc-wasd { display: inline-grid; grid-template: 30px 30px / repeat(3, 30px); gap: 3px; }
.kc-wasd .kc:first-child { grid-column: 2; } .kc-wasd .kc:not(:first-child) { grid-row: 2; }
.kc-or, .kc-plus { font: 600 11px/1 ui-monospace, Menlo, monospace; color: #6aa; letter-spacing: 0.1em; }
.kc-mouse { position: relative; box-sizing: border-box; width: 24px; height: 34px; border: 1px solid #3ff; border-radius: 12px 12px 11px 11px;
  background: #060b14; box-shadow: 0 0 8px rgba(0, 255, 255, 0.45); overflow: hidden; }
.kc-mouse::after { content: ''; position: absolute; left: 0; right: 0; top: 13px; border-top: 1px solid #3ff; }
.kc-mouse i { position: absolute; top: 0; height: 13px; width: 50%; }
.kc-mouse i.l { left: 0; border-right: 1px solid #3ff; } .kc-mouse i.r { right: 0; }
.kc-mouse i.on { background: #f6f; box-shadow: 0 0 10px #f0f; }
.kc-mouse b { position: absolute; left: 50%; top: 3px; width: 4px; height: 8px; margin-left: -2px; border-radius: 2px; background: #3ff; z-index: 1; }
.kc-mouse b.on { background: #f6f; box-shadow: 0 0 8px #f0f; }
.kc-mouse.move { animation: kc-wiggle 1.6s ease-in-out infinite; }
.kc-mouse.wheel b.on { animation: kc-scroll 0.9s ease-in-out infinite; }
@keyframes kc-wiggle { 0%, 100% { transform: translateX(-3px) rotate(-6deg); } 50% { transform: translateX(3px) rotate(6deg); } }
@keyframes kc-scroll { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(3px); } }
`;

const MOUSE: Record<string, { l?: boolean; r?: boolean; wheel?: boolean; move?: boolean }> = {
  LMB: { l: true },
  RMB: { r: true },
  MMB: { wheel: true },
  WHEEL: { wheel: true },
  MOUSE: { move: true },
};

const NAMES: Record<string, string> = { SPACE: 'Space', SHIFT: 'Shift', ALT: 'Alt', CTRL: 'Ctrl', TAB: 'Tab', ESC: 'Esc', ENTER: 'Enter' };

export function keycap(text: string): HTMLElement {
  const el = document.createElement('span');
  el.className = 'kc' + (text.length > 3 ? ' wide' : '');
  el.textContent = text;
  return el;
}

export function mouseIcon(kind: string): HTMLElement {
  const m = MOUSE[kind.toUpperCase()] ?? {};
  const el = document.createElement('span');
  el.className = 'kc-mouse' + (m.move ? ' move' : '') + (m.wheel ? ' wheel' : '');
  el.title = kind;
  el.innerHTML = `<i class="l${m.l ? ' on' : ''}"></i><i class="r${m.r ? ' on' : ''}"></i><b class="${m.wheel ? 'on' : ''}"></b>`;
  return el;
}

/** Icon for one binding token (`KeyW`, `Space`, `Mouse0`, `WheelDown`, ...); follows keybind customisation. */
export function keycapForBinding(binding: string): HTMLElement {
  let el: HTMLElement;
  if (binding === 'Mouse0') el = mouseIcon('LMB');
  else if (binding === 'Mouse1') el = mouseIcon('MMB');
  else if (binding === 'Mouse2') el = mouseIcon('RMB');
  else el = keycap(bindingLabel(binding));
  el.title = bindingDescription(binding);
  el.dataset.binding = binding;
  return el;
}

/** Build the icons for a key spec (see the top of this file). `%action` tokens use the live keybinds. */
export function keycaps(spec: string): HTMLElement {
  const row = document.createElement('span');
  row.className = 'kc-row';
  for (const tok of spec.trim().split(/\s+/)) {
    const up = tok.toUpperCase();
    if (tok === '/') row.append(Object.assign(document.createElement('span'), { className: 'kc-or', textContent: 'or' }));
    else if (tok === '+') row.append(Object.assign(document.createElement('span'), { className: 'kc-plus', textContent: '+' }));
    else if (up === 'WASD') {
      const c = document.createElement('span');
      c.className = 'kc-wasd';
      c.append(...'WASD'.split('').map(keycap));
      row.append(c);
    } else if (up in MOUSE) row.append(mouseIcon(tok));
    else if (tok.startsWith('%')) {
      const binding = activeKeybinds()[tok.slice(1) as KeybindAction];
      row.append(binding ? keycapForBinding(binding) : keycap(tok.slice(1)));
    } else row.append(keycap(NAMES[up] ?? tok));
  }
  return row;
}
