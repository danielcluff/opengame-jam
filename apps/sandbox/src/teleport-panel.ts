// Dev-only debug panel for picking and previewing the player teleport-arrival styles (teleport-skin.ts).
// Lives in the sandbox app (never shipped). Clicking a style selects it and plays it on the player;
// Loop replays the selected style with a short gap so you can watch it repeatedly.

import { TELEPORT_STYLES, type TeleportStyleId } from '@game/game';

export interface TeleportPanelCallbacks {
  onSelect(id: TeleportStyleId): void;
  onLoop(on: boolean): void;
}

export interface TeleportStylePanel {
  root: HTMLElement;
  setSelected(id: TeleportStyleId): void;
  setLoop(on: boolean): void;
}

const CSS = `
#tp-style-panel {
  position: fixed; top: 12px; right: 12px; width: min(320px, 42vw); z-index: 45;
  font: 12px/1.35 ui-monospace, monospace; color: #cfefff;
  background: rgba(4, 8, 14, 0.9); border: 1px solid rgba(255, 140, 30, 0.55);
  box-shadow: 0 0 18px rgba(255, 120, 20, 0.22); border-radius: 6px; user-select: none;
}
#tp-style-panel .tp-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 7px 10px; font-size: 10.5px; letter-spacing: 0.14em; text-transform: uppercase;
  color: #ffb060; cursor: pointer;
}
#tp-style-panel .tp-fold {
  font: inherit; color: #ffb060; background: none; border: 1px solid rgba(255, 140, 30, 0.4);
  border-radius: 3px; width: 20px; height: 18px; line-height: 1; cursor: pointer; padding: 0;
}
#tp-style-panel .tp-body { display: flex; flex-direction: column; gap: 5px; padding: 0 8px 8px; }
#tp-style-panel.collapsed .tp-body { display: none; }
#tp-style-panel .tp-style {
  display: block; width: 100%; text-align: left; font: inherit; color: #bfe6ff;
  background: rgba(10, 22, 30, 0.85); border: 1px solid rgba(90, 160, 190, 0.35);
  border-radius: 4px; padding: 5px 8px; cursor: pointer;
}
#tp-style-panel .tp-style:hover { border-color: #ffb060; }
#tp-style-panel .tp-style.active {
  border-color: #ff8a20; color: #ffe0b0; background: rgba(60, 24, 4, 0.8);
  box-shadow: inset 0 0 10px rgba(255, 120, 20, 0.35);
}
#tp-style-panel .tp-name { display: block; font-weight: bold; letter-spacing: 0.06em; }
#tp-style-panel .tp-dur { color: #7f9fae; font-weight: normal; letter-spacing: 0; }
#tp-style-panel .tp-blurb { display: block; color: #82a8b8; font-size: 10.5px; margin-top: 1px; }
#tp-style-panel .tp-row { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
#tp-style-panel .tp-play {
  flex: 1; font: inherit; color: #ffd6a0; background: rgba(60, 28, 6, 0.85);
  border: 1px solid #ff8a20; border-radius: 4px; padding: 6px 8px; cursor: pointer;
  letter-spacing: 0.12em; text-transform: uppercase;
}
#tp-style-panel .tp-play:hover { background: rgba(90, 42, 8, 0.9); }
#tp-style-panel label { display: flex; align-items: center; gap: 5px; color: #9cc; cursor: pointer; white-space: nowrap; }
#tp-style-panel .tp-hint { color: #67858f; font-size: 10px; }
body.editing #tp-style-panel, body.station-open #tp-style-panel { display: none; }
`;

export function createTeleportStylePanel(selected: TeleportStyleId, loop: boolean, cb: TeleportPanelCallbacks): TeleportStylePanel {
  if (!document.getElementById('tp-style-panel-css')) {
    const style = document.createElement('style');
    style.id = 'tp-style-panel-css';
    style.textContent = CSS;
    document.head.append(style);
  }
  const root = document.createElement('div');
  root.id = 'tp-style-panel';
  const head = document.createElement('div');
  head.className = 'tp-head';
  const title = document.createElement('span');
  title.textContent = 'Teleport FX preview · dev';
  const fold = document.createElement('button');
  fold.className = 'tp-fold';
  fold.type = 'button';
  fold.textContent = '–';
  fold.title = 'Collapse / expand';
  head.append(title, fold);
  const body = document.createElement('div');
  body.className = 'tp-body';

  const buttons = new Map<TeleportStyleId, HTMLButtonElement>();
  for (const s of TELEPORT_STYLES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tp-style';
    btn.dataset.style = s.id;
    const name = document.createElement('span');
    name.className = 'tp-name';
    name.textContent = s.name + ' ';
    const dur = document.createElement('span');
    dur.className = 'tp-dur';
    dur.textContent = `${s.duration.toFixed(2)}s`;
    name.append(dur);
    const blurb = document.createElement('span');
    blurb.className = 'tp-blurb';
    blurb.textContent = s.blurb;
    btn.append(name, blurb);
    btn.addEventListener('click', () => {
      setSelected(s.id);
      cb.onSelect(s.id);
    });
    buttons.set(s.id, btn);
    body.append(btn);
  }

  const row = document.createElement('div');
  row.className = 'tp-row';
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'tp-play';
  play.textContent = 'Play on player';
  play.addEventListener('click', () => cb.onSelect(selected));
  const lbl = document.createElement('label');
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.checked = loop;
  check.addEventListener('change', () => cb.onLoop(check.checked));
  lbl.append(check, document.createTextNode('Loop'));
  row.append(play, lbl);
  const hint = document.createElement('div');
  hint.className = 'tp-hint';
  hint.textContent = 'Click a style to select it and play it on the character.';
  body.append(row, hint);

  head.addEventListener('click', () => {
    const collapsed = root.classList.toggle('collapsed');
    fold.textContent = collapsed ? '+' : '–';
  });

  root.append(head, body);

  const setSelected = (id: TeleportStyleId) => {
    selected = id;
    for (const [sid, btn] of buttons) btn.classList.toggle('active', sid === id);
  };
  const setLoop = (on: boolean) => {
    check.checked = on;
  };
  setSelected(selected);
  return { root, setSelected, setLoop };
}
