import * as THREE from 'three/webgpu';
import { EnemyKind, supportsEnemySkin, type EnemyDefaults, type EnemyProfile } from '@game/engine';
import { button } from './inspector';

interface Preview {
  root: THREE.Group;
  clips: THREE.AnimationClip[];
  setColor(hex: number): void;
  dispose(): void;
}

export interface EnemyEditorHost {
  hitboxes: boolean;
  sentinelSkinColor: number;
  profile(kind: EnemyKind): EnemyProfile;
  setProfile(kind: EnemyKind, profile: EnemyProfile): void;
  savedProfiles(): EnemyDefaults;
  preview(kind: EnemyKind): Preview;
}

export class EnemyDrawer {
  private kind: EnemyKind = 'drone';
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

  constructor(private drawer: HTMLDetailsElement, private host: EnemyEditorHost, private changed: () => void) {
    const type = document.createElement('select');
    for (const kind of EnemyKind.options) type.add(new Option(kind, kind));
    type.value = this.kind;
    type.onchange = () => { this.kind = EnemyKind.parse(type.value); this.show(); };
    type.setAttribute('aria-label', 'Enemy type');
    this.canvas.setAttribute('aria-label', 'Enemy model preview');
    this.error.className = 'ed-error';
    this.body.className = 'ed-enemy-fields';
    drawer.append(type, this.canvas, this.body, this.error);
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

  private show() {
    this.mixer?.stopAllAction();
    if (this.model) {
      this.mixer?.uncacheRoot(this.model.root);
      this.model.dispose();
    }
    this.holder.clear();
    const model = this.host.preview(this.kind);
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
        this.host.setProfile(this.kind, { ...this.host.profile(this.kind), ...patch });
        this.changed();
        this.error.textContent = '';
        return true;
      } catch (e) {
        this.error.textContent = String(e);
        return false;
      }
    };
    const profile = this.host.profile(this.kind);
    const number = (name: string, value: number, min: number, apply: (n: number) => boolean) => {
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(min);
      input.step = 'any';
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
    if (supportsEnemySkin(this.kind)) {
      const color = document.createElement('input');
      color.type = 'color';
      color.value = '#' + this.host.sentinelSkinColor.toString(16).padStart(6, '0');
      color.onchange = () => {
        this.host.sentinelSkinColor = parseInt(color.value.slice(1), 16);
        this.changed();
      };
      row('Sentinel family skin', color);
    }
    number('Model scale', profile.scale, .001, (scale) => commit({ scale }));
    const hitboxes = document.createElement('input');
    hitboxes.type = 'checkbox';
    hitboxes.checked = this.host.hitboxes;
    hitboxes.onchange = () => { this.host.hitboxes = hitboxes.checked; };
    row('Show world hitboxes', hitboxes);
    number('Body radius (m)', profile.radius, .001, (radius) => commit({ radius }));
    number('Move speed (m/s)', profile.speed, 0, (speed) => commit({ speed }));
    number('Patrol speed (m/s)', profile.patrolSpeed, 0, (patrolSpeed) => commit({ patrolSpeed }));
    if (profile.cooldown) {
      for (const i of [0, 1] as const) {
        number(i ? 'Max cooldown (s)' : 'Min cooldown (s)', profile.cooldown[i], 0, (value) => {
          const cooldown = this.host.profile(this.kind).cooldown!;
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
    const profile = this.host.profile(this.kind);
    this.holder.scale.setScalar(profile.scale);
    if (supportsEnemySkin(this.kind)) this.model.setColor(this.host.sentinelSkinColor);
    if (this.playing) this.mixer?.update(this.elapsed);
    this.elapsed = 0;
    this.renderer!.render(this.scene, this.camera);
  }
}
