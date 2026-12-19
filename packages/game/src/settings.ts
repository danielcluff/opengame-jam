// Player settings (Options menu), kept in localStorage `ogj-settings-v1`, separate from save slots.
// `apply` pushes them into the systems that use them.

import { cameraTuning } from './camera';
import type { Sfx } from './combat/sfx';
import { defaultKeybinds, sanitizeKeybinds, setActiveKeybinds, type Keybinds } from './keybinds';
import { tuning } from './pmove';

export interface Settings {
  /** Mouse sensitivity multiplier (1 = default). */
  sensitivity: number;
  /** Field of view at rest (degrees; it widens with speed). */
  fov: number;
  /** Master volume, 0..100. */
  volume: number;
  invertY: boolean;
  /** Forward surfing: hold forward on a ramp and the game strafes into it (off = classic strafe-into-the-ramp surf). */
  forwardSurf: boolean;
  /**
   * Render resolution: pixels per CSS pixel of the window (up to the screen's density). 0 = native full (screen
   * density up to 2×: sharpest on high-DPI screens and 4K TVs). -1 = native capped to the 1440p pixel budget. Positive
   * values are 100/85/75/67/50% of CSS pixels. Lower = faster, softer. The interface always stays sharp.
   */
  resolution: number;
  /** Bloom blur-chain resolution: high = half, medium = quarter (default), low = eighth of the drawing buffer. */
  bloomDetail: BloomDetail;
  /** Hide the HUD: health, armor, weapons, crosshair, boss bar and tutorial prompts (conversations still show). */
  hideHud: boolean;
  /** Custom key / mouse bindings per gameplay action (keybinds.ts; defaults fill anything missing/corrupt). */
  keybinds: Keybinds;
}

export type BloomDetail = 'high' | 'medium' | 'low';
export const BLOOM_DETAILS: readonly BloomDetail[] = ['high', 'medium', 'low'];
/** Bloom mip-chain start resolution relative to the drawing buffer, per detail setting. */
export const BLOOM_DETAIL_SCALE: Record<BloomDetail, number> = { high: 0.5, medium: 0.25, low: 0.125 };

/** Resolution choices, sharpest first. 0 = native full, -1 = native capped to 1440p, positive = fraction of CSS pixels. */
export const RESOLUTIONS = [0, -1, 1, 0.85, 0.75, 0.67, 0.5] as const;

/**
 * "Native (1440p max)" draws at most this many device pixels (2560 x 1440). On a Retina screen the full 2× density can
 * be 5–7+ megapixels; the extra pixels triple the cost of post-processing and full-screen shaders for little visible
 * gain at normal viewing distance. Native full (0) and explicit resolution choices stay as chosen.
 */
export const MAX_NATIVE_PIXELS = 2560 * 1440;

/** Renderer pixel ratio for a resolution setting. */
export function pixelRatioFor(s: Pick<Settings, 'resolution'>) {
  const native = Math.min(globalThis.devicePixelRatio || 1, 2);
  if (s.resolution === -1) {
    if (native <= 1) return native;
    const w = globalThis.innerWidth || 0,
      h = globalThis.innerHeight || 0;
    if (w <= 0 || h <= 0) return native;
    // Never below 1× CSS pixels: a huge window still renders at least 1 pixel per CSS pixel.
    return Math.max(1, Math.min(native, Math.sqrt(MAX_NATIVE_PIXELS / (w * h))));
  }
  return s.resolution > 0 ? Math.min(s.resolution, native) : native;
}

/** Each setting's range and step, for the Options screen. */
export const SETTING_RANGES = {
  sensitivity: { min: 0.2, max: 3, step: 0.05 },
  fov: { min: 60, max: 110, step: 1 },
  volume: { min: 0, max: 100, step: 1 },
} as const;

const KEY = 'ogj-settings-v1';
const BASE_SENSITIVITY = cameraTuning.sensitivity;
const BASE_FOV = cameraTuning.baseFov;
const OLD_DEFAULT_FOV = 75;
/** Volume 100 = this sound-effect gain (50 = the old default). */
const FULL_VOLUME = 0.5;

export const defaultSettings = (): Settings => ({
  sensitivity: 1,
  fov: BASE_FOV,
  volume: 50,
  invertY: false,
  forwardSurf: true,
  resolution: 0,
  bloomDetail: 'medium',
  hideHud: false,
  keybinds: defaultKeybinds(),
});

export function loadSettings(): Settings {
  const s = defaultSettings();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    if (raw && typeof raw === 'object') {
      for (const k of ['sensitivity', 'fov', 'volume'] as const) {
        const v = raw[k];
        const r = SETTING_RANGES[k];
        if (typeof v === 'number' && Number.isFinite(v)) s[k] = Math.min(r.max, Math.max(r.min, v));
      }
      // Saved before the default became 65 (no `fovRev`): 75 was the old default, not a choice
      if (!(raw as { fovRev?: number }).fovRev && raw.fov === OLD_DEFAULT_FOV) s.fov = BASE_FOV;
      if (typeof raw.invertY === 'boolean') s.invertY = raw.invertY;
      if (typeof raw.forwardSurf === 'boolean') s.forwardSurf = raw.forwardSurf;
      if (typeof raw.hideHud === 'boolean') s.hideHud = raw.hideHud;
      if (typeof raw.bloomDetail === 'string' && (BLOOM_DETAILS as readonly string[]).includes(raw.bloomDetail)) s.bloomDetail = raw.bloomDetail as BloomDetail;
      if ((RESOLUTIONS as readonly number[]).includes(raw.resolution as number)) s.resolution = raw.resolution!;
      // Missing (older saves), corrupt or duplicate entries fall back to defaults safely.
      s.keybinds = sanitizeKeybinds(raw.keybinds);
    }
  } catch {
    /* storage blocked or bad data: defaults */
  }
  return s;
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, fovRev: 2 }));
  } catch {
    /* storage blocked */
  }
}

/** Apply the settings. `renderer`: also the resolution (pixel ratio). */
export function applySettings(s: Settings, sfx: Sfx, renderer?: { setPixelRatio(r: number): void; getPixelRatio(): number; setSize(w: number, h: number): void }) {
  const ratio = pixelRatioFor(s);
  if (renderer && renderer.getPixelRatio() !== ratio) {
    renderer.setPixelRatio(ratio);
    renderer.setSize(innerWidth, innerHeight);
  }
  cameraTuning.sensitivity = BASE_SENSITIVITY * s.sensitivity;
  cameraTuning.invertY = s.invertY;
  cameraTuning.baseFov = s.fov;
  tuning.forwardSurf = s.forwardSurf;
  setActiveKeybinds(s.keybinds); // live mapping for gameplay input and prompts
  sfx.volume = (s.volume / 100) * FULL_VOLUME;
  if (typeof document !== 'undefined') document.body.classList.toggle('hud-off', s.hideHud); // CSS in index.html
}
