// Customizable key / mouse bindings (Options → Keybinds).
//
// One action table drives the settings UI (menu/menu.ts), gameplay input (apps/sandbox/src/main.ts) and
// the tutorial / interact prompts (tutorial/, doors.ts, stations.ts). Bindings live in the same Settings
// object as the other options (localStorage `ogj-settings-v1`, settings.ts) and are applied live through
// applySettings() → setActiveKeybinds().
//
// Binding token format:
//   keyboard  KeyboardEvent.code (`KeyW`, `Digit1`, `Space`, `ArrowUp`, ...). Shift / Alt / Ctrl / Meta are
//             normalized to one token each so both physical sides work (`Shift` = ShiftLeft or ShiftRight).
//   mouse     `Mouse0` (left), `Mouse1` (middle), `Mouse2` (right), `Mouse3` / `Mouse4` (side buttons)
//   wheel     `WheelUp` / `WheelDown` — press actions only (a scroll direction cannot be held)
//
// Every action keeps exactly one binding. Bindings are unique across actions: assigning a token that
// another action already uses swaps the two bindings (assignKeybind), so two actions can never fire from
// the same input. Escape is reserved for pause / cancelling a capture and is not bindable.

export type KeybindGroup = 'Movement' | 'Combat' | 'Weapons' | 'General';
/** hold = read while held (movement, fire, aim); press = edge-triggered when the input goes down. */
export type KeybindKind = 'hold' | 'press';

export const KEYBIND_ACTIONS = [
  // Movement
  { id: 'forward', label: 'Move forward', group: 'Movement', kind: 'hold', default: 'KeyW' },
  { id: 'back', label: 'Move back', group: 'Movement', kind: 'hold', default: 'KeyS' },
  { id: 'left', label: 'Strafe left', group: 'Movement', kind: 'hold', default: 'KeyA' },
  { id: 'right', label: 'Strafe right', group: 'Movement', kind: 'hold', default: 'KeyD' },
  { id: 'jump', label: 'Jump / bunny hop', group: 'Movement', kind: 'hold', default: 'Space', hint: 'Hold to bunny hop' },
  { id: 'crouch', label: 'Crouch / slide', group: 'Movement', kind: 'hold', default: 'Shift', hint: 'While running: slide' },
  { id: 'walk', label: 'Walk', group: 'Movement', kind: 'hold', default: 'Alt', hint: 'Slow and precise' },
  // Combat
  { id: 'fire', label: 'Fire', group: 'Combat', kind: 'hold', default: 'Mouse0', hint: 'Draws a stowed weapon' },
  { id: 'aim', label: 'Aim', group: 'Combat', kind: 'hold', default: 'Mouse2', hint: 'Turn with the camera while standing still' },
  // Weapons
  { id: 'weaponNext', label: 'Next weapon', group: 'Weapons', kind: 'press', default: 'WheelDown' },
  { id: 'weaponPrev', label: 'Previous weapon', group: 'Weapons', kind: 'press', default: 'WheelUp' },
  { id: 'slot1', label: 'Weapon slot 1', group: 'Weapons', kind: 'press', default: 'Digit1' },
  { id: 'slot2', label: 'Weapon slot 2', group: 'Weapons', kind: 'press', default: 'Digit2' },
  { id: 'slot3', label: 'Weapon slot 3', group: 'Weapons', kind: 'press', default: 'Digit3' },
  { id: 'slot4', label: 'Weapon slot 4', group: 'Weapons', kind: 'press', default: 'Digit4' },
  { id: 'slot5', label: 'Weapon slot 5', group: 'Weapons', kind: 'press', default: 'Digit5' },
  { id: 'slot6', label: 'Weapon slot 6', group: 'Weapons', kind: 'press', default: 'Digit6' },
  // General
  { id: 'interact', label: 'Interact / use', group: 'General', kind: 'press', default: 'KeyE', hint: 'Doors, switches and terminals' },
  { id: 'holster', label: 'Holster / draw weapon', group: 'General', kind: 'press', default: 'KeyG', hint: 'Move faster, see more' },
  { id: 'waypoints', label: 'Show waypoints', group: 'General', kind: 'press', default: 'KeyQ', hint: 'Ping objectives and gates' },
  {
    id: 'screenshot',
    label: 'Screenshot mode',
    group: 'General',
    kind: 'press',
    default: 'F12',
    hint: 'Cycle: hide HUD → hide HUD + character → restore',
  },
] as const;

export type KeybindAction = (typeof KEYBIND_ACTIONS)[number]['id'];

export interface KeybindDef {
  readonly id: KeybindAction;
  readonly label: string;
  readonly group: KeybindGroup;
  readonly kind: KeybindKind;
  readonly default: string;
  readonly hint?: string;
}

/** Binding tokens for every action (a full snapshot). */
export type Keybinds = Record<KeybindAction, string>;

export const KEYBIND_GROUPS: readonly KeybindGroup[] = ['Movement', 'Combat', 'Weapons', 'General'];

export const KEYBIND_DEFS = Object.fromEntries(KEYBIND_ACTIONS.map((a) => [a.id, a])) as Record<KeybindAction, KeybindDef>;

export const DEFAULT_KEYBINDS: Readonly<Keybinds> = Object.freeze(
  Object.fromEntries(KEYBIND_ACTIONS.map((a) => [a.id, a.default])) as Keybinds,
);

/** A fresh, mutable copy of the default bindings. */
export function defaultKeybinds(): Keybinds {
  return { ...DEFAULT_KEYBINDS };
}

/** KeyboardEvent.code → binding token (left/right modifiers share one token). */
export function keyTokenFromCode(code: string): string {
  switch (code) {
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'Shift';
    case 'AltLeft':
    case 'AltRight':
      return 'Alt';
    case 'ControlLeft':
    case 'ControlRight':
      return 'Control';
    case 'MetaLeft':
    case 'MetaRight':
      return 'Meta';
    default:
      return code;
  }
}

/** Keyboard codes we accept as bindings (Escape is reserved: pause / cancel capture). */
const KEY_CODE_RE =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Numpad[0-9]|Arrow(Up|Down|Left|Right)|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|CapsLock|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|IntlBackslash|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide|NumpadDecimal|NumpadEnter|PrintScreen|ScrollLock|Pause)$/;
const MODIFIER_TOKENS = new Set(['Shift', 'Alt', 'Control', 'Meta']);
const MOUSE_RE = /^Mouse[0-4]$/;

export type BindingKind = 'key' | 'mouse' | 'wheel';

/** What kind of input a binding token is, or null when it isn't a valid binding. */
export function bindingKind(binding: string): BindingKind | null {
  if (binding === 'WheelUp' || binding === 'WheelDown') return 'wheel';
  if (MOUSE_RE.test(binding)) return 'mouse';
  if (MODIFIER_TOKENS.has(binding) || KEY_CODE_RE.test(binding)) return 'key';
  return null;
}

/** Can this action use this binding? Held actions need something holdable (no wheel directions). */
export function isBindingAllowed(def: Pick<KeybindDef, 'kind'>, binding: string): boolean {
  const kind = bindingKind(binding);
  if (!kind) return false;
  return !(kind === 'wheel' && def.kind === 'hold');
}

/** Normalize a binding read from storage or an event; null when it isn't valid. */
export function normalizeBinding(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  if (!code) return null;
  const token = keyTokenFromCode(code);
  return bindingKind(token) ? token : null;
}

/**
 * Safe load of saved bindings: missing / corrupt / duplicate / disallowed entries fall back to the
 * defaults, while valid saved bindings are honored (swapping with whoever held that token). Always
 * returns a complete, unique, valid mapping.
 */
export function sanitizeKeybinds(raw: unknown): Keybinds {
  const out = defaultKeybinds();
  if (!raw || typeof raw !== 'object') return out;
  const data = raw as Record<string, unknown>;
  const claimed = new Set<string>();
  for (const def of KEYBIND_ACTIONS) {
    const binding = normalizeBinding(data[def.id]);
    if (!binding || !isBindingAllowed(def, binding) || claimed.has(binding)) continue;
    claimed.add(binding);
    const holder = KEYBIND_ACTIONS.find((other) => out[other.id] === binding);
    const old = out[def.id];
    if (holder && holder.id !== def.id) out[holder.id] = old;
    out[def.id] = binding;
  }
  return out;
}

export interface KeybindAssignResult {
  /** The binding changed. */
  changed: boolean;
  /** The action that received the old binding in exchange, if any. */
  swapped: KeybindAction | null;
}

/**
 * Set one action's binding on `binds` (mutates it). If another action already uses the token, the two
 * swap bindings, so the mapping stays a unique permutation. Returns what happened for UI feedback.
 */
export function assignKeybind(binds: Keybinds, action: KeybindAction, binding: string): KeybindAssignResult {
  const def = KEYBIND_DEFS[action];
  const token = normalizeBinding(binding);
  if (!token || !isBindingAllowed(def, token)) return { changed: false, swapped: null };
  const old = binds[action];
  if (token === old) return { changed: false, swapped: null };
  const other = KEYBIND_ACTIONS.find((a) => a.id !== action && binds[a.id] === token)?.id ?? null;
  if (other) binds[other] = old;
  binds[action] = token;
  return { changed: true, swapped: other };
}

/** Restore every binding to its default (mutates `binds` in place). */
export function resetKeybinds(binds: Keybinds): void {
  Object.assign(binds, defaultKeybinds());
}

/** Number of actions whose binding differs from the default. */
export function customKeybindCount(binds: Readonly<Keybinds>): number {
  let n = 0;
  for (const def of KEYBIND_ACTIONS) if (binds[def.id] !== def.default) n++;
  return n;
}

/** Is any action currently bound to this token? */
export function isTokenBound(binds: Readonly<Keybinds>, token: string): boolean {
  return KEYBIND_ACTIONS.some((a) => binds[a.id] === token);
}

/** Is the binding held by this raw input token (keyboard `KeyboardEvent.code` or `MouseN`)? */
export function bindingHeldBy(binding: string, rawToken: string): boolean {
  switch (binding) {
    case 'Shift':
      return rawToken === 'ShiftLeft' || rawToken === 'ShiftRight' || rawToken === 'Shift';
    case 'Alt':
      return rawToken === 'AltLeft' || rawToken === 'AltRight' || rawToken === 'Alt';
    case 'Control':
      return rawToken === 'ControlLeft' || rawToken === 'ControlRight' || rawToken === 'Control';
    case 'Meta':
      return rawToken === 'MetaLeft' || rawToken === 'MetaRight' || rawToken === 'Meta';
    default:
      return binding === rawToken;
  }
}

const KEY_LABELS: Record<string, string> = {
  Space: 'Space',
  Shift: 'Shift',
  Alt: 'Alt',
  Control: 'Ctrl',
  Meta: 'Meta',
  Tab: 'Tab',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  CapsLock: 'Caps',
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
  NumpadEnter: 'Num Enter',
  PrintScreen: 'PrtSc',
  ScrollLock: 'ScrLk',
  Pause: 'Pause',
  WheelUp: 'Wheel ↑',
  WheelDown: 'Wheel ↓',
  Mouse0: 'LMB',
  Mouse1: 'MMB',
  Mouse2: 'RMB',
  Mouse3: 'Mouse 4',
  Mouse4: 'Mouse 5',
};

/** Friendly, compact label for a binding token (used in the UI, prompts and keycaps). */
export function bindingLabel(binding: string): string {
  const known = KEY_LABELS[binding];
  if (known) return known;
  if (/^Key[A-Z]$/.test(binding)) return binding.slice(3);
  if (/^Digit[0-9]$/.test(binding)) return binding.slice(5);
  if (/^Numpad[0-9]$/.test(binding)) return 'Num ' + binding.slice(6);
  if (/^F([1-9]|1[0-2])$/.test(binding)) return binding;
  return binding;
}

/** Spoken / aria description of a binding token. */
export function bindingDescription(binding: string): string {
  switch (binding) {
    case 'Mouse0':
      return 'Left mouse button';
    case 'Mouse1':
      return 'Middle mouse button';
    case 'Mouse2':
      return 'Right mouse button';
    case 'Mouse3':
      return 'Mouse button 4';
    case 'Mouse4':
      return 'Mouse button 5';
    case 'WheelUp':
      return 'Scroll wheel up';
    case 'WheelDown':
      return 'Scroll wheel down';
    case 'Shift':
      return 'Shift key';
    case 'Alt':
      return 'Alt key';
    case 'Control':
      return 'Control key';
    case 'Meta':
      return 'Meta key';
    default: {
      const label = bindingLabel(binding);
      return bindingKind(binding) === 'key' ? `Key ${label}` : label;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Live mapping read by gameplay input and prompts (updated by settings.applySettings).

let active: Keybinds = defaultKeybinds();

/** The currently active bindings. Read-only: change them through Settings / applySettings. */
export function activeKeybinds(): Readonly<Keybinds> {
  return active;
}

/** Apply a new mapping (sanitized copy) for gameplay input and prompts. */
export function setActiveKeybinds(binds: Partial<Keybinds> | Readonly<Keybinds> | null | undefined): void {
  active = sanitizeKeybinds(binds ?? null);
}
