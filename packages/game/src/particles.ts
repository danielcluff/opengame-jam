// Particle effects (elate-particles, git submodule at vendor/elate-particles). One ParticleWorld for the game:
// effects are JSON documents in content/effects/<slug>.fx.json (the file name is the slug spawn() takes),
// bundled at build time and registered at startup. Fire and forget:
//
//   particles.spawn('explosion', { position, scale: 1.5 });
//
// or keep the handle (`autoRelease: false`), move it with setTransform() each frame and release() it when done.
// Every instance of an emitter shares one instanced draw call; `sim: "gpu"` emitters run as TSL compute.
// Colors are linear HDR: intensity > 1 drives bloom in PostFx.
//
// Shader warm-up: registering builds the materials, but WebGPU compiles render and compute pipelines on first
// use, so warmupParticles() plays every effect once during the loading screen (see warmup.ts).

import * as THREE from 'three/webgpu';
import { viewportDepthTexture } from 'three/tsl';
import { normalizeEffect, type EffectDoc } from 'elate-particles';
import { ParticleWorld, type ParticleEffect } from 'elate-particles/three';

const files = import.meta.glob<unknown>('../../../content/effects/*.fx.json', { eager: true, import: 'default' });

/** Every effect in content/effects, keyed by slug (file name without .fx.json). */
export const EFFECT_DOCS: EffectDoc[] = Object.entries(files).map(([file, json]) =>
  normalizeEffect(json, { id: file.slice(file.lastIndexOf('/') + 1).replace(/\.fx\.json$/, '') }),
);

export const particleTuning = {
  /** Soft limit on simulated particles (non-essential effects spawn less to fit). */
  maxParticles: 30_000,
};

export function createParticles(renderer: THREE.WebGPURenderer): ParticleWorld {
  // Soft particles read scene depth from three's shared viewport depth texture, which defaults to 24-bit depth. Our
  // reversed depth buffer is depth32float, and the per-frame copy into it fails unless the formats match.
  if (renderer.reversedDepthBuffer) (viewportDepthTexture().value as THREE.DepthTexture).type = THREE.FloatType;
  // No per-particle light pool: every scene light costs every lit material, and changing the count recompiles them.
  const world = new ParticleWorld({ renderer, budget: { maxParticles: particleTuning.maxParticles } });
  world.object.name = 'particles';
  for (const doc of EFFECT_DOCS) world.register(doc);
  return world;
}

/**
 * Play every registered effect once at `at` (stepped a few frames so every emitter has live particles and its
 * draws and compute kernels run). Returns a cleanup that stops and releases them.
 */
export function warmupParticles(world: ParticleWorld, at: THREE.Vector3, camera: THREE.Camera): () => void {
  const live: ParticleEffect[] = EFFECT_DOCS.map((doc) => world.spawn(doc.id, { position: at, autoRelease: false, seed: 1 }));
  for (let i = 0; i < 6; i++) world.update(1 / 30, camera);
  return () => {
    for (const fx of live) fx.release();
    world.update(1e-3, camera); // drop the released instances from the batches
  };
}
