// Short scripted beat when the armed player reaches the Garbage Collection gateway: the junk pile blocking the
// entry blows apart, a camera holds on the gateway, and when it ends the breach waves march out of the gate.
//
// The simulation is frozen while `blocking` is true (main gates the fixed tick, input and audio like the opening
// cutscene). `onBlast` fires once at the explosion beat; the camera then shakes briefly before returning to play.

import * as THREE from 'three/webgpu';

export const hubBreachCutsceneTuning = {
  duration: 4.0,
  blastAt: 1.05,
  fov: 52,
  startEye: [509, 9.5, 32] as [number, number, number],
  endEye: [501.5, 6.2, 20.5] as [number, number, number],
  lookAt: [500, 5.2, 7.2] as [number, number, number],
  shakeDuration: 0.7,
  shakeAmount: 0.55,
};

export interface HubBreachCutsceneDeps {
  /** Fires once at the explosion beat (blow up the pile, spawn particles/sfx). */
  onBlast: () => void;
  /** Called once when the cutscene is completely over. */
  onFinished?: () => void;
}

const easeInOut = (t: number) => {
  const x = THREE.MathUtils.clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
};

export class HubBreachCutscene {
  active = false;
  t = 0;
  blasted = false;
  private readonly eyeStart = new THREE.Vector3();
  private readonly eyeEnd = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly shake = new THREE.Vector3();
  private readonly lookM = new THREE.Matrix4();

  constructor(private readonly deps: HubBreachCutsceneDeps) {}

  get blocking() {
    return this.active;
  }

  start() {
    this.active = true;
    this.t = 0;
    this.blasted = false;
    document.body.classList.add('cutscene');
  }

  update(dt: number) {
    if (!this.active) return;
    const d = Math.min(dt, 0.1);
    this.t += d;
    if (!this.blasted && this.t >= hubBreachCutsceneTuning.blastAt) {
      this.blasted = true;
      this.deps.onBlast();
    }
    if (this.t >= hubBreachCutsceneTuning.duration) this.finish();
  }

  finish() {
    if (!this.active) return;
    this.active = false;
    this.t = 0;
    document.body.classList.remove('cutscene');
    this.deps.onFinished?.();
  }

  renderCamera(camera: THREE.PerspectiveCamera) {
    if (!this.active) return;
    const T = hubBreachCutsceneTuning;
    const k = easeInOut(this.t / T.duration);
    this.eyeStart.set(...T.startEye);
    this.eyeEnd.set(...T.endEye);
    this.look.set(...T.lookAt);
    this.eye.lerpVectors(this.eyeStart, this.eyeEnd, k);
    // Brief decayed camera kick on the blast.
    this.shake.set(0, 0, 0);
    const since = this.t - T.blastAt;
    if (since >= 0 && since < T.shakeDuration) {
      const a = T.shakeAmount * Math.pow(1 - since / T.shakeDuration, 2);
      this.shake.set(
        Math.sin(since * 73) * a,
        Math.sin(since * 61 + 1.3) * a * 0.8,
        Math.sin(since * 47 + 0.4) * a * 0.5,
      );
    }
    this.eye.add(this.shake);
    camera.position.copy(this.eye);
    this.lookM.lookAt(this.eye, this.look, camera.up);
    camera.quaternion.setFromRotationMatrix(this.lookM);
    if (camera.fov !== T.fov) {
      camera.fov = T.fov;
      camera.updateProjectionMatrix();
    }
  }

  state() {
    return { active: this.active, blocking: this.blocking, t: +this.t.toFixed(2), blasted: this.blasted };
  }
}
