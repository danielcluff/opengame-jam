// The 3D scene behind the main menu. Placeholder: empty (dark background, a camera). Design it here: add meshes and
// lights in the constructor and animate them in `update`. The menu panel covers the left side of the screen, so
// keep the subject right of center.
//
// It renders with the same renderer as the game, straight to the screen (no post pipeline). New kinds of materials
// here compile on the menu's first frame (or put them in the loading warm-up, warmup.ts).

import * as THREE from 'three/webgpu';

export class MenuScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
  private t = 0;

  constructor() {
    this.scene.name = 'main-menu';
    this.scene.background = new THREE.Color(0x05060a);
    this.camera.position.set(0, 1.6, 6);
    this.camera.lookAt(0, 1.2, 0);
  }

  /** Per frame while the menu shows. */
  update(dt: number, aspect: number) {
    this.t += dt;
    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  render(renderer: THREE.WebGPURenderer) {
    renderer.render(this.scene, this.camera);
  }
}
