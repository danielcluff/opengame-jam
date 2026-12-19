// End-of-game popup: shown when the Garbage Collection arena boss goes down (the end of the story for now).
// Thanks the player, unlocks the Level Editor and offers to keep playing, return to the main menu, or jump
// straight into the editor.

export interface EndingCallbacks {
  /** Close the popup and return to the main menu. */
  onMenu(): void;
  /** Close the popup and open the shipped Level Editor. */
  onEditor(): void;
}

let root: HTMLDivElement | null = null;
let buttons: { editor: HTMLButtonElement; menu: HTMLButtonElement } | null = null;
let callbacks: EndingCallbacks | null = null;
let shown = false;

/** Is the "thanks for playing" popup showing? */
export function endingOpen() {
  return shown;
}

export function showEnding(cb: EndingCallbacks) {
  injectStyle();
  callbacks = cb;
  if (!root) {
    root = document.createElement('div');
    root.id = 'ending';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'ending-title');
    root.innerHTML = `
      <div class="ending-card">
        <div class="ending-kicker">Forced Uplink · Complete</div>
        <h1 id="ending-title">Thanks for playing</h1>
        <p class="ending-lead">Congratulations — you defeated the Garbage Collection Leviathan and cleared Garbage Collection. That's the end of the story for now.</p>
        <p class="ending-copy">Want to build and play more? <b>The Level Editor is now unlocked in the main menu.</b> Make your own platforms, surf ramps, jump pads and Synth Canyon terrain, save them to your computer, and play them right away.</p>
        <div class="ending-actions">
          <button type="button" class="ending-primary" data-ending="editor">Try the Level Editor</button>
          <button type="button" data-ending="menu">Main menu</button>
        </div>
        <div class="ending-note">Editor saves are local files on your computer · no upload or sharing</div>
      </div>`;
    document.body.append(root);
    buttons = {
      editor: root.querySelector('button[data-ending="editor"]') as HTMLButtonElement,
      menu: root.querySelector('button[data-ending="menu"]') as HTMLButtonElement,
    };
    const choose = (fn: keyof EndingCallbacks) => {
      if (!shown) return;
      hideEnding();
      callbacks?.[fn]();
    };
    root.addEventListener('keydown', (e) => {
      if (!shown) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        choose('onMenu');
      } else if (e.key === 'Enter' && document.activeElement === root) {
        e.preventDefault();
        choose('onEditor');
      }
      e.stopPropagation();
    });
  }
  // Update handlers on every show (the popup is created once)
  const current = cb;
  if (buttons) {
    buttons.editor.onclick = () => {
      if (!shown) return;
      hideEnding();
      current.onEditor();
    };
    buttons.menu.onclick = () => {
      if (!shown) return;
      hideEnding();
      current.onMenu();
    };
  }
  shown = true;
  root.classList.add('show');
  buttons?.editor.focus();
}

export function hideEnding() {
  if (!shown) return;
  shown = false;
  root?.classList.remove('show');
}

const css = `
#ending { position: fixed; inset: 0; z-index: 70; display: none; align-items: center; justify-content: center;
  padding: 24px; box-sizing: border-box; background: radial-gradient(circle at 50% 40%, rgba(16, 8, 38, 0.86), rgba(2, 3, 10, 0.94));
  backdrop-filter: blur(6px); font-family: Arial, Helvetica, sans-serif; color: #e9f8ff; }
#ending.show { display: flex; animation: ending-in 0.45s ease-out both; }
@keyframes ending-in { from { opacity: 0; } to { opacity: 1; } }
#ending .ending-card { width: min(660px, 92vw); box-sizing: border-box; padding: clamp(26px, 4.5vw, 50px);
  text-align: left; background: linear-gradient(160deg, rgba(9, 18, 32, 0.96), rgba(14, 7, 30, 0.96));
  border: 1px solid #2b6f88; box-shadow: 0 0 60px rgba(0, 230, 255, 0.16), inset 0 0 40px rgba(255, 60, 190, 0.06);
  clip-path: polygon(0 0, calc(100% - 22px) 0, 100% 22px, 100% 100%, 22px 100%, 0 calc(100% - 22px)); }
#ending .ending-kicker { color: #6fe8ff; font: 700 11px/1 ui-monospace, Menlo, monospace; letter-spacing: 0.34em;
  text-transform: uppercase; text-shadow: 0 0 10px rgba(80, 240, 255, 0.6); }
#ending h1 { margin: 14px 0 18px; color: #f4fcff; font-size: clamp(30px, 5vw, 54px); font-weight: 800;
  letter-spacing: 0.06em; text-transform: uppercase; line-height: 1.02;
  text-shadow: 0 0 22px rgba(90, 235, 255, 0.55), 0 0 46px rgba(255, 60, 200, 0.22); }
#ending p { margin: 0 0 14px; color: #bed7e6; font-size: clamp(14px, 1.5vw, 17px); line-height: 1.55; }
#ending .ending-lead { color: #e3f4fd; }
#ending b { color: #8ff3ff; font-weight: 700; }
#ending .ending-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 24px; }
#ending button { all: unset; cursor: pointer; box-sizing: border-box; padding: 12px 20px; font: 700 13px/1 Arial, sans-serif;
  letter-spacing: 0.2em; text-transform: uppercase; color: #b9dcea; border: 1px solid #28566a; background: rgba(6, 18, 28, 0.75); }
#ending button:hover, #ending button:focus-visible { color: #ffffff; border-color: #74eaff; background: rgba(12, 56, 70, 0.8);
  box-shadow: 0 0 18px rgba(80, 230, 255, 0.35); outline: none; }
#ending button.ending-primary { color: #071018; border-color: #8ff3ff; background: linear-gradient(90deg, #7fe9ff, #c49bff); }
#ending button.ending-primary:hover, #ending button.ending-primary:focus-visible { color: #030608; filter: brightness(1.12); }
#ending .ending-note { margin-top: 18px; color: #6b8ea3; font: 11px/1.4 ui-monospace, Menlo, monospace; letter-spacing: 0.04em; }
@media (max-width: 560px) {
  #ending .ending-actions { flex-direction: column; align-items: stretch; }
  #ending button { text-align: center; }
}
`;

let styled = false;
function injectStyle() {
  if (styled) return;
  styled = true;
  const style = document.createElement('style');
  style.id = 'ending-style';
  style.textContent = css;
  document.head.append(style);
}
