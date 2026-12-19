// Selected pickup family gallery (/pickup-lab.html): Heartbeat (health), Shieldline (armor) and Surge Cell
// (ammo) — the dark-glass + neon-outline + live-signal language carried across all three roles, shown with
// the same post pipeline, bloom and spin/bob as in play. Click a card (or open ?v=health|armor|ammo) for a close-up.
// Dev-only showcase page; it is not part of the production build.

import * as THREE from 'three/webgpu';
import {
  PostFx,
  HEALTH_PICKUP_VARIANTS,
  buildAmmoPickup,
  buildArmorPickup,
  buildHealthPickup,
  objectTint,
  postTuning,
  setTint,
} from '@game/engine';
import {
  abs,
  exp,
  float,
  length,
  max,
  min,
  mix,
  sin,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

interface FamilyEntry {
  id: 'health' | 'armor' | 'ammo';
  role: string;
  name: string;
  blurb: string;
  tiers: string;
  accent: string;
  build: () => THREE.Group;
  code: string;
}

const FAMILY: FamilyEntry[] = [
  {
    id: 'health',
    role: 'Health',
    name: 'Heartbeat',
    blurb: 'Dark glass plus, hot-pink outline, and a live ECG trace with a cyan light pulse.',
    tiers: 'Small health · Health · Mega health',
    accent: '#ff5cbe',
    build: () => buildHealthPickup('pulse'),
    code: 'default health look · ?healthPickup=pulse',
  },
  {
    id: 'armor',
    role: 'Armor',
    name: 'Shieldline',
    blurb: 'Cyan-outlined shield crest with a straight V-shaped bottom and a violet sine-wave signal.',
    tiers: 'Armor shard · Armor · Heavy armor',
    accent: '#35d6ff',
    build: () => buildArmorPickup('armor'),
    code: 'armor pickups · heavy armor adds an echo outline',
  },
  {
    id: 'ammo',
    role: 'Ammo',
    name: 'Surge Cell',
    blurb: 'Amber energy cell with a single lime square-wave signal running across it.',
    tiers: 'Generic ammo pickup & enemy ammo drops',
    accent: '#ffae3d',
    build: () => buildAmmoPickup(),
    code: 'replaces the canister model on every ammo pickup',
  },
];

const CARD_Z = -0.62;
const ITEM_Z = 0.2;

function linear(hex: number) {
  const c = new THREE.Color(hex);
  return vec3(c.r, c.g, c.b);
}

/** Dark glass panel with a rounded outline, a soft accent pool behind the item and faint scanlines. */
let cardMat: THREE.MeshBasicNodeMaterial | null = null;
function galleryCardMaterial() {
  if (cardMat) return cardMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.transparent = true;
  m.depthWrite = false;
  m.toneMapped = false;
  const tint: N = objectTint();
  const haloX: N = (uniform(0) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.haloX as number | undefined) ?? 0);
  const haloY: N = (uniform(0.13) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.haloY as number | undefined) ?? 0.13);
  const p: N = uv().mul(2).sub(1);
  const q: N = abs(p).sub(vec2(0.93, 0.935));
  const sd: N = length(max(q, vec2(0.0, 0.0))).add(min(max(q.x, q.y), 0.0)).sub(0.055);
  const inside: N = float(1).sub(smoothstep(-0.006, 0.01, sd));
  const border: N = float(1).sub(smoothstep(0.0, 0.028, abs(sd.add(0.004))));
  const fill: N = mix(linear(0x0d0824), linear(0x05040f), smoothstep(-0.8, 1.0, p.y));
  const r: N = length(vec2(p.x.sub(haloX).mul(0.78), p.y.sub(haloY).mul(1.25)));
  const halo: N = exp(r.mul(r).mul(-1.7)).mul(0.11);
  const skylight: N = smoothstep(0.35, 1.0, p.y).mul(0.04);
  const scan: N = sin(p.y.mul(74.0)).mul(0.008);
  m.colorNode = fill
    .add(tint.mul(halo.add(border.mul(0.72))).mul(1.05))
    .add(linear(0xa9b7ff).mul(skylight))
    .add(vec3(scan, scan, scan));
  m.opacityNode = inside.mul(0.92);
  m.userData.shared = true;
  cardMat = m;
  return m;
}

/** Dark synthwave studio backdrop: indigo gradient, a low horizon bloom and a few painted stars. */
let backdropMat: THREE.MeshBasicNodeMaterial | null = null;
function galleryBackdropMaterial() {
  if (backdropMat) return backdropMat;
  const m = new THREE.MeshBasicNodeMaterial();
  m.depthWrite = false;
  m.toneMapped = false;
  const p: N = uv().mul(2).sub(1);
  const rise: N = smoothstep(-1.0, 1.0, p.y);
  const base: N = mix(linear(0x0b051f), linear(0x02020a), rise);
  const horizonY: N = p.y.add(0.22);
  const horizon: N = exp(horizonY.mul(horizonY).mul(-16.0));
  const horizonWide: N = exp(horizonY.mul(horizonY).mul(-4.5));
  const center: N = exp(p.x.mul(p.x).mul(-1.4));
  const cell: N = vec2(p.x.mul(26.0), p.y.mul(15.0));
  const frac: N = cell.sub(cell.floor()).sub(0.5);
  const starMask: N = smoothstep(0.02, 0.0, length(frac)).mul(smoothstep(0.15, 0.95, p.y)).mul(0.4);
  const stars: N = starMask.mul(sin(cell.x.mul(12.9).add(cell.y.mul(7.7))).mul(0.5).add(0.5));
  m.colorNode = base
    .add(linear(0x8a2cff).mul(horizonWide.mul(center).mul(0.13)))
    .add(linear(0xff3d9a).mul(horizon.mul(center).mul(0.1)))
    .add(linear(0x9fb7ff).mul(stars).mul(0.55));
  m.userData.shared = true;
  backdropMat = m;
  return m;
}

/** Layout for the current window shape: three vertical cards in a row on landscape, three horizontal rows on portrait. */
function layoutSpec() {
  const narrow = innerWidth / innerHeight < 1.15;
  if (narrow) {
    const cardW = 4.7;
    const cardH = 3.0;
    const rowY = [8.85, 5.05, 1.25];
    return {
      narrow,
      cardW,
      cardH,
      colX: [0, 0, 0],
      rowY,
      itemX: rowY.map(() => -1.3),
      itemY: rowY.map((y) => y + 0.05),
      itemScale: 1.55,
      haloX: -1.3 / (cardW / 2),
      haloY: 0.05 / (cardH / 2),
      labelX: rowY.map(() => -0.15),
      labelY: rowY,
      labelAlign: 'left' as const,
      fitH: 13.8,
      fitW: 5.2,
      camY: 5.35,
    };
  }
  const cardW = 3.25;
  const cardH = 4.25;
  const colX = [-3.55, 0, 3.55];
  const rowY = [2.95, 2.95, 2.95];
  return {
    narrow,
    cardW,
    cardH,
    colX,
    rowY,
    itemX: colX.slice(),
    itemY: rowY.map((y) => y + 0.3),
    itemScale: 1.6,
    haloX: 0,
    haloY: 0.3 / (cardH / 2),
    labelX: colX.slice(),
    labelY: rowY.map((y) => y - 1.38),
    labelAlign: 'center' as const,
    fitH: 7.0,
    fitW: 11.6,
    camY: 2.95,
  };
}

/** Fixed camera/card framing for the single-variant close-up. */
const FOCUS = { cardW: 4.4, cardH: 5.6, cardY: 3.35, itemY: 3.65, itemScale: 2.05, fitH: 7.3, fitW: 6.1, camY: 3.15 };

interface CardEntry {
  data: FamilyEntry;
  card: THREE.Mesh;
  item: THREE.Group;
  label: HTMLButtonElement;
  base: THREE.Vector3;
  phase: number;
}

const labelsEl = document.getElementById('labels')!;
const focusInfo = document.getElementById('focus-info')!;
const backLink = document.getElementById('back') as HTMLAnchorElement;
const hintEl = document.getElementById('hint')!;
const errorEl = document.getElementById('error')!;
const params = new URLSearchParams(location.search);

function fail(message: string) {
  errorEl.textContent = message;
  errorEl.style.display = 'block';
  document.getElementById('loading')?.remove();
}

async function main() {
  const renderer = new THREE.WebGPURenderer({ antialias: false, reversedDepthBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.body.prepend(renderer.domElement);
  await renderer.init();

  // A touch tighter bloom than gameplay's default so the gallery shows the silhouette under the glow.
  postTuning.bloomStrength = 0.46;
  postTuning.bloomRadius = 0.26;
  postTuning.bloomThreshold = 0.5;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.1, 120);
  const post = new PostFx(renderer, scene, camera, 'fxaa', true, 0.5);

  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(90, 52), galleryBackdropMaterial());
  backdrop.position.set(0, 2.2, -3.2);
  backdrop.renderOrder = -10;
  scene.add(backdrop);

  const cardGeo = new THREE.PlaneGeometry(1, 1);
  const entries: CardEntry[] = FAMILY.map((data, i) => {
    const accent = parseInt(data.accent.slice(1), 16);
    const card = new THREE.Mesh(cardGeo, galleryCardMaterial());
    card.renderOrder = -2;
    setTint(card, accent);
    scene.add(card);

    const item = data.build();
    scene.add(item);

    const label = document.createElement('button');
    label.className = 'label';
    label.type = 'button';
    label.innerHTML = `<span class="num">${String(i + 1).padStart(2, '0')} · ${data.role}</span><span class="name">${data.name}</span><span class="blurb">${data.blurb}</span><span class="tiers">${data.tiers}</span>`;
    label.addEventListener('click', () => focusVariant(data.id));
    labelsEl.appendChild(label);

    return { data, card, item, label, base: new THREE.Vector3(), phase: i * 1.9 };
  });

  let focus: FamilyEntry['id'] | null = null;
  let layout = layoutSpec();

  const fitCamera = () => {
    const aspect = innerWidth / innerHeight;
    camera.aspect = aspect;
    const fitH = focus ? FOCUS.fitH : layout.fitH;
    const fitW = focus ? FOCUS.fitW : layout.fitW;
    const camY = focus ? FOCUS.camY : layout.camY;
    const vTan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const dist = Math.max(fitH / (2 * vTan), fitW / (2 * vTan * aspect));
    camera.position.set(0, camY, dist);
    camera.lookAt(0, camY, 0);
    camera.updateProjectionMatrix();
  };

  const applyLayout = () => {
    layout = layoutSpec();
    entries.forEach((e, i) => {
      if (focus !== null) {
        const on = e.data.id === focus;
        e.card.visible = on;
        e.item.visible = on;
        if (!on) return;
        e.card.scale.set(FOCUS.cardW, FOCUS.cardH, 1);
        e.card.position.set(0, FOCUS.cardY, CARD_Z);
        e.card.userData.haloX = 0;
        e.card.userData.haloY = (FOCUS.itemY - FOCUS.cardY) / (FOCUS.cardH / 2);
        e.base.set(0, FOCUS.itemY, ITEM_Z);
        e.item.scale.setScalar(FOCUS.itemScale);
        return;
      }
      e.card.visible = true;
      e.item.visible = true;
      e.card.scale.set(layout.cardW, layout.cardH, 1);
      e.card.position.set(layout.colX[i], layout.rowY[i], CARD_Z);
      e.card.userData.haloX = layout.haloX;
      e.card.userData.haloY = layout.haloY;
      e.base.set(layout.itemX[i], layout.itemY[i], ITEM_Z);
      e.item.scale.setScalar(layout.itemScale);
      e.label.classList.toggle('row', layout.narrow);
    });
    fitCamera();
  };

  const applyFocus = (id: FamilyEntry['id'] | null, push: boolean) => {
    focus = id;
    for (const e of entries) e.label.style.display = id === null ? '' : 'none';
    applyLayout();
    document.body.classList.toggle('focused', id !== null);
    backLink.style.display = id === null ? 'none' : '';
    hintEl.style.display = id === null ? '' : 'none';
    if (id) {
      const e = entries.find((x) => x.data.id === id)!;
      const idx = entries.indexOf(e);
      focusInfo.innerHTML = `<span class="num">${String(idx + 1).padStart(2, '0')} / 03 · ${e.data.role}</span><span class="focus-name">${e.data.name}</span><span class="focus-blurb">${e.data.blurb}</span><span class="focus-tiers">${e.data.tiers}</span><code>${e.data.code}</code>`;
      focusInfo.style.display = 'block';
    } else {
      focusInfo.style.display = 'none';
    }
    if (push) {
      const url = id ? `?v=${id}` : location.pathname;
      history.pushState({ id }, '', url);
    }
  };

  const focusVariant = (id: FamilyEntry['id']) => applyFocus(id, true);
  const validFocus = (v: string | null): FamilyEntry['id'] | null => (FAMILY.some((f) => f.id === v) ? (v as FamilyEntry['id']) : null);
  applyFocus(validFocus(params.get('v')), false);

  backLink.addEventListener('click', (ev) => {
    ev.preventDefault();
    applyFocus(null, true);
  });
  addEventListener('popstate', () => applyFocus(validFocus(new URLSearchParams(location.search).get('v')), false));
  addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && focus) applyFocus(null, true);
  });
  addEventListener('resize', () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(innerWidth, innerHeight);
    applyLayout();
  });

  // Small footer note lists the alternate health studies that remain available in play.
  const alternates = HEALTH_PICKUP_VARIANTS.filter((v) => v.id !== 'pulse').map((v) => v.id).join(' · ');
  const altEl = document.getElementById('alternates');
  if (altEl) altEl.textContent = `Health alternates from study 01 stay selectable in play: ?healthPickup=${alternates}`;

  const proj = new THREE.Vector3();
  const start = performance.now();
  renderer.setAnimationLoop(() => {
    const now = (performance.now() - start) / 1000;
    for (const e of entries) {
      if (!e.item.visible) continue;
      // Gentle 3/4-view sway in the gallery (the game itself spins pickups); keeps every shape readable.
      const sway = Math.sin(now * (focus ? 0.48 : 0.58) + e.phase * 0.6) * (focus ? 0.44 : 0.52);
      e.item.rotation.y = 0.12 + sway;
      const bob = Math.sin(now * 2.0 + e.phase) * (focus ? 0.05 : 0.055);
      e.item.position.set(e.base.x, e.base.y + bob, e.base.z);
    }

    if (!focus) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        proj.set(layout.labelX[i], layout.labelY[i], ITEM_Z).project(camera);
        const sx = (proj.x * 0.5 + 0.5) * innerWidth;
        const sy = (-proj.y * 0.5 + 0.5) * innerHeight;
        const align = layout.labelAlign === 'left' ? '0' : '-50%';
        e.label.style.transform = `translate(${align}, -50%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
      }
    }
    post.render(camera);
  });
  document.getElementById('loading')?.remove();
}

main().catch((err) => {
  console.error(err);
  fail(`Could not start the pickup gallery: ${err instanceof Error ? err.message : String(err)}`);
});
