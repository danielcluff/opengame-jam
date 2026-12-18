// Clean, high-resolution materials for the clinic patient (Midnight Lily) in the main menu.
//
// The Meshy export only carries one blurry 2048² atlas: the painted face sits in a small, smeared
// patch of it, and hair, skin and cotton are flat colours. Instead of sampling that atlas, every
// surface gets crisp procedural detail generated here at startup:
//   - Skin and Portrait share a skin shader with soft tone variation, fine pores and a dedicated
//     1024² face decal projected from the front of the head in object space (aligned to the sculpted
//     eyes, nose and lips in clinic-lily.glb).
//   - Hair is flat dark charcoal in an anime style, defined by a thin black inverted-hull outline.
//   - Cotton is smooth clean white with soft tone variation and a gentle fabric sheen.
import * as THREE from 'three/webgpu';
import {
  dot,
  float,
  mix,
  normalLocal,
  normalView,
  normalViewGeometry,
  normalWorldGeometry,
  positionLocal,
  positionView,
  positionViewDirection,
  smoothstep,
  length,
  texture,
  triplanarTexture,
  vec2,
  vec3,
} from 'three/tsl';
import { safeNormalize } from '@game/engine';

// three's TSL typings struggle with deep vector chains.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

// ---------------------------------------------------------------------------------------------
// Palette (linear RGB values; the face canvas converts the skin base to sRGB for Canvas 2D).

const SKIN = [0.79, 0.58, 0.545] as const;
const COTTON = [0.63, 0.655, 0.70] as const;
// Dark charcoal for the anime-style hair (linear RGB; about #2c2e33 on screen).
const HAIR_DARK = [0.026, 0.028, 0.034] as const;

// Face decal projection (isotropic, 5.39 px/mm): x in [-0.095, 0.095], z in [-0.865, -0.675]
// maps to the 1024² canvas (crown/forehead at the top, chin/neck at the bottom), matching the
// sculpted head in clinic-lily.glb.
const FACE_X0 = -0.095;
const FACE_XW = 0.19;
const FACE_Z0 = -0.865;
const FACE_ZH = 0.19;

function srgbByte(v: number) {
  const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, s)) * 255);
}

function skinCss(rgb: readonly [number, number, number], a = 1) {
  return `rgba(${srgbByte(rgb[0])},${srgbByte(rgb[1])},${srgbByte(rgb[2])},${a})`;
}

// ---------------------------------------------------------------------------------------------
// Tileable procedural textures.

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Periodic value noise on a cellsU × cellsV lattice, sampled at (u, v) in [0, 1)². */
function valueNoise(cellsU: number, cellsV: number, seed: number) {
  const rand = rng(seed);
  const lattice = new Float32Array(cellsU * cellsV);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
  const at = (x: number, y: number) => lattice[((y % cellsV) + cellsV) % cellsV * cellsU + (((x % cellsU) + cellsU) % cellsU)];
  return (u: number, v: number) => {
    const x = u * cellsU;
    const y = v * cellsV;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return a + (b - a) * sy;
  };
}

function dataTexture(size: number, fill: (out: Uint8Array, i: number, x: number, y: number) => void, repeat: boolean) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) fill(data, (y * size + x) * 4, x, y);
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Skin detail: R/G = soft tone mottling, B/A = fine pore grain. */
function skinNoiseTexture() {
  const low = valueNoise(5, 5, 401);
  const mid = valueNoise(19, 19, 409);
  const pore = valueNoise(96, 96, 419);
  const grain = valueNoise(170, 170, 421);
  const S = 256;
  return dataTexture(
    S,
    (out, i, x, y) => {
      const u = x / S;
      const v = y / S;
      out[i] = Math.round(low(u, v) * 255);
      out[i + 1] = Math.round(mid(u, v) * 255);
      out[i + 2] = Math.round(clamp01(pore(u, v) * 0.6 + grain(u, v) * 0.4) * 255);
      out[i + 3] = Math.round(grain(u, v) * 255);
    },
    true,
  );
}

// ---------------------------------------------------------------------------------------------
// Face decal painting. Coordinates mirror the projection of the sculpted head:
//   pixel x = (x + 0.095) / 0.19 * 1024, pixel y = (z + 0.865) / 0.19 * 1024
// so the features sit on the real eyes (py ≈ 486), nose tip (py ≈ 650) and lips (py ≈ 818).

function paintFace() {
  const S = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const glossCanvas = document.createElement('canvas');
  glossCanvas.width = glossCanvas.height = S;
  const gl = glossCanvas.getContext('2d')!;

  /** Soft radial gradient blob spanning (rx, ry) around (x, y). */
  const blob = (x: number, y: number, rx: number, ry: number, inner: string, outer: string, angle = 0) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(rx, ry);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, inner);
    grad.addColorStop(0.55, outer.replace(/[\d.]+\)$/, (m) => `${parseFloat(m) * 0.45})`));
    grad.addColorStop(1, outer.replace(/[\d.]+\)$/, '0)'));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  // Bare skin: no blush, eyeshadow, liner or lipstick.
  ctx.fillStyle = skinCss(SKIN);
  ctx.fillRect(0, 0, S, S);
  gl.fillStyle = '#000';
  gl.fillRect(0, 0, S, S);

  // Canvas landmarks (5.39 px/mm): face centre x = 506, nose tip y ≈ 650, lips centre y = 818.
  const cx = 506;
  const eyeY = 486;
  const eyeDX = 219;
  const noseY = 648;
  const ly = 818;
  const lh = 96;

  // Only faint form shading: a little light on the centre and soft shade under the chin and at
  // the temples, as the real lighting and the baked contact shade already model the head.
  blob(cx, 690, 430, 430, 'rgba(255,240,235,0.06)', 'rgba(255,240,235,0.0)');
  blob(cx, 1000, 320, 150, 'rgba(150,95,100,0.14)', 'rgba(150,95,100,0.0)');
  blob(cx - 450, 690, 130, 380, 'rgba(160,100,105,0.10)', 'rgba(160,100,105,0.0)');
  blob(cx + 450, 690, 130, 380, 'rgba(160,100,105,0.10)', 'rgba(160,100,105,0.0)');

  // Nose: just the natural contact shade under the tip and at the nostrils.
  blob(cx, noseY + 20, 58, 20, 'rgba(150,92,96,0.14)', 'rgba(150,92,96,0.0)');
  for (const s of [-1, 1]) {
    blob(cx + s * 28, noseY + 12, 14, 8, 'rgba(112,66,70,0.22)', 'rgba(112,66,70,0.0)');
  }
  blob(cx, noseY - 16, 22, 30, 'rgba(255,240,235,0.08)', 'rgba(255,240,235,0.0)');
  // Philtrum, under-lip shade and chin light.
  blob(cx, 742, 13, 32, 'rgba(150,95,98,0.06)', 'rgba(150,95,98,0.0)');
  blob(cx, ly + 42, 52, 15, 'rgba(150,95,98,0.08)', 'rgba(150,95,98,0.0)');
  blob(cx, 922, 52, 34, 'rgba(255,238,232,0.08)', 'rgba(255,238,232,0.0)');

  // Eyes: bare face only, with a clean blue iris and a thin natural upper lid line.
  for (const dir of [-1, 1]) {
    const ex = cx + dir * eyeDX;
    const ey = eyeY;
    const outerX = ex + dir * 86;
    const innerX = ex - dir * 78;

    const lidPath = new Path2D();
    lidPath.moveTo(innerX, ey + 7);
    lidPath.bezierCurveTo(innerX - dir * 14, ey - 22, ex + dir * 18, ey - 33, ex + dir * 44, ey - 28);
    lidPath.bezierCurveTo(ex + dir * 66, ey - 24, outerX - dir * 4, ey - 10, outerX, ey + 3);
    lidPath.bezierCurveTo(ex + dir * 56, ey + 22, ex + dir * 12, ey + 27, innerX + dir * 34, ey + 25);
    lidPath.quadraticCurveTo(innerX + dir * 10, ey + 20, innerX, ey + 7);
    lidPath.closePath();

    ctx.save();
    ctx.fillStyle = '#e7e2e0';
    ctx.fill(lidPath);
    ctx.clip(lidPath);

    const ir = 29;
    const iris = ctx.createRadialGradient(ex, ey + 6, 4, ex, ey, ir);
    iris.addColorStop(0, '#1e5f85');
    iris.addColorStop(0.55, '#3a9cc9');
    iris.addColorStop(0.85, '#7ad3ee');
    iris.addColorStop(1, '#173a54');
    ctx.fillStyle = iris;
    ctx.beginPath();
    ctx.arc(ex, ey + 1, ir, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(14,34,52,0.7)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = '#0c0d16';
    ctx.beginPath();
    ctx.arc(ex, ey + 1, 12.5, 0, Math.PI * 2);
    ctx.fill();
    // Natural shadow cast by the upper lid across the top of the eye.
    const shade = ctx.createLinearGradient(0, ey - 30, 0, ey + 8);
    shade.addColorStop(0, 'rgba(40,25,40,0.42)');
    shade.addColorStop(1, 'rgba(40,25,40,0)');
    ctx.fillStyle = shade;
    ctx.fillRect(ex - 100, ey - 34, 200, 46);
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.ellipse(ex - dir * 9, ey - 10, 7, 5.5, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath();
    ctx.arc(ex + dir * 10, ey + 11, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Thin natural upper lid/lash line, no wing or flick.
    const lash = new Path2D();
    lash.moveTo(innerX + dir * 4, ey + 8);
    lash.bezierCurveTo(innerX - dir * 12, ey - 22, ex + dir * 18, ey - 33, ex + dir * 44, ey - 28);
    lash.bezierCurveTo(ex + dir * 66, ey - 25, outerX - dir * 4, ey - 10, outerX, ey + 3);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(48,38,42,0.82)';
    ctx.lineWidth = 4.4;
    ctx.stroke(lash);
    ctx.restore();
    // Very soft lower lid line.
    ctx.save();
    ctx.strokeStyle = 'rgba(120,88,94,0.28)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(outerX - dir * 4, ey + 8);
    ctx.quadraticCurveTo(ex + dir * 40, ey + 24, ex + dir * 2, ey + 26);
    ctx.stroke();
    ctx.restore();
  }

  // Eyebrows: soft natural arches, the same dark charcoal family as the hair.
  for (const dir of [-1, 1]) {
    const brow = new Path2D();
    const x0 = cx + dir * 122;
    const x3 = cx + dir * 312;
    const yIn = 424;
    const yPeak = 392;
    const yTail = 410;
    brow.moveTo(x0, yIn + 8);
    brow.quadraticCurveTo(cx + dir * 212, yPeak - 9, x3, yTail + 2);
    brow.quadraticCurveTo(cx + dir * 214, yPeak + 11, x0, yIn - 10);
    brow.closePath();
    ctx.save();
    ctx.shadowColor = 'rgba(52,44,48,0.55)';
    ctx.shadowBlur = 9;
    ctx.fillStyle = 'rgba(52,44,48,0.62)';
    ctx.fill(brow);
    ctx.restore();
    // Fine hair strokes along the brow.
    ctx.save();
    ctx.strokeStyle = 'rgba(36,30,36,0.24)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 20; i++) {
      const t = i / 19;
      const bx = x0 + (x3 - x0) * t;
      const by = yIn + (yPeak - yIn) * Math.sin(t * Math.PI * 0.85) * 0.9 + 3;
      ctx.beginPath();
      ctx.moveTo(bx, by + 5);
      ctx.lineTo(bx + dir * 9, by - 8);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Lips: a natural pink flush close to the skin tone. The colour is painted on an offscreen
  // canvas and softened with a small multi-step blur, so it feathers into the skin without any
  // stamped lipstick edge; only a light fading mouth line and a gentle highlight sit on top.
  const lipC = document.createElement('canvas');
  lipC.width = lipC.height = S;
  const lc = lipC.getContext('2d')!;
  const lipG = document.createElement('canvas');
  lipG.width = lipG.height = S;
  const lgc = lipG.getContext('2d')!;
  const upper = new Path2D();
  upper.moveTo(cx - lh, ly + 1);
  upper.bezierCurveTo(cx - lh + 28, ly - 6, cx - 54, ly - 17, cx - 32, ly - 17);
  upper.quadraticCurveTo(cx - 10, ly - 17, cx, ly - 12);
  upper.quadraticCurveTo(cx + 10, ly - 17, cx + 32, ly - 17);
  upper.bezierCurveTo(cx + 54, ly - 17, cx + lh - 28, ly - 6, cx + lh, ly + 1);
  upper.quadraticCurveTo(cx + 52, ly + 8, cx, ly + 6);
  upper.quadraticCurveTo(cx - 52, ly + 8, cx - lh, ly + 1);
  upper.closePath();
  const lower = new Path2D();
  lower.moveTo(cx - lh + 5, ly + 1);
  lower.quadraticCurveTo(cx - 52, ly + 8, cx, ly + 6);
  lower.quadraticCurveTo(cx + 52, ly + 8, cx + lh - 5, ly + 1);
  lower.bezierCurveTo(cx + 76, ly + 18, cx + 40, ly + 35, cx, ly + 35);
  lower.bezierCurveTo(cx - 40, ly + 35, cx - 76, ly + 18, cx - lh + 5, ly + 1);
  lower.closePath();
  lc.fillStyle = 'rgb(206,124,140)';
  lc.fill(upper);
  lc.fill(lower);
  lc.save();
  lc.clip(upper);
  const ug = lc.createLinearGradient(0, ly - 19, 0, ly + 8);
  ug.addColorStop(0, 'rgb(226,158,166)');
  ug.addColorStop(0.55, 'rgb(208,132,146)');
  ug.addColorStop(1, 'rgb(186,108,126)');
  lc.fillStyle = ug;
  lc.fillRect(cx - 140, ly - 24, 280, 40);
  lc.restore();
  lc.save();
  lc.clip(lower);
  const lg = lc.createLinearGradient(0, ly + 5, 0, ly + 37);
  lg.addColorStop(0, 'rgb(194,114,130)');
  lg.addColorStop(0.4, 'rgb(232,168,176)');
  lg.addColorStop(1, 'rgb(212,138,152)');
  lc.fillStyle = lg;
  lc.fillRect(cx - 140, ly + 2, 280, 40);
  lc.restore();
  // Gloss mask source: the lower lip is a little glossier than the upper lip.
  lgc.fillStyle = 'rgba(255,255,255,0.55)';
  lgc.fill(upper);
  lgc.fillStyle = 'rgba(255,255,255,0.9)';
  lgc.fill(lower);
  /** Soften a painted layer with a down/up-sample blur and composite it at `alpha`. */
  const blurInto = (src: HTMLCanvasElement, dst: CanvasRenderingContext2D, alpha: number) => {
    const down = document.createElement('canvas');
    down.width = down.height = 128;
    const d = down.getContext('2d')!;
    d.imageSmoothingEnabled = true;
    d.imageSmoothingQuality = 'high';
    d.drawImage(src, 0, 0, 128, 128);
    const up = document.createElement('canvas');
    up.width = up.height = S;
    const u = up.getContext('2d')!;
    u.imageSmoothingEnabled = true;
    u.imageSmoothingQuality = 'high';
    u.drawImage(down, 0, 0, S, S);
    dst.save();
    dst.globalAlpha = alpha;
    dst.drawImage(up, 0, 0);
    dst.restore();
  };
  blurInto(lipC, ctx, 0.8);
  blurInto(lipG, gl, 1);
  // Soft highlight on the lower lip.
  blob(cx - 3, ly + 16, 38, 7, 'rgba(255,240,236,0.24)', 'rgba(255,240,236,0.0)');
  // Mouth line: soft strokes fading out at the corners.
  ctx.save();
  ctx.lineCap = 'round';
  const line = ctx.createLinearGradient(cx - lh, 0, cx + lh, 0);
  line.addColorStop(0, 'rgba(160,98,110,0)');
  line.addColorStop(0.18, 'rgba(148,86,100,0.5)');
  line.addColorStop(0.5, 'rgba(140,78,92,0.58)');
  line.addColorStop(0.82, 'rgba(148,86,100,0.5)');
  line.addColorStop(1, 'rgba(160,98,110,0)');
  ctx.strokeStyle = line;
  for (const [w, a] of [[4.6, 0.3], [2.6, 0.55], [1.2, 0.4]] as const) {
    ctx.globalAlpha = a;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(cx - lh + 4, ly + 2);
    ctx.quadraticCurveTo(cx - 50, ly + 8, cx, ly + 6);
    ctx.quadraticCurveTo(cx + 50, ly + 8, cx + lh - 4, ly + 2);
    ctx.stroke();
  }
  ctx.restore();


  return { canvas, glossCanvas };
}

function faceTexture() {
  const S = 1024;
  const { canvas, glossCanvas } = paintFace();
  const rgb = canvas.getContext('2d')!.getImageData(0, 0, S, S).data;
  const gloss = glossCanvas.getContext('2d')!.getImageData(0, 0, S, S).data;
  const data = new Uint8Array(S * S * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[i];
    data[i + 1] = rgb[i + 1];
    data[i + 2] = rgb[i + 2];
    data[i + 3] = gloss[i];
  }
  const tex = dataTexture(S, (out, i) => {
    out[i] = data[i];
    out[i + 1] = data[i + 1];
    out[i + 2] = data[i + 2];
    out[i + 3] = data[i + 3];
  }, false);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------------------------
// Node helpers.

/** Perturb the view-space surface normal by the screen-space gradient of a scalar height node. */
function bumpNormal(height: N, strength: number): N {
  const vN: N = normalView;
  const sx: N = safeNormalize(positionView.dFdx());
  const sy: N = safeNormalize(positionView.dFdy());
  const r1: N = sy.cross(vN);
  const r2: N = vN.cross(sx);
  const det: N = sx.dot(r1);
  const grad: N = vec2(height.dFdx(), height.dFdy()).mul(strength);
  const vGrad: N = det.sign().mul(grad.x.mul(r1).add(grad.y.mul(r2)));
  return safeNormalize(det.abs().mul(vN).sub(vGrad));
}

function tri(tex: THREE.Texture, scale: number): N {
  return triplanarTexture(texture(tex), null, null, float(scale), positionLocal, normalLocal) as N;
}

// ---------------------------------------------------------------------------------------------

let shared: { face: THREE.Texture; skinNoise: THREE.Texture } | null = null;

function resources() {
  if (!shared) shared = { face: faceTexture(), skinNoise: skinNoiseTexture() };
  return shared;
}

function skinMaterial(name: string) {
  const { face, skinNoise } = resources();
  const m = new THREE.MeshPhysicalNodeMaterial({
    name,
    vertexColors: true,
    roughness: 0.5,
    metalness: 0,
    sheen: 0.32,
    sheenRoughness: 0.62,
    sheenColor: new THREE.Color(1.0, 0.72, 0.68),
    side: THREE.DoubleSide,
  });
  const base = vec3(SKIN[0], SKIN[1], SKIN[2]);
  const mottle = tri(skinNoise, 13);
  const pores = tri(skinNoise, 145);
  // Soft, low-contrast warm/cool variation and pore grain.
  const skin = base
    .mul(vec3(0.97, 0.97, 0.98).add(mottle.r.mul(0.06)))
    .add(vec3(0.025, 0.004, -0.006).mul(mottle.g.sub(0.5)))
    .mul(float(0.96).add(pores.b.mul(0.07)));
  // Face decal projected from +Y (the face points straight up off the bed).
  const p: N = positionLocal;
  const faceUV: N = vec2(p.x.add(-FACE_X0).div(FACE_XW), p.z.add(-FACE_Z0).div(FACE_ZH));
  const faceTex: N = texture(face, faceUV);
  const oval: N = length(vec2(faceUV.x.sub(0.494).div(0.46), faceUV.y.sub(0.54).div(0.5)));
  const faceMask: N = smoothstep(1.08, 0.78, oval).mul(smoothstep(0.06, 0.38, normalLocal.y));
  m.colorNode = mix(skin, faceTex.rgb, faceMask);
  m.roughnessNode = float(0.5)
    .sub(faceTex.a.mul(faceMask).mul(0.17))
    .add(pores.a.sub(0.5).mul(0.1));
  m.normalNode = bumpNormal(pores.b.mul(0.6).add(pores.a.mul(0.4)), 0.75);
  return m;
}

function hairMaterial() {
  // Anime-style hair: one flat dark charcoal colour (its baked contact shade keeps depth between
  // locks) and a thin black inverted-hull outline added by scene.ts for definition.
  const m = new THREE.MeshPhysicalNodeMaterial({
    name: 'Hair',
    vertexColors: true,
    color: new THREE.Color().setRGB(HAIR_DARK[0], HAIR_DARK[1], HAIR_DARK[2]),
    roughness: 0.56,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  // Keep the soft blue rim from the back light.
  const grazing: N = dot(normalViewGeometry, positionViewDirection).saturate().oneMinus().pow(4);
  const backlit: N = smoothstep(0.05, 0.85, normalWorldGeometry.z.negate());
  m.emissiveNode = vec3(0.2, 0.32, 0.52).mul(grazing).mul(backlit);
  return m;
}

function cottonMaterial() {
  // Clean, smooth cotton: soft cloud-like tone variation and a gentle fabric sheen instead of a
  // visible weave; the folds come from the sculpted geometry and its baked contact shade.
  const { skinNoise } = resources();
  const m = new THREE.MeshPhysicalNodeMaterial({
    name: 'Cotton',
    vertexColors: true,
    roughness: 0.86,
    metalness: 0,
    sheen: 0.55,
    sheenRoughness: 0.58,
    sheenColor: new THREE.Color(0.82, 0.89, 1.0),
    side: THREE.DoubleSide,
  });
  const base = vec3(COTTON[0], COTTON[1], COTTON[2]);
  const w = tri(skinNoise, 2.4);
  m.colorNode = base.mul(float(0.955).add(w.r.mul(0.075)));
  m.roughnessNode = float(0.87).sub(w.g.mul(0.05));
  return m;
}

/** Build the clean menu materials for the character's glTF material names. */
export function lilyMaterial(name: string): THREE.MeshPhysicalNodeMaterial {
  switch (name) {
    case 'Skin':
    case 'Portrait':
      return skinMaterial(name);
    case 'Hair':
      return hairMaterial();
    case 'Cotton':
      return cottonMaterial();
    default:
      throw new Error(`Unknown Lily material: ${name}`);
  }
}

/** Release the shared textures (menu teardown). */
export function disposeLilyTextures() {
  if (!shared) return;
  shared.face.dispose();
  shared.skinNoise.dispose();
  shared = null;
}
