// Player settings (Options menu), kept in localStorage `ogj-settings-v1`, separate from save slots.
// `apply` pushes them into the systems that use them.

import { cameraTuning } from './camera';
import type { Sfx } from './combat/sfx';

export interface Settings {
  /** Mouse sensitivity multiplier (1 = default). */
  sensitivity: number;
  /** Field of view at rest (degrees; it widens with speed). */
  fov: number;
  /** Master volume, 0..100. */
  volume: number;
  invertY: boolean;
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
/** Volume 100 = this sound-effect gain (50 = the old default). */
const FULL_VOLUME = 0.5;

export const defaultSettings = (): Settings => ({ sensitivity: 1, fov: BASE_FOV, volume: 50, invertY: false });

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
      if (typeof raw.invertY === 'boolean') s.invertY = raw.invertY;
    }
  } catch {
    /* storage blocked or bad data: defaults */
  }
  return s;
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

export function applySettings(s: Settings, sfx: Sfx) {
  cameraTuning.sensitivity = BASE_SENSITIVITY * s.sensitivity;
  cameraTuning.invertY = s.invertY;
  cameraTuning.baseFov = s.fov;
  sfx.volume = (s.volume / 100) * FULL_VOLUME;
}
