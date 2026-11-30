import * as THREE from 'three/webgpu';
import { BossKind, bossNames, type BossProfile, EnemyKind, supportsEnemySkin, type EnemyDefaults, type EnemyProfile } from '@game/engine';
import { button } from './inspector';

interface Preview {
  root: THREE.Group;
  clips: THREE.AnimationClip[];
  setColor?(hex: number): void;
  dispose(): void;
}

export interface EnemyEditorHost {
  hitboxes: boolean;
  sentinelSkinColor: number;
  profile(kind: EnemyKind): EnemyProfile & Pick<BossProfile, 'hp' | 'armor'>;
  setProfile(kind: EnemyKind, profile: EnemyProfile): void;
  savedProfiles(): EnemyDefaults;
  preview(kind: EnemyKind): Preview | Promise<Preview>;
}

export interface BossEditorHost {
  profile(kind: BossKind): BossProfile;
  setProfile(kind: BossKind, profile: BossProfile): void;
  savedProfiles(): Partial<Record<BossKind, BossProfile>>;
  modelPreview(kind: BossKind): Preview | Promise<Preview>;
}

type Fields = Partial<EnemyProfile> & Pick<BossProfile, 'hp' | 'armor' | 'speed' | 'patrolSpeed'>;
interface DrawerOptions<K extends string> {
  label: string;
  kinds: readonly K[];
  name(kind: K): string;
  profile(kind: K): Fields;
  patch(kind: K, patch: Partial<Fields>): void;
  preview(kind: K): Preview | Promise<Preview>;
  place?(kind: K): void;
  skin?(kind: K): EnemyEditorHost | undefined;
  enemies?: EnemyEditorHost;
}

export function createEnemyDrawer(drawer: HTMLDetailsElement, host: EnemyEditorHost, changed: () => void) {
  return new CreatureDrawer<EnemyKind>(drawer, 'drone', {
    label: 'Enemy', kinds: EnemyKind.options, name: k => k,
    profile: k => host.profile(k), patch: (k, p) => host.setProfile(k, { ...host.profile(k), ...p }),
    preview: k => host.preview(k), enemies: host, skin: k => supportsEnemySkin(k) ? host : undefined,
  }, changed);
}

export function createBossDrawer(drawer: HTMLDetailsElement, host: BossEditorHost, changed: () => void, place: (kind: BossKind) => void) {
  return new CreatureDrawer<BossKind>(drawer, 'neonThornburst', {
    label: 'Boss', kinds: BossKind.options, name: k => bossNames[k],
    profile: k => host.profile(k), patch: (k, p) => host.setProfile(k, { ...host.profile(k), ...p }),
    preview: k => host.modelPreview(k), place,
  }, changed);
}

class CreatureDrawer<K extends string> {
  private request = 0;
  private body = document.createElement('div');
  private canvas = document.createElement('canvas');
  private error = document.createElement('div');
  private renderer?: THREE.WebGPURenderer;
  private ready = false;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(36, 1.55, .01, 200);
  private holder = new THREE.Group();
  private model?: Preview;
  private mixer?: THREE.AnimationMixer;
  private playing = false;
  private elapsed = 0;

  constructor(private drawer: HTMLDetailsElement, private kind: K, private options: DrawerOptions<K>, private changed: () => void) {
    const type = document.createElement('select');
    for (const kind of options.kinds) type.add(new Option(options.name(kind), kind));
    type.value = this.kind;
    type.onchange = () => { this.kind = options.kinds[type.selectedIndex]; void this.show(); };
    type.setAttribute('aria-label', options.label + ' type');
    this.canvas.setAttribute('aria-label', options.label + ' model preview');
    this.error.className = 'ed-error';
    this.body.className = 'ed-enemy-fields';
    drawer.append(type, this.canvas, this.body, this.error);
    if (options.place) {
      const place = button('Place boss', 'Place the selected boss in the zone');
      place.onclick = () => options.place?.(this.kind);
      drawer.append(place);
    }
    this.scene.background = new THREE.Color(0x182531);
    this.scene.add(this.holder, new THREE.HemisphereLight(0xffffff, 0x788895, 1.8));
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(2, 4, 3);
    this.scene.add(key);
    drawer.addEventListener('toggle', () => {
      if (!drawer.open) return;
      this.show();
      if (this.renderer) return;
      const renderer = new THREE.WebGPURenderer({ canvas: this.canvas, antialias: true });
      this.renderer = renderer;
      renderer.setSize(384, 248, false);
      renderer.init().then(() => { this.ready = true; }).catch((e) => {
        this.error.textContent = 'Preview unavailable: ' + e.message;
        this.renderer = undefined;
      });
    });
  }

  private async show() {
    const request = ++this.request;
    this.mixer?.stopAllAction();
    if (this.model) {
      this.mixer?.uncacheRoot(this.model.root);
      this.model.dispose();
    }
    this.holder.clear();
    this.model = undefined;
    this.body.replaceChildren();
    this.error.textContent = '';
    let model: Preview;
    try {
      model = await this.options.preview(this.kind);
    } catch (error) {
      if (request === this.request) this.error.textContent = String(error);
      return;
    }
    if (request !== this.request) { model.dispose(); return; }
    this.model = model;
    this.holder.scale.setScalar(1);
    this.holder.add(model.root);
    const box = new THREE.Box3().setFromObject(model.root);
    const center = box.getCenter(new THREE.Vector3());
    model.root.position.sub(center);
    const distance = Math.max(.15, box.getBoundingSphere(new THREE.Sphere()).radius * 3.25);
    this.camera.position.set(.35, .35, 1).normalize().multiplyScalar(distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.far = Math.max(200, distance * 10);
    this.camera.updateProjectionMatrix();
    this.mixer = new THREE.AnimationMixer(model.root);
    this.playing = false;
    this.body.replaceChildren();
    this.error.textContent = '';
    const row = (name: string, input: HTMLElement) => {
      const label = document.createElement('label');
      label.className = 'ed-row';
      label.append(name, input);
      this.body.append(label);
    };
    const commit = (patch: Partial<EnemyProfile>) => {
      try {
        this.options.patch(this.kind, patch);
        this.changed();
        this.error.textContent = '';
        return true;
      } catch (e) {
        this.error.textContent = String(e);
        return false;
      }
    };
    const profile = this.options.profile(this.kind);
    const number = (name: string, value: number, min: number, apply: (n: number) => boolean, step = 'any') => {
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(min);
      input.step = step;
      input.value = String(value);
      input.required = true;
      let lastValue = input.value;
      input.onchange = () => {
        if (input.reportValidity() && apply(input.valueAsNumber)) lastValue = input.value;
        else input.value = lastValue;
      };
      row(name, input);
    };
    if (model.clips.length) {
      const clips = document.createElement('select');
      clips.add(new Option('Rest pose', ''));
      model.clips.forEach((c, i) => clips.add(new Option(c.name, String(i))));
      row('Animation', clips);
      const play = button('Pause', 'Pause or resume the preview');
      play.disabled = true;
      this.body.append(play);
      clips.onchange = () => {
        this.mixer!.stopAllAction();
        this.playing = clips.value !== '';
        play.disabled = !this.playing;
        play.textContent = 'Pause';
        if (this.playing) this.mixer!.clipAction(model.clips[Number(clips.value)]).reset().play();
      };
      play.onclick = () => { this.playing = !this.playing; play.textContent = this.playing ? 'Pause' : 'Resume'; };
    }
    const skin = this.options.skin?.(this.kind);
    if (skin) {
      const color = document.createElement('input');
      color.type = 'color';
      color.value = '#' + skin.sentinelSkinColor.toString(16).padStart(6, '0');
      color.onchange = () => {
        skin.sentinelSkinColor = parseInt(color.value.slice(1), 16);
        this.changed();
      };
      row('Sentinel family skin', color);
    }
    number(this.kind === 'garbageCollector' ? 'Core hit points' : 'Hit points', profile.hp, 1, hp => commit({ hp }), '1');
    number(this.kind === 'garbageCollector' ? 'Plate armor (total)' : 'Armor', profile.armor, 0, armor => commit({ armor }), '1');
    if (profile.scale !== undefined) number('Model scale', profile.scale, .001, (scale) => commit({ scale }));
    const enemies = this.options.enemies;
    if (enemies) {
      const hitboxes = document.createElement('input');
      hitboxes.type = 'checkbox';
      hitboxes.checked = enemies.hitboxes;
      hitboxes.onchange = () => { enemies.hitboxes = hitboxes.checked; };
      row('Show world hitboxes', hitboxes);
    }
    if (profile.radius !== undefined) number('Body radius (m)', profile.radius, .001, (radius) => commit({ radius }));
    number('Move speed (m/s)', profile.speed, 0, (speed) => commit({ speed }));
    number('Patrol speed (m/s)', profile.patrolSpeed, 0, (patrolSpeed) => commit({ patrolSpeed }));
    if (profile.cooldown) {
      for (const i of [0, 1] as const) {
        number(i ? 'Max cooldown (s)' : 'Min cooldown (s)', profile.cooldown[i], 0, (value) => {
          const cooldown: [number, number] = [...this.options.profile(this.kind).cooldown!];
          cooldown[i] = value;
          return commit({ cooldown });
        });
      }
    }
  }

  update(dt: number) {
    if (!this.drawer.open || !this.ready || !this.model) return;
    this.elapsed += dt;
    if (this.elapsed < 1 / 30) return;
    const profile = this.options.profile(this.kind);
    this.holder.scale.setScalar(profile.scale ?? 1);
    const skin = this.options.skin?.(this.kind);
    if (skin) this.model.setColor?.(skin.sentinelSkinColor);
    if (this.playing) this.mixer?.update(this.elapsed);
    this.elapsed = 0;
    this.renderer!.render(this.scene, this.camera);
  }
}
