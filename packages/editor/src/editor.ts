// In-game level editor (dev builds only). Toggle with the backquote key.
// Edits go through History (undo/redo) into ZoneRuntime, so the game, the editor and the MCP server
// all see the same live zone. Save writes content/zones/<id>/zone.json via the Vite dev plugin.
// The editor shows the whole world: every zone's boundary (geometry + 10 m gutter) is drawn, zones near
// the editor camera stream in, and it edits one zone at a time (host.zone()). Clicking an entity in another
// zone or picking one in the toolbar switches; selecting the zone itself (outliner top row) moves or
// rotates all of it with the gizmo. Save writes only the zone being edited.

import * as THREE from 'three/webgpu';
import type { Physics } from '@game/box3d-wasm';
import { conditionMet, MoverPath, moverEase, moverTargetIds, BossKind, bossNames, DEFAULT_SKY, SKY_COLOR_KEYS, eulerQuat, parseEntity, RampPath, resolveSky, serializeZone, setSkyViewScale, type ZoneSky, parseZone, type Entity, type EntityInstance, type EntityType, type World, type Zone, type ZoneChange, type ZoneRuntime } from '@game/engine';
import { deleteDraft, fetchZoneFile, readDrafts, writeDraft } from './drafts';
import { CurveTool } from './curve-tool';
import { createEnemyDrawer, createBossDrawer, type EnemyEditorHost, type BossEditorHost } from './enemy-drawer';
import { Ghosts } from './ghosts';
import { Gizmo } from './gizmo';
import { ResizeHandles } from './resize';
import { RampBoostHandles, boostCenter, rampDistanceUnderRay } from './ramp-boost-tool';
import { SLOPE_LEGEND, SlopeView } from './slope-view';
import { dragRow, dropChanges, type Dragged, type Drop } from './outliner-drag';
import { groupBounds, groupMembers, transformDef, uniqueGroupName, uniqueIdAgainst } from './groups';
import { History, type Change } from './history';
import { button, renderInspector } from './inspector';
import { css } from './styles';
import { ZoneBoundaries, type ZoneOutline } from './zone-bounds';

export interface EditorHost {
  /** The backquote key opens/closes the editor (only on the /editor route; off in the playable game) */
  toggleKey?: boolean;
  enemies?: EnemyEditorHost;
  bosses?: BossEditorHost;
  previewBoss?(key: string, clip: 'Idle' | 'Attack'): void;
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  physics: Physics;
  /** The zone being edited. */
  zone(): ZoneRuntime;
  /** Every loaded zone (picking, editor-only helpers, Slopes view). Defaults to [zone()]. */
  zones?(): ZoneRuntime[];
  /** Switch the game to a difficulty ("Play here" with the difficulty preview set). */
  setDifficulty?(d: 'normal' | 'hard'): void;
  /** Edit another loaded zone. The host switches and calls attachZone(). */
  setEditZone?(id: string): void;
  /** The streaming world: zone catalog, loading zones on demand, data of zones that aren't loaded. */
  world?: World;
  /** The gameplay camera; the editor starts from its view the first time it opens. */
  gameCamera: THREE.PerspectiveCamera;
  /** Leave the editor and play from this spot. */
  play(position: { x: number; y: number; z: number }, yaw: number): void;
  onOpenChange?(open: boolean): void;
  /** Replace a zone's data live (loaded or not), as when its file is rewritten. Defaults to world.reload(). */
  reloadZone?(data: Zone): void;
  /** Shipped Level Editor mode: only geometry palette, one local level, save/open files (no dev server). */
  restricted?: boolean;
  /** Restricted editor: replace the edited level with `data` (open file / new level / restored draft). */
  loadLevel?(data: Zone): void;
  /** Restricted editor: the bundled starter level ("New level"). */
  starterLevel?(): Promise<Zone>;
  /** Restricted editor: leave the editor back to the main menu. */
  exit?(): void;
}

type Vec3 = [number, number, number];

const SESSION_KEY = 'game-editor';
const PALETTE: { type: EntityType; label: string }[] = [
  { type: 'box', label: 'Box' },
  { type: 'cylinder', label: 'Cylinder' },
  { type: 'prism', label: 'Prism' },
  { type: 'bowlShell', label: 'Glass bowl' },
  { type: 'surfRamp', label: 'Surf ramp' },
  { type: 'terrain', label: 'Terrain' },
  { type: 'crusher', label: 'Skybox crusher' },
  { type: 'jumpPad', label: 'Jump pad' },
  { type: 'accelZone', label: 'Accel zone' },
  { type: 'rampBoost', label: 'Ramp boost' },
  { type: 'dynamicBox', label: 'Crate' },
  { type: 'spawn', label: 'Spawn' },
  { type: 'checkpoint', label: 'Checkpoint' },
  { type: 'checkpointSpawn', label: 'Checkpoint spawn' },
  { type: 'flagTrigger', label: 'Flag trigger' },
  { type: 'killPlane', label: 'Kill plane' },
  { type: 'dummy', label: 'Dummy' },
  { type: 'pickup', label: 'Pickup' },
  { type: 'enemyWave', label: 'Wave encounter' },
  { type: 'enemySpawn', label: 'Enemy spawn' },
  { type: 'enemy', label: 'Enemy' },
  { type: 'waypoint', label: 'Waypoint' },
  { type: 'patrolVolume', label: 'Patrol volume' },
  { type: 'water', label: 'Water' },
  { type: 'fogVolume', label: 'Fog volume' },
  { type: 'dialogueTrigger', label: 'Dialogue' },
  { type: 'teleporter', label: 'Teleporter' },
  { type: 'portal', label: 'Portal' },
  { type: 'sun', label: 'Sun' },
  { type: 'gate', label: 'Gate' },
  { type: 'door', label: 'Door' },
  { type: 'switch', label: 'Switch' },
  { type: 'terminal', label: 'Terminal' },
  { type: 'serviceBay', label: 'Service bay' },
  { type: 'weaponDisplay', label: 'Weapon display' },
  { type: 'mover', label: 'Mover' },
  { type: 'model', label: 'Model (set piece)' },
];
/** Entity types the shipped Level Editor offers (plus one protected spawn point in the level). */
const RESTRICTED_PALETTE: EntityType[] = ['box', 'cylinder', 'prism', 'surfRamp', 'terrain', 'rampBoost', 'jumpPad', 'killPlane'];
const RESTRICTED_TYPES = new Set<string>([...RESTRICTED_PALETTE, 'spawn']);
const LOCAL_DRAFT_KEY = 'ogj-playground-draft-v1';

const HELP =
  'RMB drag look (or \\ toggles look) · WASD fly, Space up, Shift down (wheel = speed) · LMB select (⌘/Ctrl/Shift-click adds; Shift-click a range in the list) · drag arrows/squares to move, arcs to rotate, white face cubes to resize (Alt = both sides; Ctrl = no snap) · F focus · ' +
  'N draw curve points · End snap to ground · H ghost (outline only, click-through; Alt-H shows all) · Del delete · ⌘D duplicate (Alt-drag gizmo = drop a copy) · ⌘G group / ⇧⌘G ungroup · ⌘Z / ⇧⌘Z undo/redo · ⌘S save · P play here · ` close';
const RESTRICTED_HELP =
  'RMB drag look (or \\ toggles look) · WASD fly, Space up, Shift down (wheel = speed) · LMB select (⌘/Ctrl/Shift-click adds) · drag arrows/squares to move, arcs to rotate, white face cubes to resize · F focus · N draw curve points · End snap to ground · Del delete · ⌘D duplicate · ⌘G group · ⌘Z / ⇧⌘Z undo/redo · ⌘S save file · P play here · Menu leaves to the main menu';

const VIEW_DISTANCE_SCALE = 4;
const DEFAULT_LOAD_RANGE = 250;
/** selectedGroup value meaning "the whole edited zone". */
const ZONE_SEL = '\u0000zone';
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export class Editor {
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.05, 2000);
  active = false;
  selected: string | null = null;
  /** Outliner group selected instead of a single entity. */
  selectedGroup: string | null = null;
  /**
   * Several entities picked one by one (⌘/Ctrl-click, Shift-click a range in the outliner). Only used
   * with 2+ ids (one id is `selected`); then `selected` and `selectedGroup` are null. Moves like a group.
   */
  multi: string[] = [];
  /** Outliner row a Shift-click range starts from (last plain or ⌘-clicked entity). */
  private anchor: string | null = null;
  /** Entity ids in outliner order (including members of collapsed groups), for Shift-click ranges. */
  private listOrder: string[] = [];
  /** Zones with edits that aren't saved yet. */
  private enemyDrawer?: ReturnType<typeof createEnemyDrawer>;
  private bossDrawer?: ReturnType<typeof createBossDrawer>;
  private enemyRevision = 0;
  private savedEnemyRevision = 0;
  private saving = false;
  private dirtyZones = new Set<string>();
  /**
   * Hash of each zone's file as it was on disk when its current edits started (null = no file): the base
   * a localStorage draft is checked against on the next load (drafts.ts). Missing while it's being fetched.
   */
  private bases = new Map<string, string | null>();
  private baseFetch = new Map<string, Promise<void>>();
  private draftTimer = 0;
  private draftWarned = false;
  /** The runtime attachZone() was last called with. */
  attached?: ZoneRuntime;
  private boundaries = new ZoneBoundaries();
  /**
   * Zones whose boundary is within this many meters (across the ground) of the editor camera are loaded.
   * Set in the toolbar; shown as a ring on the ground under the camera.
   */
  loadRange = DEFAULT_LOAD_RANGE;
  /**
   * Difficulty preview: which entities show while editing. 'all' = everything; normal/hard = what that difficulty
   * sees (entities whose `when` needs the other difficulty are hidden; other flags count as met).
   */
  preview: 'all' | 'normal' | 'hard' = 'all';
  private rangeRing = (() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 128; i++) {
      const a = (i / 128) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    const ring = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false, fog: false }),
    );
    ring.name = 'editor:load-range';
    ring.raycast = () => {};
    ring.visible = false;
    return ring;
  })();

  private yaw = 0;
  private pitch = -0.3;
  private hasView = false;
  private speed = 100;
  private looking = false;
  private keys = new Set<string>();
  private down: { x: number; y: number } | null = null;
  private picking: { id: string; key: string } | null = null;
  private snap = true;
  private space: 'world' | 'local' = 'world';
  private gizmo: Gizmo;
  private resize: ResizeHandles;
  private boostTool: RampBoostHandles;
  private curve: CurveTool;
  private slopes = new SlopeView();
  private groupProxy = new THREE.Object3D();
  private groupBox = new THREE.Box3Helper(new THREE.Box3(), 0x00ffff);
  private groupDrag: { pivot: THREE.Vector3; members: { id: string; def: Entity; pos: THREE.Vector3; quat: THREE.Quaternion }[] } | null = null;
  private expandedGroups = new Set<string>();
  /** What an outliner drag is carrying. */
  private rowDrag: { what: Dragged | null } = { what: null };
  /** Editor-only: entities drawn as an outline only, clicks go through (H, eye in the outliner). */
  private ghosts = new Ghosts();
  private selBox = new THREE.BoxHelper(new THREE.Object3D(), 0x00ffff);
  /** One box per entity of a multi-selection (the union box is groupBox). */
  private multiBoxes: THREE.BoxHelper[] = [];
  private raycaster = new THREE.Raycaster();
  private history: History;
  private unsubscribe?: () => void;
  private refreshQueued = false;
  private persistT = 0;
  private placeInspector = () => {};
  private ui!: {
    root: HTMLDivElement;
    list: HTMLDivElement;
    filter: HTMLInputElement;
    inspector: HTMLDivElement;
    toast: HTMLDivElement;
    status: HTMLDivElement;
    buttons: Record<string, HTMLButtonElement>;
    save: HTMLButtonElement;
    zoneSelect: HTMLSelectElement;
    range: HTMLInputElement;
    rangeLabel: HTMLElement;
    previewSelect: HTMLSelectElement;
    paletteButtons: Map<EntityType, HTMLButtonElement>;
    restrictedOnly: HTMLElement[];
    devOnly: HTMLElement[];
    fileInput: HTMLInputElement;
  };
  /** Shipped Level Editor mode: geometry palette, single local level, no dev server saves/drafts/catalog. */
  restricted = false;
  /** Restricted mode: the local browser autosave draft was checked this session. */
  private localDraftChecked = false;
  private localDraftWarned = false;
  private editorSavedAt = 0;
  /** True if the editor was open before a page reload; the host should call open(). */
  readonly restoreOpen: boolean;

  constructor(private host: EditorHost) {
    this.restricted = !!host.restricted;
    const canvas = host.renderer.domElement;
    this.history = new History(() => host.zone());
    this.history.onChange = () => this.updateToolbar();

    this.gizmo = new Gizmo(this.camera, canvas, {
      onChange: () => {
        if (this.gizmo.object === this.curve.proxy) this.curve.dragControl();
        else if (this.gizmo.object === this.groupProxy) this.dragGroup();
        else this.selBox.update();
      },
      onCommit: () => {
        if (this.gizmo.object === this.curve.proxy) this.curve.commitDrag();
        else if (this.gizmo.object === this.groupProxy) this.commitGroup();
        else this.commitGizmo();
      },
    });
    this.gizmo.enabled = false;
    host.scene.add(this.gizmo.root);
    // Face handles that resize the selection (after the gizmo: its handles get the first pick)
    this.resize = new ResizeHandles(this.camera, canvas, {
      target: () => {
        if (!this.active || !this.selected || this.proxySelected || this.curve.hasControl || this.gizmo.dragging) return null;
        return this.host.zone().entities.get(this.selected)?.def ?? null;
      },
      zone: () => {
        if (!this.active || !this.zoneSelected || this.curve.hasControl || this.gizmo.dragging) return null;
        const zone = this.host.zone();
        const b = zone.bounds();
        if (b.isEmpty()) return null;
        const authored = zone.toJSON().bounds;
        return {
          box: {
            min: [b.min.x, b.min.y, b.min.z] as [number, number, number],
            max: [b.max.x, b.max.y, b.max.z] as [number, number, number],
          },
          authored: authored
            ? {
                min: [authored.min[0], authored.min[1], authored.min[2]] as [number, number, number],
                max: [authored.max[0], authored.max[1], authored.max[2]] as [number, number, number],
              }
            : null,
        };
      },
      preview: (id, patch) => this.host.zone().update(id, patch),
      commit: (id, before) => {
        const after = this.host.zone().entities.get(id)?.def;
        if (after) this.history.record(id, before, after);
      },
      previewZone: (bounds) => this.host.zone().setMeta({ bounds }),
      commitZone: (before, after) => this.history.recordChange({ kind: 'zoneBounds', before, after }),
    });
    // Ramp boosts: start/end/middle handles on their ramp's surface (boosts have no gizmo)
    this.boostTool = new RampBoostHandles(this.camera, canvas, {
      target: () => {
        if (!this.active || !this.selected || this.proxySelected || this.multi.length) return null;
        const def = this.host.zone().entities.get(this.selected)?.def;
        return def?.type === 'rampBoost' ? def : null;
      },
      ramp: (id) => {
        const inst = this.host.zone().entities.get(id);
        return inst?.def.type === 'surfRamp' ? { def: inst.def, object: inst.object } : null;
      },
      preview: (id, patch) => this.host.zone().update(id, patch),
      commit: (id, before) => {
        const after = this.host.zone().entities.get(id)?.def;
        if (after) this.history.record(id, before, after);
      },
    });
    this.gizmo.yieldTo = (ev) => this.resize.isOver(ev) || this.boostTool.isOver(ev);
    host.scene.add(this.resize.root, this.boostTool.root);
    this.groupProxy.name = 'group-pivot';
    this.groupBox.visible = false;
    host.scene.add(this.groupProxy, this.groupBox);
    this.curve = new CurveTool({
      zone: () => host.zone(),
      history: this.history,
      camera: this.camera,
      dom: canvas,
      keys: this.keys,
      toast: (m, e) => this.toast(m, e),
      controlChanged: () => {
        this.reattach();
        this.queueRefresh();
      },
    });
    host.scene.add(this.curve.overlay, this.curve.proxy);
    this.selBox.visible = false;
    host.scene.add(this.selBox);
    this.boundaries.root.visible = false;
    host.scene.add(this.boundaries.root, this.rangeRing);
    this.applySnap();
    this.raycaster.params.Line = { threshold: 0.2 };

    this.buildUI();
    this.restoreOpen = this.restoreSession();
    this.ui.range.value = String(this.loadRange);
    this.attachZone(host.zone());
    if (!this.restricted) {
      for (const z of this.allZones()) this.fetchBase(z.id);
      host.world?.on((e) => e.kind === 'loaded' && !this.restricted && this.fetchBase(e.zone.id));
      void this.restoreDrafts();
    }
    addEventListener('pagehide', () => this.writeDrafts());
    this.applyRestrictedUi();

    canvas.addEventListener('pointerdown', this.onPointerDown);
    addEventListener('pointermove', this.onPointerMove);
    addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    addEventListener('keydown', this.onKeyDown);
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    // Lock lost some other way (Esc, tab switch): stop looking so the next mouse move doesn't turn the view
    document.addEventListener('pointerlockchange', () => {
      if (this.looking && document.pointerLockElement !== canvas) this.looking = false;
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Lifecycle

  /** Unsaved edits in the zone being edited. */
  get dirty() {
    return this.dirtyZones.has(this.host.zone().id);
  }

  /**
   * Call after the host switches the edited zone, or replaces a zone's runtime. `reloaded` = it was
   * just loaded from its file, so it has no unsaved edits. Undo history is per zone and starts over.
   */
  attachZone(zone: ZoneRuntime, reloaded = false) {
    this.attached = zone;
    this.unsubscribe?.();
    this.unsubscribe = zone.onChange((c) => this.onZoneChange(c));
    zone.editorView = this.active;
    if (this.active) this.slopes.apply(zone);
    this.history.clear();
    if (reloaded) {
      this.dirtyZones.delete(zone.id);
      if (!this.restricted) this.fetchBase(zone.id, true); // its file may have been rewritten
    }
    if (this.selected && !zone.entities.has(this.selected)) this.selected = null;
    if (this.selectedGroup && this.selectedGroup !== ZONE_SEL && !groupMembers(zone, this.selectedGroup).length) this.selectedGroup = null;
    this.multi = this.multi.filter((id) => zone.entities.has(id));
    if (this.multi.length < 2) this.multi = [];
    this.reattach();
    this.queueRefresh();
  }

  toggle() {
    if (this.active) this.close();
    else this.open();
  }

  /** Switch between the full dev editor and the shipped single-level geometry editor. */
  setRestricted(on: boolean) {
    if (this.restricted === on) return;
    this.restricted = on;
    if (on) this.localDraftChecked = false;
    this.applyRestrictedUi();
    if (this.active) {
      this.rangeRing.visible = !this.restricted;
      if (!this.restricted) void this.refreshCatalog();
      this.queueRefresh();
    }
  }

  open() {
    if (this.active) return;
    this.active = true;
    this.applyPreview();
    if (!this.restricted) void this.refreshCatalog();
    if (!this.hasView) this.copyGameView();
    if (this.restricted) this.restoreLocalDraft();
    for (const z of this.allZones()) {
      z.resetDynamics();
      z.editorView = true;
      this.slopes.apply(z);
    }
    setSkyViewScale(VIEW_DISTANCE_SCALE);
    this.applyRestrictedUi();
    this.ui.root.style.display = '';
    this.boundaries.root.visible = true;
    this.rangeRing.visible = !this.restricted;
    this.placeInspector();
    this.gizmo.enabled = true;
    this.reattach();
    this.queueRefresh();
    if (document.pointerLockElement) document.exitPointerLock();
    this.host.onOpenChange?.(true);
    this.persist();
  }

  close() {
    if (!this.active) return;
    this.active = false;
    this.stopLooking();
    this.picking = null;
    this.ui.root.style.display = 'none';
    this.boundaries.root.visible = false;
    this.rangeRing.visible = false;
    for (const z of this.allZones()) z.editorView = false;
    if (this.slopes.enabled) {
      // back to normal materials while playing; re-applied on open
      this.slopes.enabled = false;
      for (const z of this.allZones()) this.slopes.apply(z);
      this.slopes.enabled = true;
    }
    setSkyViewScale(1);
    this.curve.drawing = false;
    this.curve.sync(null);
    this.gizmo.enabled = false;
    this.gizmo.detach();
    this.resize.root.visible = false;
    this.boostTool.root.visible = false;
    this.selBox.visible = false;
    this.ghosts.sync(this.allZones(), false);
    this.host.onOpenChange?.(false);
    this.persist();
  }

  /** Per rendered frame while active. */
  update(dt: number) {
    this.enemyDrawer?.update(dt);
    this.bossDrawer?.update(dt);
    const size = this.host.renderer.getSize(new THREE.Vector2());
    if (size.y > 0 && this.camera.aspect !== size.x / size.y) {
      this.camera.aspect = size.x / size.y;
      this.camera.updateProjectionMatrix();
    }
    if (this.looking) {
      const k = this.keys;
      const f = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
      const r = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
      // Space = up, Shift = down (world vertical). Fly speed is set with the mouse wheel.
      const u = (k.has('Space') ? 1 : 0) - (k.has('ShiftLeft') || k.has('ShiftRight') ? 1 : 0);
      const mult = 1;
      if (f || r || u) {
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        this.camera.position
          .addScaledVector(fwd, f * this.speed * mult * dt)
          .addScaledVector(right, r * this.speed * mult * dt)
          .addScaledVector(new THREE.Vector3(0, 1, 0), u * this.speed * mult * dt);
      }
    }
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
    this.boundaries.update(this.outlines(), this.host.zone().id, this.zoneSelected, this.camera);
    // Load range ring at the edited zone's floor level (its boundary bottom + gutter), under the camera
    const zb = this.host.zone().bounds();
    this.rangeRing.position.set(this.camera.position.x, zb.isEmpty() ? 0 : zb.min.y + 10, this.camera.position.z);
    this.rangeRing.scale.setScalar(this.loadRange);
    if (this.curve.hasControl && !this.gizmo.dragging) this.curve.placeProxy();
    this.curve.update();
    this.gizmo.update();
    this.resize.update();
    this.boostTool.update();
    if (this.selBox.visible) this.selBox.update();
    this.ghosts.sync(this.allZones(), true);
    this.persistT += dt;
    if (this.persistT > 1) {
      this.persistT = 0;
      this.persist();
    }
  }

  /** Point the editor camera (MCP / tools). */
  setView(position?: Vec3, lookAt?: Vec3) {
    if (position) this.camera.position.set(...position);
    if (lookAt) {
      const d = new THREE.Vector3(...lookAt).sub(this.camera.position).normalize();
      this.yaw = Math.atan2(-d.x, -d.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    }
    this.hasView = true;
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  state() {
    const p = this.camera.position;
    return {
      open: this.active,
      zone: this.host.zone().id,
      selected: this.selected,
      selectedGroup: this.selectedGroup === ZONE_SEL ? null : this.selectedGroup,
      multi: this.multi,
      dirty: this.dirty,
      unsavedZones: [...this.dirtyZones],
      unsavedEnemyDefaults: this.savedEnemyRevision !== this.enemyRevision,
      camera: { position: [r2(p.x), r2(p.y), r2(p.z)], yaw: r3(this.yaw), pitch: r3(this.pitch) },
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Editing

  select(id: string | null) {
    if (id && !this.host.zone().entities.has(id)) throw new Error(`No entity "${id}"`);
    if (id !== null && id === this.selected && this.curve.hasControl) {
      // Clicking the surf ramp itself while editing a point goes back to editing the whole ramp
      this.curve.selectControl(null);
      return;
    }
    this.selected = id;
    this.selectedGroup = null;
    this.multi = [];
    this.anchor = id;
    this.picking = null;
    this.reattach();
    this.queueRefresh();
  }

  /** Select several entities (one id = a normal single selection, none = nothing). */
  selectMany(ids: string[]) {
    const zone = this.host.zone();
    for (const id of ids) if (!zone.entities.has(id)) throw new Error(`No entity "${id}"`);
    const uniq = [...new Set(ids)];
    if (uniq.length < 2) {
      const anchor = this.anchor;
      this.select(uniq[0] ?? null);
      if (uniq.length) this.anchor = anchor && zone.entities.has(anchor) ? anchor : uniq[0];
      return;
    }
    this.selected = null;
    this.selectedGroup = null;
    this.multi = uniq;
    this.picking = null;
    this.reattach();
    this.queueRefresh();
  }

  /** Entity ids in the current selection (a group counts as its members; the whole zone counts as none). */
  selectedIds(): string[] {
    if (this.multi.length) return [...this.multi];
    if (this.zoneSelected) return [];
    if (this.selectedGroup) return groupMembers(this.host.zone(), this.selectedGroup).map((m) => m.def.id);
    return this.selected ? [this.selected] : [];
  }

  /** ⌘/Ctrl-click: add the ids to the selection, or take them out if they're all in it already. */
  toggleSelect(ids: string[]) {
    const cur = this.selectedIds();
    const allIn = ids.every((id) => cur.includes(id));
    const next = allIn ? cur.filter((id) => !ids.includes(id)) : [...cur, ...ids.filter((id) => !cur.includes(id))];
    this.selectMany(next);
    if (ids.length === 1 && !allIn) this.anchor = ids[0];
  }

  /** Shift-click in the outliner: select every row from the anchor to `id` (`add` = keep the current selection too). */
  selectRange(id: string, add = false) {
    const a = this.anchor ? this.listOrder.indexOf(this.anchor) : -1;
    const b = this.listOrder.indexOf(id);
    if (a < 0 || b < 0) return add ? this.toggleSelect([id]) : this.select(id);
    const range = this.listOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
    const anchor = this.anchor;
    this.selectMany(add ? [...this.selectedIds(), ...range] : range);
    this.anchor = anchor;
  }

  /** Group, whole zone or multi-selection: the gizmo sits on a proxy and moves all of them. */
  get proxySelected() {
    return !!this.selectedGroup || this.multi.length > 1;
  }

  /** Members of a group in the edited zone, or every entity when the whole zone is selected. */
  private members(name: string) {
    const zone = this.host.zone();
    return name === ZONE_SEL ? [...zone.entities.values()] : groupMembers(zone, name);
  }

  /**
   * Viewport click on an entity, Figma-style: a grouped entity selects its group first; clicking into the
   * selected group (or next to a selected member of it) selects the entity itself. Alt-click selects the
   * entity directly. ⌘/Ctrl/Shift (`additive`) toggles the group's members, or the entity once inside.
   */
  private clickEntity(id: string, direct: boolean, additive: boolean) {
    const zone = this.host.zone();
    const group = zone.entities.get(id)?.def.group;
    const inside =
      direct ||
      !group ||
      this.selectedGroup === group ||
      (!this.selectedGroup && this.selectedIds().some((s) => zone.entities.get(s)?.def.group === group));
    if (inside) return additive ? this.toggleSelect([id]) : this.select(id);
    if (!additive) {
      this.expandedGroups.add(group);
      return this.selectGroup(group);
    }
    this.toggleSelect(groupMembers(zone, group).map((m) => m.def.id));
  }

  /** What the proxy gizmo moves: the selected group, the whole zone, or the multi-selection. */
  private proxyMembers(): EntityInstance[] {
    if (this.selectedGroup) return this.members(this.selectedGroup);
    const zone = this.host.zone();
    return this.multi.map((id) => zone.entities.get(id)).filter((m): m is EntityInstance => !!m);
  }

  /** Put the selected entities in one group (named `name`; an existing group's name adds them to it). */
  groupSelected(name?: string) {
    const zone = this.host.zone();
    const ids = this.multi;
    if (ids.length < 2) return this.toast('Select two or more entities to group (⌘/Ctrl-click or Shift-click)', true);
    const group = (name ?? '').trim() || uniqueGroupName(zone, 'group');
    const changes = ids
      .map((id) => zone.entities.get(id)!.def)
      .filter((def) => def.group !== group)
      .map((def) => ({ kind: 'set' as const, id: def.id, before: def, after: parseEntity({ ...def, group }) }));
    if (changes.length) this.history.apply(changes);
    this.expandedGroups.add(group);
    this.selectGroup(group);
    this.toast(`Grouped ${ids.length} entities as ${group}`);
  }

  /**
   * Shape union: the selected boxes and cylinders draw their edge lines as one solid (see engine zone/union.ts).
   * Joins an existing union if the selection already shares one. `separate` removes them from their unions.
   */
  unionSelected(separate = false) {
    const zone = this.host.zone();
    const defs = this.multi.map((id) => zone.entities.get(id)!.def).filter((d) => d.type === 'box' || d.type === 'cylinder');
    if (!separate && defs.length < 2) return this.toast('Select two or more boxes / cylinders to union', true);
    const existing = [...new Set(defs.map((d) => d.union).filter(Boolean))];
    let union: string | undefined;
    if (!separate) {
      if (existing.length === 1) union = existing[0];
      else {
        const used = new Set([...zone.entities.values()].map((e) => (e.def as { union?: string }).union));
        for (let i = 1; !union; i++) if (!used.has(`union-${i}`)) union = `union-${i}`;
      }
    }
    const changes = defs
      .filter((d) => d.union !== union)
      .map((def) => {
        const { union: _old, ...rest } = def;
        return { kind: 'set' as const, id: def.id, before: def, after: parseEntity(union ? { ...rest, union } : rest) };
      });
    if (changes.length) this.history.apply(changes);
    this.toast(separate ? `Separated ${changes.length} shapes` : `Union ${union}: ${defs.length} shapes`);
  }

  /** The whole edited zone is selected (moves/rotates as one group). */
  get zoneSelected() {
    return this.selectedGroup === ZONE_SEL;
  }

  /** Select the whole edited zone: the gizmo moves/rotates every entity in it. */
  selectZone() {
    this.selectGroup(ZONE_SEL);
  }

  /**
   * Edit zone `id` (loading it if it isn't loaded), select all of it and fly the camera to it: to its spawn (just
   * behind and above it, facing the way it faces) if it has one, else framing the whole zone (long zones would put
   * the camera far away). Zone picker in the toolbar and MCP editor_view.
   */
  async goToZone(id: string) {
    const world = this.host.world;
    if (world) {
      // Load it if needed, and finish building it if it's still streaming in
      if (!world.zones.has(id)) this.toast(`Loading ${id}…`);
      if (!(await world.loadNow(id))) throw new Error(`Zone "${id}" could not be loaded`);
    }
    if (this.host.zone().id !== id) {
      if (!this.host.setEditZone) throw new Error('This host edits a single zone');
      this.host.setEditZone(id);
    }
    this.selectZone();
    const spawn = [...this.host.zone().entities.values()].find((e) => e.def.type === 'spawn');
    if (spawn) this.viewFrom(spawn.def.position, spawn.def.rotation[1]);
    else this.frameBox(this.host.zone().bounds());
    this.updateToolbar();
  }

  /** Stand the camera behind and above a point, looking the way `yawDeg` faces (a spawn's view, from a step back). */
  private viewFrom(p: Vec3, yawDeg: number) {
    const yaw = THREE.MathUtils.degToRad(yawDeg);
    const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const at = new THREE.Vector3(...p).add(new THREE.Vector3(0, 1.5, 0));
    const eye = at.clone().addScaledVector(fwd, -12).add(new THREE.Vector3(0, 6, 0));
    this.setView(eye.toArray() as Vec3, at.addScaledVector(fwd, 20).toArray() as Vec3);
  }

  /** Look at a box from above at a fixed angle, keeping the current heading. */
  private frameBox(box: THREE.Box3) {
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.pitch = -0.6;
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = sphere.radius / Math.sin(fov / 2);
    this.camera.position.copy(sphere.center).addScaledVector(dir, -dist);
    this.hasView = true;
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  /**
   * Drop the selection (entity or group) straight down until its lowest point rests on the surface below.
   * Rays go down from a 5×5 grid over the selection's footprint, starting just under its lowest point
   * (so it never hits itself); the shortest drop wins. Helpers (pad arcs, markers) don't count.
   */
  snapToGround() {
    const zone = this.host.zone();
    const inst = this.selected ? zone.entities.get(this.selected) : undefined;
    const members = this.proxySelected ? this.proxyMembers() : inst ? [inst] : [];
    if (!members.length) return this.toast('Select an entity or group to snap', true);
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    for (const m of members) {
      m.object.updateMatrixWorld(true);
      m.object.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || (o as THREE.Sprite).isSprite) return;
        for (let a: THREE.Object3D | null = o; a; a = a.parent) if (a.userData.editorOnly) return;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        box.union(tmp.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld));
      });
      if (box.isEmpty()) box.expandByPoint(new THREE.Vector3(...m.def.position)); // markers: their position
    }
    const startY = box.min.y - 0.02;
    let drop = Infinity;
    for (let i = 0; i <= 4; i++)
      for (let j = 0; j <= 4; j++) {
        const x = THREE.MathUtils.lerp(box.min.x, box.max.x, i / 4);
        const z = THREE.MathUtils.lerp(box.min.z, box.max.z, j / 4);
        const hit = this.host.physics.raycast({ x, y: startY, z }, { x: 0, y: -1000, z: 0 });
        if (hit) drop = Math.min(drop, startY - hit.point.y + 0.02);
      }
    if (!Number.isFinite(drop)) return this.toast('Nothing below to snap to', true);
    if (Math.abs(drop) < 1e-3) return this.toast('Already on the ground');
    const zero = new THREE.Vector3();
    const delta = new THREE.Vector3(0, -drop, 0);
    try {
      this.history.apply(
        members.map((m) => ({ kind: 'set' as const, id: m.def.id, before: m.def, after: transformDef(m.def, zero, delta, new THREE.Quaternion()) })),
      );
      this.toast(`Snapped down ${r2(drop)} m`);
    } catch (e) {
      this.toast(String(e), true);
    }
  }

  /** Select a whole group (from the outliner). The gizmo then moves/rotates all its members. */
  selectGroup(name: string | null) {
    if (name && name !== ZONE_SEL && !groupMembers(this.host.zone(), name).length) throw new Error(`No group "${name}"`);
    this.selected = null;
    this.selectedGroup = name;
    this.multi = [];
    this.picking = null;
    this.reattach();
    this.queueRefresh();
  }

  private dragGroup() {
    const zone = this.host.zone();
    if (!this.groupDrag) {
      this.groupDrag = {
        pivot: this.groupPivot.clone(),
        members: this.proxyMembers().map((m) => ({
          id: m.def.id,
          def: m.def,
          pos: m.object.position.clone(),
          quat: m.object.quaternion.clone(),
        })),
      };
    }
    const { pivot, members } = this.groupDrag;
    const dq = this.groupProxy.quaternion;
    for (const m of members) {
      const o = zone.entities.get(m.id)?.object;
      if (!o) continue;
      o.position.copy(m.pos).sub(pivot).applyQuaternion(dq).add(this.groupProxy.position);
      o.quaternion.copy(dq).multiply(m.quat);
    }
    this.groupBox.box.copy(groupBounds(this.proxyMembers()));
    for (const b of this.multiBoxes) if (b.visible) b.update();
  }

  private commitGroup() {
    const drag = this.groupDrag;
    this.groupDrag = null;
    if (!drag) return;
    const dq = this.groupProxy.quaternion.clone();
    const p1 = this.groupProxy.position.clone();
    this.groupProxy.quaternion.identity();
    if (this.gizmo.cloneDrag) {
      // Alt-drag: the originals go back, copies land where they were dropped
      const zone = this.host.zone();
      for (const m of drag.members) {
        const o = zone.entities.get(m.id)?.object;
        if (o) o.position.copy(m.pos), o.quaternion.copy(m.quat);
      }
      if (this.restricted && drag.members.some((m) => m.def.type === 'spawn')) {
        this.toast("The spawn point can't be copied", true);
        this.reattach();
        return;
      }
      const group = this.selectedGroup ? uniqueGroupName(zone, this.selectedGroup) : null;
      const reserved = new Set<string>();
      try {
        const changes = drag.members.map((m) => {
          const id = uniqueIdAgainst(zone, m.id, reserved);
          const moved = transformDef(group ? { ...m.def, group } : m.def, drag.pivot, p1, dq);
          return { kind: 'set' as const, id, before: null, after: parseEntity({ ...moved, id }) };
        });
        this.history.apply(changes);
        if (group) {
          this.expandedGroups.add(group);
          this.selectGroup(group);
        } else this.selectMany(changes.map((c) => c.id));
        this.toast(group ? `Copied group as ${group}` : `Copied ${changes.length} entities`);
      } catch (e) {
        this.toast(String(e), true);
        this.reattach();
      }
      return;
    }
    try {
      this.history.apply(drag.members.map((m) => ({ kind: 'set' as const, id: m.id, before: m.def, after: transformDef(m.def, drag.pivot, p1, dq) })));
    } catch (e) {
      this.toast(String(e), true);
    }
    this.reattach();
  }

  private renameGroup(from: string, to: string) {
    to = to.trim();
    if (!to) throw new Error('group name cannot be empty');
    if (to === from) return;
    const changes = groupMembers(this.host.zone(), from).map((m) => ({
      kind: 'set' as const,
      id: m.def.id,
      before: m.def,
      after: parseEntity({ ...m.def, group: to }),
    }));
    this.history.apply(changes);
    if (this.expandedGroups.delete(from)) this.expandedGroups.add(to);
    this.selectGroup(to);
  }

  private ungroup(name: string) {
    const changes = groupMembers(this.host.zone(), name).map((m) => {
      const { group: _drop, ...rest } = m.def;
      return { kind: 'set' as const, id: m.def.id, before: m.def, after: parseEntity(rest) };
    });
    this.history.apply(changes);
    this.selectGroup(null);
    this.toast(`Ungrouped ${changes.length} entities`);
  }

  spawn(type: EntityType, boss: BossKind = 'garbageCollector') {
    const zone = this.host.zone();
    const cam = this.camera;
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const hit = this.host.physics.raycast(cam.position, { x: dir.x * 80, y: dir.y * 80, z: dir.z * 80 });
    const p = hit
      ? new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z)
      : cam.position.clone().addScaledVector(dir, 12);
    // New items face the nearest right angle to the view, in -90..180 (the camera yaw counts every turn it has made)
    const square = (deg: number) => {
      const q = ((Math.round(deg / 90) % 4) + 4) % 4;
      return q === 3 ? -90 : q * 90;
    };
    const yawDeg = square(THREE.MathUtils.radToDeg(this.yaw));
    const at = (lift = 0): Vec3 => [r2(p.x), r2(p.y + lift), r2(p.z)];
    const id = zone.uniqueId(type === 'dynamicBox' ? 'crate' : type.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));
    let def: Record<string, unknown>;
    switch (type) {
      case 'box':
        def = { size: [4, 1, 4], position: at(0.5) };
        break;
      case 'prism':
        def = { position: at(0.5), rotation: [0, yawDeg, 0] };
        break;
      case 'cylinder':
        // innerRadius > 0 makes a ring wall, arc < 360 a section of one (centered on its facing)
        def = { radius: 4, height: 1, position: at(0.5), rotation: [0, yawDeg, 0] };
        break;
      case 'surfRamp':
        // A drop, a turn and a rise: a starting shape to edit
        def = {
          position: at(),
          rotation: [0, yawDeg, 0],
          points: [
            { p: [0, 14, 0], out: [0, -2, -12] },
            { p: [6, 4, -40], in: [-4, 0, 12], out: [4, 0, -12] },
            { p: [30, 12, -70], in: [-12, -2, 4] },
          ],
        };
        break;
      case 'bowlShell':
        def = { position: at(), profile: [[3, 0], [4.5, 1.5], [5, 3], [4.5, 4.5], [3.8, 5.5]] };
        break;
      case 'crusher':
        def = { position: at(), rotation: [0, yawDeg, 0] };
        break;
      case 'terrain':
        // A whole conduit level: 240 x 600 m, the valley at the click point, running along the view
        def = { position: at(), rotation: [0, yawDeg, 0] };
        break;
      case 'jumpPad': {
        const ahead = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).multiplyScalar(15).add(p);
        def = { position: at(), target: [r2(ahead.x), r2(ahead.y), r2(ahead.z)], apex: 4 };
        break;
      }
      case 'accelZone':
        def = { position: at(2), rotation: [0, yawDeg, 0], size: [4, 4, 8], speed: 25 };
        break;
      case 'rampBoost': {
        // On the ramp under the crosshair (else the selected ramp), 10 m long, boosting the way the camera looks
        const looked = hit ? zone.entityOfShape(hit.shape) : undefined;
        const selRamp = this.selected && zone.entities.get(this.selected)?.def.type === 'surfRamp' ? this.selected : undefined;
        const rampId = looked && zone.entities.get(looked)?.def.type === 'surfRamp' ? looked : selRamp;
        const ramp = rampId ? zone.entities.get(rampId) : undefined;
        if (!ramp || ramp.def.type !== 'surfRamp') {
          this.toast('Look at a surf ramp (or select one) to add a ramp boost on it', true);
          return;
        }
        const path = new RampPath(ramp.def);
        const s = looked === rampId ? rampDistanceUnderRay(new THREE.Ray(cam.position.clone(), dir), ramp.object, path) : path.length / 2;
        const half = Math.min(5, path.length / 2);
        const mid = Math.min(path.length - half, Math.max(half, s));
        const tangent = path.frameAt(mid).tangent.applyQuaternion(ramp.object.getWorldQuaternion(new THREE.Quaternion()));
        const forward = tangent.dot(dir) >= 0;
        const from = r2(forward ? mid - half : mid + half),
          to = r2(forward ? mid + half : mid - half);
        def = { ramp: ramp.def.id, from, to, position: boostCenter(ramp.def, ramp.object, { from, to, faces: 'both' }, path) };
        break;
      }
      case 'dynamicBox':
        def = { position: at(0.5) };
        break;
      case 'spawn':
      case 'checkpointSpawn':
        def = { position: at(0.05), rotation: [0, yawDeg, 0] };
        break;
      case 'checkpoint': {
        // The trigger box plus its respawn point a few meters ahead of it, facing on (move either one after)
        const spawnId = zone.uniqueId(`${id}-spawn`);
        const ahead = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).multiplyScalar(5).add(p);
        const box = parseEntity({ id, type, position: at(2), rotation: [0, yawDeg, 0], spawn: spawnId });
        const spawn = parseEntity({ id: spawnId, type: 'checkpointSpawn', position: [r2(ahead.x), r2(ahead.y + 0.05), r2(ahead.z)], rotation: [0, yawDeg, 0] });
        this.history.apply([
          { kind: 'set', id, before: null, after: box },
          { kind: 'set', id: spawnId, before: null, after: spawn },
        ]);
        this.select(id);
        this.toast(`Added ${id} → ${spawnId}`);
        return;
      }
      case 'dummy':
        def = { position: at(0.02), rotation: [0, square(yawDeg + 180), 0] };
        break;
      case 'pickup':
        // change `item` (and `weapon` for weapon/ammo pickups) in the inspector
        def = { position: at(0.02), item: 'health' };
        break;
      case 'boss':
        def = { position: at(0.02), boss, ai: 'idle', rotation: [0, square(yawDeg + 180), 0] };
        break;
      case 'enemyWave':
        // Runs enemySpawn entities in this zone whose `encounter` = this id, grouped by their `wave`
        def = { position: at(0.02), flag: `${id}-cleared`, waves: 3 };
        break;
      case 'enemySpawn':
        def = { position: at(0.02), enemy: 'crawler', count: 8, radius: 6 };
        break;
      case 'enemy':
        // one enemy for display: frozen in place (ai: idle). Change `enemy` / `ai` in the inspector.
        def = { position: at(0.02), rotation: [0, square(yawDeg + 180), 0], enemy: 'drone', ai: 'idle' };
        break;
      case 'killPlane':
        // well below where you're looking; size covers the whole area by default
        def = { position: at(-20) };
        break;
      case 'water':
        // The source point: the surface sits at its height. Place it inside a basin, below the rim.
        def = { position: at(1) };
        break;
      case 'fogVolume':
        // A fog bank just below where you're looking; set shape, color, glow, density in the inspector
        def = { position: at(1), rotation: [0, yawDeg, 0] };
        break;
      case 'flagTrigger':
        // Sets `flag` when the player walks in; entities with that flag in `when` appear (or go, with !flag)
        def = { position: at(2), rotation: [0, yawDeg, 0], flag: 'flag' };
        break;
      case 'dialogueTrigger':
        // Set `knot` to an Ink knot in content/story (conversation, or bark with mode = bark)
        def = { position: at(2), rotation: [0, yawDeg, 0], knot: 'hub_intro' };
        break;
      case 'door':
        def = { position: at(), rotation: [0, yawDeg, 0] };
        break;
      case 'mover': {
        // Moves the selection (a selected group: the whole group, `groups`; else its entities, `targets`; or set them in
        // the inspector), 4 m up and back. Sits on the first one.
        const group = this.selectedGroup && !this.zoneSelected ? this.selectedGroup : null;
        const targets = group ? [] : this.selectedIds().filter((t) => zone.entities.get(t)?.def.type !== 'mover');
        const firstId = group ? groupMembers(zone, group)[0]?.def.id : targets[0];
        const first = firstId ? zone.entities.get(firstId)?.def.position : undefined;
        def = { position: first ? [...first] : at(1), targets, groups: group ? [group] : [] };
        break;
      }
      case 'switch': {
        // Toggles a door (E). Linked to the zone's first door; change `target` in the inspector
        const door = zone.toJSON().entities.find((e) => e.type === 'door');
        def = { position: at(1.2), rotation: [0, square(yawDeg + 180), 0], target: door?.id ?? '' };
        break;
      }
      case 'terminal':
        // Service console (armory / ammo / medbay): choose the service in the inspector
        def = { position: at(0.02), rotation: [0, square(yawDeg + 180), 0], service: 'armory' };
        break;
      case 'serviceBay':
        // Back wall floor origin; the interior extends toward its facing (-Z)
        def = { position: at(0.02), rotation: [0, yawDeg, 0], service: 'armory' };
        break;
      case 'weaponDisplay':
        // Wall mount for a real gun model; pick the weapon in the inspector
        def = { position: at(1.8), rotation: [0, yawDeg, 0], weapon: 'memoryLeak' };
        break;
      case 'model':
        // Streamed set piece (pick it and its scale in the inspector); floats ~8 m up so the big ones clear the floor
        def = { position: at(8), rotation: [0, yawDeg, 0] };
        break;
      case 'gate':
        // Closed until one arena is completed; set `requires` to specific arena zone ids instead if needed
        def = { position: at(3), rotation: [0, yawDeg, 0], requiresCount: 1 };
        break;
      case 'waypoint':
      case 'patrolVolume': {
        // Linked to the selection: a selected waypoint's chain continues here (inserted before its old `next`), a
        // selected enemy spawn patrols it. An unlinked waypoint starts as a navigation hint (label set); clear the
        // label/objective in the inspector to make it patrol-only.
        const sel = this.selected ? zone.entities.get(this.selected)?.def : undefined;
        const lift = type === 'waypoint' ? 1.5 : 3;
        const navHint = type === 'waypoint' && sel?.type !== 'waypoint' && sel?.type !== 'enemySpawn';
        const entity = parseEntity(
          type === 'waypoint'
            ? { id, type, position: at(lift), next: sel?.type === 'waypoint' ? sel.next : '', ...(navHint ? { label: 'Waypoint' } : {}) }
            : { id, type, position: at(lift) },
        );
        const changes: { kind: 'set'; id: string; before: Entity | null; after: Entity | null }[] = [{ kind: 'set', id, before: null, after: entity }];
        if (sel?.type === 'waypoint' && type === 'waypoint') changes.push({ kind: 'set', id: sel.id, before: sel, after: parseEntity({ ...sel, next: id }) });
        else if (sel?.type === 'enemySpawn') changes.push({ kind: 'set', id: sel.id, before: sel, after: parseEntity({ ...sel, patrol: id }) });
        this.history.apply(changes);
        this.select(id);
        this.toast(changes.length > 1 ? `Added ${id} (linked from ${sel!.id})` : `Added ${id}`);
        return;
      }
      case 'portal':
        // Standing on the floor, facing the view. Link it in the inspector (target dropdown: any portal, both ends).
        def = { position: at(3), rotation: [0, yawDeg, 0], size: [4, 6] };
        break;
      case 'sun':
        // Facing the view, a little ahead. Put a portal in its middle with `fade: clear`.
        def = { position: at(40), rotation: [0, yawDeg, 0] };
        break;
      case 'teleporter': {
        // A linked pair, side by side (move the second one where it should go). Same facing, so you exit as you entered.
        const otherId = zone.uniqueId(`${id}-exit`);
        const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).multiplyScalar(8).add(p);
        const a = parseEntity({ id, type, position: at(), rotation: [0, yawDeg, 0], target: otherId });
        const b = parseEntity({ id: otherId, type, position: [r2(right.x), r2(right.y), r2(right.z)], rotation: [0, yawDeg, 0], target: id });
        this.history.apply([
          { kind: 'set', id, before: null, after: a },
          { kind: 'set', id: otherId, before: null, after: b },
        ]);
        this.select(id);
        this.toast(`Added ${id} ↔ ${otherId}`);
        return;
      }
    }
    const entity = parseEntity({ id, type, ...def });
    this.history.apply([{ kind: 'set', id, before: null, after: entity }]);
    this.select(id);
    this.toast(`Added ${id}`);
  }

  /**
   * Turn an accel zone into a ramp boost on the nearest surf ramp: same id, speed, duration and color; it covers the
   * part of the ramp the zone's length spans, boosting the way the zone pointed. One undo step.
   */
  private attachToRamp(id: string) {
    const zone = this.host.zone();
    const def = zone.entities.get(id)?.def;
    if (def?.type !== 'accelZone') throw new Error('Not an accel zone');
    const center = new THREE.Vector3(...def.position);
    let best: { ramp: Extract<Entity, { type: 'surfRamp' }>; object: THREE.Object3D; path: RampPath; s: number; d: number; x: number; y: number } | null = null;
    for (const inst of zone.entities.values()) {
      if (inst.def.type !== 'surfRamp') continue;
      inst.object.updateMatrixWorld();
      const path = new RampPath(inst.def);
      const local = center.clone().applyMatrix4(inst.object.matrixWorld.clone().invert());
      const s = path.nearest(local);
      const f = path.frameAt(s);
      const d = f.pos.distanceTo(local);
      if (!best || d < best.d) best = { ramp: inst.def, object: inst.object, path, s, d, x: local.clone().sub(f.pos).dot(f.right), y: local.clone().sub(f.pos).dot(f.up) };
    }
    if (!best) throw new Error('No surf ramp in this zone');
    const { ramp, object, path, s, x, y } = best;
    // Two-sided ramp with the zone over one face: just that face
    const faces =
      ramp.profile === 'star'
        ? 'both'
        : ramp.profile === 'ribbon'
        ? y >= 0 ? 'left' : 'right' // top face or underside
        : ramp.profile !== 'surf' || Math.abs(x) < ramp.halfWidth * 0.25 ? 'both' : x < 0 ? 'left' : 'right';
    const zoneDir = new THREE.Vector3(0, 0, -1).applyQuaternion(eulerQuat(def.rotation));
    const tangent = path.frameAt(s).tangent.applyQuaternion(object.getWorldQuaternion(new THREE.Quaternion()));
    const half = Math.min(def.size[2] / 2, path.length / 2);
    const mid = Math.min(path.length - half, Math.max(half, s));
    const ahead = tangent.dot(zoneDir) >= 0;
    const from = r2(ahead ? mid - half : mid + half),
      to = r2(ahead ? mid + half : mid - half);
    const after = parseEntity({
      id,
      type: 'rampBoost',
      ...(def.name ? { name: def.name } : {}),
      ...(def.group ? { group: def.group } : {}),
      ...(def.when ? { when: def.when } : {}),
      ramp: ramp.id,
      from,
      to,
      faces,
      speed: def.speed,
      duration: def.duration,
      color: def.color,
      position: boostCenter(ramp, object, { from, to, faces }, path),
    });
    this.history.apply([{ kind: 'set', id, before: def, after }]);
    this.toast(`${id} now lies on ${ramp.id} (${from} → ${to} m)`);
  }

  duplicate() {
    const zone = this.host.zone();
    if (this.zoneSelected) return this.toast('Select entities or a group to duplicate (not the whole zone)', true);
    if (this.restricted) {
      const sel = this.selectedGroup ? groupMembers(zone, this.selectedGroup) : this.multi.length ? this.proxyMembers() : this.selected ? [zone.entities.get(this.selected)].filter((m): m is EntityInstance => !!m) : [];
      if (sel.some((m) => m.def.type === 'spawn')) return this.toast("The spawn point stays single: leave it out to duplicate the rest", true);
    }
    if (this.selectedGroup) {
      const members = groupMembers(zone, this.selectedGroup);
      const size = groupBounds(members).getSize(new THREE.Vector3());
      const offset = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, this.yaw, 0)).multiplyScalar(Math.max(size.x, size.z) + 2);
      const group = uniqueGroupName(zone, this.selectedGroup);
      const reserved = new Set<string>();
      const zero = new THREE.Vector3();
      const changes = members.map((m) => {
        const id = uniqueIdAgainst(zone, m.def.id, reserved);
        const moved = transformDef({ ...m.def, group }, zero, offset, new THREE.Quaternion());
        return { kind: 'set' as const, id, before: null, after: parseEntity({ ...moved, id }) };
      });
      this.history.apply(changes);
      this.expandedGroups.add(group);
      this.selectGroup(group);
      this.toast(`Duplicated group as ${group}`);
      return;
    }
    if (this.multi.length) {
      const members = this.proxyMembers();
      const size = groupBounds(members).getSize(new THREE.Vector3());
      const offset = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, this.yaw, 0)).multiplyScalar(Math.max(size.x, size.z) + 2);
      const reserved = new Set<string>();
      const zero = new THREE.Vector3();
      const changes = members.map((m) => {
        const id = uniqueIdAgainst(zone, m.def.id, reserved);
        const moved = transformDef(m.def, zero, offset, new THREE.Quaternion());
        return { kind: 'set' as const, id, before: null, after: parseEntity({ ...moved, id }) };
      });
      this.history.apply(changes);
      this.selectMany(changes.map((c) => c.id));
      this.toast(`Duplicated ${changes.length} entities`);
      return;
    }
    const src = this.selected && zone.entities.get(this.selected)?.def;
    if (!src) return;
    const id = zone.uniqueId(src.id);
    // Next to the original (to the camera's right), clear of it
    const obj = zone.entities.get(src.id)?.object;
    const size = obj ? new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()) : new THREE.Vector3();
    const gap = Number.isFinite(size.x) ? Math.min(Math.max(size.x, size.z) + 1, 200) : 2;
    const offset = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, this.yaw, 0)).multiplyScalar(Math.max(gap, 2));
    const position: Vec3 = [r2(src.position[0] + offset.x), src.position[1], r2(src.position[2] + offset.z)];
    const copy = parseEntity({ ...structuredClone(src), id, position });
    this.history.apply([{ kind: 'set', id, before: null, after: copy }]);
    this.select(id);
    this.toast(`Duplicated as ${id}`);
  }

  deleteSelected() {
    if (this.zoneSelected) return this.toast("The whole zone can't be deleted from the editor", true);
    if (this.selectedGroup) {
      const all = groupMembers(this.host.zone(), this.selectedGroup);
      const members = all.filter((m) => !(this.restricted && m.def.type === 'spawn'));
      if (!members.length) return this.toast("The spawn point can't be deleted (move it instead)", true);
      this.history.apply(members.map((m) => ({ kind: 'set' as const, id: m.def.id, before: m.def, after: null })));
      this.toast(`Deleted group ${this.selectedGroup} (${members.length})`);
      this.selectGroup(null);
      return;
    }
    if (this.multi.length) {
      const all = this.proxyMembers();
      const members = all.filter((m) => !(this.restricted && m.def.type === 'spawn'));
      if (!members.length) return this.toast("The spawn point can't be deleted (move it instead)", true);
      this.history.apply(members.map((m) => ({ kind: 'set' as const, id: m.def.id, before: m.def, after: null })));
      this.toast(`Deleted ${members.length} entities`);
      this.select(null);
      return;
    }
    const def = this.selected && this.host.zone().entities.get(this.selected)?.def;
    if (!def) return;
    if (this.restricted && def.type === 'spawn') return this.toast("The spawn point can't be deleted (move it instead)", true);
    const partner = def.type === 'portal' ? this.portalPartner(this.host.zone().id, def) : null;
    const remove: Change = { kind: 'set', id: def.id, before: def, after: null };
    if (partner) this.setPortalTargets([{ zone: partner.zone, id: partner.id, target: '' }], [remove]); // no dangling link
    else this.history.apply([remove]);
    this.select(null);
  }

  // ---------------------------------------------------------------------------------------------
  // Portal links (two-way: setting one end sets the other)

  /** A portal's definition by "zone/id", in any known zone (loaded: live; else its data). */
  private portalDef(key: string) {
    const [zone, id] = splitKey(key);
    const loaded = this.allZones().find((z) => z.id === zone);
    const def = loaded ? loaded.entities.get(id)?.def : this.host.world?.zoneData(zone)?.entities.find((e) => e.id === id);
    return def?.type === 'portal' ? def : undefined;
  }

  /** Every portal in the game, loaded zones and the rest of the catalog. */
  private allPortals() {
    const out: { key: string; zone: string; id: string; target: string }[] = [];
    const loaded = new Map(this.allZones().map((z) => [z.id, z]));
    const ids = new Set([...(this.host.world?.knownZones() ?? []), ...loaded.keys()]);
    for (const zone of [...ids].sort()) {
      const lz = loaded.get(zone);
      const defs = lz ? [...lz.entities.values()].map((e) => e.def) : (this.host.world?.zoneData(zone)?.entities ?? []);
      for (const def of defs) {
        if (def.type !== 'portal') continue;
        out.push({ key: `${zone}/${def.id}`, zone, id: def.id, target: def.target ? fullKey(zone, def.target) : '' });
      }
    }
    return out;
  }

  /** The portal `def` (in `zone`) links to, if that one links back. */
  private portalPartner(zone: string, def: { id: string; target: string }) {
    if (!def.target) return null;
    const key = fullKey(zone, def.target);
    const other = this.portalDef(key);
    if (!other || fullKey(splitKey(key)[0], other.target) !== `${zone}/${def.id}`) return null;
    const [z, id] = splitKey(key);
    return { zone: z, id };
  }

  /**
   * Link portal `id` of the edited zone to `key` ("zone/id"), both ways: the chosen portal targets this one, and
   * the old partners of both (if they pointed back) are unlinked. null unlinks this one (and its partner).
   */
  linkPortal(id: string, key: string | null) {
    const here = this.host.zone().id;
    const self = `${here}/${id}`;
    const def = this.host.zone().entities.get(id)?.def;
    if (def?.type !== 'portal') throw new Error(`"${id}" is not a portal`);
    if (key === self) throw new Error("A portal can't lead to itself");
    const edits: { zone: string; id: string; target: string }[] = [{ zone: here, id, target: key ?? '' }];
    const old = this.portalPartner(here, def);
    if (old && `${old.zone}/${old.id}` !== key) edits.push({ ...old, target: '' });
    if (key) {
      const other = this.portalDef(key);
      if (!other) throw new Error(`No portal "${key}"`);
      const [zone, otherId] = splitKey(key);
      const theirs = this.portalPartner(zone, other);
      if (theirs && `${theirs.zone}/${theirs.id}` !== self) edits.push({ ...theirs, target: '' });
      edits.push({ zone, id: otherId, target: self });
    }
    this.setPortalTargets(edits);
    const unlinked = edits.filter((e) => !e.target).map((e) => `${e.zone}/${e.id}`).filter((k) => k !== self);
    this.toast(key ? `Linked ${self} ↔ ${key}${unlinked.length ? ` (unlinked ${unlinked.join(', ')})` : ''}` : `Unlinked ${self}`);
  }

  /**
   * Set portal targets ("zone/id", stored as a bare id within the same zone; '' = none), all as one undo step
   * (other zones, loaded or not, are changed too and marked unsaved; undo while editing this zone reverts them).
   */
  private setPortalTargets(edits: { zone: string; id: string; target: string }[], first: Change[] = []) {
    const here = this.host.zone();
    const changes: Change[] = [...first];
    for (const e of edits) {
      const target = e.target ? relKey(e.zone, e.target) : undefined;
      if (e.zone === here.id) {
        const before = here.entities.get(e.id)?.def;
        if (before) changes.push({ kind: 'set', id: e.id, before, after: parseEntity({ ...before, target }) });
        continue;
      }
      const before = this.portalDef(`${e.zone}/${e.id}`)?.target;
      if (before === undefined) continue;
      const set = (value: string | undefined) => {
        const loaded = this.allZones().find((z) => z.id === e.zone);
        if (loaded) loaded.update(e.id, { target: value });
        else {
          const data = this.host.world?.zoneData(e.zone);
          if (!data) return;
          this.reloadZone({ ...data, entities: data.entities.map((x) => (x.id === e.id ? parseEntity({ ...x, target: value }) : x)) });
        }
        this.fetchBase(e.zone);
        this.dirtyZones.add(e.zone);
        this.scheduleDrafts();
      };
      changes.push({ kind: 'call', run: (reverse) => set(reverse ? before || undefined : target) });
    }
    this.history.apply(changes);
    this.scheduleDrafts();
    this.updateToolbar();
    this.queueRefresh();
  }

  undo() {
    if (this.history.undo()) this.toast('Undo');
  }

  redo() {
    if (this.history.redo()) this.toast('Redo');
  }

  /** Save only the zone being edited (other zones with unsaved edits stay dirty until you switch to them). */
  async save() {
    if (this.saving) return;
    this.saving = true;
    try {
      if (this.restricted) this.saveLocalFile();
      else await this.saveChanges();
    } finally {
      this.saving = false;
      this.updateToolbar();
    }
  }

  /** Restricted editor: download the edited level as a JSON file to the player's computer. */
  private saveLocalFile() {
    const zone = this.host.zone().toJSON();
    const text = serializeZone(zone);
    const filename = `${zone.id}.json`;
    try {
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      this.writeLocalDraft(true); // keep this browser's copy in step (reopening resumes here)
      this.dirtyZones.delete(zone.id);
      this.editorSavedAt = Date.now();
      this.toast(`Saved ${filename} to your downloads`);
    } catch (e) {
      this.toast(`Save file failed: ${e instanceof Error ? e.message : e}`, true);
    }
  }

  /** Restricted editor: validate a level file (geometry-only types, a spawn point) and strip dev/hidden flags. */
  private validateRestrictedZone(input: unknown): Zone {
    const zone = parseZone(input);
    const unsupported = [...new Set(zone.entities.filter((e) => !RESTRICTED_TYPES.has(e.type)).map((e) => e.type))];
    if (unsupported.length)
      throw new Error(`This editor only builds geometry levels (box, cylinder, prism, surfRamp, terrain, rampBoost, jumpPad, killPlane). Unsupported: ${unsupported.join(', ')}`);
    if (!zone.entities.some((e) => e.type === 'spawn')) throw new Error('The level needs a spawn point so Play here has somewhere to start.');
    const strip = (def: Entity, keys: string[]) => {
      const rec = { ...(def as Record<string, unknown>) };
      for (const k of keys) delete rec[k];
      return parseEntity(rec);
    };
    const entities = zone.entities.map((def) => {
      let out = strip(def, ['when']);
      if (out.type === 'box') out = strip(out, ['fence', 'facade', 'glasslessRows', 'hologram', 'hologramTopOnly']);
      else if (out.type === 'surfRamp') out = strip(out, ['revealFlag', 'revealTime']);
      else if (out.type === 'jumpPad') out = strip(out, ['muteBark']);
      return out;
    });
    return parseZone({ ...zone, neighbours: [], skyFrom: undefined, backdrop: undefined, completeFlags: undefined, entities });
  }

  /** Restricted editor: open a saved level file from the player's computer. */
  private openLocalFile() {
    const input = this.ui.fileInput;
    input.value = '';
    input.click();
  }

  private async readLocalFile(file: File) {
    if (this.dirtyZones.size && !confirm('Open this file and replace the current level? Unsaved changes are discarded.')) return;
    try {
      if (!this.host.loadLevel) throw new Error('Opening files is not available here');
      let raw: unknown;
      try {
        raw = JSON.parse(await file.text());
      } catch {
        throw new Error('That file is not valid JSON.');
      }
      const zone = this.validateRestrictedZone(raw);
      this.host.loadLevel(zone);
      this.clearLocalDraft();
      this.select(null);
      this.updateToolbar();
      this.toast(`Opened ${file.name} · ${zone.entities.length} entities`);
    } catch (e) {
      this.toast(String(e instanceof Error ? e.message : e), true);
    }
  }

  /** Restricted editor: back to the bundled starter level, dropping the current edits and browser draft. */
  private async newLocalLevel() {
    if (this.dirtyZones.size && !confirm('Start a new level? Unsaved changes are discarded.')) return;
    try {
      if (!this.host.starterLevel || !this.host.loadLevel) throw new Error('Starting a new level is not available here');
      const zone = this.validateRestrictedZone(await this.host.starterLevel());
      this.host.loadLevel(zone);
      this.clearLocalDraft();
      this.select(null);
      this.updateToolbar();
      this.toast('Started a new level');
    } catch (e) {
      this.toast(String(e instanceof Error ? e.message : e), true);
    }
  }

  /** Restricted editor: exit to the main menu (unsaved edits stay in the browser draft). */
  private exitRestricted() {
    if (this.dirtyZones.size && !confirm('Leave the editor for the main menu? Unsaved changes stay in this browser as a draft until you save a file.')) return;
    this.writeDrafts();
    this.host.exit?.();
  }

  private restoreLocalDraft() {
    if (this.localDraftChecked) return;
    this.localDraftChecked = true;
    try {
      const raw = localStorage.getItem(LOCAL_DRAFT_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw) as { savedAt?: number; zone?: unknown };
      if (!draft?.zone) throw new Error('empty draft');
      const zone = this.validateRestrictedZone(draft.zone);
      if (!this.host.loadLevel) return;
      this.host.loadLevel(zone);
      this.toast('Restored your last level from this browser. Use Save file to keep a copy on your computer.');
    } catch (e) {
      console.warn('[editor] dropping invalid local draft', e);
      this.clearLocalDraft();
    }
  }

  private clearLocalDraft() {
    try {
      localStorage.removeItem(LOCAL_DRAFT_KEY);
    } catch {
      /* storage blocked */
    }
  }

  private writeLocalDraft(force = false) {
    if (!force && !this.dirtyZones.size) return;
    try {
      localStorage.setItem(LOCAL_DRAFT_KEY, JSON.stringify({ savedAt: Date.now(), zone: this.host.zone().toJSON() }));
    } catch {
      if (!this.localDraftWarned) {
        this.localDraftWarned = true;
        this.toast("Couldn't back up unsaved edits to this browser (storage full or blocked): use Save file soon", true);
      }
    }
  }

  private async saveChanges() {
    // Only the edited zone: never write other zones (an external edit or another editor session may own them)
    const zoneId = this.host.zone().id;
    const saved: string[] = [];
    const revision = this.enemyRevision;
    if (this.host.enemies && revision !== this.savedEnemyRevision) {
      try {
        const res = await fetch('__editor/enemies', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...this.host.enemies.savedProfiles(), bosses: this.host.bosses?.savedProfiles() }) });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? res.statusText);
        this.savedEnemyRevision = revision;
        saved.push(body.path);
      } catch (e) {
        this.toast('Enemy defaults save failed: ' + String(e), true);
        return;
      }
    }
    const runtime = this.allZones().find((z) => z.id === zoneId) ?? this.host.zone();
    const zone = runtime.id === zoneId ? runtime.toJSON() : this.host.world?.zoneData(zoneId);
    if (!zone) return;
    try {
      const res = await fetch(`__editor/zone/${zone.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(zone),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      this.dirtyZones.delete(zone.id);
      deleteDraft(zone.id);
      this.fetchBase(zone.id, true); // the file just written is the base of further edits
      saved.push(body.path);
    } catch (e) {
      this.toast(`Save of ${zone.id} failed: ${e instanceof Error ? e.message : e}`, true);
      return;
    }
    this.updateToolbar();
    if (saved.length) this.toast(`Saved ${saved.join(', ')}`);
  }

  // ---------------------------------------------------------------------------------------------
  // Drafts: unsaved edits kept in localStorage across reloads (drafts.ts)

  /** Read the hash of a zone's file on disk now (`force`: again, after it was written). */
  private fetchBase(id: string, force = false) {
    if (!force && (this.bases.has(id) || this.baseFetch.has(id))) return;
    this.bases.delete(id);
    const p = fetchZoneFile(id)
      .then((f) => {
        if (this.baseFetch.get(id) === p) this.bases.set(id, f?.hash ?? null);
      })
      .catch(() => {
        /* dev endpoint unavailable: no drafts for this zone */
      })
      .finally(() => {
        if (this.baseFetch.get(id) === p) this.baseFetch.delete(id);
      });
    this.baseFetch.set(id, p);
  }

  private scheduleDrafts() {
    clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => this.writeDrafts(), 400);
  }

  /** Write a draft of every zone with unsaved edits (whose base is known; the rest follow once it is). */
  private writeDrafts() {
    clearTimeout(this.draftTimer);
    if (this.restricted) {
      this.writeLocalDraft();
      return;
    }
    const loaded = new Map(this.allZones().map((z) => [z.id, z]));
    for (const id of this.dirtyZones) {
      if (!this.bases.has(id)) {
        void this.baseFetch.get(id)?.then(() => this.scheduleDrafts());
        continue;
      }
      const zone = loaded.get(id)?.toJSON() ?? this.host.world?.zoneData(id);
      if (!zone) continue;
      if (!writeDraft(id, { base: this.bases.get(id)!, savedAt: Date.now(), zone }) && !this.draftWarned) {
        this.draftWarned = true;
        this.toast("Couldn't back up unsaved edits to localStorage (full?): save soon", true);
      }
    }
  }

  private reloadZone(data: Zone) {
    if (this.host.reloadZone) this.host.reloadZone(data);
    else this.host.world?.reload(data);
  }

  /**
   * Bring back drafts from a previous page load whose zone file is unchanged on disk; drop the others
   * (the file was saved since, e.g. on another computer: start over from it).
   */
  private async restoreDrafts() {
    const restored: string[] = [];
    const dropped: string[] = [];
    for (const [id, draft] of readDrafts()) {
      let file;
      try {
        file = await fetchZoneFile(id);
      } catch {
        continue; // can't tell: keep the draft for next time
      }
      if ((file?.hash ?? null) !== draft.base) {
        deleteDraft(id);
        dropped.push(id);
        continue;
      }
      let zone: Zone;
      try {
        zone = parseZone(draft.zone);
        if (file && JSON.stringify(parseZone(JSON.parse(file.text))) === JSON.stringify(zone)) {
          deleteDraft(id); // nothing different from the file
          continue;
        }
      } catch (e) {
        console.warn(`[editor] dropping invalid draft of ${id}`, e);
        deleteDraft(id);
        continue;
      }
      if (!this.host.world && id !== this.host.zone().id) continue;
      this.reloadZone(zone);
      this.baseFetch.delete(id);
      this.bases.set(id, draft.base);
      this.dirtyZones.add(id);
      restored.push(`${id} (${ago(draft.savedAt)})`);
    }
    this.updateToolbar();
    this.queueRefresh();
    if (restored.length) this.toast(`Restored unsaved edits: ${restored.join(', ')}. Save to keep them, Revert to drop them.`);
    else if (dropped.length) this.toast(`Dropped unsaved edits of ${dropped.join(', ')}: the zone file changed since`);
    if (restored.length && dropped.length) console.info(`[editor] dropped drafts (file changed): ${dropped.join(', ')}`);
  }

  /** Throw away unsaved zone edits: reload those zones from their files. */
  async revert() {
    if (this.restricted) return void (await this.newLocalLevel());
    const ids = [...this.dirtyZones];
    if (!ids.length) return this.toast('No unsaved zone edits');
    if (!confirm(`Discard unsaved edits to ${ids.join(', ')}? This can't be undone.`)) return;
    for (const id of ids) {
      try {
        const file = await fetchZoneFile(id);
        if (!file) throw new Error('no zone file');
        this.reloadZone(parseZone(JSON.parse(file.text)));
        this.baseFetch.delete(id);
        this.bases.set(id, file.hash);
      } catch (e) {
        this.toast(`Revert of ${id} failed: ${e instanceof Error ? e.message : e}`, true);
        continue;
      }
      this.dirtyZones.delete(id);
      deleteDraft(id);
    }
    this.history.clear();
    this.updateToolbar();
    this.queueRefresh();
    this.toast(`Reverted ${ids.join(', ')}`);
  }

  /** Show what the previewed difficulty sees (every zone, loaded now or later). */
  private applyPreview() {
    const d = this.preview;
    const shown =
      d === 'all' ? undefined : (def: Entity) => conditionMet(def.when, (f) => (f === 'normal' || f === 'hard' ? f === d : undefined));
    if (this.host.world) this.host.world.setShown(shown);
    else for (const z of this.allZones()) z.setShown(shown);
    this.reattach();
    this.queueRefresh();
  }

  private allZones() {
    return this.host.zones?.() ?? [this.host.zone()];
  }

  /** Every zone in the world (loaded or not) with its boundary. */
  private outlines(): ZoneOutline[] {
    const world = this.host.world;
    if (!world) return this.allZones().map((z) => ({ id: z.id, name: z.name, box: z.bounds(), loaded: true }));
    const out: ZoneOutline[] = [];
    for (const id of world.knownZones()) {
      const loaded = world.zones.get(id);
      const box = world.zoneBounds(id);
      if (!box) continue;
      out.push({ id, name: loaded?.name ?? world.zoneData(id)?.name ?? id, box, loaded: !!loaded });
    }
    return out;
  }

  /** Zone ids for the picker: every known zone (with a world), else the loaded ones. */
  private zoneIds() {
    return this.host.world?.knownZones() ?? this.allZones().map((z) => z.id);
  }

  /** Fetch the list of zone files (dev endpoint) so zones that aren't loaded show and can be picked. */
  async refreshCatalog() {
    if (this.restricted) return;
    const world = this.host.world;
    if (!world) return;
    try {
      const res = await fetch('__editor/zones', { cache: 'no-store' });
      if (!res.ok || !res.headers.get('content-type')?.includes('json')) return;
      const zones = [];
      for (const raw of (await res.json()) as unknown[]) {
        try {
          zones.push(parseZone(raw));
        } catch (e) {
          console.warn('[editor] skipping invalid zone file', e);
        }
      }
      world.setCatalog(zones);
      this.updateToolbar();
    } catch {
      /* dev endpoint unavailable (production build) */
    }
  }

  /** The host's set of loaded zones changed: refresh the zone picker. */
  zonesChanged() {
    if (this.active && this.slopes.enabled) for (const z of this.allZones()) this.slopes.apply(z);
    if (this.ui) this.updateToolbar();
  }

  playHere() {
    if (this.restricted) {
      // Shipped editor: always test from the level's spawn point (safe ground, not wherever the fly camera hovers).
      const s = this.host.zone().spawnPoint();
      this.close();
      this.host.play({ x: s.position.x, y: s.position.y, z: s.position.z }, s.yaw);
      return;
    }
    const cam = this.camera.position;
    const hit = this.host.physics.raycast(cam, { x: 0, y: -500, z: 0 });
    const pos = hit ? { x: hit.point.x, y: hit.point.y + 0.05, z: hit.point.z } : { x: cam.x, y: cam.y, z: cam.z };
    if (this.preview !== 'all') this.host.setDifficulty?.(this.preview);
    this.close();
    this.host.play(pos, this.yaw);
  }

  /** Camera framing the edited zone from its spawn (or its bounds). Restricted editor start view. */
  frameZone() {
    const spawn = [...this.host.zone().entities.values()].find((e) => e.def.type === 'spawn');
    if (spawn) this.viewFrom(spawn.def.position, spawn.def.rotation[1]);
    else this.frameBox(this.host.zone().bounds());
  }

  focusSelected() {
    const inst = this.selected && this.host.zone().entities.get(this.selected);
    const box = inst
      ? new THREE.Box3().setFromObject(inst.object)
      : this.proxySelected
        ? groupBounds(this.proxyMembers())
        : null;
    if (!box || box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    this.camera.position.copy(sphere.center).addScaledVector(dir, -Math.max(sphere.radius * 2.2, 4));
  }

  private commitGizmo() {
    const obj = this.gizmo.object;
    const id = obj?.userData.entityId as string | undefined;
    if (!obj || !id) return;
    const e = new THREE.Euler().setFromQuaternion(obj.quaternion, 'YXZ');
    const patch = {
      position: [r3(obj.position.x), r3(obj.position.y), r3(obj.position.z)],
      rotation: [e.x, e.y, e.z].map((a) => r2(THREE.MathUtils.radToDeg(a))),
    };
    const zone = this.host.zone();
    const def = zone.entities.get(id)?.def;
    if (def && JSON.stringify([def.position, def.rotation]) === JSON.stringify([patch.position, patch.rotation])) return;
    if (def && this.gizmo.cloneDrag) {
      // Alt-drag: the original goes back, a copy lands where it was dropped
      obj.position.fromArray(def.position);
      obj.quaternion.setFromEuler(new THREE.Euler(...def.rotation.map((a) => THREE.MathUtils.degToRad(a)) as Vec3, 'YXZ'));
      if (this.restricted && def.type === 'spawn') {
        this.toast("The spawn point can't be copied", true);
        this.reattach();
        return;
      }
      const copyId = zone.uniqueId(def.id);
      try {
        this.history.apply([{ kind: 'set', id: copyId, before: null, after: parseEntity({ ...structuredClone(def), ...patch, id: copyId }) }]);
        this.select(copyId);
        this.toast(`Copied to ${copyId}`);
      } catch (err) {
        this.toast(String(err), true);
        this.reattach();
      }
      return;
    }
    try {
      this.history.update(id, patch);
    } catch (err) {
      this.toast(String(err), true);
    }
  }

  private finishPick(point: THREE.Vector3) {
    const p = this.picking!;
    this.picking = null;
    document.body.classList.remove('ed-picking');
    try {
      this.history.update(p.id, { [p.key]: [r2(point.x), r2(point.y), r2(point.z)] });
      this.toast(`${p.key} set`);
    } catch (e) {
      this.toast(String(e), true);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Zone sync

  private onZoneChange(c: ZoneChange) {
    if (!(c.kind === 'spawn' && c.initial)) {
      this.dirtyZones.add(this.host.zone().id);
      this.scheduleDrafts();
    }
    if (this.slopes.enabled && this.active) this.slopes.apply(this.host.zone());
    if (c.kind === 'rename' && c.from === this.selected) this.selected = c.id;
    if (c.kind === 'remove' && c.id === this.selected) this.selected = null;
    if (c.kind === 'rename') this.multi = this.multi.map((id) => (id === c.from ? c.id : id));
    if (c.kind === 'remove' && this.multi.includes(c.id)) {
      this.multi = this.multi.filter((id) => id !== c.id);
      if (this.multi.length === 1) this.selected = this.multi.pop()!;
    }
    if (this.selectedGroup && !this.members(this.selectedGroup).length) this.selectedGroup = null;
    if (c.id === this.selected || c.kind === 'remove' || this.proxySelected) this.reattach();
    this.queueRefresh();
  }

  /** Where the group gizmo sits: center of the members' bounds. Updated whenever the group is re-attached. */
  private groupPivot = new THREE.Vector3();

  /** Re-bind gizmo and selection box to the current object for the selected id (objects are rebuilt on edit). */
  private reattach() {
    this.curve.sync(this.active ? this.selected : null);
    const multi = this.active && this.multi.length > 1 ? this.proxyMembers() : [];
    while (this.multiBoxes.length < multi.length) {
      const b = new THREE.BoxHelper(new THREE.Object3D(), 0x00aacc);
      b.raycast = () => {};
      this.multiBoxes.push(b);
      this.host.scene.add(b);
    }
    this.multiBoxes.forEach((b, i) => {
      b.visible = i < multi.length;
      if (b.visible) b.setFromObject(multi[i].object);
    });
    if (this.active && this.proxySelected) {
      this.selBox.visible = false;
      if (this.groupDrag) return; // mid-drag: keep the proxy where the gizmo put it
      const box = groupBounds(this.proxyMembers());
      box.getCenter(this.groupPivot);
      this.groupProxy.position.copy(this.groupPivot);
      this.groupProxy.quaternion.identity();
      this.groupProxy.updateMatrixWorld();
      this.groupBox.box.copy(box);
      this.groupBox.visible = true;
      this.gizmo.showRotate = true;
      if (this.gizmo.object !== this.groupProxy) this.gizmo.attach(this.groupProxy);
      return;
    }
    this.groupBox.visible = false;
    const inst = this.selected ? this.host.zone().entities.get(this.selected) : undefined;
    if (!inst || !this.active) {
      this.gizmo.detach();
      this.selBox.visible = false;
      return;
    }
    if (this.curve.hasControl) {
      // Editing one curve control: the gizmo moves it (no rotation)
      this.curve.placeProxy();
      if (this.gizmo.object !== this.curve.proxy) this.gizmo.attach(this.curve.proxy);
      this.gizmo.showRotate = false;
      this.selBox.setFromObject(inst.object);
      this.selBox.visible = true;
      return;
    }
    if (inst.def.type === 'rampBoost') {
      // Lives on its ramp: dragged with its own handles (ramp-boost-tool.ts), no move/rotate gizmo
      this.gizmo.detach();
      this.selBox.setFromObject(inst.object);
      this.selBox.visible = true;
      return;
    }
    this.gizmo.showRotate = true;
    if (this.gizmo.object !== inst.object) this.gizmo.attach(inst.object);
    this.selBox.setFromObject(inst.object);
    // A portal's outline (panel + direction arrow) already shows it; its bounding box would read as a solid cube
    this.selBox.visible = inst.def.type !== 'portal';
  }

  private queueRefresh() {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    // Microtask, not rAF: batches a burst of edits, and still runs while the tab is in the background.
    queueMicrotask(() => {
      this.refreshQueued = false;
      this.refreshList();
      this.refreshInspector();
      this.updateToolbar();
      this.persist();
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Input

  private onPointerDown = (e: PointerEvent) => {
    if (!this.active) return;
    if (e.button === 2) {
      this.startLooking(e.pointerId);
    } else if (e.button === 0) {
      if (this.curve.penDown(e)) return; // draw mode: place a curve point
      this.down = { x: e.clientX, y: e.clientY };
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.active) return;
    if (this.curve.penMove(e)) return;
    if (!this.looking) return;
    this.yaw -= e.movementX * 0.003;
    this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.003, -1.55, 1.55);
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.active) return;
    if (e.button === 2) {
      this.stopLooking();
      return;
    }
    if (e.button === 0 && this.curve.penUp()) return;
    if (e.button !== 0 || !this.down) return;
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y);
    this.down = null;
    if (moved > 4 || this.gizmo.dragging || this.gizmo.hovered !== null) return;
    if (e.target !== this.host.renderer.domElement) return;
    this.clickViewport(e);
  };

  /** FPS-style free look: hide the cursor and get unbounded mouse deltas until stopLooking(). */
  private startLooking(pointerId?: number) {
    this.looking = true;
    const canvas = this.host.renderer.domElement;
    const capture = () => {
      if (pointerId !== undefined) canvas.setPointerCapture(pointerId); // lock refused: fall back to capture
    };
    try {
      const p = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      p?.catch?.(capture);
    } catch {
      capture();
    }
  }

  private stopLooking() {
    this.looking = false;
    if (document.pointerLockElement === this.host.renderer.domElement) document.exitPointerLock();
  }

  private onWheel = (e: WheelEvent) => {
    if (!this.active) return;
    e.preventDefault();
    if (this.looking) {
      this.speed = THREE.MathUtils.clamp(this.speed * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 1, 500);
      this.toast(`Fly speed ${this.speed.toFixed(1)} m/s`);
    } else {
      const dir = this.camera.getWorldDirection(new THREE.Vector3());
      this.camera.position.addScaledVector(dir, -Math.sign(e.deltaY) * Math.max(1, this.speed * 0.15));
    }
  };

  private clickViewport(e: PointerEvent) {
    const additive = e.shiftKey || e.metaKey || e.ctrlKey; // ⌘/Ctrl/Shift-click adds to (or takes out of) the selection
    const rect = this.host.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    if (this.picking) {
      const o = this.raycaster.ray.origin,
        d = this.raycaster.ray.direction;
      const hit = this.host.physics.raycast(o, { x: d.x * 500, y: d.y * 500, z: d.z * 500 });
      if (hit) this.finishPick(new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z));
      return;
    }
    if (this.curve.pick(this.raycaster)) return; // curve anchor/handle of the selected surf ramp / mover
    const zones = this.allZones();
    const hits = this.raycaster.intersectObjects(zones.map((z) => z.root), true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && o.userData.entityId === undefined) o = o.parent;
      if (!o) continue;
      const id = o.userData.entityId as string;
      // An entity in another loaded zone: edit that zone
      const owner = zones.find((z) => z.entities.get(id)?.object === o);
      if (owner?.entities.get(id)?.hidden) continue; // not in the previewed difficulty
      if (owner && this.ghosts.has(owner.id, id)) continue; // ghosted: click through
      if (owner && owner !== this.host.zone() && this.host.setEditZone) {
        this.host.setEditZone(owner.id);
        this.toast(`Editing zone ${owner.id}`);
        return this.clickEntity(id, e.altKey, false); // a multi-selection stays within one zone
      }
      return this.clickEntity(id, e.altKey, additive);
    }
    if (!additive) this.select(null);
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Backquote' && this.host.toggleKey) {
      e.preventDefault();
      this.toggle();
      return;
    }
    if (!this.active) return;
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.code === 'KeyS') {
      e.preventDefault();
      void this.save();
      return;
    }
    if (typing) return;
    // Toggle free look without holding RMB (trackpads can't hold a click and move)
    if (e.code === 'Backslash' && !mod && !e.repeat) {
      e.preventDefault();
      if (this.looking) this.stopLooking();
      else this.startLooking();
      return;
    }
    this.keys.add(e.code);
    if (this.looking) {
      // WASD + Space/Shift fly while RMB is held
      if (e.code === 'Space') e.preventDefault();
      return;
    }
    if (!mod && this.curve.onKey(e)) {
      e.preventDefault();
      this.queueRefresh();
      return;
    }
    if (mod && e.code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
    } else if (mod && e.code === 'KeyY') {
      e.preventDefault();
      this.redo();
    } else if (mod && e.code === 'KeyD') {
      e.preventDefault();
      this.duplicate();
    } else if (mod && e.code === 'KeyG') {
      e.preventDefault();
      if (this.selectedGroup && !this.zoneSelected && e.shiftKey) this.ungroup(this.selectedGroup);
      else if (!e.shiftKey) this.groupSelected();
    } else if (e.code === 'KeyF') this.focusSelected();
    else if (e.code === 'KeyP') this.playHere();
    else if (e.code === 'End') this.snapToGround();
    else if (e.code === 'KeyH' && !mod) this.ghostSelected(e.altKey);
    else if (e.code === 'Delete' || e.code === 'Backspace') this.deleteSelected();
    else if (e.code === 'Escape') {
      if (this.picking) {
        this.picking = null;
        document.body.classList.remove('ed-picking');
      } else this.select(null);
    }
  };

  private applySnap() {
    this.gizmo.translationSnap = this.snap ? 0.25 : null;
    this.resize.snap = this.snap ? 0.25 : null;
    this.boostTool.snap = this.snap ? 0.25 : null;
    this.gizmo.rotationSnap = this.snap ? THREE.MathUtils.degToRad(5) : null;
  }

  private copyGameView() {
    const g = this.host.gameCamera;
    this.camera.position.copy(g.position);
    const e = new THREE.Euler().setFromQuaternion(g.quaternion, 'YXZ');
    this.yaw = e.y;
    this.pitch = e.x;
    this.hasView = true;
  }

  // ---------------------------------------------------------------------------------------------
  // UI

  private buildUI() {
    if (!document.getElementById('ed-style')) {
      const style = document.createElement('style');
      style.id = 'ed-style';
      style.textContent = css;
      document.head.append(style);
    }
    const root = document.createElement('div');
    root.className = 'ed-root';
    root.style.display = 'none';

    const panel = (cls: string) => {
      const p = document.createElement('div');
      p.className = `ed-panel ${cls}`;
      // keep editor keys/mouse from reaching the viewport handlers
      p.addEventListener('pointerdown', (e) => e.stopPropagation());
      p.addEventListener('wheel', (e) => e.stopPropagation());
      root.append(p);
      return p;
    };

    // toolbar
    const bar = panel('ed-toolbar');
    const buttons: Record<string, HTMLButtonElement> = {};
    const add = (key: string, label: string, title: string, fn: () => void) => {
      const b = button(label, title);
      b.onclick = fn;
      buttons[key] = b;
      bar.append(b);
      return b;
    };
    const sep = () => bar.append(Object.assign(document.createElement('div'), { className: 'ed-sep' }));
    add('space', 'World', 'Gizmo space: world / local', () => {
      this.space = this.space === 'world' ? 'local' : 'world';
      this.gizmo.space = this.space;
      this.updateToolbar();
    });
    add('snap', 'Snap', 'Snap: 0.25 m / 5° (hold Ctrl while dragging to ignore)', () => {
      this.snap = !this.snap;
      this.applySnap();
      this.updateToolbar();
    });
    const range = Object.assign(document.createElement('input'), {
      type: 'number',
      min: '50',
      max: '5000',
      step: '50',
      className: 'ed-range',
      title: 'Load range (m): zones whose boundary is this close to the camera, across the ground, are loaded. Shown as a ring under the camera.',
    });
    range.onchange = () => {
      const v = Number(range.value);
      if (Number.isFinite(v) && v > 0) this.loadRange = THREE.MathUtils.clamp(v, 50, 5000);
      range.value = String(this.loadRange);
      range.blur();
      this.persist();
    };
    const rangeLabel = Object.assign(document.createElement('span'), { className: 'ed-muted', textContent: 'load', title: range.title });
    bar.append(rangeLabel, range);
    add('slopes', 'Slopes', SLOPE_LEGEND, () => {
      this.slopes.enabled = !this.slopes.enabled;
      for (const z of this.allZones()) this.slopes.apply(z);
      this.updateToolbar();
      this.persist();
      if (this.slopes.enabled) this.toast(SLOPE_LEGEND);
    });
    sep();
    add('undo', 'Undo', 'Undo (⌘Z)', () => this.undo());
    add('redo', 'Redo', 'Redo (⇧⌘Z)', () => this.redo());
    sep();
    const zoneSelect = document.createElement('select');
    zoneSelect.className = 'ed-zone';
    zoneSelect.title = 'Zone being edited: picking one flies to it and selects all of it (clicking an entity in another zone also switches)';
    zoneSelect.onchange = () => {
      zoneSelect.blur();
      this.goToZone(zoneSelect.value).catch((e) => {
        this.toast(String(e instanceof Error ? e.message : e), true);
        this.updateToolbar();
      });
    };
    bar.append(zoneSelect);
    const previewSelect = document.createElement('select');
    previewSelect.className = 'ed-zone';
    previewSelect.title = 'Difficulty preview: show only what that difficulty sees (entities whose "when" needs the other difficulty are hidden). Play here switches the game to it';
    for (const v of ['all', 'normal', 'hard'] as const) previewSelect.append(Object.assign(document.createElement('option'), { value: v, textContent: `show: ${v}` }));
    previewSelect.value = this.preview;
    previewSelect.onchange = () => {
      previewSelect.blur();
      this.preview = previewSelect.value as Editor['preview'];
      this.applyPreview();
      this.persist();
    };
    bar.append(previewSelect);
    const fileInput = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json', style: 'display:none' });
    root.append(fileInput);
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (f) void this.readLocalFile(f);
    };
    const open = add('open', 'Open file', 'Open a level file from your computer (JSON saved by this editor)', () => this.openLocalFile());
    const fresh = add('new', 'New level', 'Start over from the bundled starter level', () => void this.newLocalLevel());
    open.style.display = 'none';
    fresh.style.display = 'none';
    const save = add('save', 'Save', 'Save the zone being edited (and enemy defaults) (⌘S). Unsaved zone edits are also kept in localStorage until saved', () => void this.save());
    const revert = add('revert', 'Revert', 'Discard unsaved zone edits: reload them from their files', () => void this.revert());
    add('duplicate', 'Duplicate', 'Copy the selection next to it and select the copy (⌘D). Alt/Option-drag the gizmo to drop a copy where you let go', () => this.duplicate());
    add('ground', 'Snap ↓', 'Snap to ground: drop the selection onto the surface below (End)', () => this.snapToGround());
    add('play', 'Play here', 'Play from the camera position (P)', () => this.playHere());
    const reload = add('reload', 'Reload ↻', 'Reload the page to pick up code/content updates. Auto-reload is off on /editor so other processes saving files do not interrupt you (add ?live=1 to the URL for live reload)', () => {
      this.writeDrafts(); // flush unsaved zone backups before leaving the page
      location.reload();
    });
    const close = add('close', 'Close', 'Close editor (`)', () => (this.restricted && this.host.exit ? this.exitRestricted() : this.close()));

    // Left sidebar drawers
    const left = panel('ed-left');
    const drawer = (name: string, open: boolean) => {
      const section = document.createElement('details');
      section.open = open;
      const heading = document.createElement('summary');
      heading.className = 'ed-section';
      heading.textContent = name;
      section.append(heading);
      left.append(section);
      return section;
    };
    const addDrawer = drawer('Add', true);
    const palette = document.createElement('div');
    palette.className = 'ed-palette';
    const paletteButtons = new Map<EntityType, HTMLButtonElement>();
    for (const p of PALETTE) {
      const b = button(p.label, `Add ${p.type} where the camera is looking`);
      b.onclick = () => this.spawn(p.type);
      palette.append(b);
      paletteButtons.set(p.type, b);
    }
    addDrawer.append(palette);
    const bossDrawer = drawer('Bosses', false);
    const defaultsChanged = () => {
      this.enemyRevision++;
      this.updateToolbar();
      this.refreshInspector();
    };
    if (this.host.bosses) {
      this.bossDrawer = createBossDrawer(bossDrawer, this.host.bosses, defaultsChanged, kind => this.spawn('boss', kind));
    } else {
      for (const kind of BossKind.options) {
        const b = button(bossNames[kind], 'Place ' + bossNames[kind]);
        b.onclick = () => this.spawn('boss', kind);
        bossDrawer.append(b);
      }
    }
    const outliner = drawer('Outliner', true);
    const filter = document.createElement('input');
    filter.className = 'ed-filter';
    filter.placeholder = 'filter…';
    filter.oninput = () => this.refreshList();
    outliner.append(filter);
    const list = document.createElement('div');
    list.className = 'ed-list';
    // Dropped on the empty space under the rows: to the end, out of any group
    list.ondragover = (e) => this.rowDrag.what && e.preventDefault();
    list.ondrop = (e) => {
      const what = this.rowDrag.what;
      if (!what) return;
      e.preventDefault();
      this.rowDrag.what = null;
      this.dropRows(what, { at: 'end' });
    };
    outliner.append(list);
    let enemyDrawerEl: HTMLDetailsElement | null = null;
    if (this.host.enemies) {
      enemyDrawerEl = drawer('Enemies', false);
      this.enemyDrawer = createEnemyDrawer(enemyDrawerEl, this.host.enemies, defaultsChanged);
    }

    // right: inspector
    const inspector = panel('ed-right');

    // status + toast
    const status = panel('ed-status');
    status.textContent = HELP;
    status.title = HELP;
    const toast = document.createElement('div');
    toast.className = 'ed-panel ed-toast';
    toast.style.opacity = '0';
    root.append(toast);

    document.body.append(root);
    this.ui = {
      root,
      list,
      filter,
      inspector,
      toast,
      status,
      buttons,
      save,
      zoneSelect,
      range,
      rangeLabel,
      previewSelect,
      paletteButtons,
      restrictedOnly: [open, fresh],
      devOnly: [rangeLabel, range, previewSelect, reload, revert, bossDrawer, ...(enemyDrawerEl ? [enemyDrawerEl] : [])],
      fileInput,
    };
    range.value = String(this.loadRange);

    // Keep the inspector below the toolbar. At high zoom the toolbar gets wider (and can wrap), and a
    // fixed offset would let the inspector cover it.
    this.placeInspector = () => {
      const bottom = bar.getBoundingClientRect().bottom;
      if (bottom <= 0) return; // hidden
      const top = Math.round(bottom + 8);
      left.style.top = bar.getBoundingClientRect().left < left.getBoundingClientRect().right ? `${top}px` : '8px';
      inspector.style.top = `${top}px`;
      inspector.style.maxHeight = `calc(100vh - ${top + 44}px)`;
    };
    new ResizeObserver(() => this.placeInspector()).observe(bar);
    addEventListener('resize', () => this.placeInspector());
  }

  /** Show/hide the dev-only controls and palette entries for the shipped restricted editor. */
  private applyRestrictedUi() {
    if (!this.ui) return;
    const r = this.restricted;
    for (const [type, b] of this.ui.paletteButtons) b.style.display = !r || RESTRICTED_PALETTE.includes(type) ? '' : 'none';
    for (const el of this.ui.restrictedOnly) el.style.display = r ? '' : 'none';
    for (const el of this.ui.devOnly) el.style.display = r ? 'none' : '';
    this.ui.status.textContent = r ? RESTRICTED_HELP : HELP;
    this.ui.status.title = r ? RESTRICTED_HELP : HELP;
    this.ui.root.classList.toggle('ed-restricted', r);
    if (r) this.ui.zoneSelect.style.display = 'none';
    this.updateToolbar();
  }

  /** Outliner eye: ghost / show these entities (edited zone). */
  private eye(ids: string[]) {
    const zone = this.host.zone().id;
    const ghosted = ids.every((id) => this.ghosts.has(zone, id));
    const eye = document.createElement('span');
    eye.className = 'eye' + (ghosted ? ' off' : '');
    eye.textContent = ghosted ? '◌' : '●';
    eye.title = ghosted ? 'Ghosted (editor only): outline, clicks go through. Click to show' : 'Ghost in the editor: outline only, clicks go through (H)';
    eye.onclick = (e) => {
      e.stopPropagation();
      this.ghosts.toggle(zone, ids);
      this.refreshList();
      this.persist();
    };
    eye.ondblclick = (e) => e.stopPropagation();
    return eye;
  }

  /** H: ghost / show the selection; Alt-H: show everything ghosted in the edited zone. */
  private ghostSelected(showAll: boolean) {
    const zone = this.host.zone().id;
    if (showAll) {
      this.ghosts.clear(zone);
      this.toast('Showing all');
    } else {
      const ids = this.selectedIds();
      if (!ids.length) return this.toast('Select something to ghost (Alt-H shows all)');
      const on = this.ghosts.toggle(zone, ids);
      // Ghosted things can't be clicked, so leave them out of the selection
      if (on) this.select(null);
      this.toast(on ? `Ghosted ${ids.length} (outline only, click-through) · H on its row's eye or Alt-H to show` : `Showing ${ids.length}`);
    }
    this.refreshList();
    this.persist();
  }

  /** An outliner row was dropped: reorder, and move entities into or out of groups (one undo step). */
  private dropRows(what: Dragged, drop: Drop) {
    const defs = [...this.host.zone().entities.values()].map((e) => e.def);
    const changes = dropChanges(defs, what, drop);
    if (!changes.length) return;
    if ('group' in drop && drop.at === 'into') this.expandedGroups.add(drop.group);
    this.history.apply(changes);
    this.refreshList();
    this.refreshInspector();
    this.persist();
  }

  private refreshList() {
    if (!this.active) return;
    const q = this.ui.filter.value.toLowerCase();
    const frag = document.createDocumentFragment();
    const zone = this.host.zone();
    const matches = (def: Entity) => {
      const label = def.name ? `${def.id} · ${def.name}` : def.id;
      return !q || label.toLowerCase().includes(q) || def.type.toLowerCase().includes(q) || !!def.group?.toLowerCase().includes(q);
    };
    const order: string[] = [];
    const entityRow = (def: Entity, child: boolean) => {
      const row = document.createElement('div');
      row.className = 'ed-item' + (child ? ' ed-child' : '') + (def.id === this.selected || this.multi.includes(def.id) ? ' sel' : '') + (this.host.zone().entities.get(def.id)?.hidden ? ' ed-hidden' : '');
      if (def.when) row.title = `when: ${def.when}`;
      row.innerHTML = `<span class="t"></span><span class="n"></span>`;
      (row.firstChild as HTMLElement).textContent = def.type;
      (row.lastChild as HTMLElement).textContent = def.name ? `${def.id} · ${def.name}` : def.id;
      row.append(this.eye([def.id]));
      if (this.ghosts.has(zone.id, def.id)) row.classList.add('ed-ghost');
      row.onclick = (e) => {
        if (e.shiftKey) this.selectRange(def.id, e.metaKey || e.ctrlKey);
        else if (e.metaKey || e.ctrlKey) this.toggleSelect([def.id]);
        else this.select(def.id);
      };
      row.ondblclick = (e) => {
        if (e.shiftKey || e.metaKey || e.ctrlKey) return;
        this.select(def.id);
        this.focusSelected();
      };
      // (not while filtering: the hidden rows would make the drop position a guess)
      if (!q) dragRow(row, this.rowDrag, () => {
        const sel = this.selectedIds();
        return { ids: !this.zoneSelected && sel.includes(def.id) ? sel : [def.id] };
      }, (f) => ({ at: f < 0.5 ? 'before' : 'after', id: def.id }), (w, d) => this.dropRows(w, d));
      order.push(def.id);
      return row;
    };
    // Top row: the zone itself (select = move/rotate all of it)
    const zoneRow = document.createElement('div');
    zoneRow.className = 'ed-item ed-group ed-zone-row' + (this.zoneSelected ? ' sel' : '');
    zoneRow.innerHTML = `<span class="caret">▣</span><span class="n"></span><span class="c"></span>`;
    (zoneRow.children[1] as HTMLElement).textContent = `zone ${zone.id}`;
    (zoneRow.children[2] as HTMLElement).textContent = String(zone.entities.size);
    zoneRow.title = 'Select the whole zone: the gizmo moves/rotates everything in it';
    zoneRow.onclick = () => this.selectZone();
    zoneRow.ondblclick = () => (this.selectZone(), this.focusSelected());
    frag.append(zoneRow);
    const seen = new Set<string>();
    for (const { def } of zone.entities.values()) {
      if (!def.group) {
        if (matches(def)) frag.append(entityRow(def, false));
        continue;
      }
      if (seen.has(def.group)) continue; // members are listed under the group's first appearance
      seen.add(def.group);
      const name = def.group;
      const members = groupMembers(zone, name).map((m) => m.def);
      const shown = members.filter(matches);
      if (!shown.length) continue;
      const open = this.expandedGroups.has(name) || !!q;
      const head = document.createElement('div');
      head.className = 'ed-item ed-group' + (name === this.selectedGroup ? ' sel' : '');
      head.innerHTML = `<span class="caret"></span><span class="n"></span><span class="c"></span>`;
      (head.children[0] as HTMLElement).textContent = open ? '▾' : '▸';
      (head.children[1] as HTMLElement).textContent = name;
      (head.children[2] as HTMLElement).textContent = String(members.length);
      head.append(this.eye(members.map((m) => m.id)));
      if (members.every((m) => this.ghosts.has(zone.id, m.id))) head.classList.add('ed-ghost');
      (head.children[0] as HTMLElement).onclick = (e) => {
        e.stopPropagation();
        if (open) this.expandedGroups.delete(name);
        else this.expandedGroups.add(name);
        this.refreshList();
        this.persist();
      };
      head.onclick = (e) => {
        const ids = members.map((m) => m.id);
        if (e.shiftKey) {
          // Range to the group's first/last member, whichever is further from the anchor (covers the whole group)
          const a = this.anchor ? this.listOrder.indexOf(this.anchor) : -1;
          const first = this.listOrder.indexOf(shown[0].id);
          this.selectRange(a >= 0 && a > first ? shown[0].id : shown[shown.length - 1].id, e.metaKey || e.ctrlKey);
        } else if (e.metaKey || e.ctrlKey) this.toggleSelect(ids);
        else this.selectGroup(name);
      };
      head.ondblclick = (e) => {
        if (e.shiftKey || e.metaKey || e.ctrlKey) return;
        this.selectGroup(name);
        this.focusSelected();
      };
      if (!q) dragRow(head, this.rowDrag, () => ({ group: name }), (f, what) => {
        if ('group' in what) return { at: f < 0.5 ? 'before' : 'after', group: name };
        if (f < 0.25) return { at: 'before', group: name };
        if (f > 0.75 && !open) return { at: 'after', group: name };
        return { at: 'into', group: name };
      }, (w, d) => this.dropRows(w, d));
      frag.append(head);
      if (open) for (const m of shown) frag.append(entityRow(m, true));
      else order.push(...shown.map((m) => m.id)); // collapsed: still part of Shift-click ranges
    }
    this.listOrder = order;
    this.ui.list.replaceChildren(frag);
    this.ui.list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  private refreshInspector() {
    if (!this.active) return;
    const def: Entity | null = (this.selected && this.host.zone().entities.get(this.selected)?.def) || null;
    const el = this.ui.inspector;
    if (this.zoneSelected) {
      this.renderZoneInspector(el);
      return;
    }
    if (this.selectedGroup) {
      this.renderGroupInspector(el, this.selectedGroup);
      return;
    }
    if (this.multi.length) {
      this.renderMultiInspector(el);
      return;
    }
    renderInspector(el, def, {
      defaultSkin: () => this.host.enemies?.sentinelSkinColor,
      patch: (id, patch) => this.history.update(id, patch),
      rename: (from, to) => {
        if (!to) throw new Error('id cannot be empty');
        if (this.host.zone().entities.has(to)) throw new Error(`"${to}" already exists`);
        const zone = this.host.zone().id;
        const partner = def?.type === 'portal' ? this.portalPartner(zone, def) : null;
        const rename: Change = { kind: 'rename', from, to };
        // Its partner follows the new name (same undo step)
        if (partner) this.setPortalTargets([{ zone: partner.zone, id: partner.id, target: `${zone}/${to}` }], [rename]);
        else if (def?.type === 'surfRamp') {
          // Its boosts follow the new name (same undo step)
          const boosts = this.host.zone().toJSON().entities.filter((e) => e.type === 'rampBoost' && e.ramp === from);
          this.history.apply([rename, ...boosts.map((b): Change => ({ kind: 'set', id: b.id, before: b, after: parseEntity({ ...b, ramp: to }) }))]);
        } else this.history.apply([rename]);
      },
      ramps: () => this.host.zone().toJSON().entities.filter((e) => e.type === 'surfRamp').map((e) => e.id),
      rampProfile: (id) => {
        const r = this.host.zone().entities.get(id)?.def;
        return r?.type === 'surfRamp' ? r.profile : undefined;
      },
      attachToRamp: (id) => this.attachToRamp(id),
      previewMover: (id, t) => {
        const zone = this.host.zone();
        const m = zone.entities.get(id)?.def;
        if (m?.type !== 'mover') return;
        const path = new MoverPath(m);
        const [x, y, z] = path.offsetAt((m.ease ? moverEase(t) : t) * path.length);
        for (const target of moverTargetIds(m, zone)) zone.setOffset(target, x, y, z);
        this.reattach(); // the gizmo / selection box follow
      },
      zone: this.host.zone().id,
      portals: () => this.allPortals(),
      linkPortal: (id, key) => this.linkPortal(id, key),
      pick: (id, key) => {
        this.picking = { id, key };
        document.body.classList.add('ed-picking');
        this.toast(`Click in the viewport to set ${key} (Esc cancels)`);
      },
      restricted: this.restricted,
    });
    if (def) {
      const ops = document.createElement('div');
      ops.className = 'ed-field';
      const dup = button('Duplicate', 'Copy it next to the original and select the copy (⌘D). Or Alt/Option-drag the gizmo to drop a copy where you let go');
      dup.onclick = () => this.duplicate();
      const del = button('Delete', 'Delete it (Del)');
      del.onclick = () => this.deleteSelected();
      if (this.restricted && def.type === 'spawn') {
        dup.disabled = true;
        del.disabled = true;
        dup.title = 'The spawn point stays single (move it instead)';
        del.title = "The spawn point can't be deleted (move it instead)";
      }
      ops.append(dup, del);
      el.firstElementChild?.after(ops);
    }
    if (def?.type === 'boss' && def.boss !== 'garbageCollector' && this.host.previewBoss) {
      const row = document.createElement('div');
      row.className = 'ed-row';
      row.append('Preview animation');
      for (const clip of ['Idle', 'Attack'] as const) {
        const b = button(clip, 'Loop ' + clip + ' at this placement');
        b.onclick = () => this.host.previewBoss?.(this.host.zone().id + '/' + def.id, clip);
        row.append(b);
      }
      el.append(row);
    }
    if (def?.type === 'surfRamp' || def?.type === 'mover') this.curve.renderSection(el);
  }

  private renderZoneInspector(el: HTMLElement) {
    el.replaceChildren();
    const zone = this.host.zone();
    const mk = (tag: string, cls: string, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
    el.append(mk('div', 'ed-insp-type', `zone · ${zone.entities.size} entities`));
    const err = mk('div', 'ed-error');
    const field = (label: string, value: string, onChange?: (v: string) => void, title = '') => {
      const row = mk('div', 'ed-row');
      const input = Object.assign(document.createElement('input'), { type: 'text', value, title });
      if (onChange) {
        input.onchange = () => {
          try {
            err.textContent = '';
            onChange(input.value);
          } catch (e) {
            err.textContent = e instanceof Error ? e.message : String(e);
          }
        };
      } else input.readOnly = true;
      const f = mk('div', 'ed-field');
      f.append(input);
      row.append(mk('div', 'ed-label', label), f);
      el.append(row);
    };
    field('id', zone.id);
    field('name', zone.name, (v) => zone.setMeta({ name: v.trim() || zone.id }));
    field(
      'neighbours',
      zone.neighbours.join(', '),
      (v) => zone.setMeta({ neighbours: v.split(/[\s,]+/).filter(Boolean) }),
      'Zones kept loaded while the player is in this one (comma separated ids)',
    );
    field(
      'complete flags',
      (zone.completeFlags ?? []).join(', '),
      (v) => zone.setMeta({ completeFlags: v.split(/[\s,]+/).filter(Boolean) }),
      `Flags set when this arena's boss is defeated (comma separated), besides the built-in "${zone.id}:done"`,
    );
    const b = zone.bounds();
    const authored = zone.toJSON().bounds;
    if (!b.isEmpty()) {
      const size = b.getSize(new THREE.Vector3());
      const r = (v: THREE.Vector3) => `${r2(v.x)}, ${r2(v.y)}, ${r2(v.z)}`;
      field('size', `${Math.round(size.x)} × ${Math.round(size.y)} × ${Math.round(size.z)} m`);
      field('min', r(b.min));
      field('max', r(b.max));
    }
    el.append(
      mk(
        'div',
        'ed-muted',
        'Drag the white face cubes to resize the zone bounds (Alt = both sides; Ctrl = no snap). ' +
          (authored ? 'Bounds are set manually in zone.json. ' : 'Bounds follow the geometry plus a 10 m gutter until you drag a handle. ') +
          'Move/rotate the whole zone with the gizmo (one undo step). ' +
          'Jump pads in other zones that land here keep their targets: fix those after moving.',
      ),
      err,
    );
    this.renderSkySection(el, zone);
  }

  /**
   * Zone sky and fog (zone.json `sky`): every setting live. A set value shows bold; × clears it back to the
   * default. Changes apply at once and mark the zone unsaved.
   */
  private renderSkySection(el: HTMLElement, zone: ZoneRuntime) {
    const mk = (tag: string, cls: string, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
    el.append(mk('div', 'ed-insp-type', 'sky & fog'));
    {
      const row = mk('div', 'ed-row');
      const input = Object.assign(document.createElement('input'), { type: 'text', value: zone.skyFrom ?? '', placeholder: '(its own)', title: 'Share another zone\'s sky and ambient light (a group of joined zones): its id' });
      input.onchange = () => {
        try {
          zone.setMeta({ skyFrom: input.value || null });
          this.renderZoneInspector(el);
        } catch (e) {
          this.toast(String(e), true);
        }
      };
      const f = mk('div', 'ed-field');
      f.append(input);
      row.append(mk('div', 'ed-label', 'sky from'), f);
      el.append(row);
    }
    if (zone.skyFrom) {
      el.append(mk('div', 'ed-muted', `Uses ${zone.skyFrom}'s sky: edit it there.`));
      return;
    }
    {
      // 3D skybox: JSON {zone, origin, anchor, scale?, fogScale?}; empty = none
      const row = mk('div', 'ed-row');
      const input = Object.assign(document.createElement('input'), {
        type: 'text',
        value: zone.backdrop ? JSON.stringify(zone.backdrop) : '',
        placeholder: '{"zone": "...", "origin": [x,y,z], "anchor": [x,y,z], "scale": 16}',
        title: 'Backdrop (3D skybox): a miniature zone drawn behind this one, `scale` times bigger. anchor (here) = origin (there).',
      });
      input.onchange = () => {
        try {
          zone.setMeta({ backdrop: input.value.trim() ? JSON.parse(input.value) : null });
        } catch (e) {
          this.toast(String(e), true);
        }
      };
      const f = mk('div', 'ed-field');
      f.append(input);
      row.append(mk('div', 'ed-label', 'backdrop'), f);
      el.append(row);
    }
    const set = (key: string, value: number | string | undefined) => {
      const sky: Record<string, unknown> = { ...(zone.sky ?? {}) };
      if (value === undefined) delete sky[key];
      else sky[key] = value;
      zone.setMeta({ sky: sky as ZoneSky });
    };
    const FINE = new Set(['fogStrength', 'lowStrength', 'zenithHeight', 'sunBrightness', 'sunGlow', 'horizonGlow']);
    const resolved = resolveSky(zone.sky);
    for (const key of Object.keys(DEFAULT_SKY) as (keyof typeof DEFAULT_SKY)[]) {
      const own = (zone.sky as Record<string, unknown> | undefined)?.[key];
      const row = mk('div', 'ed-row');
      const label = mk('div', 'ed-label', key);
      if (own !== undefined) label.style.fontWeight = 'bold';
      const input = document.createElement('input');
      if (SKY_COLOR_KEYS.includes(key)) {
        input.type = 'color';
        input.value = '#' + resolved[key].toString(16).padStart(6, '0');
        input.oninput = () => set(key, input.value);
      } else {
        input.type = 'number';
        input.step = FINE.has(key) ? '0.05' : '1';
        input.value = String(+resolved[key].toFixed(3));
        input.oninput = () => {
          const v = parseFloat(input.value);
          if (Number.isFinite(v)) set(key, v);
        };
      }
      input.addEventListener('input', () => (label.style.fontWeight = 'bold'));
      const clear = mk('button', '', '×') as HTMLButtonElement;
      clear.title = 'Back to the default';
      clear.onclick = () => {
        set(key, undefined);
        this.renderZoneInspector(el);
      };
      const f = mk('div', 'ed-field');
      f.append(input, clear);
      row.append(label, f);
      el.append(row);
    }
  }

  private renderGroupInspector(el: HTMLElement, name: string) {
    el.replaceChildren();
    const members = groupMembers(this.host.zone(), name);
    const mk = (tag: string, cls: string, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
    el.append(mk('div', 'ed-insp-type', `group · ${members.length} entities`));
    const err = mk('div', 'ed-error');
    const row = mk('div', 'ed-row');
    const input = Object.assign(document.createElement('input'), { type: 'text', value: name });
    input.onchange = () => {
      try {
        err.textContent = '';
        this.renameGroup(name, input.value);
      } catch (e) {
        err.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    const field = mk('div', 'ed-field');
    field.append(input);
    row.append(mk('div', 'ed-label', 'name'), field);
    el.append(row);
    // Position: the center of the group's bounds (where the gizmo sits); typing a value moves every member
    const center = groupBounds(members).getCenter(new THREE.Vector3());
    const posRow = mk('div', 'ed-row');
    const posField = mk('div', 'ed-field');
    const axes = [center.x, center.y, center.z].map((v) => {
      const i = Object.assign(document.createElement('input'), { type: 'number', step: '0.1', value: String(Math.round(v * 1000) / 1000) });
      i.onchange = () => {
        const to = new THREE.Vector3(...axes.map((a, k) => (a.value.trim() === '' || !Number.isFinite(Number(a.value)) ? center.getComponent(k) : Number(a.value))));
        if (to.distanceTo(center) < 1e-6) return;
        try {
          err.textContent = '';
          const q = new THREE.Quaternion();
          this.history.apply(members.map((m) => ({ kind: 'set' as const, id: m.def.id, before: m.def, after: transformDef(m.def, center, to, q) })));
          this.reattach();
        } catch (e) {
          err.textContent = e instanceof Error ? e.message : String(e);
        }
      };
      return i;
    });
    posField.append(...axes);
    posRow.append(mk('div', 'ed-label', 'position'), posField);
    posRow.title = 'Center of the group (X, Y, Z). Typing a value moves every entity in it.';
    el.append(posRow);
    const ops = mk('div', 'ed-field');
    const b = (text: string, title: string, fn: () => void) => {
      const btn = button(text, title);
      btn.onclick = fn;
      ops.append(btn);
    };
    b('Duplicate', 'Copy the whole group next to it (⌘D)', () => this.duplicate());
    b('Ungroup', 'Remove the group, keep the entities (⇧⌘G)', () => this.ungroup(name));
    b('Delete', 'Delete every entity in the group (Del)', () => this.deleteSelected());
    el.append(ops);
    el.append(
      mk('div', 'ed-muted', `Move/rotate the whole group with the gizmo. To make a group, ⌘/Ctrl- or Shift-click entities and press Group (⌘G), or type a name in an entity's "group" field.`),
      err,
    );
  }

  private renderMultiInspector(el: HTMLElement) {
    el.replaceChildren();
    const zone = this.host.zone();
    const members = this.proxyMembers();
    const mk = (tag: string, cls: string, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
    el.append(mk('div', 'ed-insp-type', `${members.length} entities selected`));
    const err = mk('div', 'ed-error');
    // Group name: a new unique name, or the shared group if they're all in one already
    const groups = [...new Set(members.map((m) => m.def.group).filter(Boolean))];
    const row = mk('div', 'ed-row');
    const input = Object.assign(document.createElement('input'), {
      type: 'text',
      value: groups.length === 1 ? groups[0]! : uniqueGroupName(zone, 'group'),
      title: 'Name of the group (an existing group name adds them to that group)',
    });
    const doGroup = () => {
      try {
        err.textContent = '';
        this.groupSelected(input.value);
      } catch (e) {
        err.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') doGroup();
    };
    const field = mk('div', 'ed-field');
    field.append(input);
    row.append(mk('div', 'ed-label', 'group'), field);
    el.append(row);
    const ops = mk('div', 'ed-field');
    const b = (text: string, title: string, fn: () => void) => {
      const btn = button(text, title);
      btn.onclick = fn;
      ops.append(btn);
    };
    b('Group', 'Put the selected entities in one group (⌘G)', doGroup);
    b('Union', 'Boxes/cylinders draw their edge lines as one solid shape (no lines where they overlap or sit flush)', () => this.unionSelected());
    b('Separate', 'Take the selected shapes out of their union', () => this.unionSelected(true));
    b('Duplicate', 'Copy the selected entities next to them (⌘D)', () => this.duplicate());
    b('Delete', 'Delete the selected entities (Del)', () => this.deleteSelected());
    el.append(ops);
    const list = mk('div', 'ed-muted', members.map((m) => m.def.id).join(', '));
    el.append(
      list,
      mk('div', 'ed-muted', 'Move/rotate them together with the gizmo. ⌘/Ctrl-click adds or removes one, Shift-click in the list selects a range.'),
      err,
    );
  }

  private updateToolbar() {
    const b = this.ui.buttons;
    b.space.textContent = this.space === 'world' ? 'World' : 'Local';
    b.snap.classList.toggle('on', this.snap);
    b.slopes.classList.toggle('on', this.slopes.enabled);
    b.undo.disabled = !this.history.canUndo;
    b.redo.disabled = !this.history.canRedo;
    const unsaved = this.dirty || this.savedEnemyRevision !== this.enemyRevision;
    this.ui.save.textContent = this.restricted ? (unsaved ? 'Save file •' : 'Save file') : unsaved ? 'Save •' : 'Save';
    this.ui.save.title = this.restricted
      ? 'Download this level as a JSON file to your computer (⌘S). Nothing is uploaded or shared'
      : 'Save the zone being edited (and enemy defaults) (⌘S). Unsaved zone edits are also kept in localStorage until saved';
    this.ui.save.classList.toggle('ed-dirty', unsaved);
    if (this.ui.buttons.close) {
      this.ui.buttons.close.textContent = this.restricted ? 'Menu' : 'Close';
      this.ui.buttons.close.title = this.restricted ? 'Leave the editor for the main menu' : 'Close editor (`)';
    }
    if (this.ui.buttons.play) {
      this.ui.buttons.play.textContent = this.restricted ? 'Play' : 'Play here';
      this.ui.buttons.play.title = this.restricted ? 'Play your level from its spawn point (P). Esc or ` returns to the editor' : 'Play from the camera position (P)';
    }
    if (this.ui.buttons.ground) {
      this.ui.buttons.ground.title = 'Snap to ground: drop the selection onto the surface below (End)';
    }
    b.revert.disabled = this.dirtyZones.size === 0;
    const sel = this.ui.zoneSelect;
    const ids = this.zoneIds();
    const loadedIds = new Set(this.allZones().map((z) => z.id));
    const edit = this.host.zone().id;
    const tag = (id: string) => `${id}${this.dirtyZones.has(id) ? ' •' : ''}${loadedIds.has(id) ? '' : ' (not loaded)'}`;
    const sig = ids.map(tag).join(',') + '|' + edit;
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.replaceChildren(...ids.map((id) => Object.assign(document.createElement('option'), { value: id, textContent: `zone: ${tag(id)}` })));
      sel.value = edit;
    }
    sel.style.display = !this.restricted && ids.length > 1 ? '' : 'none';
  }

  private toastTimer = 0;
  private toast(msg: string, error = false) {
    const t = this.ui.toast;
    t.textContent = msg;
    t.style.color = error ? '#f66' : '';
    t.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (t.style.opacity = '0'), error ? 4000 : 1500);
  }

  // ---------------------------------------------------------------------------------------------
  // Session (survive page reloads)

  private persist() {
    try {
      const p = this.camera.position;
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          open: this.active,
          pos: [p.x, p.y, p.z],
          yaw: this.yaw,
          pitch: this.pitch,
          selected: this.selected,
          selectedGroup: this.selectedGroup,
          multi: this.multi,
          expandedGroups: [...this.expandedGroups],
          ghosts: [...this.ghosts.keys],
          slopeView: this.slopes.enabled,
          preview: this.preview,
          loadRange: this.loadRange,
          hasView: this.hasView,
        }),
      );
    } catch {
      /* storage unavailable */
    }
  }

  private restoreSession(): boolean {
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null');
      if (!s) return false;
      if (s.hasView) {
        this.camera.position.set(s.pos[0], s.pos[1], s.pos[2]);
        this.yaw = s.yaw;
        this.pitch = s.pitch;
        this.hasView = true;
      }
      this.selected = s.selected ?? null;
      this.selectedGroup = s.selectedGroup ?? null;
      this.multi = Array.isArray(s.multi) && s.multi.length > 1 ? s.multi : [];
      this.expandedGroups = new Set(s.expandedGroups ?? []);
      for (const k of s.ghosts ?? []) if (typeof k === 'string') this.ghosts.keys.add(k);
      this.slopes.enabled = Boolean(s.slopeView);
      if (s.preview === 'normal' || s.preview === 'hard') this.preview = s.preview;
      if (typeof s.loadRange === 'number' && s.loadRange > 0) this.loadRange = s.loadRange;
      return Boolean(s.open);
    } catch {
      return false;
    }
  }
}

function ago(t: number) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return `${Math.round(s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** "zone/id" of a reference written in `zone` (a bare id means that zone). */
function fullKey(zone: string, ref: string) {
  return ref.includes('/') ? ref : `${zone}/${ref}`;
}

/** How `zone` writes a reference to "zone/id": bare id within the same zone. */
function relKey(zone: string, key: string) {
  return key.startsWith(`${zone}/`) ? key.slice(zone.length + 1) : key;
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf('/');
  return [key.slice(0, i), key.slice(i + 1)];
}
