export const css = `
.ed-root { position: fixed; inset: 0; pointer-events: none; font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace; color: #cfe; z-index: 10; }
.ed-root * { box-sizing: border-box; }
.ed-panel { position: absolute; pointer-events: auto; background: rgba(8, 10, 18, 0.92); border: 1px solid #1d3a4a; box-shadow: 0 0 12px rgba(0, 255, 255, 0.08); }
.ed-toolbar { top: 8px; left: 50%; transform: translateX(-50%); display: flex; gap: 4px; padding: 4px; align-items: center; flex-wrap: wrap; max-width: calc(100vw - 16px); }
.ed-left { top: 8px; left: 8px; bottom: 36px; width: 240px; overflow: auto; }
.ed-right { top: 8px; right: 8px; width: 300px; max-height: calc(100vh - 52px); overflow: auto; padding: 8px; }
.ed-status { left: 8px; right: 8px; bottom: 8px; height: 22px; padding: 3px 8px; color: #6aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ed-section { padding: 6px 8px 2px; color: #0ff; letter-spacing: 0.08em; text-transform: uppercase; font-size: 10px; }
.ed-left details { border-bottom: 1px solid #1d3a4a; }
.ed-left summary { cursor: pointer; padding: 7px 8px; }
.ed-left .ed-list { max-height: 36vh; }
.ed-left details > select { margin: 4px 8px; width: calc(100% - 16px); }
.ed-left canvas { display: block; width: 100%; height: auto; }
.ed-enemy-fields { padding: 4px 8px 8px; }
.ed-enemy-fields .ed-row { grid-template-columns: 1fr 76px; }
.ed-palette { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px 8px 8px; }
.ed-filter { margin: 0 8px 4px; }
.ed-list { flex: 1; overflow: auto; padding: 0 4px 8px; }
.ed-item { padding: 2px 6px; cursor: pointer; display: flex; gap: 6px; border-radius: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ed-item:hover { background: #12202c; }
.ed-item.sel { background: #0b3a48; color: #fff; }
.ed-item .t { color: #6aa; flex: none; width: 64px; overflow: hidden; text-overflow: ellipsis; }
.ed-item.ed-child { padding-left: 20px; }
.ed-item.ed-drop-before { box-shadow: inset 0 2px 0 #0ff; }
.ed-item.ed-drop-after { box-shadow: inset 0 -2px 0 #0ff; }
.ed-item.ed-drop-into { background: #0b3a48; outline: 1px solid #0ff; outline-offset: -1px; }
.ed-item.ed-group { color: #ff9; }
.ed-item.ed-group .caret { flex: none; width: 14px; color: #0ff; cursor: pointer; text-align: center; }
.ed-item.ed-group .n { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.ed-item.ed-group .c { flex: none; color: #6aa; }
.ed-root button { background: #0e1824; color: #bff; border: 1px solid #1d3a4a; padding: 3px 8px; font: inherit; cursor: pointer; border-radius: 2px; }
.ed-root button:hover { border-color: #0ff; }
.ed-root button.on { background: #0b3a48; border-color: #0ff; color: #fff; }
.ed-root button:disabled { opacity: 0.4; cursor: default; }
.ed-root input, .ed-root select { background: #050810; color: #dff; border: 1px solid #1d3a4a; font: inherit; padding: 2px 4px; border-radius: 2px; min-width: 0; }
.ed-root input[type=number] { width: 100%; }
.ed-root input[type=color] { padding: 0; height: 22px; width: 48px; }
.ed-root input.ed-range { width: 64px; }
.ed-toolbar .ed-muted { padding: 0 2px 0 4px; }
.ed-sep { width: 1px; align-self: stretch; background: #1d3a4a; margin: 0 2px; }
.ed-insp-type { color: #f0f; font-size: 14px; margin-bottom: 6px; }
.ed-row { display: grid; grid-template-columns: 92px 1fr; gap: 6px; align-items: center; margin: 3px 0; }
.ed-label { color: #8bb; overflow: hidden; text-overflow: ellipsis; }
.ed-field { display: flex; gap: 3px; align-items: center; }
.ed-field input[type=text] { width: 100%; }
.ed-empty { color: #6aa; white-space: pre-line; }
.ed-muted { color: #6aa; }
.ed-error { color: #f66; white-space: pre-wrap; margin-top: 6px; }
.ed-hint { margin-top: 8px; padding: 4px 6px; border-left: 2px solid; }
.ed-hint.ok { border-color: #0f8; color: #8fc; }
.ed-hint.warn { border-color: #fa0; color: #fc8; }
.ed-dirty { color: #fa0; }
.ed-item.ed-hidden { opacity: 0.4; font-style: italic; }
.ed-item .n { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.ed-item .eye { flex: none; width: 14px; text-align: center; color: #3a6070; cursor: pointer; font-size: 10px; }
.ed-item:hover .eye { color: #0ff; }
.ed-item .eye.off { color: #7fd8ff; }
.ed-item.ed-ghost .n, .ed-item.ed-ghost .t { opacity: 0.45; }
.ed-toast { position: absolute; top: 48px; left: 50%; transform: translateX(-50%); padding: 4px 10px; pointer-events: none; transition: opacity 0.3s; }
.ed-root.picking ~ canvas, .ed-picking canvas { cursor: crosshair; }
`;
