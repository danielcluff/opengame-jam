// Experimental holographic hair for the player character.
// The original copper albedo texture is reused as both a line mask and an emissive map:
//   - dark painted lines in the texture stay ink-black (the "body mask" is derived from luminance),
//   - everything else is recoloured with a body tint and glows with an emissive tint,
//   - colours follow the player's health in steps (100+: light cyan, 70–99: lime, 30–69: orange, below 30: red),
//   - extras: rim, view-dependent crown sheen, a single crown-to-tips sweep shared by every lock in figure bind
//     space, and subtle flicker.
// Live tuning: dev overlay "hair" drawer (/editor), MCP tuning_set { hair: {...} }, __sandbox.hair.
// The switch restores the untouched auburn material from the model. Choices persist in localStorage (ogj-hair-v1).

import * as THREE from 'three/webgpu';
import {
  abs,
  cameraPosition,
  dot,
  float,
  fract,
  mix,
  normalViewGeometry,
  normalWorldGeometry,
  positionGeometry,
  positionViewDirection,
  positionWorld,
  pow,
  screenCoordinate,
  sin,
  smoothstep,
  step,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import { toonLight } from '@game/engine';

// three's TSL typings struggle with deep vector chains.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const STORAGE_KEY = 'ogj-hair-v1';

export const HAIR_DEFAULTS = {
  enabled: true,
  emissiveIntensity: 1.25,
  sheen: 0.75,
  rim: 1.5,
  sweep: 0.5,
  sweepSpeed: 0.28,
  flicker: 0.5,
  lineLo: 0.055,
  lineHi: 0.105,
};

export interface HairHealthStep {
  /** Short name for state/debug output. */
  name: string;
  /** Human-readable health range shown in the drawer. */
  label: string;
  bodyColor: number;
  emissiveColor: number;
  /** Multiplies the user's emissiveIntensity for this step (bright colours blow out to white/orange under ACES). */
  gain: number;
}

/**
 * Hair colour steps by health (hp): 100+ light cyan blue, 70–99 lime/yellow, 30–69 orange,
 * and below 30 pure red. Gains keep the brighter steps from washing out toward white/orange.
 */
export const HAIR_HEALTH_STEPS: HairHealthStep[] = [
  { name: 'full', label: '100+ cyan blue', bodyColor: 0x1ea8ff, emissiveColor: 0x22c8ff, gain: 0.35 },
  { name: '70', label: '70–99 yellow-lime', bodyColor: 0x9cdb00, emissiveColor: 0xb8f200, gain: 0.32 },
  { name: 'low', label: '30–69 orange', bodyColor: 0xf06800, emissiveColor: 0xff4a00, gain: 0.85 },
  { name: '30', label: 'below 30 red', bodyColor: 0xc00000, emissiveColor: 0xe00000, gain: 0.7 },
];

/** Which colour step a health value uses. */
export function hairStepForHealth(hp: number): HairHealthStep {
  if (hp >= 100) return HAIR_HEALTH_STEPS[0];
  if (hp >= 70) return HAIR_HEALTH_STEPS[1];
  if (hp >= 30) return HAIR_HEALTH_STEPS[2];
  return HAIR_HEALTH_STEPS[3];
}

/** Mesh-local height of the hair crown and the lowest tips (shared by every hair primitive/lock). */
const HAIR_CROWN = 1.8875;
const HAIR_TIPS = 1.398;

/** Shared uniforms read by every player hair material. */
export const hairLook = {
  /** true = holographic hair material, false = the model's original auburn material. */
  enabled: HAIR_DEFAULTS.enabled,
  bodyColor: uniform(new THREE.Color(HAIR_HEALTH_STEPS[0].bodyColor)),
  emissiveColor: uniform(new THREE.Color(HAIR_HEALTH_STEPS[0].emissiveColor)),
  emissiveIntensity: uniform(HAIR_DEFAULTS.emissiveIntensity),
  /** Per-step intensity multiplier (set by setHairHealth), folded into the effective glow intensity. */
  gain: uniform(HAIR_HEALTH_STEPS[0].gain),
  /** View-dependent crown sheen strength. */
  sheen: uniform(HAIR_DEFAULTS.sheen),
  /** Fresnel rim glow. */
  rim: uniform(HAIR_DEFAULTS.rim),
  /** Crown-to-tips sweep strength and speed (cycles per second). */
  sweep: uniform(HAIR_DEFAULTS.sweep),
  sweepSpeed: uniform(HAIR_DEFAULTS.sweepSpeed),
  flicker: uniform(HAIR_DEFAULTS.flicker),
  /** Luminance thresholds: below lineLo = ink line, above lineHi = hair body. */
  lineLo: uniform(HAIR_DEFAULTS.lineLo),
  lineHi: uniform(HAIR_DEFAULTS.lineHi),
};

const SHEEN_LO = 0.22;
const SHEEN_HI = 0.36;
const NUMBER_KEYS = [
  'emissiveIntensity', 'sheen', 'rim', 'sweep', 'sweepSpeed', 'flicker', 'lineLo', 'lineHi',
] as const;

/** Seconds for the colours and glow gain to blend from one health step's palette to the next. */
export const HAIR_FADE_SECONDS = 2;

let currentHealth = 100;
let currentStep: HairHealthStep = HAIR_HEALTH_STEPS[0];
// Active colour blend: starts whenever the health step changes and blends from whatever is currently shown.
let fadeElapsed = HAIR_FADE_SECONDS;
const fadeFromBody = new THREE.Color(HAIR_HEALTH_STEPS[0].bodyColor);
const fadeFromGlow = new THREE.Color(HAIR_HEALTH_STEPS[0].emissiveColor);
let fadeFromGain = HAIR_HEALTH_STEPS[0].gain;
const fadeToBody = new THREE.Color();
const fadeToGlow = new THREE.Color();

function configureShadows(base: THREE.MeshStandardNodeMaterial) {
  // Same dither fade (userData.fade) as the other character materials.
  const fade: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.fade as number | undefined) ?? 0);
  const ign: N = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189));
  base.opacityNode = step(fade, ign);
  base.alphaTest = 0.5;
}

function flashNode(): N {
  return (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.flash as number | undefined) ?? 0);
}

/**
 * Holographic hair material from one of the model's hair materials (the textured "Auburn" one,
 * or the plain "Auburn • Inner shadow" one). Returns a node material whose colorNode/emissiveNode
 * read the shared hairLook uniforms live.
 */
export function createHairMaterial(src: THREE.MeshStandardMaterial) {
  const map = src.map ?? null;
  const m = new THREE.MeshStandardNodeMaterial({
    map,
    normalMap: src.normalMap ?? null,
    normalScale: src.normalScale,
    metalnessMap: src.metalnessMap ?? null,
    roughnessMap: src.roughnessMap ?? null,
    metalness: map ? 0.05 : 0,
    roughness: map ? 0.55 : 0.8,
    side: src.side,
  });
  configureShadows(m);
  const flash = flashNode();
  const body: N = hairLook.bodyColor;
  const glow: N = hairLook.emissiveColor;
  const intensity: N = hairLook.emissiveIntensity.mul(hairLook.gain);
  const ndv: N = abs(dot(normalViewGeometry, positionViewDirection));
  const t: N = time;

  if (!map) {
    // Inner shadow geometry: a dark, tinted shade of the chosen body colour with a faint glow.
    m.colorNode = body.mul(0.09);
    m.emissiveNode = glow.mul(intensity).mul(0.04).add(vec3(flash, flash, flash).mul(2.5));
    return m;
  }

  const uvN: N = uv();
  const tex: N = texture(map, uvN).rgb;
  // The copper texture is bright orange with dark ink lines and a pale sheen band.
  const lum: N = dot(tex, vec3(0.2126, 0.7152, 0.0722));
  const bodyMask: N = smoothstep(hairLook.lineLo, hairLook.lineHi, lum); // 0 = ink line, 1 = hair body
  const sheenMask: N = smoothstep(SHEEN_LO, SHEEN_HI, lum);
  // Keep the painted streak variation inside the body.
  const detail: N = smoothstep(float(0.03), float(0.13), lum).mul(0.45).add(0.55);
  // Mesh-local height: every lock (bangs and lengths) agrees on the crown-to-tips sweep.
  const hy: N = positionGeometry.y;

  // One sweep band travels evenly from the crown down to the lowest tips, shared by every strand, then repeats.
  const progress: N = float(HAIR_CROWN).sub(hy).div(HAIR_CROWN - HAIR_TIPS);
  const sweepPos: N = fract(progress.sub(t.mul(hairLook.sweepSpeed)));
  const sweep: N = smoothstep(0.11, 0.0, abs(sweepPos.sub(0.5))).mul(bodyMask).mul(hairLook.sweep);

  const flick: N = float(1).add(sin(t.mul(37)).mul(0.05).add(sin(t.mul(7.3)).mul(0.05)).mul(hairLook.flicker));
  const rimF: N = pow(ndv.oneMinus(), 2.6).mul(bodyMask);

  // Crown sheen follows the camera: a specular patch on the painted sheen band, lit where the view/light
  // half-vector lines up with the surface normal, so only part of the head shines and it slides around as the camera moves.
  const viewW: N = cameraPosition.sub(positionWorld).normalize();
  const halfW: N = viewW.add(toonLight).normalize();
  const sheenAngle: N = pow(dot(normalWorldGeometry, halfW).saturate(), 8);
  const sheenView: N = sheenMask.mul(sheenAngle).mul(hairLook.sheen);

  const ink: N = vec3(0.008, 0.007, 0.014);
  m.colorNode = mix(ink, body.mul(detail), bodyMask);

  const baseGlow: N = glow.mul(bodyMask).mul(detail).mul(flick).mul(intensity);
  const rimGlow: N = mix(glow, body, 0.35).add(vec3(0.1, 0.1, 0.1))
    .mul(rimF).mul(hairLook.rim).mul(intensity.mul(0.35).add(0.65));
  const sweepGlow: N = mix(glow, vec3(1, 1, 1), 0.35).mul(sweep).mul(1.1);
  const sheenGlow: N = mix(glow, vec3(1, 1, 1), 0.4).mul(sheenView).mul(1.4);
  m.emissiveNode = baseGlow.add(rimGlow).add(sweepGlow).add(sheenGlow)
    .add(vec3(flash, flash, flash).mul(2.5));
  return m;
}

/**
 * Set the hair palette for a health value. When the health step changes, body/glow colours and gain blend
 * over HAIR_FADE_SECONDS from the currently displayed values (`dt` advances the blend; pass the tick length).
 */
export function setHairHealth(hp: number, dt = 0) {
  currentHealth = hp;
  const step = hairStepForHealth(hp);
  if (step !== currentStep) {
    fadeFromBody.copy(hairLook.bodyColor.value);
    fadeFromGlow.copy(hairLook.emissiveColor.value);
    fadeFromGain = hairLook.gain.value;
    fadeElapsed = 0;
    currentStep = step;
    refreshDrawer?.();
  }
  if (fadeElapsed < HAIR_FADE_SECONDS) {
    fadeElapsed = Math.min(HAIR_FADE_SECONDS, fadeElapsed + Math.max(0, dt));
    const t = fadeElapsed / HAIR_FADE_SECONDS;
    if (fadeElapsed >= HAIR_FADE_SECONDS) {
      hairLook.bodyColor.value.setHex(currentStep.bodyColor);
      hairLook.emissiveColor.value.setHex(currentStep.emissiveColor);
      hairLook.gain.value = currentStep.gain;
    } else {
      fadeToBody.setHex(currentStep.bodyColor);
      fadeToGlow.setHex(currentStep.emissiveColor);
      hairLook.bodyColor.value.copy(fadeFromBody).lerp(fadeToBody, t);
      hairLook.emissiveColor.value.copy(fadeFromGlow).lerp(fadeToGlow, t);
      hairLook.gain.value = fadeFromGain + (currentStep.gain - fadeFromGain) * t;
    }
  }
  return step;
}

export function hairState() {
  const out: Record<string, unknown> = {
    enabled: hairLook.enabled,
    step: currentStep.name,
    hp: +currentHealth.toFixed(2),
    bodyColor: '#' + hairLook.bodyColor.value.getHexString(),
    emissiveColor: '#' + hairLook.emissiveColor.value.getHexString(),
  };
  for (const k of NUMBER_KEYS) out[k] = +hairLook[k].value.toFixed(4);
  return out as {
    enabled: boolean;
    step: string;
    hp: number;
    bodyColor: string;
    emissiveColor: string;
    emissiveIntensity: number;
    sheen: number;
    rim: number;
    sweep: number;
    sweepSpeed: number;
    flicker: number;
    lineLo: number;
    lineHi: number;
  };
}

/** Apply a partial hair state (live; optional save to localStorage). Unknown keys throw. */
export function setHair(patch: Record<string, unknown>, save = false) {
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'enabled') {
      hairLook.enabled = Boolean(v);
    } else if ((NUMBER_KEYS as readonly string[]).includes(k)) {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`Invalid hair tuning "${k}": ${String(v)}`);
      hairLook[k as (typeof NUMBER_KEYS)[number]].value = n;
    } else {
      throw new Error(`Unknown hair tuning "${k}"`);
    }
  }
  if (save) saveHair();
  refreshDrawer?.();
  return hairState();
}

export function resetHair(save = true) {
  return setHair({ ...HAIR_DEFAULTS }, save);
}

export function saveHair() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(hairState()));
  } catch {
    /* storage unavailable */
  }
}

export function loadHair() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, unknown>;
    if (!saved || typeof saved !== 'object') return;
    // Drop keys from older saves (e.g. holo, pulse, scan, colours) so the rest of the saved look still loads.
    const current = new Set<string>(['enabled', ...NUMBER_KEYS]);
    const patch = Object.fromEntries(Object.entries(saved).filter(([k]) => current.has(k)));
    if (Object.keys(patch).length) setHair(patch);
  } catch {
    /* ignore malformed saves */
  }
}

let refreshDrawer: (() => void) | null = null;

/** Collapsible drawer in the dev overlay (top right, beside the speed fx drawer). */
export function hairDrawer(): HTMLElement {
  const el = document.createElement('div');
  el.id = 'hair-drawer';
  let open = false;
  try {
    open = localStorage.getItem(`${STORAGE_KEY}:open`) === '1';
  } catch {
    /* ignore */
  }
  el.classList.toggle('open', open);
  const title = document.createElement('button');
  title.className = 'title';
  const label = () => (title.textContent = `hair  ${hairLook.enabled ? 'holo' : 'original'}`);
  label();
  title.onclick = () => {
    open = !open;
    el.classList.toggle('open', open);
    try {
      localStorage.setItem(`${STORAGE_KEY}:open`, open ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  const body = document.createElement('div');
  body.className = 'body';
  el.append(title, body);

  const refreshers: (() => void)[] = [];

  const toggleRow = document.createElement('label');
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.onchange = () => {
    setHair({ enabled: toggle.checked }, true);
    label();
  };
  toggleRow.append(toggle, ' holographic hair');
  body.append(toggleRow);
  refreshers.push(() => {
    toggle.checked = hairLook.enabled;
    label();
  });

  const tierRow = document.createElement('div');
  tierRow.className = 'tier';
  body.append(tierRow);
  refreshers.push(() => {
    tierRow.textContent = `colour: ${currentStep.label}`;
  });

  const slider = (name: string, key: (typeof NUMBER_KEYS)[number], min: number, max: number, stepSize: number) => {
    const row = document.createElement('label');
    row.className = 'slider';
    const r = document.createElement('input');
    r.type = 'range';
    r.min = String(min);
    r.max = String(max);
    r.step = String(stepSize);
    const out = document.createElement('span');
    r.oninput = () => {
      setHair({ [key]: Number(r.value) }, true);
      out.textContent = Number(r.value).toFixed(2);
    };
    row.append(name, r, out);
    body.append(row);
    refreshers.push(() => {
      r.value = String(hairLook[key].value);
      out.textContent = hairLook[key].value.toFixed(2);
    });
  };
  slider('intensity', 'emissiveIntensity', 0, 4, 0.05);
  slider('sheen', 'sheen', 0, 3, 0.05);
  slider('rim', 'rim', 0, 3, 0.05);
  slider('sweep', 'sweep', 0, 2, 0.05);

  const actions = document.createElement('div');
  actions.className = 'buttons';
  const reset = document.createElement('button');
  reset.textContent = 'reset';
  reset.onclick = () => resetHair(true);
  const copy = document.createElement('button');
  copy.textContent = 'copy json';
  copy.onclick = () => {
    const text = JSON.stringify(hairState());
    void navigator.clipboard?.writeText(text);
    copy.textContent = 'copied';
    setTimeout(() => (copy.textContent = 'copy json'), 900);
  };
  actions.append(reset, copy);
  body.append(actions);

  refreshDrawer = () => {
    for (const r of refreshers) r();
  };
  refreshDrawer();
  document.body.append(el);
  return el;
}

/** Controller for MCP / __sandbox.hair. */
export const hair = {
  look: hairLook,
  state: hairState,
  set: (patch: Record<string, unknown>) => setHair(patch, false),
  reset: () => resetHair(false),
  health: (hp: number) => setHairHealth(hp),
  steps: HAIR_HEALTH_STEPS,
  drawer: hairDrawer,
};
