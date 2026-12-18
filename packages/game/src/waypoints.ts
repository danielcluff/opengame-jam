// Objective waypoint hints: pressing Q shows the active navigation waypoints in the current zone for a few
// seconds (packages/engine/src/zone/schema.ts WaypointEntity: `label` / `objective` / `when`).
//
// On screen: a 3D holographic marker is drawn in PostFx's overlay scene (a separate pass after the world,
// composited over the finished frame, so it sits in real 3D space over its world position and isn't hidden by
// wall depth). It scales with distance to stay readable; when something blocks the line of sight from the
// camera it switches to outline-only (the wire frame, no core). Off screen: an edge arrow points toward the
// waypoint with its name (and distance) label beside it inside the screen edge. Labels/arrows are a light DOM
// layer (crisp text at any resolution); the marker itself is 3D.
//
// The system is intentionally quiet: nothing appears until the hint key is pressed, markers fade out on their
// own, and menus/conversations/editor hide them.

import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Physics } from '@game/box3d-wasm';
import { colorNumber, objectTint, setTint, type EntityInstance, type PostFx, type World } from '@game/engine';
import { NO_ENEMIES } from './enemies/enemies';

/** Live-tunable hint look (also exposed at __sandbox.waypoints.tuning / MCP tuning_set). */
export const waypointTuning = {
  /** How long a hint stays on screen after Q is pressed (s). Pressing Q again hides it sooner. */
  hintDuration: 5,
  fadeIn: 0.16,
  fadeOut: 0.45,
  /** World-space marker size per meter of distance (keeps the icon a readable size near and far). */
  iconScale: 0.029,
  minScale: 0.08,
  maxScale: 12,
  /** Beyond this distance a waypoint is shown as an edge arrow instead of a 3D marker (m). */
  maxDistance: 450,
  /** Vertical bob (in marker sizes) and idle spin (rad/s). */
  bob: 0.06,
  spinSpeed: 0.65,
  /** Opacity of the full marker and of the outline-only (occluded) marker. */
  visibleOpacity: 0.95,
  occludedOpacity: 0.66,
  /** Screen-edge margin for off-screen arrows (px). */
  arrowMarginX: 56,
  arrowMarginY: 56,
  labelOffset: 34,
  maxVisible: 8,
};

/** What the hint system needs from the game. */
export interface WaypointOptions {
  /** Is this ObjectiveTracker id active right now? (`objective` field on the waypoint). */
  objectiveActive?: (id: string) => boolean;
  /** Display name for an objective id (fallback when the waypoint has no label). */
  objectiveLabel?: (id: string) => string | undefined;
  /** Called when the hint key is pressed with no matching waypoint to show. */
  onNoHint?: () => void;
}

export interface WaypointView {
  key: string;
  label: string;
  objective: string;
  position: [number, number, number];
  distance: number;
  onScreen: boolean;
  occluded: boolean;
  /** On-screen marker position in CSS pixels (present when onScreen). */
  screen?: { x: number; y: number };
  /** Off-screen edge arrow (present when !onScreen). */
  arrow?: { x: number; y: number; angle: number };
}

interface Marker {
  key: string;
  group: THREE.Group;
  core: THREE.Mesh;
  wire: THREE.Mesh;
  labelEl: HTMLDivElement;
  arrowEl: HTMLDivElement;
  labelText: string;
  /** Measured off-screen label size in CSS pixels (for spacing it inside the edge). */
  labelWidth: number;
  labelHeight: number;
  colorHex: string;
}

const css = `
#waypoint-hud { position: fixed; inset: 0; pointer-events: none; z-index: 4; overflow: hidden;
  font: 600 11.5px/1.25 ui-monospace, Menlo, monospace; letter-spacing: 0.08em; color: #d9f6ff; }
#waypoint-hud .wp-label { position: absolute; left: 0; top: 0; transform: translate(-50%, -100%); white-space: nowrap;
  padding: 2px 6px 3px; border-left: 2px solid currentColor; background: linear-gradient(90deg, rgba(4, 10, 18, 0.72), rgba(4, 10, 18, 0.18));
  text-shadow: 0 0 8px currentColor, 0 1px 2px rgba(0, 0, 0, 0.9); will-change: left, top, opacity; }
#waypoint-hud .wp-label .wp-dist { opacity: 0.68; margin-left: 6px; font-weight: 500; letter-spacing: 0.04em; }
#waypoint-hud .wp-label.edge { padding: 3px 7px 4px; border-left-width: 3px; transform: translate(-50%, -50%);
  background: linear-gradient(90deg, rgba(4, 10, 18, 0.88), rgba(4, 10, 18, 0.58)); }
#waypoint-hud .wp-arrow { position: absolute; left: 0; top: 0; width: 34px; height: 34px; color: #62f7ff;
  filter: drop-shadow(0 0 5px currentColor) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.85)); will-change: left, top, opacity; }
#waypoint-hud .wp-arrow svg { display: block; width: 100%; height: 100%; }
#waypoint-hud .wp-arrow svg path { fill: currentColor; }
body.in-menu #waypoint-hud, body.talking #waypoint-hud, body.station-open #waypoint-hud,
body.editing #waypoint-hud, body.hud-off #waypoint-hud, body.cutscene #waypoint-hud { display: none !important; }
`;

let fillMaterial: THREE.MeshBasicNodeMaterial | null = null;
let wireMaterial: THREE.MeshBasicNodeMaterial | null = null;
let coreGeometry: THREE.BufferGeometry | null = null;
let wireGeometry: THREE.BufferGeometry | null = null;

/** Per-object opacity for the shared marker materials (userData.waypointAlpha, 0..1). */
function objectOpacity(defaultValue = 1) {
  const u: any = uniform(defaultValue);
  return u.onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.waypointAlpha as number | undefined) ?? defaultValue);
}

function markerFillMaterial() {
  if (!fillMaterial) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true;
    m.depthTest = false;
    m.depthWrite = false;
    m.toneMapped = false;
    m.side = THREE.DoubleSide;
    m.fog = false;
    const tint: any = objectTint();
    m.colorNode = tint.mul(0.95);
    (m as any).opacityNode = objectOpacity(0.85);
    m.userData.shared = true;
    fillMaterial = m;
  }
  return fillMaterial;
}

function markerWireMaterial() {
  if (!wireMaterial) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true;
    m.depthTest = false;
    m.depthWrite = false;
    m.toneMapped = false;
    m.fog = false;
    const tint: any = objectTint();
    m.colorNode = tint.mul(1.2);
    (m as any).opacityNode = objectOpacity(1);
    m.userData.shared = true;
    wireMaterial = m;
  }
  return wireMaterial;
}

function markerCoreGeometry() {
  if (!coreGeometry) coreGeometry = new THREE.OctahedronGeometry(1, 0);
  return coreGeometry;
}

/** Octahedron edges as thin cylinders: a crisp 3D wireframe that reads at any scale (and as the occluded outline). */
function markerWireGeometry() {
  if (wireGeometry) return wireGeometry;
  const r = 0.42;
  const h = 1.1;
  const verts = [
    new THREE.Vector3(r, 0, 0),
    new THREE.Vector3(-r, 0, 0),
    new THREE.Vector3(0, h, 0),
    new THREE.Vector3(0, -h, 0),
    new THREE.Vector3(0, 0, r),
    new THREE.Vector3(0, 0, -r),
  ];
  const edges: [number, number][] = [];
  for (const top of [2, 3]) for (const eq of [0, 1, 4, 5]) edges.push([top, eq]);
  const up = new THREE.Vector3(0, 1, 0);
  const parts: THREE.BufferGeometry[] = [];
  for (const [a, b] of edges) {
    const va = verts[a]!;
    const vb = verts[b]!;
    const dir = vb.clone().sub(va);
    const len = dir.length();
    const g = new THREE.CylinderGeometry(0.062, 0.062, len, 5, 1);
    const q = new THREE.Quaternion().setFromUnitVectors(up, dir.normalize());
    const mid = va.clone().add(vb).multiplyScalar(0.5);
    g.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
    parts.push(g);
  }
  wireGeometry = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return wireGeometry;
}

const smooth01 = (t: number) => {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

const hexOf = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

export class WaypointSystem {
  private root: HTMLDivElement | null = null;
  private markers = new Map<string, Marker>();
  private time = 0;
  private age = 0;
  private remaining = 0;
  private lastViews: WaypointView[] = [];
  private lastAlpha = 0;
  private lastAllowed = true;
  /** Optional key filter for an automatic ping (null = all active waypoints; Q shows all). */
  private focusKeys: Set<string> | null = null;

  constructor(
    private world: World,
    private physics: Physics,
    private post: PostFx,
    private opts: WaypointOptions = {},
  ) {}

  private ensureDom() {
    if (this.root) return this.root;
    if (!document.getElementById('waypoint-hud-style')) {
      const style = document.createElement('style');
      style.id = 'waypoint-hud-style';
      style.textContent = css;
      document.head.append(style);
    }
    const root = document.createElement('div');
    root.id = 'waypoint-hud';
    root.style.display = 'none';
    document.body.append(root);
    return (this.root = root);
  }

  /**
   * Toggle the hint: show all active waypoints for hintDuration, or hide them if already showing. If an automatic
   * focused ping is on screen, the first press switches it to the full list of active nav items instead of hiding.
   */
  toggleHint() {
    if (this.remaining > 1e-3 && !this.focusKeys) return this.hide();
    return this.show();
  }

  /**
   * Show the active waypoints now (for `seconds`, default the hint duration). With `keys`, restrict the ping to those
   * waypoint entity keys (e.g. a single objective). Returns false (and calls onNoHint) when none match.
   */
  show(seconds = waypointTuning.hintDuration, keys?: readonly string[]) {
    const focus = keys && keys.length ? new Set(keys) : null;
    if (!this.eligible(focus).length) {
      this.opts.onNoHint?.();
      return false;
    }
    this.focusKeys = focus;
    this.remaining = Math.max(0.2, seconds);
    this.age = 0;
    return true;
  }

  /** Hide immediately (respawn, travel, editor, etc.). */
  hide() {
    this.remaining = 0;
    this.age = 0;
    this.focusKeys = null;
    this.clearVisuals();
  }

  isShowing() {
    return this.remaining > 1e-3;
  }

  /** Current hint state (tests / MCP / __sandbox). */
  state() {
    return {
      showing: this.isShowing(),
      remaining: +Math.max(0, this.remaining).toFixed(3),
      alpha: +this.lastAlpha.toFixed(3),
      allowed: this.lastAllowed,
      focus: this.focusKeys ? [...this.focusKeys] : null,
      visible: this.lastViews.map((v) => ({ ...v })),
      tuning: { ...waypointTuning },
    };
  }

  /** Visible waypoint views from the last rendered frame. */
  views(): WaypointView[] {
    return this.lastViews.map((v) => ({ ...v }));
  }

  /**
   * Fixed-frame update: advance the fade/pulse clock, place active markers in the overlay scene, update the
   * screen-space labels/arrows, and set post.overlayVisible. Call before post.render(camera). `allowed = false`
   * hides everything without spending the hint timer (menus, dialogue, editor, death).
   */
  update(dt: number, camera: THREE.Camera, allowed = true) {
    this.lastAllowed = allowed;
    if (!allowed) {
      this.clearVisuals();
      return;
    }
    if (this.remaining <= 0) {
      if (this.markers.size || (this.root && this.root.style.display !== 'none') || this.post.overlayVisible) this.clearVisuals();
      this.focusKeys = null;
      this.lastViews = [];
      this.lastAlpha = 0;
      return;
    }
    const step = Math.max(0, dt);
    this.time = (this.time + step) % 3600;
    this.age += step;
    this.remaining = Math.max(0, this.remaining - step);
    if (this.remaining <= 0) {
      this.focusKeys = null;
      this.clearVisuals();
      return;
    }
    const alpha = Math.min(smooth01(this.age / Math.max(0.001, waypointTuning.fadeIn)), smooth01(this.remaining / Math.max(0.001, waypointTuning.fadeOut)));
    this.lastAlpha = alpha;

    camera.updateMatrixWorld();
    const camPos = camera.position;
    const root = this.ensureDom();
    const entries = this.eligible(this.focusKeys)
      .map((e) => {
        const p = e.inst.def.position;
        return { ...e, dist: Math.hypot(p[0] - camPos.x, p[1] - camPos.y, p[2] - camPos.z) };
      })
      .sort((a, b) => a.dist - b.dist || a.inst.key.localeCompare(b.inst.key));
    const views: WaypointView[] = [];
    const seen = new Set<string>();
    const w = innerWidth;
    const h = innerHeight;
    const cx = w / 2;
    const cy = h / 2;
    const marginX = Math.min(waypointTuning.arrowMarginX, Math.max(24, w * 0.12));
    const marginY = Math.min(waypointTuning.arrowMarginY, Math.max(24, h * 0.14));
    const halfW = Math.max(24, cx - marginX);
    const halfH = Math.max(24, cy - marginY);
    const labelOffset = Math.max(26, waypointTuning.labelOffset);

    for (const { inst, label, objective, dist } of entries) {
      if (views.length >= waypointTuning.maxVisible) break;
      const def = inst.def;
      if (def.type !== 'waypoint') continue;
      const [px, py, pz] = def.position;
      const pos = new THREE.Vector3(px, py, pz);
      const camSpace = pos.clone().applyMatrix4(camera.matrixWorldInverse);
      const behind = camSpace.z > -0.05;
      const ndc = pos.clone().project(camera);
      const inFront = !behind && ndc.z > -1 && ndc.z < 1;
      const onScreen = inFront && dist <= waypointTuning.maxDistance && Math.abs(ndc.x) <= 0.94 && Math.abs(ndc.y) <= 0.9;
      const color = colorNumber(def.color ?? 0x62f7ff);
      const colorHex = hexOf(color);
      const marker = this.ensureMarker(inst.key, color, colorHex);
      if (marker.colorHex !== colorHex) {
        marker.colorHex = colorHex;
        setTint(marker.core, color);
        setTint(marker.wire, color);
      }
      seen.add(inst.key);

      const view: WaypointView = {
        key: inst.key,
        label,
        objective,
        position: [px, py, pz],
        distance: Math.round(dist * 10) / 10,
        onScreen,
        occluded: false,
      };
      // Both the marker label and the off-screen arrow label show the waypoint name and distance.
      this.syncLabelText(marker, label, dist);

      if (onScreen) {
        const screenX = (ndc.x * 0.5 + 0.5) * w;
        const screenY = (0.5 - ndc.y * 0.5) * h;
        view.screen = { x: Math.round(screenX * 10) / 10, y: Math.round(screenY * 10) / 10 };

        // Marker scale compensates distance so it stays a readable icon size near and far.
        const baseScale = THREE.MathUtils.clamp(dist * waypointTuning.iconScale, waypointTuning.minScale, waypointTuning.maxScale);
        const bob = Math.sin(this.time * 1.7 + px * 0.13 + pz * 0.11) * waypointTuning.bob;
        marker.group.visible = true;
        marker.group.position.set(px, py + bob * baseScale, pz);
        marker.group.rotation.set(0, this.time * waypointTuning.spinSpeed + (px + pz) * 0.07, 0);
        marker.group.scale.setScalar(baseScale);

        // Occlusion: anything solid between the camera and the marker makes it outline-only.
        let occluded = false;
        if (dist > 0.75) {
          const dx = px - camPos.x;
          const dy = py - camPos.y;
          const dz = pz - camPos.z;
          const hit = this.physics.raycast(camPos, { x: dx, y: dy, z: dz }, NO_ENEMIES);
          occluded = !!hit && hit.fraction < 0.97;
        }
        view.occluded = occluded;
        marker.core.visible = !occluded;
        marker.core.userData.waypointAlpha = alpha * waypointTuning.visibleOpacity * 0.78;
        marker.wire.userData.waypointAlpha = alpha * (occluded ? waypointTuning.occludedOpacity : waypointTuning.visibleOpacity);

        // Label DOM (crisp text) over the marker.
        marker.labelEl.style.display = 'block';
        marker.labelEl.classList.remove('edge');
        marker.labelEl.style.left = `${screenX}px`;
        marker.labelEl.style.top = `${screenY - labelOffset}px`;
        marker.labelEl.style.opacity = String(alpha);
        marker.labelEl.style.color = marker.colorHex;
        marker.arrowEl.style.display = 'none';
      } else {
        // Off screen: hide the 3D marker and point an edge arrow toward it, with its name label beside it.
        marker.group.visible = false;
        marker.labelEl.style.display = 'block';
        marker.labelEl.classList.add('edge');
        marker.labelEl.style.opacity = String(alpha);
        marker.labelEl.style.color = marker.colorHex;
        marker.arrowEl.style.display = 'block';
        marker.arrowEl.style.opacity = String(alpha);
        marker.arrowEl.style.color = marker.colorHex;

        // Screen direction from the camera-space offset: lateral x = right, y = up (DOM y is down). Targets behind
        // the camera keep their side so the arrow points left/right toward the turn; dead astern points down.
        const dx = camSpace.x;
        const dy = -camSpace.y;
        const len = Math.hypot(dx, dy);
        const ux = len > 1e-3 ? dx / len : 0;
        const uy = len > 1e-3 ? dy / len : 1;
        const kx = Math.abs(ux) > 1e-6 ? halfW / Math.abs(ux) : Infinity;
        const ky = Math.abs(uy) > 1e-6 ? halfH / Math.abs(uy) : Infinity;
        const k = Math.min(kx, ky);
        const x = cx + ux * k;
        const y = cy + uy * k;
        const angle = Math.atan2(ux, -uy);
        view.arrow = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, angle: Math.round(angle * 1000) / 1000 };
        marker.arrowEl.style.left = `${x}px`;
        marker.arrowEl.style.top = `${y}px`;
        marker.arrowEl.style.transform = `translate(-50%, -50%) rotate(${angle}rad)`;

        // Keep the label upright inside the viewport, adjacent to the arrow: inward horizontally when the arrow
        // sits on the left/right edge, inward vertically when it sits on the top/bottom edge, clamped to the edges.
        if (!marker.labelWidth || !marker.labelHeight) {
          if (marker.labelEl.offsetWidth > 0) marker.labelWidth = marker.labelEl.offsetWidth;
          if (marker.labelEl.offsetHeight > 0) marker.labelHeight = marker.labelEl.offsetHeight;
        }
        const lw = marker.labelWidth || 140;
        const lh = marker.labelHeight || 24;
        const gap = 25; // half the 34 px arrow plus 8 px breathing room
        const pad = 8;
        let labelX = x;
        let labelY = y;
        if (kx <= ky) {
          // Left/right edge: place the label just inside the arrow.
          labelX = ux < 0 ? x + gap + lw / 2 : x - gap - lw / 2;
          labelY = Math.min(h - pad - lh / 2, Math.max(pad + lh / 2, y));
        } else {
          // Top/bottom edge: place the label above/below the arrow.
          labelY = uy < 0 ? y + gap + lh / 2 : y - gap - lh / 2;
          labelX = Math.min(w - pad - lw / 2, Math.max(pad + lw / 2, x));
        }
        marker.labelEl.style.left = `${labelX}px`;
        marker.labelEl.style.top = `${labelY}px`;
      }
      views.push(view);
    }

    // Drop markers whose waypoint went away (objective done, zone changed, edited).
    for (const [key, marker] of this.markers) {
      if (seen.has(key)) continue;
      this.removeMarker(marker);
      this.markers.delete(key);
    }

    root.style.display = views.length ? 'block' : 'none';
    this.post.overlayVisible = views.some((v) => v.onScreen);
    this.lastViews = views;
  }

  /** Update a marker's label text (`Name · N m`) and reset its measured size when the text changes. */
  private syncLabelText(marker: Marker, label: string, dist: number) {
    const labelText = `${label} · ${Math.max(1, Math.round(dist))} m`;
    if (marker.labelText === labelText) return;
    marker.labelText = labelText;
    marker.labelEl.replaceChildren();
    const nameSpan = document.createElement('span');
    nameSpan.textContent = label;
    const distSpan = document.createElement('span');
    distSpan.className = 'wp-dist';
    distSpan.textContent = `${Math.max(1, Math.round(dist))} m`;
    marker.labelEl.append(nameSpan, distSpan);
    marker.labelWidth = 0;
    marker.labelHeight = 0;
  }

  /** Waypoints in the current zone that are active hints right now (optionally only `focus` keys). */
  private eligible(focus?: Set<string> | null): { inst: EntityInstance; label: string; objective: string }[] {
    const out: { inst: EntityInstance; label: string; objective: string }[] = [];
    const zone = this.world.current;
    if (!zone) return out;
    const prefix = `${zone.id}/`;
    for (const inst of zone.entities.values()) {
      if (inst.hidden || !inst.key.startsWith(prefix)) continue;
      if (focus && !focus.has(inst.key)) continue;
      const def = inst.def;
      if (def.type !== 'waypoint') continue;
      const objective = def.objective.trim();
      const ownLabel = def.label.trim();
      if (!ownLabel && !objective) continue; // patrol-only point
      if (objective && this.opts.objectiveActive && !this.opts.objectiveActive(objective)) continue;
      const label = ownLabel || this.opts.objectiveLabel?.(objective) || def.name || objective || def.id;
      out.push({ inst, label, objective });
    }
    return out;
  }

  private ensureMarker(key: string, color: number, colorHex: string): Marker {
    let marker = this.markers.get(key);
    if (marker) return marker;
    const group = new THREE.Group();
    group.name = `waypoint:${key}`;
    const core = new THREE.Mesh(markerCoreGeometry(), markerFillMaterial());
    core.scale.set(0.27, 0.68, 0.27);
    core.renderOrder = 1;
    setTint(core, color);
    const wire = new THREE.Mesh(markerWireGeometry(), markerWireMaterial());
    wire.renderOrder = 2;
    setTint(wire, color);
    group.add(core, wire);
    group.visible = false;
    this.post.overlayScene.add(group);

    const root = this.ensureDom();
    const labelEl = document.createElement('div');
    labelEl.className = 'wp-label';
    labelEl.style.display = 'none';
    const arrowEl = document.createElement('div');
    arrowEl.className = 'wp-arrow';
    arrowEl.style.display = 'none';
    arrowEl.innerHTML = `<svg viewBox="0 0 34 34" aria-hidden="true"><path d="M17 2.5 L29.5 29.5 L17 23.4 L4.5 29.5 Z"/></svg>`;
    root.append(labelEl, arrowEl);
    marker = { key, group, core, wire, labelEl, arrowEl, labelText: '', labelWidth: 0, labelHeight: 0, colorHex };
    this.markers.set(key, marker);
    return marker;
  }

  private removeMarker(marker: Marker) {
    marker.group.removeFromParent();
    marker.labelEl.remove();
    marker.arrowEl.remove();
  }

  private clearVisuals() {
    for (const marker of this.markers.values()) this.removeMarker(marker);
    this.markers.clear();
    this.lastViews = [];
    this.lastAlpha = 0;
    if (this.root) this.root.style.display = 'none';
    this.post.overlayVisible = false;
  }

  /**
   * Shader warm-up: put one marker in front of the camera in the overlay scene and enable the overlay pass so the
   * first hint press doesn't compile a pipeline. Call the returned cleanup after the warm-up render.
   */
  warmUp(camera: THREE.Camera) {
    const group = new THREE.Group();
    const core = new THREE.Mesh(markerCoreGeometry(), markerFillMaterial());
    core.scale.set(0.27, 0.68, 0.27);
    core.renderOrder = 1;
    setTint(core, 0x62f7ff);
    const wire = new THREE.Mesh(markerWireGeometry(), markerWireMaterial());
    wire.renderOrder = 2;
    setTint(wire, 0x62f7ff);
    core.userData.waypointAlpha = 1;
    wire.userData.waypointAlpha = 1;
    group.add(core, wire);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const at = camera.position.clone().addScaledVector(fwd, 10);
    group.position.copy(at);
    group.scale.setScalar(1.2);
    this.post.overlayScene.add(group);
    this.post.overlayVisible = true;
    return () => {
      group.removeFromParent();
      this.post.overlayVisible = false;
    };
  }
}
