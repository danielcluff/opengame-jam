// Service bay interiors (armory / health station) and terminal consoles, styled after the hub concept art:
// chunky dark-steel frames, paneled back walls, glowing accent strips, an overhead light, a glowing medical
// cross flanked by green vials (health), wall racks for the stock guns and a 3x3 ammo cabinet (armory), and
// sloped lectern consoles with a glowing screen label (ARMORY / RESTOCK / HEAL) and cyan edge strips.
//
// Built from shared toon materials (one shader for every toon), sharedGlowSurface strips and one small canvas
// texture atlas for the three screen labels. `warmup.ts` builds a sample terminal + bay + mount so the new
// material/vertex layouts compile behind the loading screen.

import * as THREE from 'three/webgpu';
import { attribute, float, sin, smoothstep, uv } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cycleTime } from '../render/clock';
import { objectTint, setGlow, setTint, sharedGlowSurface, toonMaterial } from '../render/materials';
import { colorNumber, type Entity } from './schema';

// TSL swizzles exceed TypeScript's union size limit; keep the scanline node graph loosely typed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export type TerminalDef = Extract<Entity, { type: 'terminal' }>;
export type SwitchDef = Extract<Entity, { type: 'switch' }>;
export type ServiceBayDef = Extract<Entity, { type: 'serviceBay' }>;
export type WeaponDisplayDef = Extract<Entity, { type: 'weaponDisplay' }>;

// Colors are baked per vertex, so all of a visual's shaded parts are one draw and all its glowing strips another
// (they used to be one per color: ~40 for the armory bay, in every view that sees it).
const PART_COLOR = 'partColor';
let toonParts: THREE.Material | null = null;
function toonPartsMaterial() {
  if (!toonParts) {
    toonParts = toonMaterial({ color: 0xffffff, colorAttribute: PART_COLOR, rim: 0xa9c8e4, rimStrength: 0.55 });
    toonParts.userData.shared = true;
  }
  return toonParts;
}

let glowParts: THREE.MeshBasicNodeMaterial | null = null;
/** sharedGlowSurface with the color x brightness per vertex. */
function glowPartsMaterial() {
  if (!glowParts) {
    glowParts = new THREE.MeshBasicNodeMaterial();
    glowParts.colorNode = attribute(PART_COLOR, 'vec3') as N;
    glowParts.userData.shared = true;
  }
  return glowParts;
}

interface BoxOpts {
  rx?: number;
  ry?: number;
  rz?: number;
  parent?: THREE.Matrix4;
  /** > 0: glowing strip at this brightness. */
  glow?: number;
}

/** Collects geometry and merges it into two meshes per visual, shaded and glowing (keeps draw calls low). */
class BayBuilder {
  private shaded: THREE.BufferGeometry[] = [];
  private glowing: THREE.BufferGeometry[] = [];

  constructor(private base?: THREE.Matrix4) {}

  private add(geo: THREE.BufferGeometry, color: number, matrix: THREE.Matrix4, glow = 0) {
    geo.applyMatrix4(matrix);
    // A mirrored base (armory flipped left/right to match the concept layout) flips triangle winding: restore it.
    if (matrix.determinant() < 0 && geo.index) {
      const idx = geo.index.array as Uint16Array | Uint32Array;
      for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i + 1];
        idx[i + 1] = idx[i + 2];
        idx[i + 2] = a;
      }
      geo.index.needsUpdate = true;
    }
    const c = new THREE.Color(color);
    if (glow > 0) c.multiplyScalar(glow);
    const colors = new Float32Array(geo.getAttribute('position').count * 3);
    for (let i = 0; i < colors.length; i += 3) c.toArray(colors, i);
    geo.setAttribute(PART_COLOR, new THREE.BufferAttribute(colors, 3));
    (glow > 0 ? this.glowing : this.shaded).push(geo);
  }

  private matrix(x: number, y: number, z: number, o: BoxOpts): THREE.Matrix4 {
    const local = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0, 'XYZ')),
      new THREE.Vector3(1, 1, 1),
    );
    const m = o.parent ? o.parent.clone().multiply(local) : local;
    return this.base ? this.base.clone().multiply(m) : m;
  }

  box(w: number, h: number, l: number, color: number, x: number, y: number, z: number, o: BoxOpts = {}) {
    this.add(new THREE.BoxGeometry(w, h, l), color, this.matrix(x, y, z, o), o.glow ?? 0);
  }

  cyl(rTop: number, rBot: number, h: number, color: number, x: number, y: number, z: number, o: BoxOpts = {}, seg = 14) {
    this.add(new THREE.CylinderGeometry(rTop, rBot, h, seg), color, this.matrix(x, y, z, o), o.glow ?? 0);
  }

  build(parent: THREE.Object3D) {
    for (const [geos, material] of [[this.shaded, toonPartsMaterial], [this.glowing, glowPartsMaterial]] as const) {
      const geo = geos.length ? mergeGeometries(geos, false) : null;
      for (const g of geos) g.dispose();
      geos.length = 0;
      if (geo) parent.add(new THREE.Mesh(geo, material()));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Screen label atlas (one 1024² canvas, three rows: ARMORY / RESTOCK / HEAL). Drawn white-hot with a
// colored glow, composited additively over dark glass.

const ATLAS = 1024;
const TILE_H = 340;
type ScreenKind = TerminalDef['service'];

let atlas: { mat: THREE.MeshBasicMaterial; rows: Record<ScreenKind, number> } | null = null;

function drawSyringe(ctx: CanvasRenderingContext2D, cx: number, cy: number, core: string, _accent: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.6);
  ctx.strokeStyle = core;
  ctx.fillStyle = core;
  ctx.lineWidth = 13;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // barrel + window ticks
  ctx.strokeRect(-82, -34, 138, 68);
  for (let i = 0; i < 4; i++) {
    const x = -54 + i * 28;
    ctx.beginPath();
    ctx.moveTo(x, -18);
    ctx.lineTo(x, 10);
    ctx.stroke();
  }
  // plunger
  ctx.beginPath();
  ctx.moveTo(-82, 0);
  ctx.lineTo(-128, 0);
  ctx.moveTo(-128, -30);
  ctx.lineTo(-128, 30);
  ctx.stroke();
  // neck + needle
  ctx.beginPath();
  ctx.moveTo(56, -18);
  ctx.lineTo(80, -18);
  ctx.lineTo(80, 18);
  ctx.lineTo(56, 18);
  ctx.moveTo(80, 0);
  ctx.lineTo(134, 0);
  ctx.stroke();
  ctx.restore();
}

function drawTag(ctx: CanvasRenderingContext2D, cx: number, cy: number, core: string, _accent: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.25);
  ctx.strokeStyle = core;
  ctx.fillStyle = core;
  ctx.lineWidth = 14;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-102, -62);
  ctx.lineTo(8, -62);
  ctx.lineTo(108, 0);
  ctx.lineTo(8, 62);
  ctx.lineTo(-102, 62);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(-62, 0, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-20, -26);
  ctx.lineTo(36, -26);
  ctx.stroke();
  ctx.restore();
}

function drawBullets(ctx: CanvasRenderingContext2D, cx: number, cy: number, core: string, _accent: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = core;
  ctx.strokeStyle = core;
  ctx.lineWidth = 10;
  for (const ox of [-62, 0, 62]) {
    ctx.beginPath();
    ctx.roundRect(ox - 23, -34, 46, 116, 12);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ox, -34, 23, Math.PI, 0);
    ctx.fill();
    // groove between bullet and casing
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    ctx.shadowBlur = 0;
    ctx.fillRect(ox - 25, 36, 50, 8);
    ctx.restore();
  }
  ctx.restore();
}

function drawScreenTile(ctx: CanvasRenderingContext2D, top: number, kind: ScreenKind) {
  const cy = top + TILE_H / 2;
  // Slightly above the bloom threshold: the labels stay crisp (solid antialiased shapes, normal alpha blending, no
  // canvas shadowBlur) with just a small post-process halo instead of the old washed-out glow.
  const core = kind === 'medbay' ? '#62c794' : '#e09a48';
  const label = kind === 'medbay' ? 'HEAL' : kind === 'armory' ? 'ARMORY' : 'RESTOCK';
  const iconHalf = kind === 'medbay' ? 132 : kind === 'armory' ? 126 : 90;
  const gap = 56;
  let size = kind === 'medbay' ? 132 : kind === 'armory' ? 124 : 118;
  const font = (px: number) => `900 ${px}px "Arial Black", "Helvetica Neue", ui-sans-serif, sans-serif`;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, top, ATLAS, TILE_H);
  ctx.clip();
  ctx.font = font(size);
  let tw = ctx.measureText(label).width;
  // Fit inside the tile with at least 48 px of gutter on each side, then center the whole icon+text group:
  // equal space on both ends of the screen.
  const maxW = ATLAS - 96;
  const fixed = 2 * iconHalf + gap;
  if (fixed + tw > maxW) {
    size = Math.floor((size * (maxW - fixed)) / tw);
    ctx.font = font(size);
    tw = ctx.measureText(label).width;
  }
  const total = fixed + tw;
  const left = (ATLAS - total) / 2;
  const iconX = left + iconHalf;
  const textX = left + 2 * iconHalf + gap;
  if (kind === 'medbay') drawSyringe(ctx, iconX, cy, core, core);
  else if (kind === 'armory') drawTag(ctx, iconX, cy, core, core);
  else drawBullets(ctx, iconX, cy, core, core);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = core;
  ctx.fillText(label, textX, cy + 6);
  ctx.restore();
}

function screenAssets() {
  if (atlas) return atlas;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = ATLAS;
  const ctx = canvas.getContext('2d')!;
  const rows: Record<ScreenKind, number> = { armory: 0, ammo: TILE_H + 1, medbay: (TILE_H + 1) * 2 };
  (Object.keys(rows) as ScreenKind[]).forEach((kind) => drawScreenTile(ctx, rows[kind], kind));
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  atlas = { mat, rows };
  return atlas;
}

const sweepClock = cycleTime(0.22);

let scanMaterial: THREE.MeshBasicNodeMaterial | null = null;

/** Subtle scan band running down the terminal glass (top to bottom) over faint static scanlines. Tinted per terminal. */
function screenScanMaterial() {
  if (scanMaterial) return scanMaterial;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = false;
  m.blending = THREE.AdditiveBlending;
  m.toneMapped = false;
  const f: N = uv();
  // uv.y = 0 at the bottom, 1 at the top; the band sweeps from 1 down to 0 once every ~4.5 s.
  const bandCenter: N = float(1).sub(sweepClock);
  const band: N = smoothstep(0.085, 0.0, f.y.sub(bandCenter).abs());
  // faint static horizontal scanlines + a little trailing glow under the band
  const lines: N = sin(f.y.mul(330)).mul(0.5).add(0.5).mul(0.022);
  const trail: N = smoothstep(0.28, 0.0, f.y.sub(bandCenter)).mul(float(0.028).add(lines));
  const v: N = band.mul(0.2).add(trail).add(lines);
  m.colorNode = objectTint().mul(v);
  m.userData.shared = true;
  scanMaterial = m;
  return m;
}

function screenPlane(w: number, h: number, kind: ScreenKind) {
  const { mat, rows } = screenAssets();
  const geo = new THREE.PlaneGeometry(w, h);
  geo.rotateY(Math.PI); // face local -Z (toward the player)
  const top = rows[kind];
  const vTop = 1 - top / ATLAS;
  const vBottom = 1 - (top + TILE_H) / ATLAS;
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setY(i, vBottom + uv.getY(i) * (vTop - vBottom));
  uv.needsUpdate = true;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  return mesh;
}

// ---------------------------------------------------------------------------------------------

const STEEL_DARK = 0x1e2d3d;
const STEEL = 0x34495e;
const STEEL_LIGHT = 0x7d94a8;
const PANEL_DARK = 0x101b27;
const PANEL_MID = 0x1a2a3a;
const CYAN = 0x34d7ff;
const ARMORY_ORANGE = 0xff9a2a;
const HEALTH_GREEN = 0x30ff90;

/** Service console: sloped lectern with a glowing screen label, glowing border, cyan edge strips. */
export function buildTerminalVisual(def: TerminalDef): THREE.Group {
  const group = new THREE.Group();
  const accent = colorNumber(def.color);
  const b = new BayBuilder();
  // base plinth + feet
  b.box(2.3, 0.2, 1.04, STEEL_DARK, 0, 0.1, 0.02);
  b.box(1.86, 0.12, 0.86, STEEL, 0, 0.26, 0.0);
  for (const sx of [-0.92, 0.92]) b.box(0.44, 0.3, 1.0, STEEL_DARK, sx, 0.15, 0.02);
  // pedestal body
  b.box(1.58, 0.58, 0.66, STEEL_DARK, 0, 0.55, 0.04);
  b.box(1.74, 0.12, 0.78, STEEL, 0, 0.84, 0.02);
  // side cyan light strips and under-screen accent bar
  for (const sx of [-0.84, 0.84]) b.box(0.055, 0.44, 0.05, CYAN, sx, 0.55, -0.34, { glow: 1.3 });
  b.box(1.02, 0.06, 0.045, accent, 0, 0.9, -0.37, { glow: 1.4 });
  // shoulders holding the head
  for (const sx of [-0.88, 0.88]) {
    b.box(0.26, 0.46, 0.46, STEEL, sx, 0.98, 0.08);
    b.box(0.1, 0.3, 0.08, STEEL_LIGHT, sx * 0.99, 0.98, -0.14, { rz: sx * 0.25 });
  }
  // sloped head (lectern): local XY screen plane tilted back around X
  const head = new THREE.Matrix4().makeTranslation(0, 1.26, -0.02).multiply(new THREE.Matrix4().makeRotationX(0.52));
  b.box(2.04, 0.92, 0.3, STEEL_DARK, 0, 0, 0.06, { parent: head });
  b.box(1.94, 0.82, 0.08, STEEL, 0, 0, -0.12, { parent: head });
  // chunky corner blocks and lower lip on the head
  for (const sx of [-0.88, 0.88]) b.box(0.26, 0.26, 0.22, STEEL, sx, -0.34, -0.12, { parent: head });
  b.box(1.5, 0.13, 0.2, STEEL, 0, -0.47, -0.08, { parent: head });
  b.box(0.56, 0.09, 0.05, accent, 0, -0.47, -0.2, { parent: head, glow: 1.5 });
  for (const sx of [-0.78, 0.78]) b.box(0.11, 0.13, 0.04, accent, sx, -0.16, -0.16, { parent: head, glow: 1.5 });
  // dark glass behind the glyph
  b.box(1.54, 0.5, 0.028, 0x03080b, 0, 0.03, -0.19, { parent: head });

  // glowing border plate named 'screen' (tinted by StationSystem on activation)
  const screenGeo = new THREE.BoxGeometry(1.64, 0.6, 0.035);
  screenGeo.applyMatrix4(head.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.03, -0.165)));
  const screen = setGlow(new THREE.Mesh(screenGeo, sharedGlowSurface()), accent, 1.45) as THREE.Mesh;
  screen.name = 'screen';
  group.add(screen);

  // glyph/text plane fills the whole glass right up to the glowing border (no dark inner gap)
  const glyph = screenPlane(1.54, 0.5, def.service);
  glyph.name = 'screen-glyph';
  glyph.applyMatrix4(head.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.03, -0.209)));
  group.add(glyph);

  // subtle scan band sweeping down the glass, tinted with the terminal accent (fills the same screen area)
  const scan = new THREE.Mesh(new THREE.PlaneGeometry(1.54, 0.5).rotateY(Math.PI), screenScanMaterial());
  scan.name = 'screen-scan';
  setTint(scan, accent);
  scan.renderOrder = 2;
  scan.applyMatrix4(head.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.03, -0.2125)));
  group.add(scan);

  b.build(group);
  return group;
}

/** Firing pedestal switch (`style: 'pedestal'`): a floor-standing octagonal control pedestal. Local origin is the
 *  floor and local -Z is the control face (the player stands there and looks past it toward local +Z). */
export function buildPedestalSwitchVisual(def: SwitchDef): THREE.Group {
  const group = new THREE.Group();
  const accent = colorNumber(def.color);
  const b = new BayBuilder();
  const oct = Math.PI / 8;
  const DARK_GAP = 0x05090d;

  // --- floor base: stepped octagonal plinth with a glowing band round the seam -----------------------------
  b.cyl(1.18, 1.18, 0.14, STEEL_DARK, 0, 0.07, 0, { ry: oct }, 8);
  b.cyl(1.205, 1.205, 0.032, accent, 0, 0.072, 0, { ry: oct, glow: 1.5 }, 8);
  b.cyl(1.02, 1.1, 0.12, STEEL, 0, 0.2, 0, { ry: oct }, 8);
  b.cyl(0.84, 0.98, 0.08, PANEL_MID, 0, 0.3, 0, { ry: oct }, 8);
  // four chunky clamp blocks seated on the second tier
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + i * Math.PI / 2;
    b.box(0.32, 0.14, 0.28, STEEL_DARK, Math.sin(a) * 0.86, 0.27, Math.cos(a) * 0.86, { ry: a });
    b.box(0.2, 0.055, 0.08, STEEL_LIGHT, Math.sin(a) * 1.02, 0.2, Math.cos(a) * 1.02, { ry: a });
  }

  // --- tapered column with armor panels and glowing inlays ------------------------------------------------
  b.cyl(0.72, 0.78, 0.07, STEEL, 0, 0.37, 0, { ry: oct }, 8);
  b.cyl(0.52, 0.66, 0.62, STEEL_DARK, 0, 0.64, 0, { ry: oct }, 8);
  b.cyl(0.6, 0.66, 0.06, STEEL_LIGHT, 0, 0.93, 0, { ry: oct }, 8);

  // front + back armor plates: steel frame, dark inset, vertical amber light slit
  for (const sz of [-1, 1]) {
    const z = sz * 0.58;
    b.box(0.54, 0.46, 0.07, STEEL, 0, 0.64, z);
    b.box(0.38, 0.32, 0.04, PANEL_DARK, 0, 0.64, z + sz * 0.04);
    b.box(0.075, 0.3, 0.03, accent, 0, 0.64, z + sz * 0.065, { glow: 1.6 });
    if (sz > 0) {
      // rear vent slots above the light slit
      for (let k = 0; k < 3; k++) b.box(0.22, 0.025, 0.022, DARK_GAP, 0, 0.79 + k * 0.035, z + sz * 0.075);
    }
  }
  // side armor plates with narrow cyan/amber status strips
  for (const sx of [-1, 1]) {
    b.box(0.07, 0.44, 0.36, STEEL, sx * 0.58, 0.64, 0);
    b.box(0.035, 0.3, 0.08, sx < 0 ? CYAN : accent, sx * 0.625, 0.64, 0, { glow: 1.3 });
  }

  // --- shoulders, angled support struts and rear capacitor stacks -----------------------------------------
  b.box(0.8, 0.14, 0.56, STEEL_DARK, 0, 0.99, 0.04);
  for (const sx of [-1, 1]) {
    b.box(0.2, 0.38, 0.42, STEEL, sx * 0.64, 1.02, 0.04);
    b.box(0.075, 0.5, 0.09, STEEL_LIGHT, sx * 0.74, 0.73, 0.16, { rx: 0.38, rz: sx * -0.08 });
    b.box(0.16, 0.46, 0.2, STEEL_DARK, sx * 0.48, 0.88, 0.31);
    b.box(0.14, 0.05, 0.17, accent, sx * 0.48, 1.09, 0.31, { glow: 1.3 });
    b.box(0.1, 0.04, 0.28, STEEL_LIGHT, sx * 0.73, 0.5, 0.31, { rx: 0.38 });
  }

  // --- tilted console head: screen with a targeting reticle, and a big round fire button ------------------
  const head = new THREE.Matrix4().makeTranslation(0, 1.22, -0.1).multiply(new THREE.Matrix4().makeRotationX(0.6));
  b.box(1.42, 0.78, 0.28, STEEL_DARK, 0, 0, 0.04, { parent: head });
  for (const sx of [-1, 1]) {
    b.box(0.15, 0.74, 0.24, STEEL, sx * 0.65, 0, -0.05, { parent: head });
    b.box(0.06, 0.24, 0.13, STEEL_LIGHT, sx * 0.735, -0.12, -0.08, { parent: head });
    b.box(0.07, 0.14, 0.05, STEEL_LIGHT, sx * 0.74, 0.12, -0.16, { parent: head });
  }
  b.box(1.24, 0.7, 0.06, STEEL, 0, 0, -0.12, { parent: head });
  b.box(1.3, 0.1, 0.16, STEEL, 0, 0.36, -0.16, { parent: head });
  // dark glass display + glowing border
  b.box(1.04, 0.28, 0.028, 0x03080b, 0, 0.16, -0.16, { parent: head });
  b.box(1.1, 0.032, 0.026, accent, 0, 0.32, -0.178, { parent: head, glow: 1.6 });
  b.box(1.1, 0.032, 0.026, accent, 0, 0.0, -0.178, { parent: head, glow: 1.6 });
  for (const sx of [-1, 1]) b.box(0.032, 0.34, 0.026, accent, sx * 0.534, 0.16, -0.178, { parent: head, glow: 1.6 });
  // targeting reticle on the glass (crosshair + centre dot + corner brackets)
  const rz = -0.181;
  b.box(0.22, 0.018, 0.015, accent, -0.19, 0.16, rz, { parent: head, glow: 1.25 });
  b.box(0.22, 0.018, 0.015, accent, 0.19, 0.16, rz, { parent: head, glow: 1.25 });
  b.box(0.018, 0.085, 0.015, accent, 0, 0.245, rz, { parent: head, glow: 1.25 });
  b.box(0.018, 0.085, 0.015, accent, 0, 0.075, rz, { parent: head, glow: 1.25 });
  b.box(0.045, 0.045, 0.015, accent, 0, 0.16, rz, { parent: head, glow: 1.35 });
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    b.box(0.12, 0.016, 0.015, accent, sx * 0.42, 0.16 + sy * 0.105, rz, { parent: head, glow: 1.0 });
    b.box(0.016, 0.09, 0.015, accent, sx * 0.47, 0.16 + sy * 0.062, rz, { parent: head, glow: 1.0 });
  }
  // lower control panel: status bars flanking the button socket
  b.box(1.04, 0.24, 0.03, PANEL_DARK, 0, -0.18, -0.16, { parent: head });
  for (const sx of [-1, 1]) {
    b.box(0.2, 0.034, 0.025, sx < 0 ? CYAN : accent, sx * 0.34, -0.12, -0.183, { parent: head, glow: 1.25 });
    b.box(0.16, 0.022, 0.02, STEEL_LIGHT, sx * 0.37, -0.22, -0.18, { parent: head });
  }
  // button socket + glowing collar (the button itself is a separate mesh named 'button' so the game tints it)
  b.cyl(0.15, 0.16, 0.07, STEEL_DARK, 0, -0.17, -0.17, { parent: head, rx: Math.PI / 2 }, 24);
  b.cyl(0.128, 0.138, 0.03, STEEL, 0, -0.17, -0.195, { parent: head, rx: Math.PI / 2 }, 24);
  b.cyl(0.108, 0.108, 0.022, accent, 0, -0.17, -0.2, { parent: head, rx: Math.PI / 2, glow: 1.6 }, 24);
  // small emitter hood on top of the head
  b.box(0.26, 0.08, 0.2, STEEL_LIGHT, 0, 0.42, 0.06, { parent: head });

  const buttonGeo = new THREE.CylinderGeometry(0.078, 0.078, 0.045, 24).rotateX(Math.PI / 2);
  buttonGeo.applyMatrix4(head.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.17, -0.215)));
  const button = setGlow(new THREE.Mesh(buttonGeo, sharedGlowSurface()), colorNumber(def.closedColor ?? 0xff0a06), 3) as THREE.Mesh;
  button.name = 'button';
  group.add(button);

  b.build(group);
  return group;
}

/** Full bay dressing at the back wall: frame, panels, lights, and service-specific fixtures. */
export function buildServiceBayVisual(def: ServiceBayDef): THREE.Group {
  const group = new THREE.Group();
  const [W, H, D] = def.size;
  const hw = W / 2;
  const health = def.service === 'medbay';
  const accent = health ? HEALTH_GREEN : ARMORY_ORANGE;
  // Armory is authored weapons-left / ammo-right as seen from the room (the concept layout); from the room,
  // looking toward +Z, screen-left is +X, so its local geometry is mirrored in X.
  const b = new BayBuilder(health ? undefined : new THREE.Matrix4().makeScale(-1, 1, 1));

  // --- full recess shell: back wall, side walls, ceiling and floor span the whole opening -----
  // (position = wall plane / floor center of the recess, so nothing is left open between the bay and the walls)
  b.box(W, H, 0.07, PANEL_DARK, 0, H / 2, -0.045);
  b.box(W - 2.4, H - 1.2, 0.05, PANEL_MID, 0, H / 2 - 0.05, -0.09);
  for (const sx of [-1, 1]) b.box(0.06, H, D, PANEL_MID, sx * (hw - 0.03), H / 2, -D / 2);
  b.box(W, 0.08, D, PANEL_DARK, 0, H - 0.04, -D / 2);
  // horizontal seam ribs
  b.box(W - 1.8, 0.05, 0.06, 0x243749, 0, 0.42, -0.12);
  b.box(W - 1.8, 0.05, 0.06, 0x243749, 0, H - 0.95, -0.12);

  // --- chunky inner frame (octagonal arch feel) ---------------------------------------------
  for (const sx of [-1, 1]) {
    // vertical pillars meet the side-wall cladding and the floor
    b.box(0.6, H - 0.3, 0.42, STEEL_DARK, sx * (hw - 0.36), (H - 0.3) / 2, -0.3);
    b.box(0.13, H - 2.6, 0.16, STEEL_LIGHT, sx * (hw - 0.76), (H - 0.9) / 2 + 0.15, -0.52);
    // chamfer brace between pillar and top beam
    b.box(1.25, 0.44, 0.42, STEEL_DARK, sx * (hw - 0.86), H - 1.12, -0.3, { rz: sx * -0.72 });
    // base plinth blocks run to the side walls
    b.box(1.1, 0.34, 0.62, STEEL, sx * (hw - 0.55), 0.17, -0.45);
  }
  b.box(W - 2.5, 0.54, 0.42, STEEL_DARK, 0, H - 0.55, -0.3);
  b.box(W - 3.5, 0.12, 0.16, STEEL_LIGHT, 0, H - 0.78, -0.52);

  // --- floor plate spans the full width and depth of the recess + threshold strips ------------
  b.box(W, 0.022, D, 0x203140, 0, 0.011, -D / 2);
  b.box(4.6, 0.045, 0.14, accent, 0, 0.035, -D + 0.48, { glow: 1.35 });
  for (const sx of [-1, 1]) b.box(0.12, 0.045, D - 1.4, CYAN, sx * (hw - 1.18), 0.035, -D / 2 - 0.05, { glow: 1.1 });

  // --- overhead light housing ---------------------------------------------------------------
  if (health) {
    b.box(7.2, 0.16, 0.52, STEEL, 0, H - 0.5, -0.78);
    b.box(6.0, 0.1, 0.16, accent, 0, H - 0.62, -0.98, { glow: 1.55 });
  } else {
    for (const sx of [-2.75, 2.75]) {
      b.box(sx < 0 ? 4.5 : 3.6, 0.16, 0.52, STEEL, sx, H - 0.5, -0.78);
      b.box(sx < 0 ? 3.4 : 2.5, 0.1, 0.16, accent, sx, H - 0.62, -0.98, { glow: 1.55 });
    }
  }

  if (health) {
    // central dark backing plate + big glowing cross
    b.box(3.7, 3.65, 0.08, 0x0b1721, 0, 3.55, -0.14);
    b.box(0.68, 1.95, 0.11, accent, 0, 3.72, -0.23, { glow: 1.25 });
    b.box(1.95, 0.68, 0.11, accent, 0, 3.72, -0.23, { glow: 1.25 });
    // small bevel corner tabs around the cross panel
    for (const sx of [-1, 1])
      for (const sy of [1.55, 5.5]) b.box(0.5, 0.16, 0.08, 0x243749, sx * 2.05, sy, -0.18, { rz: sx * sy > 0 ? 0.6 : -0.6 });

    // green vials in pale brackets either side of the cross
    for (const sx of [-1, 1]) {
      const bx = sx * 3.82;
      // pale bracket body with chamfered top/bottom arms
      b.box(0.72, 3.15, 0.2, 0x8ea1af, bx, 3.25, -0.16);
      b.box(0.6, 0.42, 0.24, 0x8ea1af, bx - sx * 0.36, 4.66, -0.2, { rz: sx * 0.5 });
      b.box(0.6, 0.42, 0.24, 0x8ea1af, bx - sx * 0.36, 1.84, -0.2, { rz: -sx * 0.5 });
      b.box(0.42, 2.4, 0.08, 0x1b2e3a, bx, 3.25, -0.28);
      // vial itself (glowing column with metal caps) between bracket and cross
      const vx = sx * 3.02;
      b.cyl(0.15, 0.15, 2.15, accent, vx, 3.25, -0.36, { glow: 1.25 }, 16);
      b.cyl(0.2, 0.2, 0.2, 0x9fb1bf, vx, 4.42, -0.36, {}, 16);
      b.cyl(0.2, 0.2, 0.2, 0x9fb1bf, vx, 2.08, -0.36, {}, 16);
      b.cyl(0.17, 0.17, 0.1, 0x304556, vx, 4.56, -0.36, {}, 12);
      // glowing strip on the inner pillar
      b.box(0.1, 1.4, 0.06, accent, sx * (hw - 1.15), 3.4, -0.32, { rz: sx * 0.22, glow: 1.3 });
      // thin vertical accent on bracket outer edge
      b.box(0.06, 1.15, 0.05, accent, sx * 4.48, 2.4, -0.24, { glow: 1.2 });
    }
  } else {
    // --- armory: weapons rack on one side, ammo cabinet on the other (local X mirrored above) --------
    // weapon rack back panel (warm bronze)
    b.box(5.1, 4.75, 0.09, 0x56351e, -2.73, 3.35, -0.11);
    b.box(4.78, 4.45, 0.05, 0x6d4527, -2.73, 3.35, -0.165);
    // tall orange strips at the rack edges
    for (const sx of [-5.16, -0.3]) {
      b.box(0.1, 1.55, 0.07, accent, sx, 3.55, -0.21, { glow: 1.45 });
    }
    // three display niches (weapon mount entities sit inside these)
    for (const y of [4.14, 3.0, 1.86]) {
      b.box(4.32, 1.02, 0.07, 0x3a2212, -2.73, y, -0.2);
      b.box(2.7, 0.045, 0.05, accent, -2.73, y - 0.51, -0.245, { glow: 1.25 });
      b.box(0.34, 0.08, 0.08, 0x1b1f25, -4.62, y - 0.3, -0.27);
      b.box(0.34, 0.08, 0.08, 0x1b1f25, -0.84, y - 0.3, -0.27);
    }
    // thin accent divider between rack and cabinet
    b.box(0.08, 3.8, 0.07, STEEL_LIGHT, 0.04, 3.3, -0.18);

    // ammo cabinet (dark blue steel)
    b.box(4.6, 4.75, 0.09, 0x22384c, 2.78, 3.35, -0.11);
    b.box(4.28, 4.45, 0.06, 0x2d4a63, 2.78, 3.35, -0.16);
    const rows = [4.28, 3.2, 2.12];
    const cols = [1.46, 2.78, 4.1];
    for (const y of rows) {
      // shelf + back glow
      b.box(4.05, 0.09, 0.56, STEEL, 2.78, y - 0.43, -0.34);
      b.box(3.55, 0.055, 0.05, accent, 2.78, y + 0.3, -0.225, { glow: 1.25 });
      const shelfTop = y - 0.385;
      for (const x of cols) {
        // --- munitions container: chunky gunmetal can with a framed front recess, clip of brass rounds -----
        const z = -0.35;
        // skid, body, lid, latch band, carry handle
        b.box(0.66, 0.06, 0.36, 0x17242d, x, shelfTop + 0.03, z);
        b.box(0.62, 0.44, 0.34, 0x31434f, x, shelfTop + 0.28, z);
        b.box(0.68, 0.08, 0.4, 0x4c6375, x, shelfTop + 0.54, z);
        b.box(0.7, 0.03, 0.42, 0x1d2a33, x, shelfTop + 0.495, z);
        for (const hx of [-0.14, 0.14]) b.box(0.06, 0.07, 0.14, 0x22323e, x + hx, shelfTop + 0.605, z);
        b.box(0.34, 0.045, 0.08, 0x3b4f5e, x, shelfTop + 0.65, z);
        // rugged frame around the recessed front face
        b.box(0.54, 0.36, 0.03, 0x121d25, x, shelfTop + 0.28, -0.53);
        b.box(0.64, 0.05, 0.055, 0x3b5060, x, shelfTop + 0.48, -0.54);
        b.box(0.64, 0.05, 0.055, 0x3b5060, x, shelfTop + 0.08, -0.54);
        for (const sx of [-0.3, 0.3]) b.box(0.05, 0.45, 0.055, 0x3b5060, x + sx, shelfTop + 0.28, -0.54);
        // front latches
        for (const sx of [-0.315, 0.315]) b.box(0.05, 0.12, 0.05, 0x6e8698, x + sx, shelfTop + 0.45, -0.535);
        // left: stencilled plate, ribs and a small status strip
        b.box(0.23, 0.2, 0.025, 0x566c7d, x - 0.155, shelfTop + 0.31, -0.55);
        for (const ry of [0.245, 0.31, 0.375]) b.box(0.19, 0.024, 0.015, 0x22313c, x - 0.155, shelfTop + ry, -0.565);
        b.box(0.19, 0.03, 0.015, accent, x - 0.155, shelfTop + 0.17, -0.55, { glow: 1.15 });
        // right: dark clip well with three upright brass cartridges (casing, rim, tapered bullet tip)
        b.box(0.27, 0.34, 0.025, 0x0a1218, x + 0.14, shelfTop + 0.28, -0.55);
        for (const cx of [0.052, 0.14, 0.228]) {
          b.cyl(0.028, 0.028, 0.16, 0xb57933, x + cx, shelfTop + 0.22, -0.57, {}, 12);
          b.cyl(0.033, 0.033, 0.028, 0x8a5a24, x + cx, shelfTop + 0.15, -0.57, {}, 12);
          b.cyl(0.004, 0.028, 0.085, accent, x + cx, shelfTop + 0.345, -0.57, { glow: 1.2 }, 12);
        }
        // bottom retaining lip across the cartridges
        b.box(0.3, 0.035, 0.045, 0x4c6375, x + 0.14, shelfTop + 0.115, -0.565);
      }
    }
    // lower service recess under the cabinet shelves
    b.box(3.6, 0.5, 0.24, 0x2b1a0d, 2.78, 1.4, -0.22);
    b.box(2.6, 0.18, 0.06, accent, 2.78, 1.4, -0.36, { glow: 1.4 });
    // cooling vent slats beside it
    for (let i = 0; i < 4; i++) b.box(0.42, 0.06, 0.08, 0x3a5369, 0.55, 1.25 + i * 0.16, -0.2);
  }

  b.build(group);
  return group;
}

/** Wall mount for a real gun model (the model itself is attached by StationSystem using the held-gun assets). */
export function buildWeaponMountVisual(def: WeaponDisplayDef): THREE.Group {
  const group = new THREE.Group();
  const accent = colorNumber(def.color);
  const b = new BayBuilder();
  // dark backplate, shelf, side clamps and a small glowing strip under the weapon
  b.box(2.4, 1.04, 0.06, 0x20120a, 0, 0, 0.25);
  b.box(2.1, 0.08, 0.3, 0x1b2026, 0, -0.48, 0.08);
  for (const sx of [-0.94, 0.94]) b.box(0.11, 0.55, 0.12, STEEL_LIGHT, sx, -0.2, 0.1);
  b.box(1.5, 0.045, 0.05, accent, 0, -0.56, 0.11, { glow: 1.4 });
  b.build(group);
  group.userData.weapon = def.weapon;
  return group;
}
